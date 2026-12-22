// The orb's live talk link (src/orb-live-flow.ts, #2796 PR 3) against a fake
// /voice/live socket. Run with `npm test` (compiles src/ to dist/ first).
import { test } from "node:test"
import assert from "node:assert/strict"
import flow from "../dist/orb-live-flow.js"

const { LiveLink, liveIsOn, liveUrlOf, liveText } = flow
const TOKEN = "owner-token-2796"

class FakeWs {
  constructor(url, headers) {
    this.url = url
    this.headers = headers
    this.readyState = 1
    this.binaryType = "blob"
    this.sent = []
    this.closed = false
  }
  send(d) { this.sent.push(d) }
  close() { this.closed = true }
  text(ev) { this.onmessage?.({ data: JSON.stringify(ev) }) }
}

function link(limitMs = 1_000) {
  const seen = { audio: [], flush: 0, working: [], said: [], members: [], ended: [], logs: [] }
  let ws
  const l = new LiveLink({
    audio: (b) => seen.audio.push(b),
    flush: () => seen.flush++,
    working: (n, doing) => seen.working.push(doing ? `${n} ${doing}` : n),
    said: (text, name) => seen.said.push(name ? `${name}: ${text}` : text),
    members: (names) => seen.members.push(names),
    ended: (reason, fallback, note) => seen.ended.push({ reason, fallback, note }),
    log: (m) => seen.logs.push(m),
  }, (url, headers) => (ws = new FakeWs(url, headers)), limitMs)
  return { l, seen, ws: () => ws }
}

test("the address is the daemon's /voice/live, the token only in the header", async () => {
  assert.equal(liveUrlOf("http://127.0.0.1:4200", "coder"), "ws://127.0.0.1:4200/voice/live?agent=coder")
  assert.equal(liveUrlOf("https://box.local:4200/", ""), "wss://box.local:4200/voice/live")
  const { l, ws, seen } = link()
  const started = l.start(liveUrlOf("http://127.0.0.1:4200", "coder"), TOKEN)
  assert.deepEqual(ws().headers, { Authorization: `Bearer ${TOKEN}` })
  assert.ok(!ws().url.includes(TOKEN))
  assert.equal(ws().binaryType, "arraybuffer")
  ws().text({ type: "ready" })
  assert.deepEqual(await started, { ok: true })
  assert.ok(seen.logs.every((m) => !m.includes(TOKEN)), "the token is never logged")
})

test("live is on only with engine qwen, a key and a workspace", () => {
  assert.equal(liveIsOn({ general: { engine: "qwen", qwen: { keySet: true, workspace: "llm-cqa1example" } } }), true)
  assert.equal(liveIsOn({ general: { engine: "classic", qwen: { keySet: true, workspace: "llm-x" } } }), false)
  assert.equal(liveIsOn({ general: { engine: "qwen", qwen: { keySet: false, workspace: "llm-x" } } }), false)
  assert.equal(liveIsOn({ general: { engine: "qwen", qwen: { keySet: true, workspace: "" } } }), false)
  assert.equal(liveIsOn(null), false)
  // Claude voice needs no Qwen key: the daemon refuses with a note when it lacks ElevenLabs.
  assert.equal(liveIsOn({ general: { engine: "claude", qwen: { keySet: false, workspace: "" } } }), true)
  assert.equal(flow.liveEngineOf({ general: { engine: "claude" } }), "claude")
  assert.equal(flow.liveTitle("claude"), "Agent voice")
  assert.equal(flow.liveTitle("qwen"), "Qwen Live")
})

test("live is on for engine gemini once its key is set (#3463)", () => {
  const gemini = (keySet) => ({ general: { engine: keySet ? "claude" : "classic", liveEngine: "gemini" }, providers: [{ id: "qwen", keySet: true }, { id: "gemini", keySet }] })
  assert.equal(flow.liveEngineOf(gemini(true)), "gemini")
  assert.equal(liveIsOn(gemini(false)), false)
  assert.equal(liveIsOn({ general: { engine: "classic", liveEngine: "gemini" } }), false)
  // A daemon before liveEngine: engine alone decides.
  assert.equal(flow.liveEngineOf({ general: { engine: "claude" } }), "claude")
  assert.equal(flow.liveTitle("gemini"), "Gemini Live")
})

test("live is on for caption mode, which needs no talk key (#3668)", () => {
  assert.equal(flow.liveEngineOf({ general: { engine: "claude", liveEngine: "caption" } }), "caption")
  assert.equal(flow.liveTitle("caption"), "Caption mode")
})

test("open: audio both ways, cut-in flush, agent runs shown", async () => {
  const { l, ws, seen } = link()
  const started = l.start("ws://x/voice/live", TOKEN)
  ws().text({ type: "ready" })
  await started
  const mic = new Uint8Array([1, 2, 3, 4]).buffer
  l.audio(mic)
  assert.equal(ws().sent[0], mic)
  const voice = new Uint8Array([9, 9]).buffer
  ws().onmessage({ data: voice })
  assert.deepEqual(seen.audio, [voice])
  ws().text({ type: "flush" })
  ws().text({ type: "working", tasks: 1 })
  ws().text({ type: "working", tasks: 0 })
  assert.equal(seen.flush, 1)
  assert.deepEqual(seen.working, [1, 0])
  assert.match(liveText(1), /agent is on it/)
  // #2838: the step line, when the daemon sends one; an old daemon sends none.
  ws().text({ type: "working", tasks: 1, doing: "Searching the web" })
  assert.equal(seen.working.at(-1), "1 Searching the web")
  assert.equal(liveText(1, "Searching the web"), "Searching the web…")
  // With no agent at work the page's hint line speaks; the text stays empty.
  assert.equal(liveText(0, "Searching the web"), "")
  assert.equal(liveText(0), "")
  // #2950: the words of the line about to be said, trimmed; empty ones are dropped.
  ws().text({ type: "said", text: "  Hi Anis. " })
  ws().text({ type: "said", text: " " })
  ws().text({ type: "said" })
  assert.deepEqual(seen.said, ["Hi Anis."])
  // #2979: a guest's line carries its name; members name everyone in the talk.
  ws().text({ type: "said", text: "Hi, Nadia here.", agent: "nadia", name: "Nadia" })
  ws().text({ type: "members", agents: ["pm-agent", "nadia"], names: ["Hakim", "Nadia", 7] })
  assert.deepEqual(seen.said.at(-1), "Nadia: Hi, Nadia here.")
  assert.deepEqual(seen.members, [["Hakim", "Nadia"]])
})

test("refused before ready: turn by turn, with the daemon's reason", async () => {
  const { l, ws, seen } = link()
  const started = l.start("ws://x/voice/live", TOKEN)
  ws().text({ type: "note", text: "Qwen Live refused the key. I'll carry on turn by turn." })
  ws().text({ type: "end", reason: "open_failed", fallback: true })
  assert.deepEqual(await started, { ok: false, note: "Qwen Live refused the key. I'll carry on turn by turn." })
  assert.equal(l.busy, false)
  assert.ok(ws().closed)
  assert.deepEqual(seen.ended, [], "a talk that never started does not end")
})

test("a refused upgrade (401) or no answer in time: turn by turn", async () => {
  const a = link()
  const s1 = a.l.start("ws://x/voice/live", TOKEN)
  a.ws().onclose({ code: 1006 })
  assert.equal((await s1).ok, false)
  const b = link(20)
  const s2 = b.l.start("ws://x/voice/live", TOKEN)
  const r = await s2
  assert.equal(r.ok, false)
  assert.match(r.note, /did not answer in time/)
  assert.ok(b.ws().closed)
})

test("dropped after it started: ended with fallback and a note; the person's stop: no note", async () => {
  const a = link()
  const s1 = a.l.start("ws://x/voice/live", TOKEN)
  a.ws().text({ type: "ready" })
  await s1
  a.ws().text({ type: "note", text: "Qwen Live dropped the connection. I'll carry on turn by turn." })
  a.ws().text({ type: "end", reason: "connection_lost", fallback: true })
  assert.deepEqual(a.seen.ended, [{ reason: "connection_lost", fallback: true, note: "Qwen Live dropped the connection. I'll carry on turn by turn." }])

  const b = link()
  const s2 = b.l.start("ws://x/voice/live", TOKEN)
  b.ws().text({ type: "ready" })
  await s2
  b.ws().onclose({ code: 1006 }) // the daemon restarted
  assert.equal(b.seen.ended[0].reason, "connection_lost")
  assert.equal(b.seen.ended[0].fallback, true)

  // #3106: a socket error with no close after it still ends the talk.
  const e = link()
  const s4 = e.l.start("ws://x/voice/live", TOKEN)
  e.ws().text({ type: "ready" })
  await s4
  e.ws().onerror({})
  assert.equal(e.l.busy, false)
  assert.deepEqual(e.seen.ended.map((x) => [x.reason, x.fallback]), [["socket error", true]])
  assert.ok(e.seen.logs.includes("orb live: ended (socket error)"))

  const c = link()
  const s3 = c.l.start("ws://x/voice/live", TOKEN)
  c.ws().text({ type: "ready" })
  await s3
  c.l.stop()
  assert.deepEqual(c.ws().sent, [JSON.stringify({ type: "stop" })])
  assert.deepEqual(c.seen.ended, [])
  assert.equal(c.l.busy, false)
  c.l.audio(new ArrayBuffer(4))
  assert.equal(c.ws().sent.length, 1, "no audio after the stop")
})

test("#3112: stop while opening settles that start now; its timer never cuts off the next talk", async () => {
  const { l, seen, ws } = link(50)
  const s1 = l.start("ws://x/voice/live", TOKEN)
  const first = ws()
  l.stop()
  assert.equal(first.closed, true)
  const r1 = await Promise.race([s1, new Promise((r) => setTimeout(() => r("pending"), 10))])
  assert.deepEqual(r1, { ok: false, note: "" }, "the first start settles at stop(), not at the open limit")

  const s2 = l.start("ws://x/voice/live", TOKEN)
  const second = ws()
  assert.notEqual(second, first)
  second.text({ type: "ready" })
  assert.deepEqual(await s2, { ok: true })
  await new Promise((r) => setTimeout(r, 120)) // well past the first start's open limit
  assert.equal(l.open, true, "the second talk is still open")
  assert.equal(second.closed, false, "its socket was not closed")
  assert.deepEqual(seen.ended, [])
})

test("no owner token (no dashboard.token on the daemon): the talk opens with no Authorization header", async () => {
  const { l, ws } = link()
  const started = l.start(liveUrlOf("http://127.0.0.1:4200", ""), "")
  assert.deepEqual(ws().headers, {})
  ws().text({ type: "ready" })
  assert.deepEqual(await started, { ok: true })
})

test("a press reads its settings, token and agent side by side", async () => {
  const asked = []
  let wantedNow
  const r = flow.liveNeeds({
    wanted: () => (asked.push("wanted"), new Promise((ok) => (wantedNow = ok))),
    token: async () => (asked.push("token"), "t"),
    agent: async () => (asked.push("agent"), { id: "a" }),
    stopped: () => false,
    opening: () => asked.push("opening"),
  })
  assert.deepEqual(asked.sort(), ["agent", "token", "wanted"], "none waits for another")
  wantedNow({ on: true, note: "" })
  assert.deepEqual(await r, { token: "t", agent: { id: "a" } })
  assert.ok(asked.includes("opening"))
})

test("a press stopped while it still reads opens nothing", async () => {
  let stopped = false
  let agentNow
  const r = flow.liveNeeds({
    wanted: async () => ({ on: true, note: "" }),
    token: async () => "t",
    agent: () => new Promise((ok) => (agentNow = ok)),
    stopped: () => stopped,
    opening: () => {},
  })
  await new Promise((ok) => setImmediate(ok))
  stopped = true
  agentNow(null)
  assert.deepEqual(await r, { ok: false, note: "" })
})

test("live off: its note comes back at once, whatever the other reads do", async () => {
  const r = await flow.liveNeeds({
    wanted: async () => ({ on: false, note: "busy" }),
    token: () => Promise.reject(new Error("no token")),
    agent: () => new Promise(() => {}),
    stopped: () => false,
    opening: () => assert.fail("nothing opens"),
  })
  assert.deepEqual(r, { ok: false, note: "busy" })
})
