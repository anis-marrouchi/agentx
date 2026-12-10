import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { DEFAULT_TELL_SETTINGS, OwnerGate, ToldLedger, type TellSettings } from "../src/notify/told"
import { DEFAULT_REACH_SETTINGS, ReachMarks } from "../src/notify/reach"
import { MAIN_FRESH_MS, mainChannel, mainChannelLine, ownerAddress, ownerStops } from "../src/notify/main-channel"
import { attachReach } from "../src/notify/reach-attach"
import { localMediaPath } from "../src/channels/telegram"
import { announceInTalk, announcePrompt, type AnnounceTalk } from "../src/notify/talk-announce"
import { MessageRouter } from "../src/channels/router"
import { sendResultText } from "../src/daemon/send-answer"
import { LiveSession, type OrbSocket } from "../src/voice/live/session"
import type { WsLike } from "../src/voice/live/qwen-live"

// #3181 (Anis voice 12-09): the daemon names the owner's one main channel,
// and while he talks live, another agent's message to him is said in the
// talk at a pause instead of going to Telegram; unsaid at the talk's end,
// it goes where it was addressed.

const MIN = 60_000
const NOW = Date.UTC(2026, 11, 9, 15)

describe("main channel", () => {
  it("is Telegram when nothing else is live", () => {
    expect(mainChannel({ talks: [], presence: [], now: NOW })).toEqual({ channel: "telegram" })
    // Seen too long ago does not count.
    expect(mainChannel({ talks: [], presence: [{ surface: "phone", at: NOW - MAIN_FRESH_MS - 1 }], now: NOW })).toEqual({ channel: "telegram" })
  })

  it("is the voice talk while one is open, whatever else was seen", () => {
    const presence = [{ surface: "computer", at: NOW }, { surface: "phone", at: NOW }]
    expect(mainChannel({ talks: ["pm-agent"], presence, now: NOW })).toEqual({ channel: "voice", agentId: "pm-agent" })
  })

  it("is the desktop or the phone app, whichever was used last", () => {
    expect(mainChannel({ talks: [], presence: [{ surface: "computer", at: NOW - 2 * MIN }, { surface: "desk", at: NOW - MIN }], now: NOW }))
      .toEqual({ channel: "phone", seenAt: NOW - MIN })
    expect(mainChannel({ talks: [], presence: [{ surface: "computer", at: NOW - MIN }, { surface: "phone", at: NOW - 3 * MIN }], now: NOW }))
      .toEqual({ channel: "desktop", seenAt: NOW - MIN })
    // A chat he wrote from is not a main channel of its own.
    expect(mainChannel({ talks: [], presence: [{ surface: "telegram:42", at: NOW }], now: NOW })).toEqual({ channel: "telegram" })
  })

  it("is one line for the agent", () => {
    expect(mainChannelLine({ channel: "voice", agentId: "pm-agent" }, () => "Hakim")).toBe("Main channel: a live voice talk with Hakim.")
    expect(mainChannelLine({ channel: "telegram" })).toBe("Main channel: Telegram.")
  })
})

describe("a message said in the live talk", () => {
  function talk(take = true) {
    const relayed: Array<{ message: string; done: (said: boolean) => void }> = []
    const t: AnnounceTalk = { agentId: "pm-agent", relay: (message, done) => { if (take) relayed.push({ message, done }); return take } }
    return { t, relayed }
  }
  const deps = (talks: AnnounceTalk[], extra: { heard?: () => void; sendOn?: () => Promise<void> } = {}) => ({
    talks: () => talks, agentName: (id: string) => (id === "artist-agent" ? "Artist" : id),
    heard: extra.heard ?? (() => {}), sendOn: extra.sendOn ?? (async () => {}), log: () => {},
  })

  it("is taken by the open talk with who sent it and what it says", () => {
    const { t, relayed } = talk()
    expect(announceInTalk({ from: "artist-agent", title: "Courtyard picture", text: "It is ready." }, deps([t]))).toEqual({ agentId: "pm-agent", alsoSend: false })
    expect(relayed[0].message).toContain("[Message during this talk] Artist sent the owner a message")
    expect(relayed[0].message).toContain("Courtyard picture\nIt is ready.")
    expect(relayed[0].message).toContain("When there is room")
  })

  it("is not taken with no talk open, or by a closing talk", () => {
    expect(announceInTalk({ from: "a", title: "x", text: "" }, deps([]))).toBeNull()
    expect(announceInTalk({ from: "a", title: "x", text: "" }, deps([talk(false).t]))).toBeNull()
  })

  it("said: marked heard; the talk ended first: sent on once", async () => {
    const heard = vi.fn(), sendOn = vi.fn(async () => {})
    const a = talk(), b = talk()
    announceInTalk({ from: "a", title: "one", text: "" }, deps([a.t], { heard, sendOn }))
    a.relayed[0].done(true)
    a.relayed[0].done(true)
    expect(heard).toHaveBeenCalledTimes(1)
    expect(sendOn).not.toHaveBeenCalled()
    announceInTalk({ from: "a", title: "two", text: "" }, deps([b.t], { heard, sendOn }))
    b.relayed[0].done(false)
    b.relayed[0].done(false)
    expect(sendOn).toHaveBeenCalledTimes(1)
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it("is cut to a few sentences for the voice", () => {
    expect(announcePrompt({ from: "a", title: "t", text: "x".repeat(2000) }, "A").length).toBeLessThan(1100)
  })

  it("is not taken from the talking agent itself (Hakim's review on #3185)", () => {
    const { t, relayed } = talk()
    expect(announceInTalk({ from: "pm-agent", title: "The link", text: "as asked" }, deps([t]))).toBeNull()
    expect(relayed).toHaveLength(0)
  })

  it("clipped or with a link: said, and the full text is sent too; never sent on a second time", () => {
    const sendOn = vi.fn(async () => {})
    for (const text of ["x".repeat(2000), "Preview at https://example.test/p/1"]) {
      const { t, relayed } = talk()
      expect(announceInTalk({ from: "artist-agent", title: "t", text, where: "telegram" }, deps([t], { sendOn }))).toEqual({ agentId: "pm-agent", alsoSend: true })
      expect(relayed[0].message).toContain("The full text is on telegram")
      expect(relayed[0].message).toContain("Do not read links aloud")
      relayed[0].done(false)
    }
    expect(sendOn).not.toHaveBeenCalled()
  })
})

describe("the router during a live talk", () => {
  let tmp: string
  let db: Database.Database
  let told: TellSettings
  let ledger: ToldLedger
  let gate: OwnerGate
  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), "agentx-main-"))
    db = new Database(path.join(tmp, "db.sqlite"))
    told = { ...DEFAULT_TELL_SETTINGS, addresses: ["telegram:42"] }
    ledger = new ToldLedger(db)
    gate = new OwnerGate(ledger, () => told)
  })
  afterEach(() => {
    db.close()
    rmSync(tmp, { recursive: true, force: true })
  })

  function setup(open: boolean) {
    const send = vi.fn(async () => "tg-1")
    const r = new MessageRouter({ getAgent: () => undefined, refusalFor: () => null, getSessionStore: () => ({ addAgentMessage() {} }) } as any, { channels: { telegram: { accounts: [] } } } as any, undefined, () => {})
    r.addChannel({ name: "telegram", start: async () => {}, stop: async () => {}, onMessage: () => {}, send } as any)
    r.setOwnerGate(gate)
    const relayed: Array<{ message: string; done: (said: boolean) => void }> = []
    const talks: AnnounceTalk[] = open ? [{ agentId: "pm-agent", relay: (message, done) => { relayed.push({ message, done }); return true } }] : []
    const marks = new ReachMarks(db)
    r.setTalkAnnouncer((a, sendOn) => announceInTalk(a, {
      talks: () => talks, agentName: (id) => id, sendOn, log: () => {},
      heard: () => { if (a.rowId !== undefined) marks.seen([a.rowId], "voice") },
    }))
    return { r, send, relayed }
  }

  it("queues another agent's message to the talking agent instead of Telegram, and marks it seen once said", async () => {
    const { r, send, relayed } = setup(true)
    const id = await r.sendOutbound({ channel: "telegram", chatId: "42", text: "Courtyard picture\nReady for review.", agentId: "artist-agent" })
    expect(id).toBe("talk:pm-agent")
    expect(send).not.toHaveBeenCalled()
    expect(relayed).toHaveLength(1)
    const [row] = ledger.since(0, 5)
    expect(row).toMatchObject({ title: "Courtyard picture", outcome: "sent", seenAt: null })
    relayed[0].done(true)
    expect(ledger.get(row.id)).toMatchObject({ seenVia: "voice" })
    expect(send).not.toHaveBeenCalled()
  })

  it("sends it to Telegram, unseen, when the talk ends before it is said", async () => {
    const { r, send, relayed } = setup(true)
    await r.sendOutbound({ channel: "telegram", chatId: "42", text: "Courtyard picture\nReady.", agentId: "artist-agent" })
    relayed[0].done(false)
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(send.mock.calls[0][0]).toMatchObject({ chatId: "42", text: "Courtyard picture\nReady." })
    // One row, not a second one for the send-on, and nobody saw it yet.
    const rows = ledger.since(0, 5)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ outcome: "sent", seenAt: null })
    expect(relayed).toHaveLength(1)
  })

  it("uses the row of a caller that already passed the gate (POST /send)", async () => {
    const { r, relayed } = setup(true)
    const d = gate.decide({ channel: "telegram", chatId: "42", title: "Passed", text: "body" }, { from: "artist-agent" })
    await r.sendOutbound({ channel: "telegram", chatId: "42", text: "Passed\nbody", agentId: "artist-agent", told: { passed: true, rowId: d.rowId } })
    relayed[0].done(true)
    expect(ledger.get(d.rowId)).toMatchObject({ seenVia: "voice" })
  })

  it("sends as usual with no talk open, to an address not the owner's, a file, or a daemon notice", async () => {
    const { r, send } = setup(false)
    await expect(r.sendOutbound({ channel: "telegram", chatId: "42", text: "A\nb", agentId: "artist-agent" })).resolves.toBe("tg-1")
    const open = setup(true)
    await open.r.sendOutbound({ channel: "telegram", chatId: "7", text: "Not the owner", agentId: "artist-agent" })
    await open.r.sendOutbound({ channel: "telegram", chatId: "42", text: "File", agentId: "artist-agent", media: { type: "image", url: "https://x/y.png" } })
    await open.r.sendOutbound({ channel: "telegram", chatId: "42", text: "Daemon notice\nx" })
    expect(open.send).toHaveBeenCalledTimes(3)
    expect(open.relayed).toHaveLength(0)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("sends the talking agent's own text to Telegram as usual", async () => {
    const { r, send, relayed } = setup(true)
    await expect(r.sendOutbound({ channel: "telegram", chatId: "42", text: "The link\nhttps://example.test/x", agentId: "pm-agent" })).resolves.toBe("tg-1")
    expect(send).toHaveBeenCalledTimes(1)
    expect(relayed).toHaveLength(0)
  })

  for (const [what, text] of [["clipped", "Long report\n" + "word ".repeat(200)], ["with a link", "Preview\nhttps://example.test/p/1"]] as const) {
    it(`says a ${what} message at the pause and sends the full text, marked seen once said`, async () => {
      const { r, send, relayed } = setup(true)
      await expect(r.sendOutbound({ channel: "telegram", chatId: "42", text, agentId: "artist-agent" })).resolves.toBe("tg-1")
      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0][0]).toMatchObject({ chatId: "42", text })
      expect(relayed).toHaveLength(1)
      const rows = ledger.since(0, 5)
      expect(rows).toHaveLength(1)
      expect(rows[0].seenAt).toBeNull()
      relayed[0].done(true)
      expect(ledger.get(rows[0].id)).toMatchObject({ seenVia: "voice" })
      expect(send).toHaveBeenCalledTimes(1)
    })
  }

  it("tells the sending agent where the message went and the main channel", () => {
    expect(sendResultText(true, { messageId: "talk:pm-agent", mainChannel: "Main channel: a live voice talk with Hakim." }))
      .toBe("Not sent to the chat: the owner is in a live voice talk with pm-agent, who tells them at the next pause. " +
        "If the talk ends first, it is sent where you addressed it. Do not send it again.\nMain channel: a live voice talk with Hakim.")
    expect(sendResultText(true, { messageId: "9", mainChannel: "Main channel: Telegram." })).toBe("Message sent. ID: 9\nMain channel: Telegram.")
  })
})

// The talk's own queue says it only at a pause: never over the owner.
class QuietQwen implements WsLike {
  readyState = 0
  sent: any[] = []
  onopen: WsLike["onopen"] = null
  onmessage: WsLike["onmessage"] = null
  onerror: WsLike["onerror"] = null
  onclose: WsLike["onclose"] = null
  constructor() { queueMicrotask(() => { this.readyState = 1; this.onopen?.({}) }) }
  send(data: string) {
    const ev = JSON.parse(data)
    this.sent.push(ev)
    if (ev.type === "session.update") this.emit({ type: "session.updated", session: ev.session })
  }
  close() { this.readyState = 3 }
  emit(ev: unknown) { this.onmessage?.({ data: JSON.stringify(ev) }) }
}

describe("the live talk announces at a pause", () => {
  it("holds the message while the owner speaks and says it once he stops", async () => {
    let clock = NOW
    let qwen!: QuietQwen
    const orb: OrbSocket = { send() {}, close() {}, on() {} }
    const s = new LiveSession(orb, {
      qwen: { apiKey: "k", workspace: "w", region: "ap-southeast-1", model: "m" }, agent: "pm-agent",
      usage: { record() {} } as any, log: () => {}, ask: async () => "", now: () => clock,
      ws: () => (qwen = new QuietQwen()),
    })
    await s.start()
    qwen.emit({ type: "session.input_transcript.delta", delta: "so about the courtyard" })
    const said: boolean[] = []
    announceInTalk({ from: "artist-agent", title: "Courtyard picture", text: "" }, {
      talks: () => [{ agentId: s.agent, relay: (m, d) => s.relay(m, d) }], agentName: () => "Artist",
      heard: () => said.push(true), sendOn: async () => { said.push(false) }, log: () => {},
    })
    await new Promise((r) => setTimeout(r, 120))
    const commentary = () => qwen.sent.filter((e) => e.type === "session.commentary.append")
    expect(commentary()).toHaveLength(0)
    expect(said).toEqual([])
    clock += 1_000
    await vi.waitFor(() => expect(commentary()).toHaveLength(1))
    expect(commentary()[0].content).toContain("Artist sent the owner a message")
    expect(said).toEqual([true])
    s.stop("close_requested")
  })
})

describe("owner address (#3181 PR 2)", () => {
  const stops = ["push:default", "telegram:42", "ntfy:default"]
  const up = () => true

  it("sends voice, desktop and Telegram to Telegram, the phone app to the push", () => {
    expect(ownerAddress({ main: { channel: "voice", agentId: "pm-agent" }, stops, up })).toEqual({ channel: "telegram", chatId: "42" })
    expect(ownerAddress({ main: { channel: "desktop", seenAt: NOW }, stops, up })).toEqual({ channel: "telegram", chatId: "42" })
    expect(ownerAddress({ main: { channel: "telegram" }, stops, up })).toEqual({ channel: "telegram", chatId: "42" })
    expect(ownerAddress({ main: { channel: "phone", seenAt: NOW }, stops, up })).toEqual({ channel: "push", chatId: "default" })
  })

  it("never sends a file to the push", () => {
    expect(ownerAddress({ main: { channel: "phone", seenAt: NOW }, stops, up, media: true })).toEqual({ channel: "telegram", chatId: "42" })
    expect(ownerAddress({ main: { channel: "phone", seenAt: NOW }, stops: ["push:default", "ntfy:default"], up, media: true })).toBeNull()
  })

  it("falls back to the first owner address that is up", () => {
    const down = (ch: string) => ch !== "telegram"
    expect(ownerAddress({ main: { channel: "telegram" }, stops, up: down })).toEqual({ channel: "push", chatId: "default" })
    expect(ownerAddress({ main: { channel: "voice" }, stops: ["telegram:123"], up })).toEqual({ channel: "telegram", chatId: "123" })
    expect(ownerAddress({ main: { channel: "telegram" }, stops: [], up })).toBeNull()
  })

  it("takes the owner's own chats after the ladder, and never a Telegram chat named default", () => {
    // told.channels ["telegram"] gives "telegram:default": it takes the real chat.
    expect(ownerStops(["push:default", "telegram:default"], ["telegram:42", "whatsapp:9@s.whatsapp.net"]))
      .toEqual(["push:default", "telegram:42", "whatsapp:9@s.whatsapp.net"])
    // No real Telegram chat known: dropped, never sent to chat "default".
    expect(ownerStops(["telegram:default", "ntfy:default"], [])).toEqual(["ntfy:default"])
  })

  it("says where it went in the agent's answer", () => {
    expect(sendResultText(true, { messageId: "7", sentTo: "telegram, picked for the owner's main channel (voice)" }))
      .toBe("Message sent. ID: 7\nSent to telegram, picked for the owner's main channel (voice).")
  })
})

describe("owner address with the live Mac's config (#3181 PR 2 review)", () => {
  // agentx.json on the Mac sets only notifications.told.record: no told
  // channels or addresses, no reach ladder. The defaults give push and ntfy.
  const live: TellSettings = { ...DEFAULT_TELL_SETTINGS, record: ["telegram:42", "whatsapp:9@s.whatsapp.net"] }
  let tmp: string
  let db: Database.Database
  let talks: string[]
  const attach = () => attachReach({
    db, ledger: new ToldLedger(db),
    settings: () => DEFAULT_REACH_SETTINGS,
    told: () => live,
    channels: { has: () => true, health: () => ({ up: true }), all: () => ({}) },
    send: async () => {}, notice: () => {}, isOwnerTurn: () => false, request: () => null, cardDecidedAt: () => null,
    talks: () => talks, log: () => {}, now: () => NOW,
  })
  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), "owner-addr-"))
    db = new Database(path.join(tmp, "db.sqlite"))
    talks = []
  })
  afterEach(() => { db.close(); rmSync(tmp, { recursive: true, force: true }) })

  it("sends an image to Anis's Telegram chat, in a voice talk or not", () => {
    const reach = attach()
    expect(reach.ownerAddress({ media: true })).toMatchObject({ channel: "telegram", chatId: "42" })
    talks = ["pm-agent"]
    expect(reach.ownerAddress({ media: true })).toMatchObject({ channel: "telegram", chatId: "42", main: { channel: "voice" } })
    expect(reach.ownerAddress()).toMatchObject({ channel: "telegram", chatId: "42" })
    reach.detach()
  })
})

describe("telegram local media", () => {
  it("treats absolute paths and file urls as uploads, http urls as links", () => {
    expect(localMediaPath("/tmp/a b.png")).toBe("/tmp/a b.png")
    expect(localMediaPath("file:///tmp/a%20b.png")).toBe("/tmp/a b.png")
    expect(localMediaPath("https://x.test/a.png")).toBeNull()
  })
})
