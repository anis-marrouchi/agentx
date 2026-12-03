// The orb rides out a restart (#2731): src/orb-voice.ts and src/orb-calls.ts
// against a fake dashboard and daemon that go away and come back, with a
// stand-in for Electron's ipcMain. Run with `npm test`.
import { test, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const handlers = {}
const ipcMain = { on: (ch, fn) => (handlers[ch] = fn), handle() {} }
const electronPath = require.resolve("electron")
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { ipcMain } }
const calls = require("../dist/orb-calls.js")
const voice = require("../dist/orb-voice.js")

const ORB = { sender: "orb" }
const DASH = "http://127.0.0.1:18801"
const DAEMON = "http://127.0.0.1:18800"
let requests
let shown
let sent
let logs
let plan // per path, what the fake answers next: a list of replies or failures
let thread // the fake Hub conversation

function reply(status, body, type = "application/json") {
  return { ok: status >= 200 && status < 300, status, headers: { get: (k) => (k.toLowerCase() === "content-type" ? type : null) }, json: async () => body, text: async () => "", arrayBuffer: async () => new ArrayBuffer(4) }
}
const refused = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) })
const reset = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) })

async function fake(url, init = {}) {
  const u = new URL(url)
  const key = `${init.method || "GET"} ${u.pathname}`
  const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined
  requests.push({ key, body })
  const next = plan[key]?.shift()
  if (next instanceof Error) throw next
  if (typeof next === "function") return next(body)
  if (next) return next
  if (key === "GET /hub") return reply(200, {})
  if (key === "GET /api/agents") return reply(200, [{ id: "secretary", name: "Secretary" }])
  if (key === "GET /health") return reply(200, {})
  if (key === "POST /api/assistant/voice/transcribe") return reply(200, { text: "What is on today?" })
  if (key === "GET /api/assistant/thread") return reply(200, { messages: thread })
  if (key === "POST /api/assistant") {
    thread.push({ role: "user", content: body.message }, { role: "assistant", status: "done", content: "Two meetings." })
    return reply(200, { threadId: "thread-1" })
  }
  if (key === "POST /api/assistant/voice/speak" || key === "POST /voice/speak") return reply(200, { text: body.text })
  if (key === "GET /calls/ringing") return reply(200, { calls: [], ringSound: "", ringSeconds: 30 })
  if (key === "POST /ask") return reply(200, { agentId: body.agent, text: "Hello, it is about the invoice." })
  if (/^POST \/calls\/[^/]+\/answer$/.test(key)) return reply(200, { opener: "[Call answered] The owner picked up." })
  return reply(200, {})
}
globalThis.fetch = fake

voice.setupOrbVoice({ base: DASH, daemonUrl: DAEMON, agent: () => "", isOrb: (e) => e === ORB, show: (v) => shown.push(v), send: (ch, ...a) => sent.push([ch, ...a]), log: (m) => logs.push(m), sleep: async () => {} })

const settle = async (until, max = 400) => {
  for (let i = 0; i < max && !until(); i++) await new Promise((r) => setTimeout(r, 10))
}
const count = (key) => requests.filter((r) => r.key === key).length
const played = () => sent.some(([ch]) => ch === "orb:play")
const say = () => handlers["orb:final"](ORB, new ArrayBuffer(8), "audio/webm", 2_000)

beforeEach(() => {
  calls.stopOrbCalls()
  requests = []
  shown = []
  sent = []
  logs = []
  plan = {}
  thread = []
})
after(() => calls.stopOrbCalls())

test("a question asked while AgentX restarts is kept and sent once it is back", async () => {
  plan["POST /api/assistant/voice/transcribe"] = [refused()]
  plan["POST /api/assistant"] = [reply(502, { error: "could not reach the node", code: "ECONNREFUSED" }), reply(503, { error: "daemon is restarting; retry shortly" })]
  say()
  await settle(played)
  assert.ok(played(), "the answer was said")
  assert.equal(count("POST /api/assistant/voice/transcribe"), 2)
  assert.equal(count("POST /api/assistant"), 3, "sent again until the node took it")
  assert.equal(thread.filter((m) => m.role === "user").length, 1, "taken once")
  const away = shown.filter((v) => v.title === "AgentX is restarting")
  assert.ok(away.length >= 1)
  assert.ok(away.every((v) => v.state === "thinking" && v.tone === "notice"), "calm: the waiting sound stops (orb.js)")
  assert.match(away[0].text, /kept/)
  assert.ok(!shown.some((v) => v.tone === "error"), "no error on the way")
  // #2721: the agent's own turn is marked, so the pill makes its name the
  // agent switch; AgentX's notices are not.
  const speaking = shown.find((v) => v.state === "speaking")
  assert.equal(speaking.agent, true)
  assert.ok(away.every((v) => v.agent !== true), "a notice is not the agent")
  assert.ok(logs.some((l) => /POST \/api\/assistant answered HTTP 200 in \d+ ms/.test(l)), "each request is logged with status and time")
  assert.ok(!logs.some((l) => l.includes("What is on today?")), "never the words")
})

test("an unsure send in a known conversation is looked for first: it never goes twice", async () => {
  say()
  await settle(played)
  sent = []
  shown = []
  // Next turn: the node took it, but the answer was cut off.
  plan["POST /api/assistant"] = [(body) => {
    thread.push({ role: "user", content: body.message }, { role: "assistant", status: "done", content: "Still two meetings." })
    return reply(502, { error: "could not reach the node", code: "ECONNRESET" })
  }]
  say()
  await settle(played)
  assert.ok(played())
  assert.equal(count("POST /api/assistant"), 2, "one per turn, none resent")
  assert.equal(sent.find(([ch]) => ch === "orb:play")[1].text, "Still two meetings.")
})

test("an unsure send with no conversation yet is not sent blind", async () => {
  // Another agent: a new conversation, so nothing to look the message up in.
  plan["GET /api/agents"] = [reply(200, [{ id: "helper", name: "Helper" }])]
  plan["POST /api/assistant"] = [reset()]
  say()
  await settle(() => shown.some((v) => v.tone === "error"))
  assert.equal(count("POST /api/assistant"), 1)
  assert.equal(shown.at(-1).title, "AgentX is not answering")
})

test("still away after the cap: the pill says it was not sent", async () => {
  plan["POST /api/assistant/voice/transcribe"] = Array.from({ length: 400 }, refused)
  // The fake clock: each wait counts as a minute, so the cap comes fast.
  let t = 0
  const realNow = Date.now
  Date.now = () => realNow() + t
  voice.setupOrbVoice({ base: DASH, daemonUrl: DAEMON, agent: () => "", isOrb: (e) => e === ORB, show: (v) => shown.push(v), send: (ch, ...a) => sent.push([ch, ...a]), log: (m) => logs.push(m), sleep: async () => void (t += 60_000) })
  try {
    say()
    await settle(() => shown.some((v) => v.title === "AgentX is still away"))
  } finally {
    Date.now = realNow
    voice.setupOrbVoice({ base: DASH, daemonUrl: DAEMON, agent: () => "", isOrb: (e) => e === ORB, show: (v) => shown.push(v), send: (ch, ...a) => sent.push([ch, ...a]), log: (m) => logs.push(m), sleep: async () => {} })
  }
  const last = shown.at(-1)
  assert.equal(last.title, "AgentX is still away")
  assert.match(last.text, /not sent/)
  assert.ok(count("POST /api/assistant/voice/transcribe") <= 7, "about five minutes of tries")
})

test("tapping the orb while the question is kept stops it", async () => {
  plan["POST /api/assistant/voice/transcribe"] = Array.from({ length: 50 }, refused)
  let release
  voice.setupOrbVoice({ base: DASH, daemonUrl: DAEMON, agent: () => "", isOrb: (e) => e === ORB, show: (v) => shown.push(v), send: (ch, ...a) => sent.push([ch, ...a]), log: (m) => logs.push(m), sleep: () => new Promise((r) => (release = r)) })
  try {
    say()
    await settle(() => !!release)
    handlers["orb:cancel"](ORB)
    release()
    await settle(() => false, 5)
  } finally {
    voice.setupOrbVoice({ base: DASH, daemonUrl: DAEMON, agent: () => "", isOrb: (e) => e === ORB, show: (v) => shown.push(v), send: (ch, ...a) => sent.push([ch, ...a]), log: (m) => logs.push(m), sleep: async () => {} })
  }
  assert.equal(count("POST /api/assistant/voice/transcribe"), 1)
  assert.equal(shown.at(-1).state, "idle")
})

async function answerCall() {
  // The first poll (at setup) finds the call ringing.
  plan["GET /calls/ringing"] = [reply(200, { calls: [{ id: "call-1a2b", agentId: "secretary", reason: "The invoice.", urgency: "normal" }], ringSound: "", ringSeconds: 30 })]
  calls.setupOrbCalls({ daemonUrl: DAEMON, orbOpen: () => true, nameOf: () => "Secretary", isOrb: (e) => e === ORB, send: (ch, ...a) => sent.push([ch, ...a]), log: (m) => logs.push(m), fetch: fake, platform: "linux", sleep: async () => {} })
  await settle(() => shown.some((v) => v.state === "callback"))
  handlers["orb:call"](ORB, "answer")
}

test("a call's turn during a restart is kept: the call stays on and the turn goes once AgentX is back", async () => {
  plan["POST /ask"] = [refused(), reply(503, { error: "daemon is restarting; retry shortly" })]
  await answerCall()
  await settle(played)
  assert.ok(played())
  assert.equal(count("POST /ask"), 3)
  const away = shown.filter((v) => v.title === "AgentX is restarting")
  assert.ok(away.length >= 1 && away.every((v) => v.call === true && v.tone === "notice"), "the pill keeps the call")
  assert.match(away[0].text, /call stays on/)
  assert.ok(logs.some((l) => /orb call: POST \/ask answered HTTP 200 in \d+ ms/.test(l)))
  calls.hangUp()
})

test("a call's turn cut off after it may have been taken is not sent twice", async () => {
  plan["POST /ask"] = [reset()]
  await answerCall()
  await settle(() => shown.some((v) => v.tone === "error"))
  assert.equal(count("POST /ask"), 1)
  assert.equal(shown.at(-1).title, "AgentX is not answering")
  assert.equal(shown.at(-1).call, true, "the call is still on")
  calls.hangUp()
})

// --- What I asked (#2724 PR 2) ---

test("#2724: the spoken answer carries What I asked: the recap the daemon kept, the full words", async () => {
  const long = "Please look at the invoices table and tell me whether the CSV export quotes every field.\nAlso check the tests."
  plan["POST /api/assistant/voice/transcribe"] = [reply(200, { text: long })]
  plan["POST /api/assistant"] = [(body) => {
    thread.push({ role: "user", content: body.message, recap: "Check the CSV export quotes every field" }, { role: "assistant", status: "done", content: "It does." })
    return reply(200, { threadId: "thread-1" })
  }]
  say()
  await settle(played)
  const speaking = shown.find((v) => v.state === "speaking")
  assert.deepEqual(speaking.asked, { recap: "Check the CSV export quotes every field", words: long })
})

test("#2724: a short request is its own recap, with no words below", async () => {
  say()
  await settle(played)
  const speaking = shown.find((v) => v.state === "speaking")
  assert.deepEqual(speaking.asked, { recap: "What is on today?", words: "" })
})
