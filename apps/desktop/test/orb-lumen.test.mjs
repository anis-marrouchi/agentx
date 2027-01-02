// Each answer is heard once: src/orb-voice.ts with Lumen beside it, against a
// fake dashboard. Lumen's own link is tested in lumen.test.mjs.
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const handlers = {}
const electronPath = require.resolve("electron")
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { ipcMain: { on: (ch, fn) => (handlers[ch] = fn), handle() {} } } }
const voice = require("../dist/orb-voice.js")

const ORB = { sender: "orb" }
let sent
let told
let thread
let see // whether Lumen can show a drawing
let posted // the body of each question
let answer // the assistant row the question gets
let late // what Lumen answers to a drawing after the start
let moment // what the drawing they play with shows
let say // what Lumen answers to "may the orb say this?"

const reply = (body) => ({ ok: true, status: 200, headers: { get: (k) => (k.toLowerCase() === "content-type" ? "application/json" : null) }, json: async () => body, text: async () => "", arrayBuffer: async () => new ArrayBuffer(4) })
globalThis.fetch = async (url, init = {}) => {
  const key = `${init.method || "GET"} ${new URL(url).pathname}`
  const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined
  if (key === "GET /api/agents") return reply([{ id: "secretary", name: "Secretary" }])
  if (key === "POST /api/assistant/voice/transcribe") return reply({ text: "What is on today?" })
  if (key === "GET /api/assistant/thread") return reply({ messages: thread })
  if (key === "POST /api/assistant") {
    posted.push(body)
    thread.push({ role: "user", content: body.message }, answer)
    return reply({ threadId: "thread-1" })
  }
  if (key.endsWith("/voice/speak")) return reply({ text: body.text })
  return reply({})
}

const lumen = {
  draws: () => see,
  moment: () => moment,
  drawing: (draw) => (told.push(["drawing", draw]), late),
  turn: async (text) => (told.push(["turn", text]), say),
  started: (text, draw) => told.push(draw ? ["started", text, draw] : ["started", text]),
  ended: () => told.push(["ended"]),
  hush: () => told.push(["hush"]),
}
voice.setupOrbVoice({ base: "http://127.0.0.1:18801", daemonUrl: "http://127.0.0.1:18800", agent: () => "", isOrb: (e) => e === ORB, show: () => {}, send: (ch, ...a) => sent.push([ch, ...a]), log: () => {}, sleep: async () => {}, lumen })

const settle = async (until) => {
  for (let i = 0; i < 200 && !until(); i++) await new Promise((r) => setTimeout(r, 10))
}
const plays = () => sent.filter(([ch]) => ch === "orb:play").length
const names = () => told.map(([n]) => n)
const ask = () => handlers["orb:final"](ORB, new ArrayBuffer(8), "audio/webm", 2_000)

beforeEach(() => {
  sent = []
  told = []
  thread = []
  posted = []
  answer = { role: "assistant", status: "done", content: "Two meetings." }
  see = false
  late = true
  say = true
  moment = ""
})

test("an answer the orb says is told to Lumen as it starts and ends", async () => {
  ask()
  await settle(() => plays())
  assert.equal(plays(), 1)
  assert.deepEqual(told.at(-1), ["turn", "Two meetings."])
  handlers["orb:playing"](ORB)
  assert.deepEqual(told.at(-1), ["started", "Two meetings."])
  handlers["orb:played"](ORB)
  assert.deepEqual(told.at(-1), ["ended"])
})

test("an answer Lumen has said is not said by the orb", async () => {
  say = false
  ask()
  await settle(() => names().includes("turn"))
  await new Promise((r) => setTimeout(r, 100))
  assert.ok(names().includes("turn"))
  assert.equal(plays(), 0)
})

test("talking over an answer cuts it in Lumen too", async () => {
  ask()
  await settle(() => plays())
  handlers["orb:playing"](ORB)
  told = []
  handlers["orb:begin"](ORB)
  assert.ok(names().includes("hush"))
  handlers["orb:playing"](ORB) // late, from the dropped answer
  assert.ok(!names().includes("started"))
})

// --- The drawing of a spoken answer (#3967) ---

const DRAW = [{ kind: "steps", items: [{ t: "One", at: "Two" }, { t: "Two", at: "meetings" }] }]

test("a drawing is asked for only when Lumen can show it", async () => {
  ask()
  await settle(() => plays())
  assert.equal(posted[0].draws, undefined)
  see = true
  ask()
  await settle(() => posted.length > 1)
  assert.equal(posted[1].draws, true)
})

test("a drawing that is there with the words starts with them", async () => {
  answer.draw = DRAW
  ask()
  await settle(() => plays())
  handlers["orb:playing"](ORB)
  assert.deepEqual(told.at(-1), ["started", "Two meetings.", DRAW])
})

test("the words are said before the drawing is written, which follows them", async () => {
  Object.assign(answer, { status: "pending", whole: true })
  ask()
  await settle(() => plays())
  handlers["orb:playing"](ORB)
  assert.deepEqual(told.at(-1), ["started", "Two meetings."])
  Object.assign(answer, { status: "done", whole: undefined, draw: DRAW })
  await settle(() => names().includes("drawing"))
  assert.deepEqual(told.at(-1), ["drawing", DRAW])
  assert.equal(plays(), 1)
})

test("a drawing that comes before the sound waits for it", async () => {
  Object.assign(answer, { status: "pending", whole: true })
  ask()
  await settle(() => plays())
  Object.assign(answer, { status: "done", whole: undefined, draw: DRAW })
  await new Promise((r) => setTimeout(r, 700))
  assert.ok(!names().includes("drawing"))
  handlers["orb:playing"](ORB)
  assert.deepEqual(told.at(-1), ["started", "Two meetings.", DRAW])
})

test("the next question drops the drawing of the last answer", async () => {
  Object.assign(answer, { status: "pending", whole: true })
  ask()
  await settle(() => plays())
  handlers["orb:playing"](ORB)
  handlers["orb:begin"](ORB)
  Object.assign(answer, { status: "done", whole: undefined, draw: DRAW })
  await new Promise((r) => setTimeout(r, 700))
  assert.ok(!names().includes("drawing"))
})

test("an answer that went on after all is said after the first words", async () => {
  Object.assign(answer, { status: "pending", whole: true })
  ask()
  await settle(() => plays())
  handlers["orb:playing"](ORB)
  Object.assign(answer, { status: "done", whole: undefined, content: "Three meetings." })
  await new Promise((r) => setTimeout(r, 700))
  assert.equal(plays(), 1)
  handlers["orb:played"](ORB)
  await settle(() => plays() > 1)
  assert.equal(plays(), 2)
})

test("an answer that goes on is not said again from the start; its drawing goes to the words being said", async () => {
  Object.assign(answer, { status: "pending", whole: true })
  ask()
  await settle(() => plays())
  handlers["orb:playing"](ORB)
  Object.assign(answer, { status: "done", whole: undefined, content: "Two meetings.\n\nEnjoy them.", draw: DRAW })
  await settle(() => names().includes("drawing"))
  assert.deepEqual(told.at(-1), ["drawing", DRAW])
  handlers["orb:played"](ORB)
  await settle(() => plays() > 1)
  handlers["orb:playing"](ORB)
  assert.deepEqual(told.at(-1), ["started", "Enjoy them."])
})

// --- A drawing that is played with (#3980) ---

test("a question goes with what the drawing shows, and without one it goes as before", async () => {
  ask()
  await settle(() => plays())
  assert.equal(posted[0].context, undefined)
  moment = "The ball is rolling down."
  ask()
  await settle(() => posted.length > 1)
  assert.deepEqual(posted[1].context, { drawing: "The ball is rolling down." })
})

test("Why? pressed beside the drawing is asked and answered aloud", async () => {
  moment = "The ball is rolling down."
  await voice.askWhy()
  await settle(() => plays())
  assert.equal(posted.length, 1)
  assert.deepEqual([posted[0].message, posted[0].spoken, posted[0].context], ["Why?", true, { drawing: moment }])
  assert.equal(plays(), 1)
})

test("Explain pressed beside a part of a drawing is asked and answered aloud (#3993)", async () => {
  moment = "The ball is rolling down."
  await voice.askWhy(true)
  await settle(() => plays())
  assert.equal(posted.length, 1)
  assert.deepEqual([posted[0].message, posted[0].spoken, posted[0].context], ["Explain this.", true, { drawing: moment }])
  assert.equal(plays(), 1)
})
