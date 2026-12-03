import { afterEach, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { ClaudeVoiceSession, type ClaudeVoiceDeps } from "../src/voice/live/claude-voice"
import { guestBrief, guestCommand, hostNote, TalkTranscript } from "../src/voice/live/guests"
import type { OrbSocket } from "../src/voice/live/session"
import { LiveUsageStore } from "../src/voice/live/usage-store"
import { isControlPost } from "../src/daemon/mesh-auth"

// #2979 PR 1: guests in a live talk. "Invite Nadia" brings her in, a turn
// that starts with her name is hers, she speaks in her own voice, and
// everyone hears the talk as one transcript.

const AGENTS = [
  { id: "pm-agent", name: "Hakim", mentions: ["pm"] },
  { id: "nadia", name: "Nadia" },
  { id: "devops-agent", name: "Yasmin", mentions: ["devops"] },
]

describe("guestCommand", () => {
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

describe("TalkTranscript", () => {
  it("joins a line said sentence by sentence and keeps positions past the cap", () => {
    const t = new TalkTranscript()
    t.add("owner", "hello")
    t.add("nadia", "Hi.")
    t.add("nadia", "I'm here.")
    expect(t.last(10)).toEqual([{ who: "owner", text: "hello" }, { who: "nadia", text: "Hi. I'm here." }])
    const at = t.end
    for (let i = 0; i < 250; i++) t.add(i % 2 ? "owner" : "pm-agent", `line ${i}`)
    expect(t.since(at, "pm-agent").length).toBe(100) // 200 kept, half by the host
    expect(t.since(t.end, "x")).toEqual([])
  })

  it("the host is told only when someone else spoke", () => {
    const names = (id: string) => AGENTS.find((a) => a.id === id)?.name ?? id
    expect(hostNote([{ who: "owner", text: "hi" }], names)).toBe("")
    expect(hostNote([{ who: "owner", text: "Nadia, the copy?" }, { who: "nadia", text: "Ready tonight." }], names))
      .toBe("[In this talk, since your last answer:\nOwner: Nadia, the copy?\nNadia: Ready tonight.]")
  })

  it("a guest's brief names the others and carries the talk", () => {
    const b = guestBrief({ guest: "nadia", host: "pm-agent", members: ["pm-agent", "nadia"], words: "Nadia, the copy?",
      lines: [{ who: "owner", text: "We ship Friday." }], names: (id) => AGENTS.find((a) => a.id === id)?.name ?? id })
    expect(b).toContain("talk with Hakim")
    expect(b).toContain("Owner: We ship Friday.")
    expect(b.endsWith("Nadia, the copy?")).toBe(true)
  })
})

/** 20 ms of 16 kHz PCM16 at `amp`, a square wave. */
const frame = (amp: number): Buffer => {
  const b = Buffer.alloc(640)
  for (let i = 0; i < 320; i++) b.writeInt16LE(Math.round((i % 2 ? 1 : -1) * amp * 32767), i * 2)
  return b
}
const ms = (n: number, amp: number): Buffer => Buffer.concat(Array.from({ length: n / 20 }, () => frame(amp)))

class FakeOrb implements OrbSocket {
  out: Array<string | Buffer> = []
  private handlers: Record<string, Function[]> = {}
  send(d: string | Buffer) { this.out.push(d) }
  close() {}
  on(event: string, fn: Function) { (this.handlers[event] ??= []).push(fn) }
  mic(data: Buffer) { for (const f of this.handlers.message ?? []) f(data, true) }
  get events(): any[] { return this.out.filter((x) => typeof x === "string").map((x) => JSON.parse(x as string)) }
}

const tick = () => new Promise((r) => setTimeout(r, 0))
async function until(cond: () => boolean, limit = 400): Promise<void> {
  for (let i = 0; i < limit && !cond(); i++) await tick()
  if (!cond()) throw new Error("condition not met")
}
let dirs: string[] = []
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = [] })

function talkWithGuests(answers: Record<string, string>, over: Partial<ClaudeVoiceDeps> = {}) {
  const orb = new FakeOrb()
  const heard: string[] = []
  const asked: Array<{ agent: string; message: string }> = []
  const said: Array<{ voice: string; text: string }> = []
  const cancelled: string[] = []
  const d = mkdtempSync(join(tmpdir(), "guests-")); dirs.push(d)
  const voice = (name: string): ClaudeVoiceDeps["speak"] => async (text, _s, onPcm) => { said.push({ voice: name, text }); onPcm(Buffer.alloc(480)) }
  const s = new ClaudeVoiceSession(orb, {
    agent: "pm-agent",
    transcribe: async () => heard.shift() ?? "",
    ask: async (agent, message, on) => { asked.push({ agent, message }); const a = answers[agent] ?? "Okay."; on.onText(a); return a },
    cancel: (a) => cancelled.push(a),
    speak: voice("host"),
    speakAs: (a) => voice(a),
    agents: () => AGENTS,
    usage: new LiveUsageStore(join(d, "usage.jsonl")),
    log: () => {},
    ...over,
  })
  /** One spoken turn with these words, then waits for it to be answered. */
  const say = async (words: string, n: number) => {
    heard.push(words)
    orb.mic(Buffer.concat([ms(200, 0.001), ms(400, 0.2), ms(900, 0.001)]))
    await until(() => said.length >= n)
    await until(() => !(s as any).turn)
  }
  return { s, orb, asked, said, cancelled, say }
}

describe("ClaudeVoiceSession with guests (#2979)", () => {
  it("invite by voice: the guest joins, greets in its own voice, and the orb is told the members", async () => {
    const { s, orb, said, asked, say } = talkWithGuests({})
    await s.start()
    await say("Invite Nadia.", 1)
    expect(said).toEqual([{ voice: "nadia", text: "Hi, Nadia here. I'm listening." }])
    expect(asked).toEqual([]) // a command runs no agent
    expect(orb.events.find((e) => e.type === "members")).toEqual({ type: "members", agents: ["pm-agent", "nadia"], names: ["Hakim", "Nadia"] })
    expect(orb.events.find((e) => e.type === "said")).toEqual({ type: "said", text: "Hi, Nadia here. I'm listening.", agent: "nadia", name: "Nadia" })
    expect(s.members).toEqual(["pm-agent", "nadia"])
  })

  it("a turn starting with the guest's name is the guest's, with the talk so far; other turns stay with the host and hear it", async () => {
    const { s, asked, said, say } = talkWithGuests({ nadia: "The copy is ready tonight.", "pm-agent": "Good, I'll plan the post." })
    await s.start()
    await say("We ship on Friday.", 1)
    await say("invite Nadia", 2)
    await say("Nadia, is the launch copy ready?", 3)
    expect(asked[1].agent).toBe("nadia")
    expect(asked[1].message).toContain("Owner: We ship on Friday.")
    expect(asked[1].message).toContain("Hakim: Good, I'll plan the post.")
    expect(asked[1].message.endsWith("Nadia, is the launch copy ready?")).toBe(true)
    expect(said[2]).toEqual({ voice: "nadia", text: "The copy is ready tonight." })

    await say("Then let's post it Saturday.", 4)
    expect(asked[2].agent).toBe("pm-agent")
    expect(asked[2].message).toContain("Nadia: The copy is ready tonight.")
    expect(asked[2].message).toContain("Owner: Nadia, is the launch copy ready?")
    expect(asked[2].message.endsWith("Then let's post it Saturday.")).toBe(true)
    expect(said[3].voice).toBe("host")
    // Told once: the next host turn carries no old lines.
    await say("Thanks.", 5)
    expect(asked[3].message).toBe("Thanks.")
  })

  it("remove by voice: the guest says bye and its name no longer takes the turn", async () => {
    const { s, orb, asked, said, say } = talkWithGuests({})
    await s.start()
    await say("invite Nadia", 1)
    await say("Nadia, you can go.", 2)
    expect(said[1]).toEqual({ voice: "nadia", text: "Okay, I'm leaving the talk. Bye." })
    expect(orb.events.filter((e) => e.type === "members").at(-1)).toEqual({ type: "members", agents: ["pm-agent"], names: ["Hakim"] })
    await say("Nadia, the copy?", 3)
    expect(asked.at(-1)?.agent).toBe("pm-agent")
  })

  it("inviting twice, or the host, changes nothing and says so in the host's voice", async () => {
    const { s, orb, said, say } = talkWithGuests({})
    await s.start()
    await say("invite Nadia", 1)
    await say("invite Nadia", 2)
    await say("invite Hakim", 3)
    expect(said.slice(1)).toEqual([{ voice: "host", text: "Nadia is already in the talk." }, { voice: "host", text: "I'm already in this talk." }])
    expect(orb.events.filter((e) => e.type === "members").length).toBe(1)
  })

  it("a cut-in on a guest's answer cancels the guest's run, not the host's", async () => {
    let release = () => {}
    const { s, orb, cancelled, asked } = talkWithGuests({}, {
      ask: async (agent, message, _on, signal) => {
        asked.push({ agent, message })
        await new Promise<void>((r) => { release = r; signal.addEventListener("abort", () => r()) })
        return ""
      },
    })
    await s.start()
    await s.guest("invite", "nadia")
    ;(s as any).last = null
    const heard: string[] = ["Nadia, the copy?", "never mind"]
    ;(s as any).d.transcribe = async () => heard.shift() ?? ""
    orb.mic(Buffer.concat([ms(200, 0.001), ms(400, 0.2), ms(900, 0.001)]))
    await until(() => asked.length === 1)
    orb.mic(Buffer.concat([ms(400, 0.2), ms(900, 0.001)]))
    await until(() => cancelled.length === 1)
    expect(cancelled).toEqual(["nadia"])
    release()
  })

  it("the HTTP route's guest(): unknown agents are refused, a known one joins", async () => {
    const { s } = talkWithGuests({})
    await s.start()
    expect(await s.guest("invite", "bob")).toBe(false)
    expect(await s.guest("invite", "pm-agent")).toBe(false)
    expect(await s.guest("invite", "devops-agent")).toBe(true)
    expect(s.members).toEqual(["pm-agent", "devops-agent"])
  })

  it("the route's invite from inside the host's own turn does not wait for that turn (no deadlock)", async () => {
    let invited: boolean | undefined
    let session: ClaudeVoiceSession
    const { s, said, say } = talkWithGuests({}, {
      // The host calls the route mid-turn, as the skill's curl does.
      ask: async (agent, _m, on) => {
        if (agent === "pm-agent" && invited === undefined) invited = await session.guest("invite", "nadia")
        on.onText("Bringing her in.")
        return "Bringing her in."
      },
    })
    session = s
    await s.start()
    await say("Hakim, can you get her on here", 1)
    await until(() => said.length >= 2, 2000).catch(() => { throw new Error(JSON.stringify(said)) })
    expect(invited).toBe(true)
    expect(said).toEqual([{ voice: "host", text: "Bringing her in." }, { voice: "nadia", text: "Hi, Nadia here. I'm listening." }])
  })

  it("the guests route needs loopback or a mesh token, like the other talk controls", () => {
    expect(isControlPost("/voice/live/current/guests")).toBe(true)
    expect(isControlPost("/voice/live/live-1234abcd/guests")).toBe(true)
    expect(isControlPost("/voice/live/a/b/guests")).toBe(false)
  })
})
