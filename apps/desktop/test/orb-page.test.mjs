// The orb page itself (resources/orb/orb.js), run in a Node vm with a small
// stand-in for the DOM, the microphone and the app bridge (#2265 B1, S2, N6).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import vm from "node:vm"
import flow from "../dist/orb-live-flow.js"

const { liveView } = flow

const source = await readFile(new URL("../resources/orb/orb.js", import.meta.url), "utf8")
const rules = await readFile(new URL("../resources/orb/orb-shape.js", import.meta.url), "utf8") // the one shape (#3941)

function el() {
  const e = {
    className: "",
    dataset: {},
    hidden: false,
    textContent: "",
    title: "",
    attrs: {},
    listeners: {},
    setAttribute(k, v) {
      this.attrs[k] = v
    },
    removeAttribute(k) {
      delete this.attrs[k]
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
    // Rich text (#2722): the nodes the page put in, and their words.
    nodes: [],
    replaceChildren(...n) {
      this.nodes = n
      this.textContent = n.map((x) => x.textContent).join("")
    },
    getBoundingClientRect: () => ({ width: 100, height: 100, left: 0, top: 0, right: 100, bottom: 100 }),
    // The copy that fades when the words go (#3920), and the tooltip.
    style: { setProperty() {} },
    offsetWidth: 80,
    offsetHeight: 60,
    children: [],
    append() {},
    contains(n) {
      return n === this
    },
    querySelectorAll: () => [],
    after(n) {
      this.next = n
      n.remove = () => (this.next = null)
    },
    closest() {
      return "tip" in this.dataset ? this : null
    },
    matches: () => false,
  }
  e.classList.owner = e
  return e
}

/** Loads the page; the microphone answers only when the test says so. */
function page(opts = {}) {
  let loud = "0" // --level, the loudness the ball follows
  const els = { tip: Object.assign(el(), { hidden: true }), pill: Object.assign(el(), { hidden: true }) }
  // Out of the stage by 30px; drawn (it has a size) until it has faded.
  els.tip.getBoundingClientRect = () => (els.tip.drawn ? { width: 80, left: 10, right: 90, top: -30, bottom: -8 } : { width: 0 })
  els.pill.cloneNode = () => Object.assign(el(), { className: "pill", words: els.text.textContent })
  els.head = Object.assign(el(), { cloneNode: () => el() })
  const calls = []
  const on = {}
  const bridge = {}
  for (const k of ["resize", "dragStart", "dragMove", "dragEnd", "begin", "partial", "final", "cancel", "played", "playing", "mute", "call", "pickAgent", "hold", "go", "hop", "full", "pictureLook", "phrase"]) {
    bridge[k] = (...a) => calls.push([k, ...a])
  }
  for (const k of ["onState", "onTalk", "onPartial", "onPlay", "onSounds", "onRing", "onListen", "onHush", "onMutes", "onPlace", "onOffline", "onPicture", "onPictureSaid", "onPicturePull", "onWriting"]) bridge[k] = (cb) => (on[k] = cb)
  bridge.picture = () => Promise.resolve("")
  // Qwen Live (#2796): only when the test gives the app's answer to a press.
  const audio = { procs: [], sources: [], contexts: [], gains: [] }
  if (opts.liveStart) {
    bridge.liveStart = () => (calls.push(["liveStart"]), opts.liveStart())
    for (const k of ["liveAudio", "liveStop"]) bridge[k] = (...a) => calls.push([k, ...a])
    for (const k of ["onLiveAudio", "onLiveSaid", "onLiveFlush", "onLiveEnd", "onLiveCall"]) bridge[k] = (cb) => (on[k] = cb)
  }
  // The ring tone (#2523, orb-ring.js): on or off, in order.
  const rings = []
  // What the microphone meter reads (#2523 hands-free): see the analyser below.
  const sample = { value: undefined }
  const ringStub = { start: () => rings.push("start"), stop: () => rings.push("stop") }
  bridge.sounds = () => Promise.resolve(true)
  // Words on hover (#3576): only when the test gives the app's setting.
  if (opts.textAlways !== undefined) {
    bridge.textAlways = () => Promise.resolve(opts.textAlways)
    bridge.onTextAlways = (cb) => (on.onTextAlways = cb)
  }
  // The sound cues (#2626): what the page asked for, in order.
  const cues = []
  let waiting = false // what the waiting cue was last told (#2731)
  const cueStub = { play: (n) => cues.push(n), wait: (y) => { waiting = !!y; if (y && cues.at(-1) !== "wait") cues.push("wait") }, enable: (y) => cues.push(y ? "on" : "off") }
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
  const docListeners = {}
  const ctx = {
    window: { innerWidth: 480, innerHeight: 480, agentxOrb: bridge, agentxOrbCues: cueStub, agentxOrbRing: ringStub },
    document: {
      hasFocus: () => opts.hasFocus?.() ?? false,
      getElementById: (id) => (els[id] ||= el()),
      addEventListener: (k, fn) => (docListeners[k] = fn),
      createTextNode: (text) => ({ nodeType: 3, textContent: text }),
      createElement: (tag) => ({
        tagName: tag.toUpperCase(), className: "", dataset: {}, kids: [], listeners: {},
        append(n) { this.kids.push(n) },
        addEventListener(k, fn) { this.listeners[k] = fn },
        get textContent() { return this.kids.map((k) => k.textContent).join("") },
      }),
      documentElement: { style: { setProperty: (name, v) => name === "--level" && (loud = v) } },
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
    location: { search: opts.search ?? "" },
    screen: { availHeight: 870 },
    MediaRecorder,
    AudioContext: class {
      constructor(o) {
        this.sampleRate = o?.sampleRate
        this.currentTime = 0
        this.destination = {}
        this.closed = false
        audio.contexts.push(this)
      }
      createScriptProcessor(size) {
        const proc = { size, connect() {}, disconnect() { this.off = true } }
        audio.procs.push(proc)
        return proc
      }
      createBuffer(_ch, length, rate) {
        const data = new Float32Array(length)
        return { duration: length / rate, getChannelData: () => data }
      }
      createBufferSource() {
        const src = { connect() {}, start(at) { this.at = at }, stop() { this.stopped = true } }
        audio.sources.push(src)
        return src
      }
      createGain() {
        const g = { gain: { value: 1 }, connect() {} }
        audio.gains.push(g)
        return g
      }
      createAnalyser() {
        // Unset: every sample reads 0, the loudest the meter shows. 128 is quiet.
        return { fftSize: 512, getByteTimeDomainData: (buf) => sample.value !== undefined && buf.fill(sample.value) }
      }
      createMediaStreamSource() {
        return { connect() {} }
      }
      close() {
        this.closed = true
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
    Int16Array,
    Float32Array,
    ArrayBuffer,
    Set,
    Math,
    Number,
    String,
    Date: { now: () => clock },
  }
  ctx.window.speechSynthesis = undefined
  vm.createContext(ctx)
  vm.runInContext(rules, ctx)
  vm.runInContext(source, ctx)
  return {
    els,
    ctx,
    docListeners,
    cues,
    waiting: () => waiting,
    rings,
    sample,
    level: () => loud,
    state: () => els.stage.dataset.state,
    text: () => els.text.textContent,
    calls,
    on,
    mic,
    recorders,
    /** Runs the meter's next frame (it drives the rolling passes). */
    frame: () => frames.splice(0).map((f) => f()).length,
    later: (ms) => (clock += ms),
    /** Runs the timers set so far (not the ones they set), and says which delays ran. */
    tick: () => {
      const due = [...timers.entries()]
      due.forEach(([id]) => timers.delete(id))
      due.forEach(([, t]) => t.fn())
      return due.map(([, t]) => t.ms)
    },
    timers,
    audio,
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

test("#2726: a microphone that fails after begin ends the take in the app, quietly", async () => {
  const p = page()
  p.on.onTalk("start")
  p.mic.requests[0].deny("NotAllowedError")
  await settle()
  const cancels = p.calls.filter((c) => c[0] === "cancel")
  assert.equal(cancels.length, 1, "the app clears recording, so agent calls can ring")
  assert.deepEqual(cancels[0], ["cancel", true], "quiet: the page keeps its own words")
  assert.match(p.els.title.textContent, /microphone is blocked/)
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

// #2626: sound cues at the right moments.
test("#2626: ready only once the microphone is open, sent on release, waiting while thinking", async () => {
  const p = page()
  await settle()
  assert.deepEqual(p.cues, ["on"], "the setting is asked at load")
  p.on.onTalk("start")
  assert.ok(!p.cues.includes("ready"), "no ready cue while the microphone still opens")
  p.mic.requests[0].grant()
  await settle()
  assert.equal(p.cues.at(-1), "ready")
  p.on.onTalk("stop")
  assert.deepEqual(p.cues.slice(-2), ["sent", "wait"])
  assert.equal(p.state(), "thinking")
})

test("#2626: a release before the microphone opened plays no cue", async () => {
  const p = page()
  p.on.onTalk("start")
  p.on.onTalk("stop")
  p.mic.requests[0].grant()
  await settle()
  assert.deepEqual(p.cues.filter((c) => c !== "on"), [])
})

test("#2626: an error note plays the error cue once; a blocked microphone too", async () => {
  const p = page()
  p.on.onState({ state: "idle", title: "The agent is offline", tone: "error" })
  p.on.onState({ state: "idle", title: "The agent is offline", tone: "error" })
  assert.equal(p.cues.filter((c) => c === "error").length, 1)
  p.on.onState({ state: "idle", title: "Calm", tone: "notice" })
  assert.equal(p.cues.filter((c) => c === "error").length, 1, "a notice is not an error")
  const q = page()
  q.on.onTalk("start")
  q.mic.requests[0].deny("NotAllowedError")
  await settle()
  assert.ok(q.cues.includes("error"))
})

test("#2731: the waiting sound stops when the pill says AgentX is restarting, and comes back with the answer's wait", () => {
  const p = page()
  p.on.onState({ state: "thinking", title: "Secretary", text: "What is on today?" })
  assert.equal(p.waiting(), true)
  p.on.onState({ state: "thinking", title: "AgentX is restarting", text: "Your question is kept. It is sent when AgentX is back.", tone: "notice" })
  assert.equal(p.waiting(), false, "a calm notice: no waiting sound")
  assert.equal(p.state(), "thinking", "the orb still shows it works, and a tap stops it")
  p.on.onState({ state: "thinking", title: "Secretary", text: "What is on today?" })
  assert.equal(p.waiting(), true)
})

test("#2626: the tray setting reaches the cues", () => {
  const p = page()
  p.on.onSounds(false)
  assert.equal(p.cues.at(-1), "off")
})

// --- Agent calls (#2523 item 0, 0f) ---

const ringingView = { state: "callback", title: "Secretary is calling", text: "The invoice is late." }

test("#2523: a ringing call shows Answer / Later / Decline, and each button tells the app", () => {
  const p = page()
  p.on.onState(ringingView)
  assert.equal(p.state(), "callback")
  assert.equal(p.els.actions.hidden, false)
  assert.equal(p.els["call-actions"].hidden, true)
  for (const action of ["answer", "later", "decline"]) p.els.actions.listeners.click({ target: { dataset: { action } } })
  assert.deepEqual(named(p, "call").map((c) => c[1]), ["answer", "later", "decline"])
})

test("#2523: a tap on the ringing orb answers; a drag does not", () => {
  const p = page()
  p.on.onState(ringingView)
  p.els.orb.listeners.pointerdown(at(10, 10))
  p.els.orb.listeners.pointerup(at(10, 10))
  assert.deepEqual(named(p, "call").map((c) => c[1]), ["answer"])
  assert.equal(p.mic.requests.length, 0, "answering never opens the microphone by itself")
  p.els.orb.listeners.pointerdown(at(10, 10))
  p.els.orb.listeners.pointermove(at(40, 40))
  p.els.orb.listeners.pointerup(at(40, 40))
  assert.equal(named(p, "call").length, 1)
})

test("#2523: the talk key answers a ringing call instead of recording", () => {
  const p = page()
  p.on.onState(ringingView)
  p.on.onTalk("start")
  p.on.onTalk("stop")
  assert.deepEqual(named(p, "call").map((c) => c[1]), ["answer"])
  assert.equal(p.mic.requests.length, 0)
})

test("#2523: the page rings its own tone only when the app says so", () => {
  const p = page()
  p.on.onRing(true)
  p.on.onRing(false)
  assert.deepEqual(p.rings, ["start", "stop"])
})

test("#2523: on a call the pill keeps Hang up, and it tells the app", () => {
  const p = page()
  p.on.onState({ state: "idle", title: "Secretary", text: "On the call.", call: true })
  assert.equal(p.els["call-actions"].hidden, false)
  assert.equal(p.els.actions.hidden, true)
  p.els["call-actions"].listeners.click({ target: { dataset: { action: "hangup" } } })
  assert.deepEqual(named(p, "call").map((c) => c[1]), ["hangup"])
  p.on.onState({ state: "idle" })
  assert.equal(p.els["call-actions"].hidden, true, "no call: no Hang up")
})

async function handsFree() {
  const p = page()
  p.on.onState({ state: "idle", title: "Secretary", text: "On the call.", call: true })
  p.on.onListen()
  assert.equal(p.mic.requests.length, 1, "the agent spoke: the orb listens, no key held")
  p.sample.value = 128 // the room is quiet when the microphone opens
  p.mic.requests[0].grant()
  await settle()
  p.recorders[0].ondataavailable({ data: new Blob(["x"]) })
  return p
}

test("#2523: hands-free, the answer is sent after a quiet moment once speech was heard", async () => {
  const p = await handsFree()
  p.sample.value = 0 // speech
  p.frame()
  p.sample.value = 128 // quiet
  p.later(1_000)
  p.frame()
  assert.equal(named(p, "final").length, 0, "not yet")
  p.later(600)
  p.frame()
  await settle()
  assert.equal(named(p, "final").length, 1, "sent")
  assert.equal(p.state(), "thinking")
})

test("#2523: hands-free, nothing said for 8 s drops the take and sends nothing", async () => {
  const p = await handsFree()
  p.sample.value = 128
  p.later(8_100)
  p.frame()
  await settle()
  assert.equal(named(p, "final").length, 0)
  assert.equal(named(p, "cancel").length, 1, "the app rests the orb on the call")
  assert.equal(p.mic.stopped, 1, "the microphone is closed")
})

test("#2523: hang-up hushes the page: it stops listening, sends nothing, stops the ring", async () => {
  const p = await handsFree()
  p.on.onHush()
  await settle()
  assert.equal(named(p, "final").length, 0)
  assert.equal(p.mic.stopped, 1)
  assert.deepEqual(p.rings, ["stop"])
})

test("#2523: the orb does not start listening hands-free while it is busy", async () => {
  const p = await recording()
  p.on.onListen()
  assert.equal(p.mic.requests.length, 1, "the take going on is the only one")
})

// #2708: a spoken answer's phrases follow the voice, not the reading clock.
const spoken3 = [
  { text: "First phrase of the answer.", ms: 1800 }, // 27 chars
  { text: "Second phrase of the answer.", ms: 2000 }, // 28 chars
  { text: "Last phrase, a bit longer at the end.", ms: 2200 }, // 37 chars
]
const spokenView = { state: "speaking", title: "Coder", text: spoken3.map((x) => x.text).join(" "), phrases: spoken3, voiced: true }

/** A stand-in for the page's <audio>: the test sets duration and currentTime. */
function withAudio(p) {
  const made = []
  p.ctx.URL = { createObjectURL: () => "blob:x", revokeObjectURL() {} }
  p.ctx.Audio = class {
    constructor() {
      this.duration = NaN
      this.currentTime = 0
      made.push(this)
    }
    play() {
      return Promise.resolve()
    }
    pause() {
      this.paused = true
    }
  }
  return made
}

test("#2708: a voiced answer holds its first phrase until the voice starts", () => {
  const p = page()
  p.on.onState(spokenView)
  assert.equal(p.text(), "First phrase of the answer.")
  assert.equal(p.timers.size, 0, "no reading clock runs before the audio")
  p.tick()
  assert.equal(p.text(), "First phrase of the answer.")
})

test("#2708: the phrase follows the audio's currentTime against its duration", () => {
  const p = page()
  const audio = withAudio(p)
  p.on.onState(spokenView)
  p.on.onPlay({ audio: new ArrayBuffer(4), type: "audio/mpeg" })
  const a = audio[0]
  a.duration = 9.2 // 92 chars: 0.1 s a char; phrase 2 starts at 2.7 s, phrase 3 at 5.5 s
  a.onplaying()
  a.currentTime = 1.0
  a.ontimeupdate()
  assert.equal(p.text(), "First phrase of the answer.")
  assert.equal(p.timers.size, 0)
  a.currentTime = 2.6 // a fade (0.22 s) ahead of phrase 2
  a.ontimeupdate()
  assert.ok(p.els.text.classes.has("fading"))
  assert.deepEqual(p.tick(), [220])
  assert.equal(p.text(), "Second phrase of the answer.")
  assert.ok(!p.els.text.classes.has("fading"))
  a.currentTime = 6.0
  a.ontimeupdate()
  p.tick()
  assert.equal(p.text(), "Last phrase, a bit longer at the end.")
})

test("#2708: paused audio holds the phrase; it never goes back", () => {
  const p = page()
  const audio = withAudio(p)
  p.on.onState(spokenView)
  p.on.onPlay({ audio: new ArrayBuffer(4), type: "audio/mpeg" })
  const a = audio[0]
  a.duration = 9.2
  a.onplaying()
  a.currentTime = 3.0
  a.ontimeupdate()
  p.tick()
  assert.equal(p.text(), "Second phrase of the answer.")
  a.onpause()
  assert.equal(p.timers.size, 0, "nothing moves while paused")
  a.currentTime = 0.5 // a seek back
  a.ontimeupdate()
  assert.equal(p.text(), "Second phrase of the answer.")
  assert.ok(!p.els.text.classes.has("fading"))
})

test("#2708: audio with no known duration reads at reading speed from the moment it plays", () => {
  const p = page()
  const audio = withAudio(p)
  p.on.onState(spokenView)
  p.on.onPlay({ audio: new ArrayBuffer(4), type: "audio/mpeg" })
  assert.equal(p.timers.size, 0, "nothing before playing")
  audio[0].onplaying()
  assert.deepEqual([...p.timers.values()].map((t) => t.ms), [1800, 4020])
  // The stand-in clock runs both at once: the newest phrase wins the fade.
  p.tick()
  assert.ok(p.els.text.classes.has("fading"))
  assert.deepEqual(p.tick(), [220], "one fade, not two")
  assert.equal(p.text(), "Last phrase, a bit longer at the end.")
})

test("#2708: a stop or a new state stops the text with the voice", () => {
  const p = page()
  const audio = withAudio(p)
  p.on.onState(spokenView)
  p.on.onPlay({ audio: new ArrayBuffer(4), type: "audio/mpeg" })
  audio[0].onplaying() // no duration: reading-speed timers
  assert.ok(p.timers.size > 0)
  p.on.onState({ state: "idle" })
  assert.equal(p.timers.size, 0)
  assert.equal(p.text(), "")
})

test("#2708: the system voice moves the phrase with the word it says", () => {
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
  p.on.onState(spokenView)
  p.on.onPlay({ text: spokenView.text, system: true })
  const u = spoken[0]
  u.onstart()
  assert.ok(p.timers.size > 0, "reading speed until a word event comes")
  u.onboundary({ charIndex: 10 })
  assert.equal(p.timers.size, 0, "word events take over")
  assert.equal(p.text(), "First phrase of the answer.")
  u.onboundary({ charIndex: 30 })
  p.tick()
  assert.equal(p.text(), "Second phrase of the answer.")
})

test("#2708: notices without a voice keep the #2597 reading speed", () => {
  const p = page()
  p.on.onState({ state: "idle", title: "Coder", text: "x", tone: "notice", phrases: spoken3 })
  assert.deepEqual(p.tick(), [1800])
})

// --- Rich text (#2722) ---

/** The tags around each word run, outside in: "STRONG>EM>#text". */
const shape = (n) => (n.nodeType === 3 ? ["#text"] : n.kids.flatMap((k) => shape(k).map((x) => n.tagName + (n.className ? "." + n.className : "") + ">" + x)))

test("#2722: an answer with spans shows as rich text, built from nodes", () => {
  const p = page()
  const spans = [{ text: "Done: " }, { text: "Export", b: true }, { text: " in " }, { text: "csv.ts", code: true }, { text: ", see " }, { text: "the PR", link: "https://example.com/pull/42" }, { text: "." }]
  p.on.onState({ state: "idle", title: "Coder", text: "Done: **Export** in `csv.ts`, see [the PR](https://example.com/pull/42).", spans })
  assert.equal(p.text(), "Done: Export in csv.ts, see the PR.", "the marks are gone")
  assert.deepEqual(p.els.text.nodes.map((n) => shape(n).join()), ["#text", "STRONG>#text", "#text", "CODE>#text", "#text", "SPAN.md-link>#text", "#text"])
  assert.equal(p.els.text.nodes[5].dataset.tip, "https://example.com/pull/42")
})

test("#2722: bold and italics together nest; a link that is not http stays text", () => {
  const p = page()
  p.on.onState({ state: "idle", text: "x", spans: [{ text: "both", b: true, i: true }, { text: "here", link: "javascript:alert(1)" }] })
  assert.deepEqual(p.els.text.nodes.map((n) => shape(n).join()), ["STRONG>EM>#text", "#text"])
})

test("#2722: raw HTML in a span is text, never markup", () => {
  const p = page()
  p.on.onState({ state: "idle", text: "x", spans: [{ text: "<img src=x onerror=alert(1)>" }] })
  assert.equal(p.els.text.nodes[0].nodeType, 3)
  assert.equal(p.text(), "<img src=x onerror=alert(1)>")
})

test("#2722: phrases with spans read one at a time, rich", () => {
  const p = page()
  const phrases = [
    { text: "First **bold** phrase here.", ms: 1800, spans: [{ text: "First " }, { text: "bold", b: true }, { text: " phrase here." }] },
    { text: "Then `code` comes next.", ms: 1800, spans: [{ text: "Then " }, { text: "code", code: true }, { text: " comes next." }] },
  ]
  p.on.onState({ state: "speaking", title: "Coder", text: "x", phrases })
  assert.equal(p.text(), "First bold phrase here.")
  p.tick()
  p.tick()
  assert.equal(p.text(), "Then code comes next.")
  assert.deepEqual(p.els.text.nodes.map((n) => shape(n).join()), ["#text", "CODE>#text", "#text"])
})

test("#2722: the voice follows the words said, not the marks", () => {
  const p = page()
  const audio = withAudio(p)
  // 10 words-characters each; the first phrase's marks would double its share.
  const phrases = [
    { text: "**aaaaaaaaaa**", ms: 1800, spans: [{ text: "aaaaaaaaaa", b: true }] },
    { text: "bbbbbbbbbb", ms: 1800, spans: [{ text: "bbbbbbbbbb" }] },
  ]
  p.on.onState({ state: "speaking", title: "Coder", text: "x", phrases, voiced: true })
  p.on.onPlay({ audio: new ArrayBuffer(4), type: "audio/mpeg" })
  const a = audio[0]
  a.duration = 2
  a.onplaying()
  a.currentTime = 1.0 // half way: the second phrase (a fade ahead)
  a.ontimeupdate()
  p.tick()
  assert.equal(p.text(), "bbbbbbbbbb")
})

// --- The whole request on hover or focus (#2723) ---

const asked = "Please look at the invoices table and tell me whether the CSV export quotes every field. Also check the tests."
const sent = { state: "thinking", title: "Coder", text: "Also check the tests.", full: asked }

test("#2723: a sent request shows its newest phrase; pointing at it opens all of it", () => {
  const p = page()
  p.on.onState(sent)
  assert.equal(p.text(), "Also check the tests.")
  assert.equal(p.els.text.attrs.tabindex, "0", "reachable from the keyboard")
  assert.equal(p.els.text.attrs["aria-label"], asked, "a screen reader hears all of it")
  p.els.text.listeners.mouseenter()
  assert.equal(p.text(), asked)
  assert.ok(p.els.text.classes.has("is-full"))
  assert.ok(p.calls.some((c) => c[0] === "resize"), "the window grows with it")
  p.els.text.listeners.mouseleave()
  assert.equal(p.text(), "Also check the tests.")
  assert.ok(!p.els.text.classes.has("is-full"))
})

test("#2723: keyboard focus opens it; Escape and Tab away put the phrase back", () => {
  const p = page()
  p.on.onState(sent)
  p.els.text.listeners.focus()
  assert.equal(p.text(), asked)
  let stopped = false
  p.els.text.listeners.keydown({ key: "Escape", preventDefault() {}, stopPropagation() { stopped = true } })
  assert.equal(p.text(), "Also check the tests.")
  assert.ok(stopped, "the Escape does not also stop the turn")
  p.els.text.listeners.focus()
  p.els.text.listeners.blur()
  assert.equal(p.text(), "Also check the tests.")
})

test("#2723: a request that fits in one phrase opens nothing", () => {
  for (const view of [{ state: "thinking", title: "Coder", text: "Hello there." }, { state: "thinking", title: "Coder", text: "Hello there.", full: "Hello there." }]) {
    const p = page()
    p.on.onState(view)
    assert.equal(p.els.text.attrs.tabindex, undefined)
    assert.equal(p.els.text.attrs["aria-label"], undefined)
    p.els.text.listeners.mouseenter()
    assert.equal(p.text(), "Hello there.")
  }
})

test("#2723: the next state (the answer) drops the whole request", () => {
  const p = page()
  p.on.onState(sent)
  p.els.text.listeners.mouseenter()
  p.on.onState({ state: "speaking", title: "Coder", text: "Yes, every field is quoted." })
  assert.equal(p.text(), "Yes, every field is quoted.")
  assert.equal(p.els.text.attrs.tabindex, undefined)
  p.els.text.listeners.mouseenter()
  assert.equal(p.text(), "Yes, every field is quoted.")
})

// --- Qwen Live (#2796 PR 3) ---

test("#2796: with Qwen Live on, a press opens a live talk that streams 16 kHz PCM16 and outlives the release", async () => {
  const p = page({ liveStart: async () => ({ ok: true }) })
  p.on.onTalk("start")
  await settle()
  p.on.onTalk("stop") // let go: the live talk goes on
  p.mic.requests[0].grant()
  await settle()
  assert.equal(p.calls.filter((c) => c[0] === "begin").length, 0, "no turn-by-turn take")
  assert.equal(p.audio.contexts[0].sampleRate, 16000)
  assert.equal(p.audio.contexts[1].sampleRate, 24000)
  const proc = p.audio.procs[0]
  proc.onaudioprocess({ inputBuffer: { getChannelData: () => Float32Array.from([0, 0.5, -1, 2]) } })
  const sent = p.calls.find((c) => c[0] === "liveAudio")
  assert.equal(sent[1].byteLength, 8)
  assert.deepEqual([...new Int16Array(sent[1])], [0, 16383, -32768, 32767], "clipped PCM16")
  p.on.onTalk("start") // the next press ends it
  assert.equal(p.calls.filter((c) => c[0] === "liveStop").length, 1)
  assert.equal(p.mic.stopped, 1)
  assert.ok(proc.off, "the microphone stops feeding the talk")
})

test("#2796: the voice plays in order, and a cut-in drops what is queued", async () => {
  const p = page({ liveStart: async () => ({ ok: true }) })
  p.on.onTalk("start")
  await settle()
  p.mic.requests[0].grant()
  await settle()
  const pcm = new Int16Array(2400) // 100 ms at 24 kHz
  p.on.onLiveAudio(pcm.buffer)
  p.on.onLiveAudio(pcm.buffer)
  const [a, b] = p.audio.sources
  assert.ok(Math.abs(b.at - (a.at + 0.1)) < 1e-9, "the second piece starts where the first ends")
  p.on.onLiveFlush()
  assert.ok(a.stopped && b.stopped)
  p.on.onLiveAudio(pcm.buffer)
  assert.ok(p.audio.sources[2].at < b.at, "after a flush the queue starts again now")
})

test("#2796: the talk ended on the far side: the microphone stops, the app is not told back", async () => {
  const p = page({ liveStart: async () => ({ ok: true }) })
  p.on.onTalk("start")
  await settle()
  p.mic.requests[0].grant()
  await settle()
  p.on.onLiveEnd()
  assert.equal(p.mic.stopped, 1)
  assert.equal(p.calls.filter((c) => c[0] === "liveStop").length, 0)
  assert.ok(p.audio.contexts.every((c) => c.closed))
})

test("#2796: live off or failed while still held: the orb records turn by turn", async () => {
  const p = page({ liveStart: async () => ({ ok: false, note: "" }) })
  p.on.onTalk("start")
  await settle()
  assert.equal(p.calls.filter((c) => c[0] === "begin").length, 1)
  assert.equal(p.state(), "listening")
  assert.equal(p.mic.requests.length, 1)
})

test("#2796: let go while live failed to open: the reason is shown, nothing is recorded", async () => {
  let answer
  const p = page({ liveStart: () => new Promise((r) => (answer = r)) })
  p.on.onTalk("start")
  await settle()
  p.on.onTalk("stop")
  answer({ ok: false, note: "Qwen Live refused the key. I'll carry on turn by turn." })
  await settle()
  assert.equal(p.calls.filter((c) => c[0] === "begin").length, 0)
  assert.equal(p.state(), "idle")
  assert.match(p.text(), /refused the key/)
  p.mic.requests[0].grant() // the microphone opens too late
  await settle()
  assert.equal(p.mic.stopped, 1)
  assert.equal(p.recorders.length, 0)
})

test("#2796 follow-up: with Qwen Live on, one quick tap opens a live talk (no hold)", async () => {
  const p = page({ liveStart: async () => ({ ok: true }) })
  p.ctx.setTimeout = () => 1 // the hold timer never fires: a tap
  p.on.onState({ state: "idle" })
  p.els.orb.listeners.pointerdown(at(10, 10))
  p.els.orb.listeners.pointerup(at(10, 10))
  await settle()
  assert.equal(named(p, "liveStart").length, 1)
  p.mic.requests[0].grant()
  await settle()
  assert.equal(named(p, "begin").length, 0, "no turn-by-turn take")
  assert.equal(p.audio.contexts[0].sampleRate, 16000)
  p.els.orb.listeners.pointerdown(at(10, 10)) // the next tap ends it
  assert.equal(named(p, "liveStop").length, 1)
})

test("#2796 follow-up: with the classic engine a tap still records nothing", async () => {
  const p = page({ liveStart: async () => ({ ok: false, note: "" }) })
  p.ctx.setTimeout = () => 1
  p.on.onState({ state: "idle" })
  p.els.orb.listeners.pointerdown(at(10, 10))
  p.els.orb.listeners.pointerup(at(10, 10))
  await settle()
  p.mic.requests[0].grant()
  await settle()
  assert.equal(named(p, "begin").length, 0)
  assert.equal(p.mic.stopped, 1, "the microphone is closed again")
  assert.equal(p.recorders.length, 0)
  assert.equal(p.state(), "idle")
})

// --- Listening from the press ---

/** A talk that opens when the test says so. */
function slow() {
  const answers = []
  const p = page({ liveStart: () => new Promise((r) => answers.push(r)) })
  return { p, open: (r = { ok: true }) => answers.shift()(r) }
}
const say = (p, v, i = 0) => p.audio.procs[i].onaudioprocess({ inputBuffer: { getChannelData: () => Float32Array.from([v]) } })
const heard = (p) => named(p, "liveAudio").map((c) => new Int16Array(c[1])[0])

test("words said while the talk opens reach it first, in order, and not before it is open", async () => {
  const { p, open } = slow()
  assert.equal(p.mic.requests.length, 0, "no microphone before the press")
  p.on.onTalk("start")
  assert.equal(p.mic.requests.length, 1, "the microphone opens at the press")
  p.mic.requests[0].grant()
  await settle()
  assert.equal(p.cues.at(-1), "ready")
  assert.match(p.text(), /Listening/)
  say(p, -0.25)
  say(p, -0.5)
  p.on.onTalk("stop")
  assert.deepEqual(heard(p), [], "nothing leaves the page while the talk opens")
  open()
  await settle()
  say(p, -1)
  assert.deepEqual(heard(p), [-8192, -16384, -32768])
  assert.equal(p.mic.requests.length, 1)
  assert.equal(p.cues.filter((c) => c === "ready").length, 1)
  assert.equal(p.mic.stopped, 0)
})

test("a second press or Escape while the talk opens cancels it and drops what was heard", async () => {
  const ways = {
    key: (p) => p.on.onTalk("start"),
    press: (p) => p.els.orb.listeners.pointerdown(at(10, 10)),
    escape: (p) => p.els.orb.listeners.keydown({ key: "Escape", preventDefault() {} }),
  }
  for (const [name, cancel] of Object.entries(ways)) {
    const { p, open } = slow()
    p.on.onTalk("start")
    p.mic.requests[0].grant()
    await settle()
    say(p, -0.5)
    p.on.onTalk("stop")
    cancel(p)
    assert.equal(named(p, "liveStop").length, 1, name)
    assert.equal(p.mic.stopped, 1, name)
    assert.equal(p.state(), "idle", name)
    open() // the answer crosses the cancel
    await settle()
    assert.deepEqual(heard(p), [], name)
    assert.equal(named(p, "begin").length, 0, name)
    // The next press is a new talk with none of the old words.
    p.on.onTalk("start")
    p.mic.requests[1].grant()
    await settle()
    open()
    await settle()
    say(p, -1, 1)
    assert.deepEqual(heard(p), [-32768], name)
  }
})

test("cancelled before the microphone opened: it is closed as soon as it does", async () => {
  const { p } = slow()
  p.on.onTalk("start")
  p.on.onTalk("start")
  p.mic.requests[0].grant()
  await settle()
  assert.equal(p.mic.stopped, 1)
  assert.equal(p.audio.procs.length, 0)
  assert.ok(!p.cues.includes("ready"))
})

test("a blocked microphone stops the opening talk and says so", async () => {
  for (const held of [true, false]) {
    const { p, open } = slow()
    p.on.onTalk("start")
    if (!held) p.on.onTalk("stop")
    p.mic.requests[0].deny("NotAllowedError")
    await settle()
    assert.equal(named(p, "liveStop").length, 1)
    open({ ok: false, note: "" }) // what the app answers to that stop
    await settle()
    assert.equal(p.state(), "idle")
    assert.match(p.els.title.textContent, /microphone is blocked/)
    assert.equal(p.mic.requests.length, 1, "not asked twice")
  }
})

test("the talk does not open while still held: the take keeps the words since the press", async () => {
  const { p, open } = slow()
  p.on.onTalk("start")
  p.mic.requests[0].grant()
  await settle()
  p.recorders[0].ondataavailable({ data: new Blob(["first words "]) })
  open({ ok: false, note: "" })
  await settle()
  assert.equal(p.recorders.length, 1, "the same recording goes on")
  assert.equal(p.mic.requests.length, 1)
  p.recorders[0].ondataavailable({ data: new Blob(["and the rest"]) })
  p.on.onTalk("stop")
  await settle()
  assert.equal(Buffer.from(named(p, "final")[0][1]).toString(), "first words and the rest")
  assert.equal(p.mic.stopped, 1)
  assert.deepEqual(heard(p), [])
})

test("let go, then the talk fails to open: the words said go on turn by turn", async () => {
  const { p, open } = slow()
  p.on.onTalk("start")
  p.mic.requests[0].grant()
  await settle()
  p.recorders[0].ondataavailable({ data: new Blob(["open the report"]) })
  p.on.onTalk("stop")
  open({ ok: false, note: "The live link did not open." })
  await settle()
  assert.equal(Buffer.from(named(p, "final")[0][1]).toString(), "open the report")
  assert.equal(p.state(), "thinking")
  assert.equal(p.mic.stopped, 1)
})

test("an agent's call opens the microphone only once its talk is open", async () => {
  const { p, open } = slow()
  p.on.onLiveCall()
  await settle()
  assert.equal(p.mic.requests.length, 0)
  open()
  await settle()
  assert.equal(p.mic.requests.length, 1)
})

test("#2796 follow-up: a drag never opens a live talk", async () => {
  const p = page({ liveStart: async () => ({ ok: true }) })
  p.ctx.setTimeout = () => 1
  p.on.onState({ state: "idle" })
  p.els.orb.listeners.pointerdown(at(10, 10))
  p.els.orb.listeners.pointermove(at(40, 40))
  p.els.orb.listeners.pointerup(at(40, 40))
  await settle()
  assert.equal(named(p, "liveStart").length, 0)
})

// --- Live talk caption and mute (#2838 follow-up, Anis 12-01) ---

async function openTalk(opts = {}) {
  const p = page({ liveStart: async () => ({ ok: true }), ...opts })
  p.on.onTalk("start")
  await settle()
  p.mic.requests[0].grant()
  await settle()
  return p
}

test("#2838: the live hint says listening or speaking and always how to end", async () => {
  const p = await openTalk()
  assert.equal(p.els.hint.hidden, false)
  assert.equal(p.els.status.textContent, "Listening")
  assert.match(p.els.hint.textContent, /^Talk any time; press the orb to end/)
  p.on.onLiveAudio(new Int16Array(2400).buffer)
  assert.equal(p.els.status.textContent, "Speaking")
  assert.match(p.els.hint.textContent, /^Talk to cut in; press the orb to end/)
  p.audio.sources[0].onended()
  assert.equal(p.els.status.textContent, "Listening", "back to listening once the voice ends")
  p.on.onLiveAudio(new Int16Array(2400).buffer)
  p.on.onLiveFlush() // a cut-in
  assert.equal(p.els.status.textContent, "Listening")
  // An agent at work: the app's text and the hint both show.
  p.on.onState({ state: "listening", title: "Agent voice", text: "An agent is on it." })
  assert.equal(p.text(), "An agent is on it.")
  assert.equal(p.els.status.textContent, "Listening")
  p.on.onLiveEnd()
  assert.equal(p.els.hint.hidden, true)
  assert.equal(p.els.status.textContent, "")
})

test("#2950: the words being said show when their audio plays, the hint under them", async () => {
  const p = await openTalk()
  p.on.onLiveSaid("Hi Anis. The release needs your yes.")
  p.on.onLiveAudio(new Int16Array(24000).buffer) // 1 s of voice
  assert.equal(p.text(), "", "not before its audio plays")
  assert.deepEqual(p.tick(), [50], "shown as the audio starts, 50 ms ahead")
  assert.equal(p.text(), "Hi Anis. The release needs your yes.")
  assert.match(p.els.hint.textContent, /^Talk to cut in/, "the hint stays, under the words")
  // The next line waits for the end of the one before it.
  p.on.onLiveSaid("Shall I go on?")
  p.on.onLiveAudio(new Int16Array(2400).buffer)
  assert.deepEqual(p.tick(), [1050])
  assert.equal(p.text(), "Shall I go on?")
  // Audio with no line before it changes nothing on the pill.
  p.on.onLiveAudio(new Int16Array(2400).buffer)
  assert.deepEqual(p.tick(), [])
})

test("#2950: a cut-in drops the words not yet said", async () => {
  const p = await openTalk()
  p.on.onLiveSaid("A line that is never said.")
  p.on.onLiveAudio(new Int16Array(2400).buffer)
  p.on.onLiveFlush()
  p.tick()
  assert.equal(p.text(), "")
  // A line sent with no audio after it is dropped by the cut-in too.
  p.on.onLiveSaid("Nor this one.")
  p.on.onLiveFlush()
  p.on.onLiveAudio(new Int16Array(2400).buffer)
  assert.deepEqual(p.tick(), [])
  assert.equal(p.text(), "")
})

test("#3920: in a live talk the glow is what really happens: listening, speaking while the voice plays", async () => {
  const p = await openTalk()
  assert.deepEqual(look(p), ["listening", "mic"], "live, not playing")
  assert.equal(p.els.orb.dataset.tip, "End the live talk")
  p.on.onLiveAudio(new Int16Array(2400).buffer)
  assert.deepEqual(look(p), ["speaking", "lines"], "live, playing")
  assert.equal(p.els.orb.dataset.tip, "End the live talk")
  p.audio.sources[0].onended()
  assert.deepEqual(look(p), ["listening", "mic"])
  p.on.onLiveAudio(new Int16Array(2400).buffer)
  p.on.onLiveFlush() // a cut-in
  assert.deepEqual(look(p), ["listening", "mic"])
  p.on.onLiveAudio(new Int16Array(2400).buffer)
  p.on.onLiveEnd()
  p.on.onState({ state: "idle" })
  assert.deepEqual(look(p), ["idle", "mic"], "the talk is over")
})

test("#3920: a live talk shows thinking only while an agent run is under way", async () => {
  const p = await openTalk()
  p.on.onState(liveView("Agent voice", 1, "Reading a file"))
  assert.deepEqual(look(p), ["thinking", "mic"])
  p.on.onLiveAudio(new Int16Array(2400).buffer)
  assert.deepEqual(look(p), ["speaking", "lines"], "the voice comes first")
  p.audio.sources[0].onended()
  assert.deepEqual(look(p), ["thinking", "mic"])
  p.on.onState(liveView("Agent voice", 0))
  assert.deepEqual(look(p), ["listening", "mic"])
})

test("#3920: a live talk with the microphone off rests, but still shows the voice and the work", async () => {
  const p = await openTalk()
  off(p, { mic: true })
  assert.deepEqual(look(p), ["idle", "mic"])
  p.on.onLiveAudio(new Int16Array(2400).buffer)
  assert.deepEqual(look(p), ["speaking", "lines"])
  p.audio.sources[0].onended()
  p.on.onState(liveView("Agent voice", 1))
  assert.deepEqual(look(p), ["thinking", "mic"])
  p.on.onState(liveView("Agent voice", 0))
  assert.deepEqual(look(p), ["idle", "mic"])
  off(p, {})
  assert.deepEqual(look(p), ["listening", "mic"])
})

test("#3920: while the voice plays in a live talk the ball follows the voice, not the microphone", async () => {
  const p = await openTalk()
  const level = () => Number(p.level())
  const hear = (v) => p.audio.procs[0].onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(64).fill(v) } })
  hear(0.1)
  assert.ok(level() > 0.3)
  p.sample.value = 128 // the voice is between two words
  p.on.onLiveAudio(new Int16Array(2400).buffer)
  assert.equal(level(), 0)
  hear(0.1)
  assert.equal(level(), 0, "the microphone does not move it")
  p.sample.value = 160
  p.frame()
  assert.equal(level(), 1)
  p.audio.sources[0].onended()
  assert.equal(level(), 0, "quiet again")
})

test("#3920: going idle eases every moving part from where it is; a call shows at once; Reduce Motion eases nothing", () => {
  const p = page()
  const runs = []
  let reduce = false
  const el = { animate: (frames, o) => (runs.push({ frames, o }), { cancel() {} }) }
  p.els.orb.animate = el.animate
  p.ctx.window.matchMedia = () => ({ matches: reduce })
  p.ctx.document.querySelector = () => el
  p.ctx.getComputedStyle = () => ({ transform: "matrix(0, 1, -1, 0, 0, 0)", scale: "1.2", opacity: "0.9" })
  p.on.onState({ state: "speaking", text: "Hi" })
  runs.length = 0
  p.on.onState({ state: "idle" })
  assert.deepEqual(look(p), ["idle", "mic"])
  assert.equal(runs.length, 9, "the sheen, the light, its ring, the colours and each of the five")
  for (const { frames, o } of runs) {
    assert.equal(frames[0].transform, "matrix(0, 1, -1, 0, 0, 0)")
    assert.ok(o.duration > 0 && !("iterations" in o), "it ends")
  }
  runs.length = 0
  p.on.onState({ state: "callback", title: "Ava" })
  assert.equal(runs.length, 0)
  reduce = true
  p.on.onState({ state: "idle" })
  assert.deepEqual(look(p), ["idle", "mic"])
  assert.equal(runs.length, 0)
})

test("#2838: the pill stays up during a live talk even with no text", async () => {
  const p = await openTalk()
  p.on.onState({ state: "listening", title: "", text: "" })
  assert.equal(p.els.pill.hidden, false)
})

test("#3605: with the orb's text on hover, a live talk keeps the pill closed until pointed at", async () => {
  const p = await openTalk({ textAlways: false })
  await settle()
  p.on.onState({ state: "speaking", text: "Clicking Cancel now." })
  assert.equal(p.els.pill.hidden, true, "the setting holds during a live talk: the app beneath stays clear")
  p.els.stage.listeners.mouseenter()
  assert.equal(p.els.pill.hidden, false, "pointed at: the words show")
  p.els.stage.listeners.mouseleave()
  assert.equal(p.els.pill.hidden, true, "the pointer left: back to the orb")
  // A line the agent says (#2950) changes the words but does not open the pill.
  p.on.onLiveSaid("Clicking Cancel now.")
  p.on.onLiveAudio(new Int16Array(2400).buffer)
  p.tick()
  assert.equal(p.text(), "Clicking Cancel now.")
  assert.equal(p.els.pill.hidden, true, "a spoken line keeps the pill closed")
  p.on.onTextAlways(true)
  assert.equal(p.els.pill.hidden, false, "pinned again: the live pill shows as before")
})

test("#2838: Mute sends silence, says so, and Unmute brings the microphone back", async () => {
  const p = await openTalk()
  const proc = p.audio.procs[0]
  const frame = { inputBuffer: { getChannelData: () => Float32Array.from([0.5, -0.5]) } }
  const mark = p.els["mic-mark"]
  mark.listeners.click()
  assert.equal(p.els.status.textContent, "Microphone off")
  assert.match(p.els.hint.textContent, /^AgentX hears nothing; unmute/)
  assert.equal(mark.dataset.tip, "Turn on microphone")
  assert.equal(mark.attrs["aria-pressed"], "true")
  proc.onaudioprocess(frame)
  const muted = p.calls.filter((c) => c[0] === "liveAudio").at(-1)[1]
  assert.deepEqual([...new Int16Array(muted)], [0, 0], "silence of the same length, so the talk goes on")
  // Muted, the voice playing does not change the hint.
  p.on.onLiveAudio(new Int16Array(2400).buffer)
  assert.match(p.els.hint.textContent, /^AgentX hears nothing/)
  p.els.orb.listeners.keydown({ key: "m", preventDefault() {} }) // M toggles too
  assert.equal(mark.dataset.tip, "Mute microphone")
  assert.equal(mark.attrs["aria-pressed"], "false")
  assert.equal(p.els.status.textContent, "Speaking")
  proc.onaudioprocess(frame)
  const heard = p.calls.filter((c) => c[0] === "liveAudio").at(-1)[1]
  assert.deepEqual([...new Int16Array(heard)], [16383, -16384])
  assert.equal(named(p, "liveStop").length, 0, "muting never ends the talk")
})

test("#3941: a press on the ball ends the talk; the microphone stays off until it is turned on", async () => {
  const p = await openTalk()
  p.els["mic-mark"].listeners.click()
  p.els.orb.listeners.pointerdown(at(10, 10))
  p.els.orb.listeners.pointerup(at(10, 10))
  assert.equal(named(p, "liveStop").length, 1)
  assert.equal(p.mic.stopped, 1)
  assert.equal(p.els.hint.hidden, true)
  p.on.onTalk("start")
  await settle()
  p.mic.requests[1].grant()
  await settle()
  assert.equal(p.els.status.textContent, "Microphone off")
  p.els["mic-mark"].listeners.click()
  assert.equal(p.els.status.textContent, "Listening")
  assert.deepEqual(named(p, "mute"), [["mute", "mic", true], ["mute", "mic", false]], "one switch, held by the app")
})

test("#2838: M does nothing outside a live talk", () => {
  const p = page()
  p.els.orb.listeners.keydown({ key: "m", preventDefault() {} })
  assert.equal(p.els.hint.hidden, true)
  assert.equal(p.calls.filter((c) => c[0] === "begin").length, 0)
})

test("#2721: an agent's turn names it on the switch button, not in the plain title", () => {
  const p = page()
  p.on.onState({ state: "speaking", title: "Nadia", text: "Done.", agent: true })
  assert.equal(p.els.who.hidden, false)
  assert.equal(p.els["who-name"].textContent, "Nadia")
  assert.equal(p.els.title.textContent, "", "the name shows once")
  assert.equal(p.els.pill.hidden, false)
})

test("#2721: a note that is not the agent keeps the plain title and no switch", () => {
  const p = page()
  p.on.onState({ state: "speaking", title: "Nadia", text: "Done.", agent: true })
  p.on.onState({ state: "idle", title: "The microphone is blocked", text: "Allow AgentX." })
  assert.equal(p.els.who.hidden, true)
  assert.equal(p.els["who-name"].textContent, "")
  assert.equal(p.els.title.textContent, "The microphone is blocked")
  p.on.onState({ state: "thinking", text: "x", agent: true })
  assert.equal(p.els.who.hidden, true, "no name, no button")
})

test("#2721: one click on the name, or a right-click on the orb, opens the agent list", () => {
  const p = page()
  p.on.onState({ state: "idle", title: "Nadia", text: "Done.", agent: true })
  p.els.who.listeners.click({})
  let prevented = false
  p.els.orb.listeners.contextmenu({ preventDefault: () => (prevented = true) })
  assert.deepEqual(p.calls.filter((c) => c[0] === "pickAgent"), [["pickAgent"], ["pickAgent"]])
  assert.ok(prevented, "no page menu under the agent list")
})

// --- What I asked (#2724 PR 2) ---

const askedOf2724 = { recap: "Check the CSV export quotes every field", words: "Please look at the invoices table and tell me whether the CSV export quotes every field." }
const answer2724 = { state: "speaking", title: "Coder", text: "Yes, every field is quoted.", agent: true, asked: askedOf2724 }

test("#2724: an answer shows the What I asked button; a press shows the recap and the full words", () => {
  const p = page()
  p.on.onState(answer2724)
  assert.equal(p.els.asked.hidden, false)
  assert.notEqual(p.els["asked-panel"]?.hidden, false, "closed until pressed")
  p.els.asked.listeners.click({})
  assert.equal(p.els["asked-panel"].hidden, false)
  assert.equal(p.els["asked-recap"].textContent, askedOf2724.recap)
  assert.equal(p.els["asked-words"].textContent, askedOf2724.words)
  assert.equal(p.els["asked-words"].hidden, false)
  assert.equal(p.els.text.hidden, true, "in place of the answer")
  assert.equal(p.els.asked.attrs["aria-expanded"], "true")
  assert.ok(p.calls.some((c) => c[0] === "resize"), "the window grows with it")
  p.els.asked.listeners.click({})
  assert.equal(p.els["asked-panel"].hidden, true)
  assert.equal(p.els.text.hidden, false)
  assert.equal(p.els.asked.attrs["aria-expanded"], "false")
})

test("#2724: Escape closes it, and does not also stop the turn", () => {
  const p = page()
  p.on.onState(answer2724)
  p.els.asked.listeners.click({})
  let stopped = false
  p.els.asked.listeners.keydown({ key: "Escape", preventDefault() {}, stopPropagation() { stopped = true } })
  assert.equal(p.els["asked-panel"].hidden, true)
  assert.ok(stopped)
})

test("#2724: a request that is its own recap shows it once", () => {
  const p = page()
  p.on.onState({ ...answer2724, asked: { recap: "What is on today?", words: "" } })
  p.els.asked.listeners.click({})
  assert.equal(p.els["asked-recap"].textContent, "What is on today?")
  assert.equal(p.els["asked-words"].hidden, true)
})

test("#2724: no button without a question: notes, live words, thinking", () => {
  const p = page()
  for (const v of [{ state: "thinking", title: "Coder", text: "Writing it down…" }, { state: "idle", title: "Not sent", text: "x", tone: "error" }]) {
    p.on.onState(v)
    assert.equal(p.els.asked.hidden, true)
  }
})

test("#2724: while it is open, the rest after the voice waits until it is closed", () => {
  const p = page()
  p.on.onState(answer2724)
  p.els.asked.listeners.click({})
  p.on.onState({ state: "idle" }) // the voice ended
  assert.equal(p.els.pill.hidden, false, "still there to read")
  assert.equal(p.els["asked-recap"].textContent, askedOf2724.recap)
  p.els.asked.listeners.click({})
  assert.equal(p.els.pill.hidden, true, "the held rest comes on close")
  assert.equal(p.els.asked.hidden, true)
})

test("#2724: any other view replaces it at once: a new turn, a call", () => {
  const p = page()
  p.on.onState(answer2724)
  p.els.asked.listeners.click({})
  p.on.onState({ state: "listening", text: "" })
  assert.equal(p.els["asked-panel"].hidden, true)
  assert.equal(p.els.text.hidden, false)
  assert.equal(p.els.asked.hidden, true)
  p.on.onState(answer2724)
  p.els.asked.listeners.click({})
  p.on.onState({ state: "callback", title: "Nadia is calling", text: "About the invoice." })
  assert.equal(p.els["asked-panel"].hidden, true)
  assert.equal(p.els.stage.dataset.state, "callback")
})

test("#2724: the same answer sent again keeps it open", () => {
  const p = page()
  p.on.onState(answer2724)
  p.els.asked.listeners.click({})
  p.on.onState({ ...answer2724, unread: 1 })
  assert.equal(p.els["asked-panel"].hidden, false)
})

test("#3576: the orb's words show while pointed at; a call and the setting show them by themselves", async () => {
  const p = page({ textAlways: false })
  await settle()
  const pill = () => p.els.pill.hidden
  p.on.onState({ state: "speaking", text: "Done, the file is saved." })
  assert.equal(pill(), true, "an answer waits for the pointer")
  p.els.stage.listeners.mouseenter()
  assert.equal(pill(), false, "pointed at: the words open")
  assert.equal(p.text(), "Done, the file is saved.")
  p.els.stage.listeners.mouseleave()
  assert.equal(pill(), true, "the pointer left: back to the orb")
  p.on.onState({ state: "callback", title: "Hakim is calling" })
  assert.equal(pill(), false, "an agent's call opens by itself")
  p.on.onState({ state: "speaking", text: "On the call.", call: true })
  assert.equal(pill(), false, "a call in progress stays open")
  p.on.onState({ state: "idle" })
  assert.equal(pill(), true, "nothing to show: hidden")
  // Settings › Voice: "Always show the orb's text" on, live.
  p.on.onTextAlways(true)
  p.on.onState({ state: "speaking", text: "Pinned words." })
  assert.equal(pill(), false, "pinned: the words open without the pointer")
  p.on.onTextAlways(false)
  assert.equal(pill(), true, "turned off again: hidden until pointed at")
})

test("#3576: without the app's setting (screenshots, an older app) the words stay pinned", () => {
  const p = page()
  p.on.onState({ state: "speaking", text: "Hello" })
  assert.equal(p.els.pill.hidden, false)
})

// --- The microphone and speaker marks ---

const off = (p, m) => p.on.onMutes({ mic: false, speaker: false, ...m })

test("the marks turn one side off each, and tell the app", () => {
  const p = page()
  p.els["mic-mark"].listeners.click()
  assert.equal(p.els["mic-mark"].attrs["aria-pressed"], "true")
  assert.equal(p.els["mic-mark"].dataset.tip, "Turn on microphone")
  assert.equal(p.els["speaker-mark"].attrs["aria-pressed"], "false")
  p.els["speaker-mark"].listeners.click()
  p.els["mic-mark"].listeners.click()
  assert.deepEqual(named(p, "mute"), [["mute", "mic", true], ["mute", "speaker", true], ["mute", "mic", false]])
  off(p, {}) // the menu turned the speaker on again
  assert.equal(p.els["speaker-mark"].attrs["aria-pressed"], "false")
})

test("microphone off: a press records nothing and says how to turn it on", async () => {
  const p = page()
  off(p, { mic: true })
  p.on.onTalk("start")
  await settle()
  assert.equal(p.mic.requests.length, 0, "the microphone is not even opened")
  assert.equal(named(p, "begin").length, 0)
  assert.equal(p.els.title.textContent, "The microphone is off")
})

test("microphone turned off in a sentence: what was said before is sent", async () => {
  const p = page()
  p.on.onTalk("start")
  p.mic.requests[0].grant()
  await settle()
  off(p, { mic: true })
  await settle()
  assert.equal(named(p, "final").length, 1)
  assert.equal(p.mic.stopped, 1)
  p.on.onTalk("stop")
  await settle()
  assert.equal(named(p, "final").length, 1, "sent once")
})

test("on a call with the microphone off: listening starts when it is turned on", async () => {
  const p = page()
  off(p, { mic: true })
  p.on.onListen()
  await settle()
  assert.equal(p.mic.requests.length, 0)
  off(p, {})
  await settle()
  assert.equal(p.mic.requests.length, 1)
  const q = page()
  off(q, { mic: true })
  q.on.onListen()
  q.on.onHush() // the call ended meanwhile
  off(q, {})
  await settle()
  assert.equal(q.mic.requests.length, 0, "a call that is over does not listen")
})

test("a live talk that opens with the microphone off sends silence only", async () => {
  const p = page({ liveStart: () => Promise.resolve({ ok: true }) })
  off(p, { mic: true })
  p.on.onTalk("start")
  await settle()
  p.mic.requests[0].grant()
  await settle()
  assert.equal(p.els.status.textContent, "Microphone off")
  p.audio.procs[0].onaudioprocess({ inputBuffer: { getChannelData: () => Float32Array.from([0.5]) } })
  assert.deepEqual([...new Int16Array(named(p, "liveAudio").at(-1)[1])], [0])
})

test("speaker off: the answer goes on in time without sound, and comes back", async () => {
  const p = page()
  const audio = withAudio(p)
  off(p, { speaker: true })
  p.on.onPlay({ audio: new ArrayBuffer(4), type: "audio/mpeg" })
  assert.equal(audio[0].muted, true)
  audio[0].onplaying()
  audio[0].onplaying() // after a stall
  assert.equal(named(p, "playing").length, 1, "its start is told once")
  off(p, {})
  assert.equal(audio[0].muted, false)
  assert.equal(audio[0].paused, undefined, "never stopped")
})

test("speaker off in a live talk: its voice has no sound", async () => {
  const p = await openTalk()
  off(p, { speaker: true })
  assert.equal(p.audio.gains[0].gain.value, 0)
  off(p, {})
  assert.equal(p.audio.gains[0].gain.value, 1)
})

test("speaker off: the orb's sounds follow it, and stay off when the menu has them off", async () => {
  const p = page()
  await settle()
  off(p, { speaker: true })
  assert.equal(p.cues.at(-1), "off")
  off(p, {})
  assert.equal(p.cues.at(-1), "on")
  p.on.onSounds(false)
  off(p, { speaker: true })
  off(p, {})
  assert.equal(p.cues.at(-1), "off")
})

test("speaker off while the system's voice speaks: the rest is said from the same word", () => {
  const p = page()
  const spoken = []
  p.ctx.window.speechSynthesis = p.ctx.speechSynthesis = { speak: (u) => spoken.push(u), cancel: () => {} }
  p.ctx.window.SpeechSynthesisUtterance = p.ctx.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text
    }
  }
  p.on.onPlay({ text: "One two three.", system: true })
  spoken[0].onstart()
  spoken[0].onboundary({ charIndex: 4 })
  off(p, { speaker: true })
  assert.deepEqual([spoken[1].text, spoken[1].volume], ["two three.", 0])
  spoken[0].onerror() // the cancelled one, late
  assert.equal(named(p, "played").length, 0)
  spoken[1].onstart()
  spoken[1].onboundary({ charIndex: 4 })
  off(p, {})
  assert.deepEqual([spoken[2].text, spoken[2].volume], ["three.", 1])
  assert.equal(named(p, "playing").length, 1)
  spoken[2].onend()
  assert.equal(named(p, "played").length, 1)
})

// #3920: the light around the ball, and the side of the screen it rests on.
const spot = (side, up, more) => ({ x: side === "left" ? 35 : 445, y: up ? 445 : 35, side, up, area: SCREEN, screen: SCREEN, win: SCREEN, screens: 1, held: false, ...more })
const SCREEN = { x: 0, y: 0, width: 480, height: 480 }
/** Runs the motion to its end, and says how many frames it took. */
function arrive(p) {
  let n = 0
  while (p.frame()) assert.ok(++n < 600, "it comes to rest")
  return n
}
const look = (p) => [p.els.stage.dataset.glow, p.els.stage.dataset.icon]

test("#3920: each status has its glow and its icon", () => {
  const p = page()
  assert.deepEqual(look(p), ["idle", "mic"])
  for (const [view, want] of [
    [{ state: "listening" }, ["listening", "mic"]],
    [{ state: "thinking" }, ["thinking", "mic"]],
    [{ state: "speaking", text: "Hi" }, ["speaking", "lines"]],
    [{ state: "callback", title: "Ava" }, ["callback", "phone"]],
    [{ state: "idle", tone: "error", text: "It failed." }, ["error", "alert"]],
    [{ state: "idle" }, ["idle", "mic"]],
  ]) {
    p.on.onState(view)
    assert.deepEqual(look(p), want)
  }
})

test("#3920: AgentX not answering shows on the resting orb, and goes when it answers", () => {
  const p = page()
  p.on.onOffline(true)
  assert.deepEqual(look(p), ["error", "alert"])
  assert.match(p.els.orb.attrs["aria-label"], /AgentX is not answering/)
  p.on.onState({ state: "thinking" })
  assert.deepEqual(look(p), ["thinking", "mic"], "a turn under way shows its own state")
  p.on.onState({ state: "idle" })
  p.on.onOffline(false)
  assert.deepEqual(look(p), ["idle", "mic"])
  assert.equal(p.els.orb.attrs["aria-label"], "Hold to talk")
})

test("#3920: the page lays itself out for the side it is told", () => {
  const p = page()
  p.on.onPlace(spot("left", false))
  arrive(p)
  assert.equal(p.els.stage.dataset.side, "left")
  assert.equal("up" in p.els.stage.dataset, false)
  p.on.onPlace(spot("right", true))
  arrive(p)
  assert.equal(p.els.stage.dataset.side, "right")
  assert.equal("up" in p.els.stage.dataset, true)
})

test("#3920: the words are put away while the orb is dragged, and come back", () => {
  const p = page()
  p.on.onState({ state: "idle", text: "A note" })
  assert.equal(p.els.pill.hidden, false)
  const orb = p.els.orb.listeners
  orb.pointerdown(at(10, 10))
  orb.pointermove(at(60, 60))
  assert.equal(p.els.pill.hidden, true)
  orb.pointerup(at(60, 60))
  assert.equal(p.els.pill.hidden, false)
})

test("#3920: on macOS pointing at the orb never sizes the window; clicks are taken only on what is drawn", async () => {
  const p = page({ textAlways: false, search: "?room=1" })
  await settle()
  const { listeners } = p.els.stage
  const held = () => p.calls.filter((c) => c[0] === "hold").map((c) => c[1])
  p.on.onPlace(spot("right", true))
  p.on.onState({ state: "idle", text: "The meeting moved to three.", tone: "notice" })
  listeners.mouseenter()
  assert.equal(p.els.pill.hidden, false)
  listeners.mousemove({ target: p.els.orb, buttons: 0 })
  listeners.mousemove({ target: p.els["mic-mark"], buttons: 0 })
  assert.deepEqual(held(), [true], "asked once from the ball to a mark")
  listeners.mouseleave() // what is not drawn is not in the stage
  assert.deepEqual(held(), [true, false])
  assert.equal(p.els.pill.hidden, true)
  arrive(p)
  assert.deepEqual(p.calls.filter((c) => c[0] === "resize"), [])
})

test("#3941: words that are put away go with the shape as a copy; words that come back replace it at once", () => {
  const p = page()
  p.on.onState({ state: "speaking", text: "Done, the file is saved." })
  arrive(p)
  p.on.onState({ state: "idle" })
  const copy = p.els.pill.next
  assert.equal(p.els.pill.hidden, true)
  assert.equal(copy.words, "Done, the file is saved.", "the copy keeps the words")
  assert.equal(copy.inert, true)
  p.frame()
  assert.equal(p.els.pill.next, copy, "while it closes")
  p.on.onState({ state: "speaking", text: "One more thing." })
  assert.equal(p.els.pill.next, null)
  arrive(p)
  const wide = named(p, "resize").at(-1)
  p.on.onState({ state: "idle" })
  p.frame()
  assert.deepEqual(named(p, "resize").at(-1), wide, "the window keeps its room while the shape closes")
  arrive(p)
  assert.equal(p.els.pill.next, null, "gone when it has closed")
  assert.deepEqual(named(p, "resize").at(-1), ["resize", 70, 70], "the window is the ball's then")
})

test("#3920: the pointer leaving makes no copy: the pill itself eases out and can turn round", async () => {
  const p = page({ textAlways: false })
  await settle()
  p.on.onState({ state: "idle", text: "A note" })
  p.els.stage.listeners.mouseenter()
  p.els.stage.listeners.mouseleave()
  assert.equal(p.els.pill.hidden, true)
  assert.equal(p.els.pill.next, undefined)
  assert.equal(p.text(), "A note")
})

test("#3941: a change of mind halfway turns round from where it is, without a jump or a wait", () => {
  const p = page({ textAlways: false })
  p.on.onPlace(spot("right", true))
  arrive(p)
  const width = () => parseFloat(p.els.shape.style.width)
  const seen = [width()]
  const run = (n) => { for (let i = 0; i < n; i++) p.frame(), seen.push(width()) }
  p.els.stage.listeners.mouseenter()
  run(6)
  const turned = width()
  p.els.stage.listeners.mouseleave()
  run(3)
  assert.ok(turned > 50 && turned < 120, `halfway (${turned})`)
  arrive(p)
  assert.equal(width(), 42, "the ball again")
  for (let i = 1; i < seen.length; i++) assert.ok(Math.abs(seen[i] - seen[i - 1]) < 30, `no jump (${seen[i - 1]} to ${seen[i]})`)
})

test("#3941: Reduce motion: each size is there in one frame", () => {
  const p = page({ textAlways: false })
  p.ctx.window.matchMedia = () => ({ matches: true })
  p.on.onPlace(spot("right", true))
  arrive(p)
  p.els.stage.listeners.mouseenter()
  assert.ok(arrive(p) <= 1)
  assert.equal(parseFloat(p.els.shape.style.width), 21 + 101, "the two buttons")
})

test("#3941: the two buttons are in the same place in every state, and never doubled", async () => {
  const p = await openTalk()
  for (const view of [{ state: "listening" }, { state: "speaking", text: "Hi" }, { state: "thinking" }]) {
    p.on.onState(view)
    arrive(p)
    for (const id of ["mic-mark", "speaker-mark"]) {
      assert.equal(p.els[id].style.opacity, 1)
      assert.equal(p.els[id].style.left ?? p.els[id].style.right, undefined, "orb.css alone places them")
    }
  }
})

test("#3941: a picture put away after one talk opens again in the next live talk, and stays away once put away in it", async () => {
  const p = page({ liveStart: async () => ({ ok: true }) })
  p.on.onPlace(spot("right", true))
  const doc = p.ctx.document
  let load
  const make = doc.createElement
  doc.createElement = (tag) => Object.assign(make(tag), { style: {}, isConnected: true, addEventListener: (k, fn) => (load = fn) })
  p.els.pic = el()
  Object.defineProperty(p.els.pic, "firstElementChild", { value: { style: {} } })
  await settle() // the page has asked once if there is a picture
  p.on.onPicture("http://127.0.0.1:1/")
  load()
  p.on.onPictureSaid("new")
  p.els.orb.listeners.pointerdown(at(10, 10))
  p.els.orb.listeners.pointerup(at(10, 10))
  assert.equal(p.els.stage.dataset.size, "orb", "put away at rest")
  p.on.onTalk("start")
  await settle()
  p.mic.requests[0].grant()
  await settle()
  p.on.onPictureSaid("new")
  assert.equal(p.els.stage.dataset.size, "picture", "the next talk shows its words")
  p.on.onPictureSaid("small")
  p.on.onPictureSaid("new")
  assert.notEqual(p.els.stage.dataset.size, "picture", "put away in this talk: it stays away")
})

test("#3941: the picture: asked for, full screen, back, and put away by a tap on the ball", async () => {
  const p = page()
  p.on.onPlace(spot("right", true))
  const doc = p.ctx.document
  let load
  const make = doc.createElement
  doc.createElement = (tag) => Object.assign(make(tag), { style: {}, isConnected: true, addEventListener: (k, fn) => (load = fn) })
  p.els.pic = el()
  Object.defineProperty(p.els.pic, "firstElementChild", { value: { style: {} } })
  p.on.onPictureSaid("new")
  assert.notEqual(p.els.stage.dataset.size, "picture", "nothing to show yet")
  p.on.onPicture("http://127.0.0.1:1/")
  load()
  p.on.onPictureSaid("new")
  assert.equal(p.els.stage.dataset.size, "picture")
  p.on.onPictureSaid("playing")
  assert.equal(p.els.stage.dataset.glow, "speaking", "the ball says what the picture does")
  p.on.onPictureSaid("quiet")
  p.els.grow.listeners.click()
  assert.equal(p.els.stage.dataset.size, "full")
  assert.deepEqual(named(p, "full").at(-1), ["full", true])
  p.docListeners.keydown({ key: "Escape" })
  assert.equal(p.els.stage.dataset.size, "picture", "Escape: one step smaller")
  assert.deepEqual(named(p, "full").at(-1), ["full", false])
  p.els.orb.listeners.pointerdown(at(10, 10))
  p.els.orb.listeners.pointerup(at(10, 10))
  assert.equal(p.els.stage.dataset.size, "orb")
  p.on.onPictureSaid("window")
  p.on.onPicture("")
  assert.equal(p.els.stage.dataset.size, "orb", "Lumen has gone: no picture, no empty frame")
})

/** A page on a large screen with the picture open, at the right side. */
function withPicture(p) {
  const big = { x: 0, y: 0, width: 1440, height: 900 }
  const put = (more) => p.on.onPlace({ x: 1405, y: 800, side: "right", up: true, area: big, screen: big, win: big, screens: 2, held: false, ...more })
  put()
  const doc = p.ctx.document
  let load
  const make = doc.createElement
  doc.createElement = (tag) => Object.assign(make(tag), { style: {}, isConnected: true, addEventListener: (k, fn) => (load = fn) })
  p.els.pic = el()
  Object.defineProperty(p.els.pic, "firstElementChild", { value: { style: {} } })
  p.on.onPicture("http://127.0.0.1:1/")
  load()
  p.on.onPictureSaid("window")
  doc.createElement = make
  arrive(p)
  const box = () => [p.els.shape.style.width, p.els.shape.style.height].map((v) => Math.round(parseFloat(v)))
  return { put, box, moved: () => p.els.stage.style.transform }
}

test("#3941: pulling the picture moves the whole element; it stays open and keeps its size", () => {
  const p = page({ search: "?room=1" })
  const { put, box, moved } = withPicture(p)
  assert.deepEqual(box(), [520, 351])
  p.on.onPicturePull("start", 1200, 600)
  const [, at, pull] = named(p, "dragStart")[0]
  assert.deepEqual([at, pull].map((o) => ({ ...o })), [{ x: 1405, y: 800 }, { x: -205, y: -200, left: -491, right: 29, top: -321.5, bottom: 29 }])
  // The pointer may run ahead of it: the window keeps the clicks until it is let go.
  p.els.stage.listeners.mousemove({ buttons: 0 })
  p.els.stage.listeners.mouseleave()
  assert.deepEqual(named(p, "hold").at(-1), ["hold", true])
  // To the upper left: another half of the screen, and too little room for it there.
  p.on.onPicturePull("move", 500, 100)
  assert.deepEqual(named(p, "dragMove").at(-1), ["dragMove", -700, -500])
  put({ x: 705, y: 300, held: true })
  arrive(p)
  assert.equal(p.els.stage.dataset.size, "picture")
  assert.deepEqual(box(), [520, 351])
  assert.match(moved(), /705px, 300px/)
  put({ x: 250, y: 300, held: true })
  arrive(p)
  assert.deepEqual(box(), [520, 351], "also half over the edge")
  assert.equal(named(p, "hop").length, 0, "the hand is still on this screen")
  p.on.onPicturePull("end")
  assert.equal(named(p, "dragEnd").length, 1)
  assert.deepEqual(named(p, "hold").at(-1), ["hold", false], "the pointer had left")
  put({ x: 35, y: 300, side: "left", up: false })
  arrive(p)
  assert.equal(p.els.stage.dataset.size, "picture")
  assert.deepEqual(box(), [520, 351])
  p.on.onPicturePull("move", 1, 1)
  p.on.onPicturePull("end")
  assert.equal(named(p, "dragMove").length, 1)
  assert.equal(named(p, "dragEnd").length, 1)
})

test("#3941: the window takes the clicks as soon as the pointer is on the picture, and gives them back", () => {
  const p = page({ search: "?room=1" })
  withPicture(p)
  const { stage } = p.els
  const held = () => named(p, "hold").at(-1)?.[1] ?? false
  // Straight onto it: this page hears nothing of the pointer, the frame does.
  p.on.onPictureSaid("over")
  assert.equal(held(), true)
  p.on.onPictureSaid("out")
  assert.equal(held(), false)
  // From the picture to the buttons below it, in either order.
  p.on.onPictureSaid("over")
  stage.listeners.mousemove({ target: p.els.orb, buttons: 0 })
  p.on.onPictureSaid("out")
  assert.equal(held(), true)
  p.on.onPictureSaid("over")
  stage.listeners.mouseleave()
  assert.equal(held(), true, "still on the picture")
  p.on.onPicture("")
  assert.equal(held(), false, "the picture is gone")
  p.on.onPictureSaid("over")
  p.docListeners.mousemove({ target: { tagName: "HTML" }, buttons: 0 })
  assert.equal(held(), false, "the pointer is elsewhere, whatever the frame said")
})

test("#3941: let go over this page and not over the picture, the pull ends too", () => {
  const p = page({ search: "?room=1" })
  withPicture(p)
  p.docListeners.mouseup({})
  assert.equal(named(p, "dragEnd").length, 0)
  p.on.onPicturePull("start", 1200, 600)
  p.docListeners.mouseup({})
  p.on.onPicturePull("end")
  assert.equal(named(p, "dragEnd").length, 1)
})

test("#3941: a live talk goes on while the picture is pulled, and its place is the person's until the talk ends", async () => {
  const p = await openTalk({ search: "?room=1" })
  const { put } = withPicture(p)
  p.on.onPicturePull("start", 1200, 600)
  put({ x: 1300, y: 700, held: true })
  p.on.onLiveSaid("Here is the drawing.")
  arrive(p)
  p.on.onPicturePull("end")
  put()
  arrive(p)
  assert.equal(p.els.stage.dataset.size, "picture")
  assert.equal(named(p, "liveStop").length, 0)
  assert.deepEqual([...p.ctx.window.agentxElement({ at: { side: "left" } }).changed], ["place kept: the person chose it"])
})

test("#3941: let go over the edge of its side, the picture glides back open", () => {
  const p = page({ search: "?room=1" })
  const { put, box } = withPicture(p)
  p.on.onPicturePull("start", 1200, 600)
  put({ x: 1600, y: 800, held: true })
  arrive(p)
  p.on.onPicturePull("end")
  put()
  for (let n = 0; p.frame(); n++) {
    assert.ok(n < 600)
    assert.ok(box()[0] > 500, "it never closes on the way")
  }
  assert.match(p.els.stage.style.transform, /1405px, 800px/)
})

test("#3941: pulled to another screen, the window follows the hand", () => {
  const p = page({ search: "?room=1" })
  const { put } = withPicture(p)
  p.on.onPicturePull("start", 1000, 600) // the hand is 405 px left of the ball
  put({ x: 1700, y: 800, held: true })
  arrive(p)
  assert.equal(named(p, "hop").length, 0, "the ball is over there, the hand is not")
  put({ x: 1900, y: 800, held: true })
  arrive(p)
  assert.equal(named(p, "hop").length, 1)
})

test("#3941: full screen is not pulled, and a picture that goes away ends the pull", () => {
  const p = page({ search: "?room=1" })
  const { put } = withPicture(p)
  p.on.onPictureSaid("full")
  arrive(p)
  p.on.onPicturePull("start", 700, 400)
  p.on.onPicturePull("move", 800, 400)
  assert.equal(named(p, "dragStart").length + named(p, "dragMove").length, 0)
  p.on.onPictureSaid("window")
  arrive(p)
  p.on.onPicturePull("start", 1200, 600)
  p.on.onPicture("")
  assert.equal(named(p, "dragEnd").length, 1)
  p.on.onPicturePull("end")
  assert.equal(named(p, "dragEnd").length, 1)
  put()
  arrive(p)
  assert.equal(p.els.stage.dataset.size, "orb")
})

// The open picture's window buttons (#3941): each with and without a live talk,
// which never ends by them.
const both = (name, fn) => {
  for (const live of [false, true])
    test(`#3941: ${name}${live ? ", and the live talk goes on" : ""}`, async () => {
      const p = live ? await openTalk({ search: "?room=1" }) : page({ search: "?room=1" })
      await settle()
      const it = withPicture(p)
      await fn(p, it, live)
      assert.equal(named(p, "liveStop").length, 0)
      assert.equal(p.els.stage.dataset.glow, live ? "listening" : "idle")
    })
}

both("the window buttons are in sight while the picture is open, without the pointer on it", (p) => {
  const { frame } = p.els
  for (const size of ["window", "full"]) {
    p.on.onPictureSaid(size)
    arrive(p)
    assert.deepEqual([frame.hidden, frame.style.opacity, frame.style.pointerEvents], [false, 1, "auto"], size)
  }
  p.on.onPictureSaid("small")
  arrive(p)
  assert.equal(frame.hidden, true, "not beside the ball")
})

both("the bar under the picture moves it, a press on it does not", (p, { put, box }) => {
  for (const bar of [p.els.shape.listeners, p.els.line.listeners]) {
    const starts = named(p, "dragStart").length
    const ends = named(p, "dragEnd").length
    const target = { closest: () => null }
    bar.pointerdown(at(1000, 800, { target }))
    bar.pointermove(at(1003, 800))
    assert.equal(named(p, "dragStart").length, starts, "a press that shakes")
    bar.pointermove(at(900, 700))
    assert.equal(named(p, "dragStart").length, starts + 1)
    assert.deepEqual(named(p, "dragMove").at(-1), ["dragMove", -100, -100])
    bar.pointerup(at(900, 700))
    assert.equal(named(p, "dragEnd").length, ends + 1)
    put()
    arrive(p)
    bar.pointerdown(at(1000, 800, { target: { closest: () => p.els.who } }))
    bar.pointermove(at(900, 700))
    assert.equal(named(p, "dragStart").length, starts + 1, "a button in the bar stays a button")
  }
  assert.deepEqual([p.els.stage.dataset.size, ...box()], ["picture", 520, 351])
})

for (const from of ["window", "full"])
  both(`minimize (${from}) gives the ball at once, with the pointer still there, and the picture can come back`, (p, _, live) => {
    p.on.onPictureSaid(from)
    p.on.onPictureSaid("playing")
    p.on.onPictureSaid("over")
    p.els.stage.listeners.mouseenter()
    p.els.shrink.listeners.click()
    assert.equal(p.els.stage.dataset.size, "orb")
    assert.deepEqual(named(p, "hold").at(-1), ["hold", false], "the apps under it get their clicks")
    assert.equal(named(p, "cancel").length, 0, "the voice goes on")
    p.on.onPictureSaid("quiet")
    if (!live) return
    p.els.stage.listeners.mouseenter() // on the ball: the words, and the button that brings it back
    arrive(p)
    assert.deepEqual([p.els.stage.dataset.size, p.els.frame.hidden, p.els.grow.dataset.tip], ["words", false, "Show the picture"])
    p.els.grow.listeners.click()
    assert.equal(p.els.stage.dataset.size, "picture")
  })

both("close puts the picture away until there is a new one or it is opened again", (p, _, live) => {
  p.on.onPictureSaid("playing")
  p.els.shut.listeners.click()
  assert.equal(p.els.stage.dataset.size, "orb")
  assert.equal(named(p, "cancel").length, live ? 0 : 1, "at rest its voice stops too")
  p.on.onPictureSaid("quiet")
  p.els.stage.listeners.mouseenter()
  arrive(p)
  assert.equal(p.els.frame.hidden, true, "nothing to bring back")
  assert.notEqual(p.ctx.window.agentxElement({ size: "picture" }).changed.length, 0)
  p.on.onPictureSaid("new")
  assert.equal(p.els.stage.dataset.size === "picture", !live, "in the same talk it stays away")
  p.els.shut.listeners.click()
  p.on.onPictureSaid("window")
  assert.equal(p.els.stage.dataset.size, "picture", "Open Lumen")
})

both("Escape makes the picture one step smaller each time", (p) => {
  p.on.onPictureSaid("full")
  for (const size of ["picture", "orb"]) {
    p.docListeners.keydown({ key: "Escape" })
    assert.equal(p.els.stage.dataset.size, size)
  }
})

/** Escape with the ball focused, as in the browser: the ball hears it first, then the document. */
function escapeOnBall(p, repeat = false) {
  const e = { key: "Escape", repeat, defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
  p.els.orb.listeners.keydown(e)
  p.docListeners.keydown(e)
}

both("Escape on the focused ball makes the picture one step smaller too", (p) => {
  p.on.onPictureSaid("full")
  for (const size of ["picture", "orb"]) {
    escapeOnBall(p)
    assert.equal(p.els.stage.dataset.size, size)
    escapeOnBall(p, true)
    assert.equal(p.els.stage.dataset.size, size, "a key held down is one press")
  }
})

test("#3941: with no picture open, Escape on the focused ball ends the live talk", async () => {
  const p = await openTalk({ search: "?room=1" })
  await settle()
  withPicture(p)
  escapeOnBall(p)
  assert.equal(named(p, "liveStop").length, 0)
  escapeOnBall(p)
  assert.equal(named(p, "liveStop").length, 1)
})

test("#3941: the words on what is pointed at show in the bar: at once while it is free, after a rest over other words", () => {
  const p = page({ textAlways: false })
  const { tip, orb, stage } = p.els
  const { mouseover, mouseleave, pointerdown, focusin } = stage.listeners
  const mark = p.els["mic-mark"]
  mouseover({ target: orb, buttons: 0 })
  assert.equal(tip.hidden, false, "nothing is there to read: at once")
  assert.equal(tip.textContent, "Hold to talk")
  mouseover({ target: stage, buttons: 0 })
  assert.equal(tip.hidden, false, "the gap between two of them")
  mouseover({ target: mark, buttons: 0 })
  assert.equal(tip.textContent, "Mute microphone")
  pointerdown()
  assert.equal(tip.hidden, true, "a press puts it away")
  mouseleave()
  p.tick()
  // Words are open: the bar says who talks.
  p.on.onTextAlways(true)
  p.on.onState({ state: "idle", text: "A note" })
  mouseover({ target: mark, buttons: 0 })
  assert.equal(tip.hidden, true)
  p.tick()
  assert.equal(tip.hidden, false)
  mouseleave()
  p.tick()
  assert.equal(tip.hidden, true)
  mouseover({ target: orb, buttons: 0 })
  mouseleave()
  p.tick()
  assert.equal(tip.hidden, true, "a pointer that only passed shows none")
  focusin({ target: Object.assign(mark, { matches: () => true }) })
  assert.equal(tip.hidden, false, "the Tab key: at once")
})

test("#3941: the window grows before the shape does, and shrinks once the shape has", () => {
  const p = page({ textAlways: false })
  p.on.onPlace(spot("right", true))
  arrive(p)
  const last = () => named(p, "resize").at(-1)
  assert.deepEqual(last(), ["resize", 70, 70])
  p.els.stage.listeners.mouseenter()
  p.els.stage.listeners.mouseover({ target: p.els.orb, buttons: 0 })
  const open = last()
  assert.ok(open[1] > 200 && open[2] === 70, `at once (${open})`)
  arrive(p)
  p.els.stage.listeners.mouseleave()
  p.tick()
  p.frame()
  assert.ok(last()[1] > 70, "still closing")
  arrive(p)
  assert.deepEqual(last(), ["resize", 70, 70])
})

// #3941, rules 4 and 5: out of the way of the text cursor and of typing.
const noted = () => {
  const p = page({ textAlways: true, search: "?room=1" })
  p.on.onPlace(spot("right", true))
  p.on.onState({ state: "idle", text: "The meeting moved to three.", tone: "notice" })
  arrive(p)
  return p
}
const shows = (p) => [p.els.pill.hidden ? "ball" : "words", p.els.stage.dataset.side]
const beside = { x: 350, y: 440, width: 2, height: 18 } // where the words stand
const moves = (p) => p.calls.filter((c) => ["go", "dragStart", "dragEnd", "hop"].includes(c[0]))

test("#3941: when the person types it becomes the ball, and comes back when they stop", async () => {
  const p = noted()
  await settle()
  assert.deepEqual(shows(p), ["words", "right"])
  p.on.onWriting({ typing: true, caret: null })
  arrive(p)
  assert.deepEqual(shows(p), ["ball", "right"])
  p.on.onState({ state: "idle", text: "Another note.", tone: "notice" })
  arrive(p)
  assert.deepEqual(shows(p), ["ball", "right"], "news waits until they stop")
  p.on.onWriting({ typing: false, caret: null })
  arrive(p)
  assert.deepEqual(shows(p), ["words", "right"])
})

test("#3941: words that would cover the text cursor go to the other side, and back; no place is saved", async () => {
  const p = noted()
  await settle()
  p.on.onWriting({ typing: false, caret: beside })
  arrive(p)
  assert.deepEqual(shows(p), ["words", "left"])
  p.on.onWriting({ typing: false, caret: null })
  arrive(p)
  assert.deepEqual(shows(p), ["words", "right"])
  assert.deepEqual(moves(p), [])
})

test("#3941: typing into the orb itself changes nothing", async () => {
  const p = page({ textAlways: true, search: "?room=1", hasFocus: () => true })
  await settle()
  p.on.onPlace(spot("right", true))
  p.on.onState({ state: "idle", text: "A note", tone: "notice" })
  arrive(p)
  p.on.onWriting({ typing: true, caret: beside })
  arrive(p)
  assert.deepEqual(shows(p), ["words", "right"])
})

test("#3941: a call is shown also while the person types", async () => {
  const p = noted()
  await settle()
  p.on.onWriting({ typing: true, caret: null })
  arrive(p)
  p.on.onState({ state: "callback", title: "Ava" })
  arrive(p)
  assert.deepEqual(shows(p), ["words", "right"])
})

test("#3941: under the pointer it does not change side", async () => {
  const p = noted()
  await settle()
  p.els.stage.listeners.mouseenter()
  p.on.onWriting({ typing: false, caret: beside })
  arrive(p)
  assert.equal(shows(p)[1], "right")
})

test("#3941: a press on an orb that stepped aside says so, and where it stands", async () => {
  const p = noted()
  await settle()
  p.on.onWriting({ typing: false, caret: beside })
  arrive(p)
  p.els.grip.listeners.pointerdown(at(100, 100))
  assert.deepEqual({ ...named(p, "dragStart")[0][1] }, { x: 35, y: 445, aside: true })
})

// The words the voice says now, for the thing they name on the screen (#3942).
const phrases = (p) => named(p, "phrase").map(([, text]) => text)
/** An answer playing as audio, at its first phrase. */
function playing(p) {
  p.on.onState(spokenView)
  p.on.onPlay({ audio: new ArrayBuffer(4), type: "audio/mpeg" })
}

test("#3942: each phrase is passed on as the voice says it, once, and \"\" when it pauses", () => {
  const p = page()
  const audio = withAudio(p)
  playing(p)
  assert.deepEqual(phrases(p), [], "not before it is heard")
  audio[0].duration = 9.2
  audio[0].onplaying()
  audio[0].currentTime = 3.0
  audio[0].ontimeupdate()
  p.tick()
  audio[0].ontimeupdate()
  audio[0].onpause()
  assert.deepEqual(phrases(p), ["First phrase of the answer.", "Second phrase of the answer.", ""])
})

test("#3942: a voice that is cut off says nothing any more, and nothing late", () => {
  const p = page()
  const audio = withAudio(p)
  playing(p)
  audio[0].onplaying()
  p.on.onHush()
  p.on.onState({ state: "idle" })
  p.tick()
  assert.deepEqual(phrases(p), ["First phrase of the answer.", ""])
})

test("#3942: a live line is passed on with its voice, and ends when it is cut in on", async () => {
  const p = await openTalk()
  p.on.onLiveSaid("Press the Save button.")
  p.on.onLiveAudio(new Int16Array(24000).buffer)
  assert.deepEqual(phrases(p), [], "not before its audio plays")
  p.tick()
  assert.deepEqual(phrases(p), ["Press the Save button."])
  p.on.onLiveFlush()
  p.tick()
  assert.deepEqual(phrases(p), ["Press the Save button.", ""])
})

test("#3942: a press on the ring, or with Option/Alt, that moves nothing does not end following; a move does", () => {
  const press = (moves, el = "grip", more = {}) => {
    const p = page({ search: "?room=1" })
    p.on.onPlace(spot("right", true))
    arrive(p)
    p.on.onState({ state: "speaking" })
    assert.ok(p.ctx.window.agentxElement({ at: { near: { x: 300, y: 300 } } }, "side").ok)
    const on = p.els[el].listeners
    on.pointerdown(at(100, 100, more))
    if (moves) on.pointermove(at(160, 140, more))
    on.pointerup(at(160, 140, more))
    return named(p, "go").map(([, to]) => ({ ...to })).filter((to) => to.near === null).length
  }
  assert.equal(press(false), 0)
  assert.equal(press(true), 1)
  assert.equal(press(false, "orb", { altKey: true }), 0)
  assert.equal(press(true, "orb", { altKey: true }), 1)
})
