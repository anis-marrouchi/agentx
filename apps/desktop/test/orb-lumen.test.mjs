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
let say // what Lumen answers to "may the orb say this?"

const reply = (body) => ({ ok: true, status: 200, headers: { get: (k) => (k.toLowerCase() === "content-type" ? "application/json" : null) }, json: async () => body, text: async () => "", arrayBuffer: async () => new ArrayBuffer(4) })
globalThis.fetch = async (url, init = {}) => {
  const key = `${init.method || "GET"} ${new URL(url).pathname}`
  const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined
  if (key === "GET /api/agents") return reply([{ id: "secretary", name: "Secretary" }])
  if (key === "POST /api/assistant/voice/transcribe") return reply({ text: "What is on today?" })
  if (key === "GET /api/assistant/thread") return reply({ messages: thread })
  if (key === "POST /api/assistant") {
    thread.push({ role: "user", content: body.message }, { role: "assistant", status: "done", content: "Two meetings." })
    return reply({ threadId: "thread-1" })
  }
  if (key.endsWith("/voice/speak")) return reply({ text: body.text })
  return reply({})
}

const lumen = {
  turn: async (text) => (told.push(["turn", text]), say),
  started: (text) => told.push(["started", text]),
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
  say = true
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
