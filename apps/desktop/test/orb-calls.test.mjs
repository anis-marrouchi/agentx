// Agent calls on the orb (#2523 item 0, 0f): src/orb-calls.ts against a fake
// daemon, with a stand-in for Electron's ipcMain. Run with `npm test`.
import { test, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"

// Electron is not running here: hand the compiled modules a stand-in.
const require = createRequire(import.meta.url)
const handlers = {}
const ipcMain = { on: (ch, fn) => (handlers[ch] = fn), handle() {} }
const electronPath = require.resolve("electron")
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { ipcMain } }
const calls = require("../dist/orb-calls.js")
const voice = require("../dist/orb-voice.js")

const ORB = { sender: "orb" }
let daemon // what the fake daemon answers
let requests // what the app asked, in order
let shown // every view sent to the pill
let sent // every message sent to the orb page
let open // the orb window is open
let locked // the screen is locked

function reply(status, body, type = "application/json") {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => (k.toLowerCase() === "content-type" ? type : null) },
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(4),
  }
}

async function fakeFetch(url, init = {}) {
  const u = new URL(url)
  const body = init.body ? JSON.parse(init.body) : undefined
  requests.push({ method: init.method || "GET", path: u.pathname, query: u.search, body })
  if (u.pathname === "/calls/ringing") return reply(200, { calls: daemon.ringing, ringSound: "NoSuchSound", ringSeconds: 30 })
  if (u.pathname.endsWith("/answer")) return daemon.answer ? reply(200, { call: {}, opener: "[Call answered] The owner just picked up." }) : reply(409, { error: "call is missed" })
  if (/\/calls\/[^/]+\/(decline|later|hangup)$/.test(u.pathname)) return reply(200, { call: {} })
  if (u.pathname === "/ask") return reply(200, { agentId: body.agent, text: daemon.say })
  if (u.pathname === "/voice/speak") return reply(200, { text: body.text })
  if (u.pathname === "/health") return reply(200, {})
  return reply(404, {})
}

const flush = () => new Promise((r) => setTimeout(r, 0))
const last = () => shown[shown.length - 1]
const posts = () => requests.filter((r) => r.method === "POST").map((r) => r.path)
const ringingCall = { id: "call-1a2b3c4d", agentId: "secretary", reason: "The invoice for March is late.", urgency: "normal" }

voice.setupOrbVoice({
  base: "http://127.0.0.1:18801",
  daemonUrl: "http://127.0.0.1:18800",
  agent: () => "",
  isOrb: (e) => e === ORB,
  show: (v) => shown.push(v),
  send: (ch, ...a) => sent.push([ch, ...a]),
  log() {},
})

async function start() {
  calls.setupOrbCalls({
    daemonUrl: "http://127.0.0.1:18800",
    orbOpen: () => open,
    nameOf: (id) => (id === "secretary" ? "Secretary" : ""),
    isOrb: (e) => e === ORB,
    locked: () => locked,
    send: (ch, ...a) => sent.push([ch, ...a]),
    log() {},
    fetch: fakeFetch,
    platform: "linux", // the page's own ring tone, no afplay
  })
  await flush()
}

beforeEach(() => {
  calls.stopOrbCalls()
  daemon = { ringing: [], answer: true, say: "Hi Anis, the March invoice is late. Shall I chase it?" }
  requests = []
  shown = []
  sent = []
  open = true
  locked = false
})
after(() => calls.stopOrbCalls())

test("0a: an open, idle orb polls like the widget and rings a call with its tone", async () => {
  await start()
  assert.equal(requests[0].path, "/calls/ringing")
  assert.equal(requests[0].query, "?client=orb", "free: only who it is")
  daemon.ringing = [ringingCall]
  await calls.poll()
  assert.deepEqual({ state: last().state, title: last().title, text: last().text }, { state: "callback", title: "Secretary is calling", text: ringingCall.reason })
  assert.deepEqual(sent.at(-1), ["orb:ring", true])
  await calls.poll()
  assert.equal(requests.at(-1).query, "?client=orb&busy=1&showing=call-1a2b3c4d", "it tells the daemon what it shows")
})

test("0b: Answer gets the opener, the agent speaks first, then the orb listens hands-free; bye hangs up", async () => {
  await start()
  daemon.ringing = [ringingCall]
  await calls.poll()
  handlers["orb:call"](ORB, "answer")
  for (let i = 0; i < 5; i++) await flush()
  assert.deepEqual(posts().slice(0, 3), ["/calls/call-1a2b3c4d/answer", "/ask", "/voice/speak"])
  const ask = requests.find((r) => r.path === "/ask")
  assert.equal(ask.body.agent, "secretary", "the calling agent, not the orb's chosen one")
  assert.match(ask.body.message, /^\[Call answered\]/)
  assert.ok(sent.some(([ch]) => ch === "orb:ring" && sent.find((s) => s[0] === "orb:ring" && s[1] === false)), "the ring stopped")
  const play = sent.find(([ch]) => ch === "orb:play")
  assert.equal(play[1].text, daemon.say)
  assert.equal(last().state, "speaking")
  assert.equal(last().call, true, "the pill shows the call")
  // The agent finished speaking: rest on the call, and listen.
  handlers["orb:played"](ORB)
  assert.equal(last().state, "idle")
  assert.equal(last().call, true)
  assert.match(last().text, /On the call/)
  assert.deepEqual(sent.at(-1), ["orb:listen"])
  assert.equal(voice.voiceBusy(), false)
  // A call that is on never lets a second one ring.
  daemon.ringing = [{ ...ringingCall, id: "call-other" }]
  await calls.poll()
  assert.equal(requests.at(-1).query, "?client=orb&busy=1")
  assert.notEqual(last().state, "callback")
  // Hang up.
  handlers["orb:call"](ORB, "hangup")
  await flush()
  assert.equal(posts().at(-1), "/calls/call-1a2b3c4d/hangup")
  assert.ok(sent.some(([ch]) => ch === "orb:hush"))
  assert.equal(last().call, undefined, "the pill is back to plain rest")
})

test("0c: Decline ends the ringing and tells the daemon; Later asks it to ring again", async () => {
  await start()
  daemon.ringing = [ringingCall]
  await calls.poll()
  handlers["orb:call"](ORB, "decline")
  await flush()
  assert.equal(posts().at(-1), "/calls/call-1a2b3c4d/decline")
  assert.equal(last().state, "idle")
  assert.deepEqual(sent.at(-1), ["orb:ring", false])
  await calls.poll()
  assert.equal(last().state, "callback", "still listed (a fake daemon): it rings again")
  handlers["orb:call"](ORB, "later")
  await flush()
  assert.equal(posts().at(-1), "/calls/call-1a2b3c4d/later")
})

test("0c: a call that stops ringing on the daemon stops on the orb", async () => {
  await start()
  daemon.ringing = [ringingCall]
  await calls.poll()
  daemon.ringing = []
  await calls.poll()
  assert.equal(last().state, "idle")
  assert.deepEqual(sent.at(-1), ["orb:ring", false])
})

test("0d: while the orb records, a call waits on the daemon and rings once it is free", async () => {
  await start()
  handlers["orb:begin"](ORB)
  assert.equal(voice.voiceBusy(), true)
  daemon.ringing = [ringingCall]
  await calls.poll()
  assert.equal(requests.at(-1).query, "?client=orb&busy=1")
  assert.ok(!shown.some((v) => v.state === "callback"))
  handlers["orb:cancel"](ORB)
  await calls.poll()
  assert.equal(last().state, "callback")
})

test("0e: a closed orb does not poll, so the daemon falls back to the push notice; closing declines a ringing call", async () => {
  await start()
  daemon.ringing = [ringingCall]
  await calls.poll()
  open = false
  const before = requests.filter((r) => r.path === "/calls/ringing").length
  await calls.poll()
  await flush()
  assert.equal(requests.filter((r) => r.path === "/calls/ringing").length, before, "no poll while closed")
  assert.equal(posts().at(-1), "/calls/call-1a2b3c4d/decline")
})

async function onCall() {
  daemon.ringing = [ringingCall]
  await calls.poll()
  daemon.ringing = []
  handlers["orb:call"](ORB, "answer")
  for (let i = 0; i < 5; i++) await flush()
  handlers["orb:played"](ORB)
  assert.deepEqual(sent.at(-1), ["orb:listen"])
}

test("#2726: Hang up while the orb listens hands-free leaves the orb free", async () => {
  await start()
  await onCall()
  handlers["orb:begin"](ORB) // the page listens hands-free
  assert.equal(voice.voiceBusy(), true)
  handlers["orb:call"](ORB, "hangup") // the page drops its take on orb:hush and sends nothing
  await flush()
  assert.equal(voice.voiceBusy(), false)
  await calls.poll()
  assert.equal(requests.at(-1).query, "?client=orb", "no busy=1: the next call can ring")
})

test("#2726: closing the orb mid-take or mid-answer leaves it free", async () => {
  await start()
  handlers["orb:begin"](ORB)
  open = false
  await calls.poll() // the next poll sees the orb closed
  assert.equal(voice.voiceBusy(), false)
  // The window's closed event, mid-answer on a call.
  open = true
  await calls.poll()
  await onCall()
  voice.showView({ state: "speaking", text: "…" })
  assert.equal(voice.voiceBusy(), true)
  open = false
  calls.orbClosed()
  assert.equal(voice.voiceBusy(), false)
  assert.equal(posts().at(-1), "/calls/call-1a2b3c4d/hangup")
  open = true
  await calls.poll()
  assert.equal(requests.at(-1).query, "?client=orb")
})

test("#2726: a microphone that failed after begin frees the orb without resting the pill", async () => {
  await start()
  handlers["orb:begin"](ORB)
  const before = shown.length
  handlers["orb:cancel"](ORB, true)
  assert.equal(voice.voiceBusy(), false)
  assert.equal(shown.length, before, "the page's own words stay")
})

test("#2730 S1: cutting into an answer, then a failed microphone, leaves the orb free", async () => {
  await start()
  voice.showView({ state: "speaking", text: "…" }) // an answer plays
  handlers["orb:begin"](ORB) // the owner cuts in
  assert.equal(voice.voiceBusy(), true)
  const before = shown.length
  handlers["orb:cancel"](ORB, true) // the microphone fails
  assert.equal(voice.voiceBusy(), false, "not stuck on speaking")
  assert.equal(shown.length, before, "the page's own words stay")
})

test("#2726: a locked screen is said with every poll", async () => {
  await start()
  locked = true
  await calls.poll()
  assert.equal(requests.at(-1).query, "?client=orb&locked=1")
  locked = false
  await calls.poll()
  assert.equal(requests.at(-1).query, "?client=orb")
})

test("a call answered elsewhere says so and does not start a call", async () => {
  await start()
  daemon.ringing = [ringingCall]
  daemon.answer = false
  await calls.poll()
  handlers["orb:call"](ORB, "answer")
  for (let i = 0; i < 3; i++) await flush()
  assert.ok(!requests.some((r) => r.path === "/ask"))
  assert.equal(last().title, "The call ended")
  assert.equal(last().call, undefined)
})

test("messages from another page are ignored", async () => {
  await start()
  daemon.ringing = [ringingCall]
  await calls.poll()
  handlers["orb:call"]({ sender: "hub" }, "answer")
  await flush()
  assert.ok(!posts().some((p) => p.endsWith("/answer")))
})
