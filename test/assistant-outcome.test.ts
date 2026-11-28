// #2598: POST /api/assistant (Hub chat, desktop orb) gives the same plain
// lines /ask gives, and keeps calm notices apart from errors.
import { describe, expect, it, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { openDb, closeDb } from "../src/storage/sqlite"
import { AssistantStore } from "../src/daemon/assistant-store"
import { assistantOutcome, assistantThrown, drainNotice, upgradeHoldNotice } from "../src/daemon/assistant-outcome"
import { queuedMarker, queuedText } from "../src/agents/queued"
import { heldLine } from "../src/admission/wait-notice"
import { upgradingText, upgradingWhen } from "../src/daemon/upgrade-keep"

describe("assistantOutcome (#2598)", () => {
  it("passes an answer through", () => {
    expect(assistantOutcome({ content: "Hello." })).toEqual({ status: "done", content: "Hello.", notice: null })
  })

  it("reads the queued sentinel as a calm notice, with /ask's words", () => {
    const one = assistantOutcome({ content: "", error: queuedMarker("collect", 1) })
    expect(one).toEqual({ status: "done", content: queuedText(1), notice: queuedText(1) })
    expect(one.content).toBe("I'm still working on your last request. Give me a moment.")
    const more = assistantOutcome({ error: `Peer "p" /task error: 500: ${queuedMarker("collect", 3)}` })
    expect(more.notice).toContain("3 more are waiting")
    expect(more.content).not.toContain("__queued__")
  })

  it("turns the restart refusal into a plain line, not the raw text", () => {
    const out = assistantOutcome({ error: 'Agent "dev-session" not started: the daemon is restarting' })
    expect(out.status).toBe("error")
    expect(out.content).toBe("AgentX restarted before this could start. Please send it again.")
    expect(out.notice).toBeNull()
  })

  it("normalises a raw model error through friendlyModelError", () => {
    const raw = 'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"You\'re out of extra usage. Add more at claude.ai/settings/usage and keep going."}}'
    const out = assistantOutcome({ error: raw })
    expect(out.status).toBe("error")
    expect(out.content).not.toMatch(/^API Error/)
    expect(out.content).not.toContain('{"type"')
  })

  it("a thrown error is normalised the same way", () => {
    expect(assistantThrown(new Error(queuedMarker("followup", 2))).status).toBe("done")
    expect(assistantThrown("boom").status).toBe("error")
  })

  it("upgrade lines share /ask's time and say what happens to the message", () => {
    expect(upgradingText(4 * 60_000)).toBe(`${upgradingWhen(4 * 60_000)} Your message is kept.`)
    expect(upgradingWhen(4 * 60_000)).toBe("AgentX is upgrading, back in about 5 minutes.")
    expect(upgradeHoldNotice(null)).toBe("AgentX is upgrading, back once the current runs finish. If the restart stops this message, send it again then.")
    expect(drainNotice(0)).toBe("AgentX is upgrading, back in about 1 minute. This message was not taken: send it again then.")
  })
})

describe("assistant thread notices (#2598)", () => {
  let dir: string
  beforeEach(() => { closeDb(); dir = mkdtempSync(join(tmpdir(), "assist-notice-")) })
  afterEach(() => { closeDb(); rmSync(dir, { recursive: true, force: true }) })
  const store = () => new AssistantStore(openDb({ path: join(dir, "db.sqlite") })!)

  it("a pending row carries why it waits, cleared once it starts", () => {
    const s = store()
    const t = s.createThread("atlas", null, "q")
    const seq = s.appendTurn(t.id, "q")
    expect(s.messages(t.id)[1].notice).toBeNull()
    s.setNotice(t.id, seq, heldLine(["disk: 2 GB free"]))
    expect(s.messages(t.id)[1]).toMatchObject({ status: "pending", notice: heldLine(["disk: 2 GB free"]) })
    s.setNotice(t.id, seq, null)
    expect(s.messages(t.id)[1].notice).toBeNull()
  })

  it("a queued answer keeps its notice; a real answer has none", () => {
    const s = store()
    const t = s.createThread("atlas", null, "q")
    const a = s.appendTurn(t.id, "q")
    const out = assistantOutcome({ error: queuedMarker("collect", 1) })
    s.resolve(t.id, a, out.content, out.status, out.notice)
    expect(s.messages(t.id)[1]).toMatchObject({ status: "done", content: queuedText(1), notice: queuedText(1) })
    const b = s.appendTurn(t.id, "again")
    s.setNotice(t.id, b, "waiting")
    s.resolve(t.id, b, "Answer.", "done")
    expect(s.messages(t.id)[3]).toMatchObject({ status: "done", content: "Answer.", notice: null })
  })

  it("only a pending row takes a waiting line", () => {
    const s = store()
    const t = s.createThread("atlas", null, "q")
    const seq = s.appendTurn(t.id, "q")
    s.resolve(t.id, seq, "Answer.", "done")
    s.setNotice(t.id, seq, "late held line")
    expect(s.messages(t.id)[1].notice).toBeNull()
  })

  it("a restart clears the waiting line with the row", () => {
    const s = store()
    const t = s.createThread("atlas", null, "q")
    const seq = s.appendTurn(t.id, "q")
    s.setNotice(t.id, seq, "waiting for room")
    closeDb()
    const again = store()
    expect(again.messages(t.id)[1]).toMatchObject({ status: "error", notice: null })
  })
})
