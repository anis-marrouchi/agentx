// The orb's sound cues (resources/orb/orb-cues.js, #2626), run in a Node vm
// with a stand-in for Web Audio that records each note.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import vm from "node:vm"

const source = await readFile(new URL("../resources/orb/orb-cues.js", import.meta.url), "utf8")

function load() {
  const notes = []
  const timers = new Map()
  let ids = 0
  class AudioContext {
    currentTime = 0
    state = "running"
    destination = {}
    createOscillator() {
      const o = { type: "", frequency: {}, connect() {}, start: (t) => (o.at = t), stop: (t) => notes.push({ hz: o.frequency.value, type: o.type, from: o.at, to: t }) }
      return o
    }
    createGain() {
      return { gain: { setValueAtTime() {}, linearRampToValueAtTime(v) { this.peak = v }, exponentialRampToValueAtTime() {} }, connect() {} }
    }
  }
  const window = {}
  const ctx = vm.createContext({
    window,
    AudioContext,
    setTimeout: (fn, ms) => (timers.set(++ids, { fn, ms }), ids),
    clearTimeout: (id) => timers.delete(id),
  })
  vm.runInContext(source, ctx)
  const tick = () => {
    const due = [...timers.entries()]
    due.forEach(([id]) => timers.delete(id))
    due.forEach(([, t]) => t.fn())
    return due.map(([, t]) => t.ms)
  }
  return { cues: window.agentxOrbCues, notes, timers, tick }
}

test("each cue but waiting ends within 300 ms", () => {
  for (const name of ["ready", "sent", "error"]) {
    const c = load()
    c.cues.play(name)
    assert.ok(c.notes.length > 0, name)
    const span = Math.max(...c.notes.map((n) => n.to)) - Math.min(...c.notes.map((n) => n.from))
    assert.ok(span < 0.3, `${name} lasts ${span}s`)
  }
})

test("ready rises, sent falls", () => {
  const r = load()
  r.cues.play("ready")
  assert.ok(r.notes[0].hz < r.notes[1].hz)
  const s = load()
  s.cues.play("sent")
  assert.ok(s.notes[0].hz > s.notes[1].hz)
})

test("waiting repeats until told to stop, as one loop", () => {
  const c = load()
  c.cues.wait(true)
  c.cues.wait(true)
  assert.equal(c.timers.size, 1)
  c.tick()
  c.tick()
  assert.equal(c.notes.length, 2)
  c.cues.wait(false)
  assert.equal(c.timers.size, 0)
  assert.deepEqual(c.tick(), [])
})

test("#2731: waiting never loops without end: it goes quiet after two minutes until the next wait", () => {
  const c = load()
  c.cues.wait(true)
  for (let i = 0; i < 200; i++) c.tick()
  assert.equal(c.notes.length, 75, "75 notes, 1.6 s apart")
  assert.equal(c.timers.size, 0)
  c.cues.wait(true) // the pill shows the agent's words again: still the same wait
  assert.equal(c.timers.size, 0)
  c.cues.wait(false)
  c.cues.wait(true) // a new wait
  assert.equal(c.timers.size, 1)
})

test("turned off: no cue plays and waiting stops", () => {
  const c = load()
  c.cues.wait(true)
  c.cues.enable(false)
  assert.equal(c.timers.size, 0)
  c.cues.play("ready")
  c.cues.wait(true)
  assert.equal(c.notes.length, 0)
  c.cues.enable(true)
  c.cues.play("ready")
  assert.equal(c.notes.length, 2)
})
