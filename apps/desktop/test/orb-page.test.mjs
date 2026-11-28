// The orb page itself (resources/orb/orb.js), run in a Node vm with a small
// stand-in for the DOM, the microphone and the app bridge (#2265 B1, S2, N6).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import vm from "node:vm"

const source = await readFile(new URL("../resources/orb/orb.js", import.meta.url), "utf8")

function el() {
  const e = {
    dataset: {},
    hidden: false,
    textContent: "",
    title: "",
    attrs: {},
    listeners: {},
    setAttribute(k, v) {
      this.attrs[k] = v
    },
    addEventListener(k, fn) {
      this.listeners[k] = fn
    },
    classes: new Set(),
    classList: {
      add(k) {
        this.owner.classes.add(k)
      },
      remove(k) {
        this.owner.classes.delete(k)
      },
    },
    setPointerCapture() {},
    getBoundingClientRect: () => ({ width: 100, height: 100 }),
  }
  e.classList.owner = e
  return e
}

/** Loads the page; the microphone answers only when the test says so. */
function page() {
  const els = {}
  const calls = []
  const on = {}
  const bridge = {}
  for (const k of ["resize", "dragStart", "dragMove", "dragEnd", "begin", "partial", "final", "cancel", "played"]) {
    bridge[k] = (...a) => calls.push([k, ...a])
  }
  for (const k of ["onState", "onTalk", "onPartial", "onPlay"]) bridge[k] = (cb) => (on[k] = cb)
  const mic = { requests: [], stopped: 0 }
  const frames = []
  const recorders = []
  let clock = 1_000_000
  // Timers run only when a test asks (tick), oldest first.
  const timers = new Map()
  let timerIds = 0
  class MediaRecorder {
    constructor(stream) {
      this.stream = stream
      this.mimeType = "audio/webm"
      recorders.push(this)
    }
    start() {}
    stop() {
      this.onstop?.()
    }
  }
  const ctx = {
    window: { agentxOrb: bridge },
    document: {
      getElementById: (id) => (els[id] ||= el()),
      documentElement: { style: { setProperty() {} } },
    },
    navigator: {
      mediaDevices: {
        getUserMedia: () =>
          new Promise((resolve, reject) => {
            const stream = { getTracks: () => [{ stop: () => mic.stopped++ }] }
            mic.requests.push({ grant: () => resolve(stream), deny: (name) => reject(Object.assign(new Error(name), { name })) })
          }),
      },
    },
    location: { search: "" },
    MediaRecorder,
    AudioContext: class {
      createAnalyser() {
        return { fftSize: 512, getByteTimeDomainData() {} }
      }
      createMediaStreamSource() {
        return { connect() {} }
      }
      close() {
        return Promise.resolve()
      }
    },
    requestAnimationFrame: (fn) => frames.push(fn),
    cancelAnimationFrame() {},
    setTimeout: (fn, ms) => {
      timers.set(++timerIds, { fn, ms })
      return timerIds
    },
    clearTimeout: (id) => timers.delete(id),
    Blob,
    URLSearchParams,
    Uint8Array,
    Math,
    Number,
    String,
    Date: { now: () => clock },
  }
  ctx.window.speechSynthesis = undefined
  vm.createContext(ctx)
  vm.runInContext(source, ctx)
  return {
    els,
    ctx,
    state: () => els.stage.dataset.state,
    text: () => els.text.textContent,
    calls,
    on,
    mic,
    recorders,
    /** Runs the meter's next frame (it drives the rolling passes). */
    frame: () => frames.splice(0).forEach((f) => f()),
    later: (ms) => (clock += ms),
    /** Runs the timers set so far (not the ones they set), and says which delays ran. */
    tick: () => {
      const due = [...timers.entries()]
      due.forEach(([id]) => timers.delete(id))
      due.forEach(([, t]) => t.fn())
      return due.map(([, t]) => t.ms)
    },
    timers,
  }
}

const settle = () => new Promise((r) => setImmediate(r))

test("B1: let go before the microphone opened → the orb rests and the turn ends", async () => {
  const p = page()
  p.on.onTalk("start")
  assert.equal(p.state(), "listening")
  assert.equal(p.calls.filter((c) => c[0] === "begin").length, 1)
  p.on.onTalk("stop") // released while the permission prompt is still up
  assert.equal(p.state(), "idle", "rests at once, not stuck on listening")
  p.mic.requests[0].grant() // the person allows the microphone afterwards
  await settle()
  assert.equal(p.state(), "idle")
  assert.equal(p.mic.stopped, 1, "the stream is closed")
  assert.equal(p.recorders.length, 0, "nothing is recorded")
  assert.equal(p.calls.filter((c) => c[0] === "cancel").length, 1, "the turn begun is ended")
  assert.equal(p.calls.filter((c) => c[0] === "final").length, 0)
})

test("B1: pressed again while the microphone still opens → that take goes on", async () => {
  const p = page()
  p.on.onTalk("start")
  p.on.onTalk("stop")
  p.on.onTalk("start")
  assert.equal(p.state(), "listening")
  assert.equal(p.mic.requests.length, 1, "one microphone request, not two")
  p.mic.requests[0].grant()
  await settle()
  assert.equal(p.recorders.length, 1)
  assert.equal(p.calls.filter((c) => c[0] === "cancel").length, 0)
  assert.equal(p.state(), "listening")
})

test("B1: a blocked microphone still says so", async () => {
  const p = page()
  p.on.onTalk("start")
  p.mic.requests[0].deny("NotAllowedError")
  await settle()
  assert.equal(p.state(), "idle")
})

async function recording() {
  const p = page()
  p.on.onTalk("start")
  p.mic.requests[0].grant()
  await settle()
  p.recorders[0].ondataavailable({ data: new Blob(["x"]) })
  return p
}

async function nextPass(p) {
  p.later(2_600)
  p.frame()
  await settle()
  return p.calls.filter((c) => c[0] === "partial").at(-1)
}

test("S2: a dropped pass (null reply) frees the next one; live words come again", async () => {
  const p = await recording()
  const first = await nextPass(p)
  assert.ok(first, "a rolling pass was asked")
  const id1 = first[4]
  assert.equal((await nextPass(p))[4], id1, "one at a time: none while the first runs")
  p.on.onPartial(null, id1) // the app dropped it (another pass was running)
  const second = await nextPass(p)
  assert.notEqual(second[4], id1, "the next pass goes")
  p.on.onPartial("hello there", second[4])
  assert.equal(p.text(), "hello there")
})

test("S2: an answer to an older pass does not free or write over the current one", async () => {
  const p = await recording()
  const first = await nextPass(p)
  p.on.onPartial("old words", first[4] - 1)
  assert.equal(p.text(), "", "not this pass's answer")
  assert.equal((await nextPass(p))[4], first[4], "still waits for its own answer")
})

// #2549: the ring around the orb, or Option/Alt + drag on the orb, only moves it.
const at = (x, y, more = {}) => ({ button: 0, pointerId: 1, screenX: x, screenY: y, ...more })
const named = (p, k) => p.calls.filter((c) => c[0] === k)

test("#2549: a press on the ring moves the orb, even held still, and never talks", () => {
  const p = page()
  const grip = p.els.grip.listeners
  grip.pointerdown(at(100, 100))
  assert.ok(p.els.stage.classes.has("moving"), "the ring shows while moving")
  grip.pointermove(at(100, 101)) // a 1 px move: below the old 4 px threshold
  grip.pointermove(at(160, 140))
  grip.pointerup(at(160, 140))
  assert.deepEqual(named(p, "dragMove").map((c) => c.slice(1)), [[0, 1], [60, 40]])
  assert.equal(named(p, "dragStart").length, 1)
  assert.equal(named(p, "dragEnd").length, 1, "the end saves the place (orb-state.json)")
  assert.ok(!p.els.stage.classes.has("moving"))
  assert.equal(named(p, "begin").length, 0, "no recording")
  assert.equal(p.mic.requests.length, 0)
  assert.equal(p.state(), "idle")
})

test("#2549: the ring moves the orb while the agent speaks, without stopping it", () => {
  const p = page()
  p.on.onState({ state: "speaking" })
  p.els.grip.listeners.pointerdown(at(0, 0))
  p.els.grip.listeners.pointerup(at(0, 0))
  assert.equal(named(p, "cancel").length, 0)
  assert.equal(p.state(), "speaking")
})

test("#2549: Option/Alt + drag on the orb moves it and never talks", () => {
  const p = page()
  const orb = p.els.orb.listeners
  orb.pointerdown(at(10, 10, { altKey: true }))
  orb.pointermove(at(30, 50))
  orb.pointerup(at(30, 50))
  assert.deepEqual(named(p, "dragMove").map((c) => c.slice(1)), [[20, 40]])
  assert.equal(named(p, "dragEnd").length, 1)
  assert.equal(named(p, "begin").length, 0)
})

test("#2549: a plain hold on the orb still talks", async () => {
  const p = page()
  let hold
  p.ctx.setTimeout = (fn) => ((hold = fn), 1)
  p.els.orb.listeners.pointerdown(at(10, 10))
  hold()
  assert.equal(p.state(), "listening")
  assert.equal(named(p, "begin").length, 1)
  p.mic.requests[0].grant()
  await settle()
  p.els.orb.listeners.pointerup(at(10, 10))
  assert.equal(p.state(), "thinking")
  assert.equal(named(p, "dragMove").length, 0)
})

// #2597: the pill reads a long text phrase by phrase, with a fade between.
test("#2597: phrases show one at a time, fade out, and the last one stays", () => {
  const p = page()
  const phrases = [
    { text: "First phrase of the answer.", ms: 1800 },
    { text: "Second phrase of the answer.", ms: 2000 },
    { text: "Last phrase.", ms: 1800 },
  ]
  p.on.onState({ state: "speaking", title: "Coder", text: phrases.map((x) => x.text).join(" "), phrases })
  assert.equal(p.text(), "First phrase of the answer.", "the first phrase, not all at once")
  assert.equal(p.els.pill.hidden, false)
  assert.deepEqual(p.tick(), [1800], "held for its reading time")
  assert.ok(p.els.text.classes.has("fading"), "fades out to make room")
  assert.equal(p.text(), "First phrase of the answer.")
  assert.deepEqual(p.tick(), [220], "the fade")
  assert.equal(p.text(), "Second phrase of the answer.")
  assert.ok(!p.els.text.classes.has("fading"), "fades in")
  p.tick()
  p.tick()
  assert.equal(p.text(), "Last phrase.")
  assert.equal(p.timers.size, 0, "the last phrase stays until the app says otherwise")
})

test("#2597: a new state stops the reading at once", () => {
  const p = page()
  const phrases = [
    { text: "One.", ms: 1800 },
    { text: "Two.", ms: 1800 },
  ]
  p.on.onState({ state: "idle", title: "Not sent", text: "One. Two.", tone: "error", phrases })
  assert.equal(p.text(), "One.")
  p.on.onState({ state: "idle" }) // tapped, or a new turn
  assert.equal(p.text(), "")
  assert.equal(p.els.pill.hidden, true)
  assert.equal(p.timers.size, 0, "no timer of the old reading is left")
  assert.ok(!p.els.text.classes.has("fading"))
})

test("#2597: text without phrases (live words) shows at once, whole", () => {
  const p = page()
  p.on.onState({ state: "thinking", title: "Coder", text: "a short live line" })
  assert.equal(p.text(), "a short live line")
  assert.equal(p.timers.size, 0)
})

// #2597 review: a tap in idle puts away a note being read.
test("#2597: a tap in idle while a note reads puts it away and ends the turn", () => {
  const p = page()
  const phrases = [
    { text: "AgentX is upgrading, back in about 3 minutes.", ms: 1800 },
    { text: "If the restart stops this message, send it again then.", ms: 2600 },
  ]
  p.on.onState({ state: "idle", title: "Coder", text: phrases.map((x) => x.text).join(" "), tone: "notice", phrases })
  assert.equal(p.els.pill.hidden, false)
  p.els.orb.listeners.pointerdown(at(10, 10))
  p.els.orb.listeners.pointerup(at(10, 10))
  assert.equal(p.els.pill.hidden, true, "the note is gone")
  assert.equal(p.text(), "")
  assert.equal(p.timers.size, 0, "no reading or hold timer is left")
  assert.equal(named(p, "cancel").length, 1, "the app clears its rest timer")
  assert.equal(named(p, "begin").length, 0, "a tap never talks")
})

test("#2597: a tap in idle with nothing shown does nothing", () => {
  const p = page()
  p.on.onState({ state: "idle" })
  p.els.orb.listeners.pointerdown(at(10, 10))
  p.els.orb.listeners.pointerup(at(10, 10))
  assert.equal(named(p, "cancel").length, 0)
})

test("#2597: a drag in idle moves the orb and keeps the note", () => {
  const p = page()
  p.on.onState({ state: "idle", title: "Coder", text: "A note.", tone: "notice", phrases: [{ text: "A note.", ms: 1800 }] })
  p.els.orb.listeners.pointerdown(at(10, 10))
  p.els.orb.listeners.pointermove(at(40, 40))
  p.els.orb.listeners.pointerup(at(40, 40))
  assert.equal(p.els.pill.hidden, false)
  assert.equal(named(p, "cancel").length, 0)
})

// #2597 review: cancel() on an older utterance fires its end later; only the
// play now current may report played.
test("#2597: a late end of an older play does not report played", () => {
  const p = page()
  const spoken = []
  const synth = { speak: (u) => spoken.push(u), cancel() {} }
  p.ctx.window.speechSynthesis = synth
  p.ctx.speechSynthesis = synth
  p.ctx.window.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text
    }
  }
  p.ctx.SpeechSynthesisUtterance = p.ctx.window.SpeechSynthesisUtterance
  p.on.onPlay({ text: "older answer" })
  p.on.onPlay({ text: "newer answer" })
  assert.equal(spoken.length, 2)
  spoken[0].onerror() // the cancel of the older one, settling late
  assert.equal(named(p, "played").length, 0, "the older play is not current")
  spoken[1].onend()
  assert.equal(named(p, "played").length, 1)
  spoken[1].onerror() // a second end of the same play
  assert.equal(named(p, "played").length, 1, "reported once")
})
