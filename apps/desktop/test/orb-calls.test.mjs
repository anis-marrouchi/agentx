// Agent calls on the orb (#2523 item 0, 0f): src/orb-calls.ts against a fake
// daemon, with a stand-in for Electron's ipcMain. Run with `npm test`.
import { test, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { EventEmitter } from "node:events"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"

// Electron is not running here: hand the compiled modules a stand-in.
const require = createRequire(import.meta.url)
const handlers = {}
const invokers = {}
const ipcMain = { on: (ch, fn) => (handlers[ch] = fn), handle: (ch, fn) => (invokers[ch] = fn) }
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
  if (u.pathname === "/calls/ringing") return reply(200, { calls: daemon.ringing, ringSound: daemon.ringSound ?? "NoSuchSound", ringSeconds: 30 })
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

async function start(extra = {}) {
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
    ...extra,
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

test("#2854: the seconds since the last input are said with every poll", async () => {
  await start({ idleSeconds: () => 75.4 })
  await calls.poll()
  assert.equal(requests.at(-1).query, "?client=orb&idle=75")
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

// req-01M8R223P80M9HCC81BYYAEPJ1: an agent's call takes the live path, as a
// talk the owner starts does, so the owner can cut in.
function fakeLive(opens) {
  const live = { started: [], stops: 0, ended: null }
  live.start = async (call, ended) => {
    live.started.push(call)
    live.ended = ended
    return opens
  }
  live.stop = () => live.stops++
  return live
}

async function answerLive(live, call = ringingCall) {
  daemon.ringing = [call]
  await start({ live })
  await calls.poll()
  handlers["orb:call"](ORB, "answer")
  for (let i = 0; i < 50 && !live.started.length; i++) await flush()
  for (let i = 0; i < 5; i++) await flush()
}

test("live: an answered call opens the live talk with the calling agent; no /ask turn", async () => {
  const live = fakeLive(true)
  await answerLive(live)
  assert.deepEqual(posts(), ["/calls/call-1a2b3c4d/answer"])
  assert.deepEqual(live.started, [{ id: "call-1a2b3c4d", agentId: "secretary" }])
  // On the call: a second call does not ring, and Hang up ends the talk too.
  daemon.ringing = [{ ...ringingCall, id: "call-other" }]
  await calls.poll()
  assert.equal(requests.at(-1).query, "?client=orb&busy=1")
  handlers["orb:call"](ORB, "hangup")
  await flush()
  assert.equal(live.stops, 1)
  assert.equal(posts().at(-1), "/calls/call-1a2b3c4d/hangup")
})

test("live: a talk that does not open goes turn by turn with the opener, as before", async () => {
  const live = fakeLive(false)
  await answerLive(live)
  assert.equal(live.started.length, 1)
  assert.deepEqual(posts().slice(0, 3), ["/calls/call-1a2b3c4d/answer", "/ask", "/voice/speak"])
  assert.match(requests.find((r) => r.path === "/ask").body.message, /^\[Call answered\]/)
  handlers["orb:call"](ORB, "hangup")
  await flush()
})

test("live: the owner ends the talk = hang up; a failed talk keeps the call on, listening", async () => {
  let live = fakeLive(true)
  await answerLive(live)
  live.ended(false)
  await flush()
  assert.equal(posts().at(-1), "/calls/call-1a2b3c4d/hangup")

  calls.stopOrbCalls()
  requests = []
  sent = []
  live = fakeLive(true)
  await answerLive(live, { ...ringingCall, id: "call-5e6f7a8b" })
  live.ended(true)
  await flush()
  assert.ok(!posts().some((p) => p.endsWith("/hangup")), "the call goes on")
  assert.deepEqual(sent.at(-1), ["orb:listen"])
  handlers["orb:call"](ORB, "hangup")
  await flush()
  assert.equal(posts().at(-1), "/calls/call-5e6f7a8b/hangup")
})

test("live: orb-live opens the call's talk through the page, on /voice/live?call=", async () => {
  const live = require("../dist/orb-live.js")
  const flow = require("../dist/orb-live-flow.js")
  const realFetch = globalThis.fetch
  const realWs = globalThis.WebSocket
  const sockets = []
  class FakeWs {
    constructor(url) {
      this.url = url
      this.readyState = 1
      this.sentData = []
      sockets.push(this)
    }
    send(d) { this.sentData.push(d) }
    close() { this.readyState = 3 }
  }
  globalThis.WebSocket = FakeWs
  globalThis.fetch = async (url) => (String(url).endsWith("/voice/settings") ? reply(200, { general: { engine: "claude" } }) : reply(404, {}))
  try {
    live.setupOrbLive({ daemonUrl: "http://127.0.0.1:18800", remote: false, isOrb: (e) => e === ORB, send: (ch, ...a) => sent.push([ch, ...a]), log() {} })
    let endedWith = null
    const opening = live.callLive.start({ id: "call-1a2b3c4d", agentId: "secretary" }, (fb) => (endedWith = fb))
    for (let i = 0; i < 5; i++) await flush()
    assert.deepEqual(sent.at(-1), ["orb:live-call"], "the page is asked to open the talk")
    // The page presses for it.
    const pressed = invokers["orb:live-start"](ORB)
    for (let i = 0; i < 10 && !sockets.length; i++) await flush()
    const url = new URL(sockets[0].url)
    assert.equal(url.pathname, "/voice/live")
    assert.equal(url.searchParams.get("call"), "call-1a2b3c4d")
    assert.equal(url.searchParams.get("agent"), "secretary")
    sockets[0].onmessage({ data: JSON.stringify({ type: "ready" }) })
    assert.deepEqual(await pressed, { ok: true })
    assert.equal(await opening, true)
    // The owner presses the orb to end the talk: the call ends too.
    handlers["orb:live-stop"](ORB)
    assert.equal(endedWith, false)
    // A plain press after it talks with the orb's own agent, with no call.
    assert.equal(flow.liveUrlOf("http://127.0.0.1:18800", "pm"), "ws://127.0.0.1:18800/voice/live?agent=pm")
  } finally {
    globalThis.fetch = realFetch
    globalThis.WebSocket = realWs
  }
})

test("#3106: a talk whose socket died with no close event does not block the next press", async () => {
  const live = require("../dist/orb-live.js")
  const realFetch = globalThis.fetch
  const realWs = globalThis.WebSocket
  const sockets = []
  const logs = []
  class FakeWs {
    constructor(url) {
      this.url = url
      this.readyState = 1
      this.sentData = []
      sockets.push(this)
    }
    send(d) { this.sentData.push(d) }
    close() { this.readyState = 3 }
  }
  globalThis.WebSocket = FakeWs
  globalThis.fetch = async (url) => (String(url).endsWith("/voice/settings") ? reply(200, { general: { engine: "claude" } }) : reply(404, {}))
  const open = async () => {
    const n = sockets.length
    const pressed = invokers["orb:live-start"](ORB)
    for (let i = 0; i < 20 && sockets.length === n; i++) await flush()
    sockets.at(-1).onmessage({ data: JSON.stringify({ type: "ready" }) })
    return pressed
  }
  try {
    live.setupOrbLive({ daemonUrl: "http://127.0.0.1:18800", remote: false, isOrb: (e) => e === ORB, send: (ch, ...a) => sent.push([ch, ...a]), log: (m) => logs.push(m) })
    assert.deepEqual(await open(), { ok: true })
    // The socket dies silently: no close, no error, no end. The page shows idle and presses again.
    assert.deepEqual(await open(), { ok: true })
    assert.equal(sockets.length, 2, "a new talk opened")
    assert.equal(sockets[0].readyState, 3, "the old socket is closed")
    assert.ok(logs.some((m) => m.includes("an old talk was still held")))
    assert.ok(!logs.some((m) => m.includes("not used (a live talk")))
    handlers["orb:live-stop"](ORB)
  } finally {
    globalThis.fetch = realFetch
    globalThis.WebSocket = realWs
  }
})

test("#3106: a daemon too busy to answer its voice settings does not make a press do nothing", async () => {
  const live = require("../dist/orb-live.js")
  const realFetch = globalThis.fetch
  const realWs = globalThis.WebSocket
  const sockets = []
  const logs = []
  class FakeWs {
    constructor(url) {
      this.url = url
      this.readyState = 1
      sockets.push(this)
    }
    send() {}
    close() { this.readyState = 3 }
  }
  globalThis.WebSocket = FakeWs
  const timeout = () => Promise.reject(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }))
  try {
    // Never answered: the press says so on the pill instead of going quiet.
    globalThis.fetch = timeout
    live.setupOrbLive({ daemonUrl: "http://127.0.0.1:18800", remote: false, isOrb: (e) => e === ORB, send: (ch, ...a) => sent.push([ch, ...a]), log: (m) => logs.push(m) })
    const r = await invokers["orb:live-start"](ORB)
    assert.equal(r.ok, false)
    assert.match(r.note, /busy/)
    assert.equal(sockets.length, 0)
    // Answered once, then busy: the press uses the last answer and opens the talk.
    globalThis.fetch = async (url) => (String(url).endsWith("/voice/settings") ? reply(200, { general: { engine: "claude" } }) : reply(404, {}))
    live.setupOrbLive({ daemonUrl: "http://127.0.0.1:18800", remote: false, isOrb: (e) => e === ORB, send: (ch, ...a) => sent.push([ch, ...a]), log: (m) => logs.push(m) })
    for (let i = 0; i < 5; i++) await flush()
    globalThis.fetch = timeout
    const pressed = invokers["orb:live-start"](ORB)
    for (let i = 0; i < 20 && !sockets.length; i++) await flush()
    assert.equal(sockets.length, 1, "the talk opens on the last answer")
    sockets[0].onmessage({ data: JSON.stringify({ type: "ready" }) })
    assert.deepEqual(await pressed, { ok: true })
    assert.ok(logs.some((m) => m.includes("using the last answer (claude)")))
    handlers["orb:live-stop"](ORB)
  } finally {
    globalThis.fetch = realFetch
    globalThis.WebSocket = realWs
  }
})

test("#2878: a hang-up the daemon did not take is sent again until it answers", async () => {
  const live = fakeLive(true)
  const waits = []
  let tries = 0
  // A daemon too busy to read it: the first try times out, the second gets a 503.
  const busyFetch = async (url, init = {}) => {
    if (new URL(url).pathname.endsWith("/hangup")) {
      tries++
      requests.push({ method: "POST", path: new URL(url).pathname })
      if (tries === 1) throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" })
      if (tries === 2) return reply(503, { error: "busy" })
      return reply(200, { call: {} })
    }
    return fakeFetch(url, init)
  }
  daemon.ringing = [ringingCall]
  await start({ live, fetch: busyFetch, sleep: async (ms) => { waits.push(ms) } })
  await calls.poll()
  handlers["orb:call"](ORB, "answer")
  for (let i = 0; i < 50 && !live.started.length; i++) await flush()
  handlers["orb:call"](ORB, "hangup")
  for (let i = 0; i < 20 && tries < 3; i++) await flush()
  assert.equal(tries, 3)
  assert.deepEqual(waits, [2_000, 4_000])
  for (let i = 0; i < 5; i++) await flush()
  assert.equal(tries, 3, "a taken hang-up is not sent again")
})

test("#2878: a hang-up the daemon refuses (call already over) is not sent again", async () => {
  const live = fakeLive(true)
  let tries = 0
  const overFetch = async (url, init = {}) => {
    if (new URL(url).pathname.endsWith("/hangup")) { tries++; return reply(409, { error: "call is ended, not answered" }) }
    return fakeFetch(url, init)
  }
  daemon.ringing = [ringingCall]
  await start({ live, fetch: overFetch, sleep: async () => {} })
  await calls.poll()
  handlers["orb:call"](ORB, "answer")
  for (let i = 0; i < 50 && !live.started.length; i++) await flush()
  handlers["orb:call"](ORB, "hangup")
  for (let i = 0; i < 10; i++) await flush()
  assert.equal(tries, 1)
})

test("messages from another page are ignored", async () => {
  await start()
  daemon.ringing = [ringingCall]
  await calls.poll()
  handlers["orb:call"]({ sender: "hub" }, "answer")
  await flush()
  assert.ok(!posts().some((p) => p.endsWith("/answer")))
})

// #2963: the Mac rings with the bundled phone ring, or a system sound by name.
const RESOURCES = fileURLToPath(new URL("../resources", import.meta.url))

/** A stand-in for afplay: records each file played; the test ends or fails each play. */
function fakePlayer() {
  const plays = []
  const playFile = (file) => {
    const c = new EventEmitter()
    c.file = file
    c.killed = false
    c.kill = () => {
      c.killed = true
      c.emit("exit", null, "SIGTERM")
      return true
    }
    plays.push(c)
    return c
  }
  return { plays, playFile }
}

test("#2963: the app ships its phone ring", () => {
  assert.ok(existsSync(`${RESOURCES}/ring/phone.wav`))
})

test("#2963: by default the Mac plays the bundled phone ring, back to back, and stops it at once on answer", async () => {
  const p = fakePlayer()
  daemon.ringSound = "Phone"
  await start({ platform: "darwin", resources: RESOURCES, playFile: p.playFile })
  daemon.ringing = [ringingCall]
  await calls.poll()
  assert.equal(p.plays.length, 1)
  assert.equal(p.plays[0].file, `${RESOURCES}/ring/phone.wav`)
  assert.ok(!sent.some(([ch]) => ch === "orb:ring"), "no page tone")
  // One ring cycle ends: the next starts at once, no gap.
  p.plays[0].emit("exit", 0, null)
  assert.equal(p.plays.length, 2)
  handlers["orb:call"](ORB, "answer")
  assert.equal(p.plays[1].killed, true, "the ring stops at once")
  for (let i = 0; i < 5; i++) await flush()
  assert.equal(p.plays.length, 2, "and does not start again")
  // End the call, so the next test starts free.
  handlers["orb:played"](ORB)
  handlers["orb:call"](ORB, "hangup")
  await flush()
  delete daemon.ringSound
})

test("#2963: decline stops the phone ring at once", async () => {
  const p = fakePlayer()
  daemon.ringSound = "Phone"
  await start({ platform: "darwin", resources: RESOURCES, playFile: p.playFile })
  daemon.ringing = [ringingCall]
  await calls.poll()
  handlers["orb:call"](ORB, "decline")
  assert.equal(p.plays[0].killed, true)
  delete daemon.ringSound
})

test("#2963: a system sound name in calls.ringSound still plays that sound", async () => {
  const p = fakePlayer()
  daemon.ringSound = "Submarine"
  await start({ platform: "darwin", resources: RESOURCES, playFile: p.playFile, exists: () => true })
  daemon.ringing = [ringingCall]
  await calls.poll()
  assert.equal(p.plays.length, 1)
  assert.equal(p.plays[0].file, "/System/Library/Sounds/Submarine.aiff")
  p.plays[0].emit("exit", 0, null)
  assert.equal(p.plays.length, 1, "a short system sound waits for the next 2.5 s beat")
  handlers["orb:call"](ORB, "decline")
  delete daemon.ringSound
})

test("#2963: Web Audio fallback when the ring file is missing, or will not play", async () => {
  // Missing: the page rings with its own tone.
  const p = fakePlayer()
  daemon.ringSound = "Phone"
  await start({ platform: "darwin", resources: "/no/such/folder", playFile: p.playFile })
  daemon.ringing = [ringingCall]
  await calls.poll()
  assert.equal(p.plays.length, 0)
  assert.deepEqual(sent.at(-1), ["orb:ring", true])
  handlers["orb:call"](ORB, "decline")
  assert.deepEqual(sent.at(-1), ["orb:ring", false])
  // There but afplay fails: the page takes over, and the file is not tried again.
  calls.stopOrbCalls()
  sent = []
  await start({ platform: "darwin", resources: RESOURCES, playFile: p.playFile })
  await calls.poll()
  assert.equal(p.plays.length, 1)
  p.plays[0].emit("exit", 1, null)
  assert.deepEqual(sent.at(-1), ["orb:ring", true])
  assert.equal(p.plays.length, 1)
  handlers["orb:call"](ORB, "decline")
  assert.deepEqual(sent.at(-1), ["orb:ring", false])
  delete daemon.ringSound
})
