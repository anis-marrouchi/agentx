// #2108 PR B: holding Space in the Hub's agent Chat talks to the agent the
// way Option-Space does: the same daemon calls, in the same order.
import { Readable } from "stream"
import type { IncomingMessage, ServerResponse } from "http"
import { describe, expect, it, vi } from "vitest"
import { handleHubVoice, isHubVoicePath, runHubVoiceTurn, type DaemonCall, type DaemonReply } from "../src/daemon/hub-voice-turn"
import { HOLD_MS, SESSION_KEY, SpaceHold, hubVoiceSession, turnNote } from "../src/hub/shell/space-talk"

/** A daemon that answers each path from a table, and keeps the calls. */
function daemon(table: Record<string, DaemonReply>) {
  const calls: { path: string; body: Record<string, unknown> }[] = []
  const call: DaemonCall = async (path, body) => { calls.push({ path, body }); return table[path] ?? { status: 404, body: {} } }
  return { calls, call, paths: () => calls.map((c) => c.path) }
}
const free = { "/voice/door": { status: 409, body: {} }, "/voice/address": { status: 200, body: {} }, "/voice/queue": { status: 200, body: {} } }

describe("runHubVoiceTurn: the widget's order", () => {
  it("plain words: door (free), address, /ask with the Hub session, then the answer is queued once", async () => {
    const d = daemon({ ...free, "/ask": { status: 200, body: { agentId: "ada", text: "On it." } } })
    const t = await runHubVoiceTurn({ text: " what is next ", agent: "ada", session: "hub:abc123" }, d.call)
    expect(d.paths()).toEqual(["/voice/door", "/voice/address", "/ask", "/voice/queue"])
    expect(d.calls[0].body).toEqual({ text: "what is next" })
    expect(d.calls[1].body).toEqual({ text: "what is next", target: "ada" })
    expect(d.calls[2].body).toEqual({ message: "what is next", agent: "ada", session: "hub:abc123" })
    expect(d.calls[3].body).toEqual({ text: "On it.", agentId: "ada", kind: "answer" })
    expect(t).toEqual({ outcome: "answered", agentId: "ada", text: "On it.", said: true })
  })
  it("\"talk to Ops\": /ask switches the Hub session, and the intro is said", async () => {
    const d = daemon({ ...free, "/ask": { status: 200, body: { agentId: "ops", text: "Ops here.", switched: true } } })
    const t = await runHubVoiceTurn({ text: "talk to Ops", agent: "ada", session: "hub:abc123" }, d.call)
    expect(d.calls[2].body).toMatchObject({ session: "hub:abc123" })
    expect(d.calls.filter((c) => c.path === "/voice/queue")).toHaveLength(1)
    expect(t).toEqual({ outcome: "switched", agentId: "ops", text: "Ops here." })
  })
  it("\"Ops, …\": the address names who is asked this once", async () => {
    const d = daemon({ ...free, "/voice/address": { status: 200, body: { agentId: "ops" } }, "/ask": { status: 200, body: { text: "Done." } } })
    await runHubVoiceTurn({ text: "Ops, restart it", agent: "ada", session: "hub:abc123" }, d.call)
    expect(d.calls[2].body).toMatchObject({ agent: "ops" })
    expect(d.calls[3].body).toMatchObject({ agentId: "ops" })
  })
  it("a talk or a lesson takes the words at the door: nothing else is called", async () => {
    const d = daemon({ "/voice/door": { status: 200, body: {} } })
    expect(await runHubVoiceTurn({ text: "next step", agent: "ada", session: "hub:abc123" }, d.call)).toEqual({ outcome: "door" })
    expect(d.paths()).toEqual(["/voice/door"])
  })
  it("\"stop\" with nothing at the door stops this Mac speaking, and asks no agent", async () => {
    const d = daemon({ ...free, "/voice/stop": { status: 200, body: {} } })
    expect(await runHubVoiceTurn({ text: "stop", agent: "ada", session: "hub:abc123" }, d.call)).toEqual({ outcome: "stopped" })
    expect(d.paths()).toEqual(["/voice/door", "/voice/stop"])
  })
  it("dropped, failed and empty answers are never queued", async () => {
    for (const ask of [
      { status: 200, body: { agentId: "ada", dropped: "floor", text: null } },
      { status: 404, body: { error: "Unknown agent" } },
      { status: 200, body: { text: "  " } },
    ]) {
      const d = daemon({ ...free, "/ask": ask })
      const t = await runHubVoiceTurn({ text: "hello", agent: "ada", session: "hub:abc123" }, d.call)
      expect(["dropped", "failed"]).toContain(t.outcome)
      expect(d.paths()).not.toContain("/voice/queue")
    }
  })
  it("an answer the queue refused is told, not hidden", async () => {
    const d = daemon({ ...free, "/voice/queue": { status: 503, body: {} }, "/ask": { status: 200, body: { text: "Yes." } } })
    expect(await runHubVoiceTurn({ text: "hello", agent: "ada", session: "hub:abc123" }, d.call)).toMatchObject({ outcome: "answered", said: false })
  })
})

function req(method: string, body = ""): IncomingMessage {
  const r = Readable.from(body ? [Buffer.from(body)] : []) as unknown as IncomingMessage
  r.method = method
  r.headers = {}
  return r
}
function res() {
  const out = { status: 0, body: "" as string }
  const r = { writeHead: (s: number) => { out.status = s; return r }, end: (b: string) => { out.body = b } } as unknown as ServerResponse
  return { r, out, json: () => JSON.parse(out.body) }
}

describe("handleHubVoice: the owner's routes on the dashboard", () => {
  it("knows its three paths only", () => {
    expect(isHubVoicePath("/api/hub/voice/hush")).toBe(true)
    expect(isHubVoicePath("/api/hub/voice/resume")).toBe(true)
    expect(isHubVoicePath("/api/hub/voice/turn")).toBe(true)
    expect(isHubVoicePath("/api/hub/voice/queue")).toBe(false)
    expect(isHubVoicePath("/api/hub/voice-thread")).toBe(false)
  })
  it("is the owner's alone, and POST only", async () => {
    const call = vi.fn()
    const a = res(); await handleHubVoice(req("POST", "{}"), a.r, "/api/hub/voice/hush", { owner: false, call })
    expect(a.out.status).toBe(401)
    const b = res(); await handleHubVoice(req("GET"), b.r, "/api/hub/voice/hush", { owner: true, call })
    expect(b.out.status).toBe(405)
    expect(call).not.toHaveBeenCalled()
  })
  it("hush and resume pass to the daemon's own routes", async () => {
    const d = daemon({ "/voice/hush": { status: 200, body: { ok: true } }, "/voice/queue/resume": { status: 200, body: { ok: true } } })
    const a = res(); await handleHubVoice(req("POST", "{}"), a.r, "/api/hub/voice/hush", { owner: true, call: d.call })
    const b = res(); await handleHubVoice(req("POST", "{}"), b.r, "/api/hub/voice/resume", { owner: true, call: d.call })
    expect(d.paths()).toEqual(["/voice/hush", "/voice/queue/resume"])
    expect([a.out.status, b.out.status]).toEqual([200, 200])
  })
  it("a turn needs words, an agent id and a hub: session", async () => {
    const d = daemon({})
    for (const body of [
      { text: "", agent: "ada", session: "hub:abc123" },
      { text: "hi", agent: "a b", session: "hub:abc123" },
      { text: "hi", agent: "ada", session: "voice" },
      { text: "hi", agent: "ada", session: "desktop" },
    ]) {
      const o = res(); await handleHubVoice(req("POST", JSON.stringify(body)), o.r, "/api/hub/voice/turn", { owner: true, call: d.call })
      expect(o.out.status).toBe(400)
    }
    const bad = res(); await handleHubVoice(req("POST", "not json"), bad.r, "/api/hub/voice/turn", { owner: true, call: d.call })
    expect(bad.out.status).toBe(400)
    expect(d.calls).toHaveLength(0)
  })
  it("a turn runs in order and logs the outcome; a daemon that is down is a 502", async () => {
    const d = daemon({ ...free, "/ask": { status: 200, body: { text: "Hi." } } })
    const log = vi.fn()
    const o = res(); await handleHubVoice(req("POST", JSON.stringify({ text: "hi", agent: "ada", session: "hub:abc123" })), o.r, "/api/hub/voice/turn", { owner: true, call: d.call, log })
    expect(o.json()).toMatchObject({ outcome: "answered", agentId: "ada" })
    expect(log).toHaveBeenCalledWith("[hub-voice] ada → answered (ada)")
    const down: DaemonCall = async () => { throw new Error("ECONNREFUSED") }
    const e = res(); await handleHubVoice(req("POST", JSON.stringify({ text: "hi", agent: "ada", session: "hub:abc123" })), e.r, "/api/hub/voice/turn", { owner: true, call: down })
    expect(e.out.status).toBe(502)
  })
})

/** A SpaceHold on a hand-driven clock. */
function keyHold() {
  const log: string[] = []
  let fire: (() => void) | null = null
  const h = new SpaceHold({
    start: () => log.push("start"), stop: () => log.push("stop"), tap: () => log.push("tap"),
    setTimer: (fn, ms) => { expect(ms).toBe(HOLD_MS); fire = fn; return 1 as unknown as ReturnType<typeof setTimeout> },
    clearTimer: () => { fire = null },
  })
  return { h, log, elapse: () => { const f = fire; fire = null; f?.() } }
}
const space = { key: " " }

describe("SpaceHold: hold to talk, tap to type", () => {
  it("a tap under 300 ms types a space and records nothing", () => {
    const k = keyHold()
    expect(k.h.keyDown(space, true)).toBe(true)
    expect(k.h.keyUp(space)).toBe(true)
    k.elapse()
    expect(k.log).toEqual(["tap"])
  })
  it("held past 300 ms it listens; letting go ends it; repeats are swallowed", () => {
    const k = keyHold()
    k.h.keyDown(space, true)
    k.elapse()
    expect(k.h.keyDown({ key: " ", repeat: true }, true)).toBe(true)
    k.h.keyUp(space)
    expect(k.log).toEqual(["start", "stop"])
    expect(k.h.state).toBe("idle")
  })
  it("only in an empty box, and never with a modifier or another key", () => {
    const k = keyHold()
    expect(k.h.keyDown(space, false)).toBe(false)
    expect(k.h.keyDown({ key: " ", shiftKey: true }, true)).toBe(false)
    expect(k.h.keyDown({ key: " ", isComposing: true }, true)).toBe(false)
    expect(k.h.keyDown({ key: "a" }, true)).toBe(false)
    expect(k.log).toEqual([])
  })
  it("leaving the box ends a recording, and a pending tap types nothing", () => {
    const k = keyHold()
    k.h.keyDown(space, true); k.h.blur(); k.elapse()
    expect(k.log).toEqual([])
    k.h.keyDown(space, true); k.elapse(); k.h.blur()
    expect(k.log).toEqual(["start", "stop"])
  })
})

describe("the Hub's own voice session", () => {
  it("is hub:<random>, made once and kept", () => {
    const m = new Map<string, string>()
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) } }
    const a = hubVoiceSession(store)
    expect(a).toMatch(/^hub:[A-Za-z0-9-]{6,64}$/)
    expect(m.get(SESSION_KEY)).toBe(a)
    expect(hubVoiceSession(store)).toBe(a)
  })
  it("a kept value that is not hub:<id> is replaced", () => {
    const m = new Map([[SESSION_KEY, "voice"]])
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) } }
    expect(hubVoiceSession(store)).toMatch(/^hub:/)
  })
})

describe("the line under the box", () => {
  const name = (id: string) => (id === "ops" ? "Ops" : id)
  it("names who answers, and says when the Mac could not say it", () => {
    expect(turnNote({ outcome: "switched", agentId: "ops", text: "Hi" }, name)?.text).toBe("Now talking to Ops.")
    expect(turnNote({ outcome: "answered", agentId: "ops", text: "Hi", said: true }, name)?.err).toBeUndefined()
    expect(turnNote({ outcome: "answered", agentId: "ops", text: "Hi", said: false }, name)?.err).toBe(true)
    expect(turnNote({ outcome: "failed", error: "no answer" }, name)).toEqual({ text: "Not asked: no answer", err: true })
  })
})

describe("the Chat's composer says how to talk", () => {
  it("only where Space talks: the agent Chat, not a plain card", async () => {
    const { createElement } = await import("react")
    const { renderToStaticMarkup } = await import("react-dom/server")
    const { Composer } = await import("../src/hub/shell/Composer")
    const { TooltipProvider } = await import("../src/hub/ui")
    const draw = (spaceTalk?: object) => renderToStaticMarkup(createElement(TooltipProvider, null, createElement(Composer, { agent: { id: "ada", name: "Ada" }, onSend: async () => true, spaceTalk })))
    expect(draw({})).toContain('placeholder="Message Ada… Hold Space to talk."')
    expect(draw()).toContain('placeholder="Message Ada…"')
  })
})
