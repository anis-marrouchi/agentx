import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import {
  DEFAULT_TELL_SETTINGS, mediaKey, OwnerGate, sameWords, ToldBeforeError, ToldLedger, toldOfBody, type TellSettings,
} from "../src/notify/told"
import { MessageRouter } from "../src/channels/router"
import { sendResultText } from "../src/daemon/send-answer"

// #3188: an agent does not tell the owner what another agent already told
// him: the same file, or near-same words, within the repeat window. It is
// refused with who told him and when; a real update still goes.

const HOUR = 3_600_000
let tmp: string
let db: Database.Database
let clock: number
let settings: TellSettings
let ledger: ToldLedger
let gate: OwnerGate
let logs: string[]

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-told-others-"))
  db = new Database(path.join(tmp, "db.sqlite"))
  clock = Date.UTC(2026, 11, 9, 13, 9)
  // telegram:42 is gated, telegram:7 is the owner's chat with agents (record only).
  settings = { ...DEFAULT_TELL_SETTINGS, addresses: ["telegram:42"], record: ["telegram:7"] }
  ledger = new ToldLedger(db)
  gate = new OwnerGate(ledger, () => settings, () => clock)
  logs = []
})
afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

function router() {
  const sent: string[] = []
  const r = new MessageRouter({ getAgent: () => undefined, refusalFor: () => null } as any, { channels: { telegram: { accounts: {} } } } as any, undefined, (l: string) => { logs.push(l) })
  r.addChannel({
    name: "telegram", start: async () => {}, stop: async () => {}, onMessage: () => {},
    send: vi.fn(async (m: any) => { sent.push(`${m.agentId}:${m.chatId}:${m.media?.url ?? m.text}`); return "m1" }),
  } as any)
  r.setOwnerGate(gate)
  return { r, sent }
}

const PM_NEWS = "The third version of the Zitouna courtyard render is ready: warmer light, the fountain moved left, and the arches are now stone."
const NADIA_NEWS = "Third version of the Zitouna courtyard render is ready: warmer light, fountain moved left, the arches are now stone. Have a look."
const UPDATE = "Zitouna courtyard: Rassam started the fourth version after your notes, night lighting and a wider lens; first frames tomorrow morning."

/** A message the owner got in his chat with an agent, as the send recorder writes it. */
const recorded = (from: string, text: string, media?: string) =>
  gate.record({ channel: "telegram", chatId: "7", title: "", text, media: mediaKey(media) }, { from })

describe("near-same words", () => {
  it("scores shared words and leaves short messages out", () => {
    expect(sameWords(PM_NEWS, NADIA_NEWS)!).toBeGreaterThanOrEqual(0.6)
    expect(sameWords(PM_NEWS, UPDATE)!).toBeLessThan(0.6)
    expect(sameWords("Done, merged.", "Done, merged.")).toBeNull()
  })

  it("lets an agent say a message is new through /send", () => {
    expect(toldOfBody({ new: true }, "marketing-agent")).toEqual({ new: true, from: "marketing-agent" })
    expect(toldOfBody({ new: "yes" })).toEqual({})
  })
})

describe("told by another agent", () => {
  it("refuses a second agent's near-same news and names who told him and when", async () => {
    const { r, sent } = router()
    recorded("pm-agent", PM_NEWS)
    clock += 98 * 60_000
    const err = await r.sendOutbound({ channel: "telegram", chatId: "7", agentId: "marketing-agent", text: NADIA_NEWS }).catch((e) => e)
    expect(err).toBeInstanceOf(ToldBeforeError)
    expect(err.message).toContain("already told this by pm-agent at 13:09 UTC on telegram")
    expect(err.message).toContain("new: true")
    expect(sent).toEqual([])
    // The agent reads it as an error with the reason, never "sent".
    expect(sendResultText(false, { error: err.message })).toMatch(/^Error: Not sent: the owner was already told this by pm-agent/)
  })

  it("checks the gated owner addresses too, before the send's own row", async () => {
    const { r, sent } = router()
    await r.sendOutbound({ channel: "telegram", chatId: "42", agentId: "pm-agent", text: PM_NEWS })
    await expect(r.sendOutbound({ channel: "telegram", chatId: "42", agentId: "marketing-agent", text: NADIA_NEWS })).rejects.toBeInstanceOf(ToldBeforeError)
    // Told in one chat, refused in the other.
    await expect(r.sendOutbound({ channel: "telegram", chatId: "7", agentId: "marketing-agent", text: NADIA_NEWS })).rejects.toBeInstanceOf(ToldBeforeError)
    expect(sent).toEqual([`pm-agent:42:${PM_NEWS}`])
  })

  it("refuses the same picture twice, whatever the words", async () => {
    const { r, sent } = router()
    recorded("pm-agent", "Courtyard pictures", "/Users/x/zitouna/courtyard-v3.png")
    const err = await r.sendOutbound({
      channel: "telegram", chatId: "7", agentId: "artist-3d", text: "Here it is",
      media: { type: "image", url: "/Users/x/zitouna/courtyard-v3.png" },
    }).catch((e) => e)
    expect(err).toBeInstanceOf(ToldBeforeError)
    expect(err.message).toContain("(the same file)")
    // Another picture goes.
    await r.sendOutbound({ channel: "telegram", chatId: "7", agentId: "artist-3d", text: "Here it is", media: { type: "image", url: "/Users/x/zitouna/courtyard-v4.png" } })
    expect(sent).toEqual(["artist-3d:7:/Users/x/zitouna/courtyard-v4.png"])
  })

  it("lets a new update on the same work go", async () => {
    const { r, sent } = router()
    recorded("pm-agent", PM_NEWS)
    await r.sendOutbound({ channel: "telegram", chatId: "7", agentId: "artist-3d", text: UPDATE })
    expect(sent).toHaveLength(1)
  })

  it("lets a send marked new go, and an agent repeat itself", async () => {
    const { r, sent } = router()
    recorded("pm-agent", PM_NEWS)
    await r.sendOutbound({ channel: "telegram", chatId: "7", agentId: "marketing-agent", text: NADIA_NEWS, told: { new: true } })
    await r.sendOutbound({ channel: "telegram", chatId: "7", agentId: "pm-agent", text: PM_NEWS })
    expect(sent).toHaveLength(2)
  })

  it("forgets after the repeat window, and leaves other chats and the daemon's own notices alone", async () => {
    const { r, sent } = router()
    recorded("pm-agent", PM_NEWS)
    await r.sendOutbound({ channel: "telegram", chatId: "99", agentId: "marketing-agent", text: NADIA_NEWS })
    await r.sendOutbound({ channel: "telegram", chatId: "7", text: NADIA_NEWS })
    clock += 25 * HOUR
    await r.sendOutbound({ channel: "telegram", chatId: "7", agentId: "marketing-agent", text: NADIA_NEWS })
    expect(sent).toHaveLength(3)
  })

  it("only logs in shadow, and skips the check when off", async () => {
    const { r, sent } = router()
    recorded("pm-agent", PM_NEWS)
    settings = { ...settings, otherAgents: "shadow" }
    await r.sendOutbound({ channel: "telegram", chatId: "7", agentId: "marketing-agent", text: NADIA_NEWS })
    expect(logs.some((l) => l.includes("would refuse marketing-agent") && l.includes("pm-agent"))).toBe(true)
    settings = { ...settings, otherAgents: "off" }
    await r.sendOutbound({ channel: "telegram", chatId: "7", agentId: "secretary", text: NADIA_NEWS })
    expect(sent).toHaveLength(2)
  })

  it("never refuses an urgent message or an answer to the owner's own message", () => {
    recorded("pm-agent", PM_NEWS)
    const msg = { channel: "telegram", chatId: "7", text: NADIA_NEWS }
    expect(gate.alreadyTold(msg, { from: "marketing-agent", urgent: true })).toBeNull()
    expect(gate.alreadyTold(msg, { from: "marketing-agent", reply: true })).toBeNull()
    expect(gate.alreadyTold(msg, { from: "marketing-agent" })?.row.from).toBe("pm-agent")
  })
})
