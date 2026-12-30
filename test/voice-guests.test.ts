import { afterEach, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { ClaudeVoiceSession, type ClaudeVoiceDeps } from "../src/voice/live/claude-voice"
import { guestCommand, MAX_PASSES, namedIn, OWNER, roomNote, TalkRoom, type VoiceGuest } from "../src/voice/live/guests"
import type { OrbSocket } from "../src/voice/live/session"
import { LiveUsageStore } from "../src/voice/live/usage-store"
import { TalkRecordStore } from "../src/voice/live/talk-records"
import { handleGuests } from "../src/daemon/voice-live-guests-api"
import type { GuestTalk } from "../src/daemon/voice-live-route"
import { decideMeshAuth, isMeshGatedPath } from "../src/daemon/mesh-auth"
import { classifyBrowserRequest } from "../src/daemon/browser-origin"

// #3075: a second agent (Nadia) in the owner's live talk with Hakim. One
// set of ears, one audio stream, one voice at a time; the owner cuts in on
// whoever speaks.

const frame = (amp: number): Buffer => {
  const b = Buffer.alloc(640)
  for (let i = 0; i < 320; i++) b.writeInt16LE(Math.round((i % 2 ? 1 : -1) * amp * 32767), i * 2)
  return b
}
const ms = (n: number, amp: number): Buffer => Buffer.concat(Array.from({ length: n / 20 }, () => frame(amp)))
const SPEECH = 0.2
const QUIET = 0.001

class FakeOrb implements OrbSocket {
  out: Array<string | Buffer> = []
  private handlers: Record<string, Function[]> = {}
  send(d: string | Buffer) { this.out.push(d) }
  close() {}
  on(event: string, fn: Function) { (this.handlers[event] ??= []).push(fn) }
  mic(data: Buffer) { for (const f of this.handlers.message ?? []) f(data, true) }
  get events(): any[] { return this.out.filter((x) => typeof x === "string").map((x) => JSON.parse(x as string)) }
}

const sleep = (n: number) => new Promise((r) => setTimeout(r, n))
async function until(cond: () => boolean, limitMs = 3000): Promise<void> {
  const end = Date.now() + limitMs
  while (!cond() && Date.now() < end) await sleep(5)
  if (!cond()) throw new Error("condition not met")
}
const talk = (orb: FakeOrb) => orb.mic(Buffer.concat([ms(200, QUIET), ms(400, SPEECH), ms(900, QUIET)]))

let dirs: string[] = []
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = [] })
const usage = () => { const d = mkdtempSync(join(tmpdir(), "cvg-")); dirs.push(d); return new LiveUsageStore(join(d, "usage.jsonl")) }

/** Who spoke when: each line's audio from its first chunk to its last. */
interface Spoken { who: string; text: string; from: number; to: number }

/** A voice that takes `lineMs` to say a line, and sends 100 ms of audio. */
function voice(who: string, spoken: Spoken[], lineMs = 40): VoiceGuest["speak"] {
  return async (text, signal, onPcm) => {
    const from = Date.now()
    onPcm(Buffer.alloc(4800))
    await new Promise<void>((r) => { const t = setTimeout(r, lineMs); signal.addEventListener("abort", () => { clearTimeout(t); r() }) })
    spoken.push({ who, text, from, to: Date.now() })
  }
}

function threeWay(o: { heard: string[]; answers: Record<string, string[]>; over?: Partial<ClaudeVoiceDeps> }) {
  const orb = new FakeOrb()
  const spoken: Spoken[] = []
  const asked: Array<{ agent: string; message: string }> = []
  const cancelled: string[] = []
  const logs: string[] = []
  const heard = [...o.heard]
  const s = new ClaudeVoiceSession(orb, {
    agent: "pm-agent", name: "Hakim", mentions: [],
    transcribe: async () => heard.shift() ?? "",
    ask: async (agent, message, on) => {
      asked.push({ agent, message })
      const text = o.answers[agent]?.shift() ?? "Okay."
      on.onText(text)
      return text
    },
    cancel: (a) => cancelled.push(a),
    speak: voice("pm-agent", spoken),
    usage: usage(),
    log: (l) => logs.push(l),
    random: () => 0,
    endpointer: { endMs: 800 }, // the 900 ms of quiet in talk() ends a turn (#3312 made 2 s the default)
    ...o.over,
  })
  const nadia: VoiceGuest = { id: "marketing-agent", name: "Nadia", mentions: [], speak: voice("marketing-agent", spoken) }
  return { s, orb, spoken, asked, cancelled, logs, nadia }
}

const overlaps = (sp: Spoken[]) => sp.some((a, i) => sp.some((b, j) => i < j && a.who !== b.who && a.from < b.to && b.from < a.to))

describe("namedIn: who the words are for", () => {
  const people = [{ id: "pm-agent", name: "Hakim" }, { id: "marketing-agent", name: "Nadia" }]
  it("named first, named last, misheard first, or nobody", () => {
    expect(namedIn("Nadia, who should hear first?", people)?.id).toBe("marketing-agent")
    expect(namedIn("What do you think, Nadia?", people)?.id).toBe("marketing-agent")
    expect(namedIn("Radia, can you hear me?", people)?.id).toBe("marketing-agent")
    expect(namedIn("Back to you, Hakim.", people)?.id).toBe("pm-agent")
    expect(namedIn("I told Nadia about it yesterday and she agreed", people)).toBeNull()
  })

  it("a later sentence names them: the first one for the owner's words, the last one for a hand-over (solo run 12-05)", () => {
    expect(namedIn("Stop. Nadia, one word, yes or no. Are you ready?", people)?.id).toBe("marketing-agent")
    const answer = "Mirage launch: the landing page. Nadia, which sentence should sit under the hero?"
    expect(namedIn(answer, people, true)?.id).toBe("marketing-agent")
    expect(namedIn("Mirage launch, first channel: Nadia, which platform first, LinkedIn or X?", people, true)?.id).toBe("marketing-agent")
    expect(namedIn("You asked Hakim to pick a topic. Hakim, the line I'd use is this one.", people, true)?.id).toBe("pm-agent")
  })
})

describe("TalkRoom: each agent hears what it missed", () => {
  it("the others' lines and the owner's words to others, once", () => {
    const r = new TalkRoom()
    r.add(OWNER, "Hakim, what is the plan?", "pm-agent")
    r.add("pm-agent", "Mirage first.")
    r.add("pm-agent", "Nadia, your view?")
    expect(r.catchUp("pm-agent")).toEqual([])
    const nadia = r.catchUp("marketing-agent")
    expect(nadia.map((l) => l.who)).toEqual([OWNER, "pm-agent"])
    expect(nadia[1].text).toBe("Mirage first. Nadia, your view?")
    expect(r.catchUp("marketing-agent")).toEqual([])
    expect(roomNote(nadia, (a) => (a === "pm-agent" ? "Hakim" : a))).toBe('[Said in this talk since your last turn: The owner: "Hakim, what is the plan?" Hakim: "Mirage first. Nadia, your view?"]')
  })

  it("the owner's words are never cut nor pushed out of the note; the others' lines are (#3311)", () => {
    const r = new TalkRoom()
    const long = `Hakim, ${"the offer page needs the price and the preview first, ".repeat(12)}then the box.`
    r.add(OWNER, long, "pm-agent")
    for (let i = 0; i < 20; i++) {
      r.add("pm-agent", `Line ${i}.`)
      r.add("ops-agent", `Note ${i}.`)
    }
    const lines = r.catchUp("marketing-agent")
    expect(lines[0]).toMatchObject({ who: OWNER, text: long })
    expect(lines).toHaveLength(12)
    expect(lines.at(-1)!.text).toBe("Note 19.")
    expect(roomNote(lines, (a) => a)).toContain(`The owner: "${long}"`)
  })
})

describe("a guest in the Claude voice talk (#3075)", () => {
  it("a guest removed in the middle of a line: the line ends (#3913)", async () => {
    const lines: any[] = []
    const { s, orb, nadia } = threeWay({
      heard: ["Nadia, can you hear me?"],
      answers: { "marketing-agent": ["Yes, I hear you."] },
      over: { onLine: (l) => lines.push(l) },
    })
    nadia.speak = async (_t, sig, onPcm) => { onPcm(Buffer.alloc(4800)); await new Promise<void>((r) => sig.addEventListener("abort", () => r())) }
    await s.start()
    s.addGuest(nadia)
    talk(orb)
    await until(() => lines.some((l) => l.state === "start"))
    expect(s.removeGuest("marketing-agent")).toBe(true)
    await until(() => lines.some((l) => l.state === "end"))
    expect(lines.map((l) => l.state)).toEqual(["start", "end"])
    expect(lines[1]).toMatchObject({ line: 1, ms: 100 })
    s.stop("close_requested")
  })

  it("words that name the guest go to the guest's agent and are said in its own voice; the rest go to the host", async () => {
    const { s, orb, spoken, asked, nadia } = threeWay({
      heard: ["Nadia, can you hear me?", "And the release?"],
      answers: { "marketing-agent": ["Yes, I hear you."], "pm-agent": ["It is out today."] },
    })
    await s.start()
    expect(s.addGuest(nadia)).toBe(true)
    talk(orb)
    await until(() => spoken.length === 1)
    talk(orb)
    await until(() => spoken.length === 2)
    expect(asked.map((a) => a.agent)).toEqual(["marketing-agent", "pm-agent"])
    expect(spoken.map((x) => `${x.who}: ${x.text}`)).toEqual(["marketing-agent: Yes, I hear you.", "pm-agent: It is out today."])
    // The orb is told who says a guest's line.
    expect(orb.events.filter((e) => e.type === "said")).toEqual([
      { type: "said", text: "Yes, I hear you.", agent: "marketing-agent", name: "Nadia" },
      { type: "said", text: "It is out today." },
    ])
  })

  it("a talk with a guest is saved with every member and who said each line (#2979)", async () => {
    const d = mkdtempSync(join(tmpdir(), "cvgt-")); dirs.push(d)
    const records = new TalkRecordStore(d)
    const { s, orb, spoken, nadia } = threeWay({
      heard: ["Nadia, can you hear me?", "And the release?"],
      answers: { "marketing-agent": ["Yes, I hear you."], "pm-agent": ["It is out today."] },
      over: { records },
    })
    await s.start()
    s.addGuest(nadia)
    talk(orb)
    await until(() => spoken.length === 1)
    talk(orb)
    await until(() => spoken.length === 2)
    s.stop("close_requested")
    const r = records.get(s.id)!
    expect(r.members).toEqual([{ id: "pm-agent", name: "Hakim" }, { id: "marketing-agent", name: "Nadia" }])
    expect(r.lines.map((l) => `${l.speaker}/${l.name}: ${l.text}`)).toEqual([
      "owner/You: Nadia, can you hear me?",
      "marketing-agent/Nadia: Yes, I hear you.",
      "owner/You: And the release?",
      "pm-agent/Hakim: It is out today.",
    ])
  })

  it("the guest hears the owner (AC6): what the owner said to the host, and the host's answer, come with its turn", async () => {
    const { s, orb, spoken, asked, nadia } = threeWay({
      heard: ["Hakim, what should we launch first?", "What do you think, Nadia?"],
      answers: { "pm-agent": ["Mirage, this week."], "marketing-agent": ["Mirage, for software teams."] },
    })
    await s.start()
    s.addGuest(nadia)
    talk(orb)
    await until(() => spoken.length === 1)
    talk(orb)
    await until(() => spoken.length === 2)
    const toNadia = asked.find((a) => a.agent === "marketing-agent")!.message
    expect(toNadia).toContain('The owner: "Hakim, what should we launch first?"')
    expect(toNadia).toContain('Hakim: "Mirage, this week."')
    expect(toNadia).toContain("You are Nadia.")
    expect(toNadia.endsWith("What do you think, Nadia?")).toBe(true)
    // The host is not told its own words again.
    const toHakim = asked.find((a) => a.agent === "pm-agent")!.message
    expect(toHakim).not.toContain("Said in this talk")
  })

  it("an agent that names the other hands it the word: it speaks after, never over (AC1, AC2)", async () => {
    const { s, orb, spoken, asked, nadia, logs } = threeWay({
      heard: ["Hakim, pick a topic with Nadia."],
      answers: { "pm-agent": ["Mirage launch. Who should hear first, Nadia?"], "marketing-agent": ["Software teams first. Do you agree, Hakim?"] },
    })
    await s.start()
    s.addGuest(nadia)
    talk(orb)
    await until(() => spoken.length >= 4)
    expect(spoken.slice(0, 4).map((x) => x.who)).toEqual(["pm-agent", "pm-agent", "marketing-agent", "marketing-agent"])
    expect(overlaps(spoken)).toBe(false)
    expect(asked[1]).toMatchObject({ agent: "marketing-agent" })
    expect(asked[1].message).toContain("[Hakim handed you the word. Answer in the talk; the owner's own words come first.]")
    expect(asked[1].message).toContain("Who should hear first, Nadia?")
    expect(logs.some((l) => l.includes("pm-agent handed the word to marketing-agent"))).toBe(true)
    s.stop("close_requested")
  })

  it("on a pass turn the guest gets the owner's exact words before the host's answer, and the log counts them (#3311 AC1, AC3)", async () => {
    const owner = `Hakim, ${"we sell the full video for forty-nine dollars after a free preview, ".repeat(8)}and Nadia leads it.`
    const { s, orb, spoken, asked, nadia, logs } = threeWay({
      heard: [owner],
      answers: { "pm-agent": ["Agreed. Nadia, what goes in the first email?"], "marketing-agent": ["The preview link and the price."] },
    })
    await s.start()
    s.addGuest(nadia)
    talk(orb)
    await until(() => spoken.some((x) => x.who === "marketing-agent"))
    const toNadia = asked.find((a) => a.agent === "marketing-agent")!.message
    const ownerAt = toNadia.indexOf(`The owner: "${owner}"`)
    expect(ownerAt).toBeGreaterThan(-1)
    expect(toNadia.indexOf('Hakim: "Agreed. Nadia, what goes in the first email?"')).toBeGreaterThan(ownerAt)
    expect(logs).toContainEqual(expect.stringMatching(/turn \d+ marketing-agent room note: owner 1, others 1$/))
    // The log line counts, it never holds the words.
    expect(logs.some((l) => l.includes("room note") && l.includes("forty-nine"))).toBe(false)
    s.stop("close_requested")
  })

  it("work a guest's pass turn hands over carries the owner's words, not only the talk model's brief (#3311 AC2)", async () => {
    const briefs: Array<{ agent: string; brief: string }> = []
    const { s, orb, nadia } = threeWay({
      heard: ["Hakim, draft the first email at forty-nine dollars."],
      answers: {
        "pm-agent": ["On it. Nadia, can you write it?"],
        "marketing-agent": ["I will draft it now.\nHANDOFF: Draft the first outreach email."],
      },
      over: { talkModel: "claude-haiku-5-5", work: async (agent, brief) => { briefs.push({ agent, brief }); return "" } },
    })
    await s.start()
    s.addGuest(nadia)
    talk(orb)
    await until(() => briefs.length === 1)
    expect(briefs[0].agent).toBe("marketing-agent")
    expect(briefs[0].brief).toContain("Draft the first outreach email.")
    expect(briefs[0].brief).toContain('"Hakim, draft the first email at forty-nine dollars."')
    s.stop("close_requested")
  })

  it("a guest's late result after the guest left is not said: it goes to the chat and the log (#3346 PR 2)", async () => {
    let finish!: (a: string) => void
    const delivered: string[] = []
    const { s, orb, nadia, spoken, logs } = threeWay({
      heard: ["Hakim, draft the first email."],
      answers: {
        "pm-agent": ["On it. Nadia, can you write it?"],
        "marketing-agent": ["I will draft it now.\nHANDOFF: About the email | Draft the first outreach email."],
      },
      over: {
        talkModel: "claude-haiku-5-5",
        work: (agent) => new Promise<string>((r) => { if (agent === "marketing-agent") finish = r; else r("") }),
        deliver: async (agent, text) => { delivered.push(`${agent}: ${text}`) },
        latePauseMs: 50,
      },
    })
    await s.start()
    s.addGuest(nadia)
    talk(orb)
    await until(() => !!finish)
    await until(() => spoken.some((l) => l.text.startsWith("I will draft it now")))
    expect(s.removeGuest("marketing-agent")).toBe(true)
    const before = spoken.length
    finish("Here is the draft.")
    await until(() => logs.some((l) => l.includes("late result of marketing-agent not said: the guest left (it is in the chat)")))
    await sleep(200)
    expect(spoken.length).toBe(before)
    expect(delivered).toEqual(["marketing-agent: Here is the draft."])
    s.stop("close_requested")
  })

  it("words carried into the next turn go in the room once (#3311)", async () => {
    let release!: () => void
    const asked: Array<{ agent: string; message: string }> = []
    const { s, orb, nadia, spoken } = threeWay({
      heard: ["Hakim, the price is", "forty-nine dollars."],
      answers: {},
      over: {
        ask: async (agent, message, on, signal) => {
          asked.push({ agent, message })
          // Hakim's first run waits: the owner goes on before a word of it.
          if (asked.length === 1) {
            await new Promise<void>((r) => { release = r; signal.addEventListener("abort", () => r()) })
            return ""
          }
          const text = agent === "pm-agent" ? "Agreed. Nadia, does it work?" : "It works."
          on.onText(text)
          return text
        },
      },
    })
    await s.start()
    s.addGuest(nadia)
    talk(orb)
    await until(() => !!release)
    talk(orb) // more words before Hakim said anything: answered together
    await until(() => spoken.some((x) => x.who === "marketing-agent"))
    release()
    const toNadia = asked.find((a) => a.agent === "marketing-agent")!.message
    expect(toNadia.split("the price is").length - 1).toBe(1)
    expect(toNadia).toContain('The owner: "Hakim, the price is"')
    expect(toNadia).toContain('The owner: "forty-nine dollars."')
    s.stop("close_requested")
  })

  it("a handed word drops when the owner speaks before it is said (AC2)", async () => {
    let release!: () => void
    const spoken: Spoken[] = []
    const { s, orb, asked, nadia, logs } = threeWay({
      heard: ["Hakim, start.", "Wait, stop both of you."],
      answers: { "pm-agent": ["Your turn, Nadia?", "Stopped."] },
      over: {
        // Hakim's line plays long enough for the owner to speak after it.
        speak: async (text, signal, onPcm) => {
          const from = Date.now()
          onPcm(Buffer.alloc(4800))
          if (text === "Your turn, Nadia?") await new Promise<void>((r) => { release = r; signal.addEventListener("abort", () => r()) })
          spoken.push({ who: "pm-agent", text, from, to: Date.now() })
        },
      },
    })
    await s.start()
    s.addGuest(nadia)
    talk(orb)
    await until(() => !!release)
    release()
    await until(() => spoken.length === 1)
    // The owner speaks before the voice has finished playing: the word Hakim handed drops.
    talk(orb)
    await until(() => logs.some((l) => l.includes("dropped, the owner spoke")))
    await until(() => spoken.length === 2)
    expect(asked.map((a) => a.agent)).toEqual(["pm-agent", "pm-agent"])
  })

  it("the owner cuts in on the guest: the orb flushes and the guest's run is cancelled (AC3)", async () => {
    let release!: () => void
    const orb = new FakeOrb()
    const cancelled: string[] = []
    const guestSpoke: string[] = []
    const slowNadia: VoiceGuest = {
      id: "marketing-agent", name: "Nadia",
      speak: async (text, _sig, onPcm) => { guestSpoke.push(text); onPcm(Buffer.alloc(48_000 * 2)) }, // 2 s of voice
    }
    const s2 = new ClaudeVoiceSession(orb, {
      agent: "pm-agent", name: "Hakim",
      transcribe: async () => "Nadia, tell me the plan.",
      ask: async (_a, _m, on, signal) => {
        on.onText("First part. ")
        await new Promise<void>((r) => { release = r; signal.addEventListener("abort", () => r()) })
        return ""
      },
      cancel: (a) => cancelled.push(a),
      speak: async () => {},
      usage: usage(), log: () => {}, endpointer: { endMs: 800 },
    })
    await s2.start()
    s2.addGuest(slowNadia)
    talk(orb)
    await until(() => guestSpoke.length === 1)
    orb.mic(ms(400, SPEECH)) // the owner speaks over Nadia
    expect(orb.events.some((e) => e.type === "flush")).toBe(true)
    expect(cancelled).toEqual(["marketing-agent"])
    release()
  })

  it(`agents hand the word on at most ${MAX_PASSES} times in a row, then wait for the owner`, async () => {
    const ping = Array.from({ length: 10 }, () => "Over to you, Nadia?")
    const pong = Array.from({ length: 10 }, () => "Back to you, Hakim.")
    const { s, orb, asked, nadia, logs } = threeWay({ heard: ["Hakim, talk with Nadia."], answers: { "pm-agent": ping, "marketing-agent": pong } })
    await s.start()
    s.addGuest(nadia)
    talk(orb)
    await until(() => logs.some((l) => l.includes("not handed on")))
    expect(asked).toHaveLength(1 + MAX_PASSES)
    s.stop("close_requested")
  })

  it("without guests nothing changes: no talk notes, every turn to the host", async () => {
    const { s, orb, asked, spoken } = threeWay({ heard: ["Nadia, are you there?"], answers: { "pm-agent": ["Only me here."] } })
    await s.start()
    talk(orb)
    await until(() => spoken.length === 1)
    expect(asked).toEqual([{ agent: "pm-agent", message: "Nadia, are you there?" }])
  })

  it("a guest that leaves stops answering; the host takes its name's words", async () => {
    const { s, orb, asked, spoken, nadia } = threeWay({ heard: ["Nadia, still there?"], answers: {} })
    await s.start()
    s.addGuest(nadia)
    expect(s.guestIds).toEqual(["marketing-agent"])
    expect(s.removeGuest("marketing-agent")).toBe(true)
    expect(s.addGuest({ ...nadia, id: "pm-agent" })).toBe(false) // the host is no guest
    talk(orb)
    await until(() => spoken.length === 1)
    expect(asked[0].agent).toBe("pm-agent")
  })
})

describe("/voice/live/guests", () => {
  const talkOf = (agentId: string): GuestTalk & { list: string[] } => {
    const list: string[] = []
    return {
      agentId, list, get guests() { return [...list] },
      add: (g) => { list.push(g.id); return true },
      remove: (a) => { const i = list.indexOf(a); if (i < 0) return false; list.splice(i, 1); return true },
    }
  }
  const guestOf = (a: string): VoiceGuest | { refuse: string } => (a === "ghost" ? { refuse: "No agent ghost on this computer." } : { id: a, speak: async () => {} })

  it("joins the open talk, lists it, and leaves", () => {
    const t = talkOf("pm-agent")
    expect(handleGuests("POST", "marketing-agent", [t], guestOf, () => {})).toEqual({ status: 200, body: { joined: ["pm-agent"] } })
    expect(handleGuests("GET", "", [t], guestOf, () => {}).body).toEqual({ talks: [{ agent: "pm-agent", guests: ["marketing-agent"] }] })
    expect(handleGuests("DELETE", "marketing-agent", [t], guestOf, () => {})).toEqual({ status: 200, body: { left: 1 } })
    expect(handleGuests("DELETE", "marketing-agent", [t], guestOf, () => {}).status).toBe(404)
  })

  it("refuses with a reason: no talk open, unknown agent, the host itself, no agent", () => {
    expect(handleGuests("POST", "marketing-agent", [], guestOf, () => {}).status).toBe(409)
    expect(handleGuests("POST", "ghost", [talkOf("pm-agent")], guestOf, () => {})).toEqual({ status: 422, body: { error: "No agent ghost on this computer." } })
    expect(handleGuests("POST", "pm-agent", [talkOf("pm-agent")], guestOf, () => {}).status).toBe(409)
    expect(handleGuests("POST", "", [talkOf("pm-agent")], guestOf, () => {}).status).toBe(400)
  })

  it("is mesh-gated for every method: another host needs a token (401), a page on another site is refused (403)", () => {
    expect(isMeshGatedPath("/voice/live/guests")).toBe(true)
    const tokens = new Set(["t0k"])
    // Another host on the LAN or mesh with no token: checkMeshAuth answers 401.
    expect(decideMeshAuth({ remoteAddress: "192.168.1.20", authorizationHeader: "", acceptedTokens: tokens }))
      .toEqual({ allowed: false, reason: "missing-or-invalid-token" })
    // A page on another site in the owner's browser, even over loopback: 403.
    const foreign = classifyBrowserRequest({ origin: "https://evil.example", host: "127.0.0.1:18800" }, new Set()) === "foreign"
    expect(decideMeshAuth({ remoteAddress: "127.0.0.1", authorizationHeader: "", acceptedTokens: tokens, foreignBrowser: foreign }))
      .toEqual({ allowed: false, reason: "foreign-browser-origin" })
    // The same-host Hub and the nadia-talk skill still pass over loopback; a peer with its token passes.
    expect(decideMeshAuth({ remoteAddress: "127.0.0.1", authorizationHeader: "", acceptedTokens: tokens }).allowed).toBe(true)
    expect(decideMeshAuth({ remoteAddress: "192.168.1.20", authorizationHeader: "Bearer t0k", acceptedTokens: tokens }).allowed).toBe(true)
  })
})

// #2979 PR 1: the owner brings an agent in, or lets it go, by voice.
describe("guestCommand: invite or remove by voice (#2979)", () => {
  const AGENTS = [
    { id: "pm-agent", name: "Hakim", mentions: ["pm"] },
    { id: "nadia", name: "Nadia" },
    { id: "devops-agent", name: "Yasmin", mentions: ["devops"] },
  ]
  it.each([
    ["invite Nadia", "invite", "nadia"],
    ["Invite Nadia.", "invite", "nadia"],
    ["Okay, bring Nadia in", "invite", "nadia"],
    ["can you add Yasmin to the call", "invite", "devops-agent"],
    ["get Nadia on the meet", "invite", "nadia"],
    ["Nadia, join us", "invite", "nadia"],
    ["remove Nadia", "remove", "nadia"],
    ["Nadia, you can go.", "remove", "nadia"],
    ["let Yasmin go", "remove", "devops-agent"],
    ["drop Nadia from the call", "remove", "nadia"],
    ["invite Radia", "invite", "nadia"], // misheard by one letter (#509)
  ])("%s → %s %s", (text, kind, id) => {
    const c = guestCommand(text, AGENTS)
    expect(c?.kind).toBe(kind)
    expect(c?.agent.id).toBe(id)
  })

  it.each([
    "invite the whole team to the release party",
    "what did Nadia say yesterday",
    "add a line about Nadia to the notes",
    "invite Bob",
    "Nadia, what is on my list",
    "get Nadia here please",
    "add Nadia's notes to the doc",
  ])("%s is no command", (text) => {
    expect(guestCommand(text, AGENTS)).toBeNull()
  })
})

describe("inviting a guest by voice in the Claude voice talk (#2979)", () => {
  const roster = [{ id: "pm-agent", name: "Hakim" }, { id: "marketing-agent", name: "Nadia" }, { id: "ghost", name: "Ghost" }]

  it("\"invite Nadia\" brings her in: she greets in her own voice, the orb gets the members, and no agent run is asked", async () => {
    const spokenRef: { nadia?: VoiceGuest } = {}
    const { s, orb, spoken, asked } = threeWay({
      heard: ["Invite Nadia.", "Nadia, are you there?"],
      answers: { "marketing-agent": ["Yes, here."] },
      over: { invitable: () => roster, guestOf: (a) => (a === "marketing-agent" ? spokenRef.nadia! : { refuse: "no" }) },
    })
    spokenRef.nadia = { id: "marketing-agent", name: "Nadia", mentions: [], speak: voice("marketing-agent", spoken) }
    await s.start()
    talk(orb)
    await until(() => spoken.length === 1)
    expect(spoken[0]).toMatchObject({ who: "marketing-agent", text: "Hi, Nadia here. I'm listening." })
    expect(asked).toEqual([])
    expect(s.guestIds).toEqual(["marketing-agent"])
    expect(orb.events.find((e) => e.type === "members")).toEqual({ type: "members", agents: ["pm-agent", "marketing-agent"], names: ["Hakim", "Nadia"] })
    // The invite phrase is not carried into the next turn's words.
    talk(orb)
    await until(() => spoken.length === 2)
    expect(asked).toHaveLength(1)
    expect(asked[0].agent).toBe("marketing-agent")
    expect(asked[0].message).not.toContain("Invite Nadia")
  })

  it("\"remove Nadia\" says bye in her voice, then she is out and the orb is told", async () => {
    const { s, orb, spoken, nadia } = threeWay({ heard: ["Nadia, you can go."], answers: {}, over: { invitable: () => roster } })
    await s.start()
    s.addGuest(nadia)
    talk(orb)
    await until(() => s.guestIds.length === 0)
    expect(spoken.map((x) => `${x.who}: ${x.text}`)).toEqual(["marketing-agent: Okay, I'm leaving the talk. Bye."])
    expect(orb.events.filter((e) => e.type === "members").at(-1)).toEqual({ type: "members", agents: ["pm-agent"], names: ["Hakim"] })
  })

  it("an agent that cannot join, or is not in the talk, gets one line from the host", async () => {
    const { s, orb, spoken, asked } = threeWay({
      heard: ["invite Ghost", "remove Nadia", "invite Hakim"],
      answers: {},
      over: { invitable: () => roster, guestOf: () => ({ refuse: "No agent ghost on this computer." }) },
    })
    await s.start()
    for (let i = 1; i <= 3; i++) { talk(orb); await until(() => spoken.length === i) }
    expect(spoken.map((x) => `${x.who}: ${x.text}`)).toEqual([
      "pm-agent: Ghost can't join this talk.",
      "pm-agent: Nadia is not in the talk.",
      "pm-agent: I'm already in this talk.",
    ])
    expect(asked).toEqual([])
    expect(s.guestIds).toEqual([])
  })

  it("without a roster the phrase is words for the host", async () => {
    const { s, orb, spoken, asked } = threeWay({ heard: ["invite Nadia"], answers: { "pm-agent": ["Who is Nadia?"] } })
    await s.start()
    talk(orb)
    await until(() => spoken.length === 1)
    expect(asked[0].agent).toBe("pm-agent")
  })
})
