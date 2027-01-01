// The orb's side model (#3942): when it asks, what it lets through, and how it
// behaves when the model is late, wrong or gone. The one control is the real one
// (resources/orb/orb-shape.js). Run with `npm test`.
import { test, mock } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import sideModel from "../dist/orb-side.js"
import look from "../dist/orb-side-look.js"
import node from "../dist/orb-side-node.js"

const { element } = createRequire(import.meta.url)("../resources/orb/orb-shape.js")
const { OrbSide, checkAsk, MOST_ASKS } = sideModel

const area = { x: 0, y: 25, width: 1440, height: 875 }
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

/** An orb at rest at the bottom right, the real control, and a model that says `answer`. */
function rig(t, answer, over = {}) {
  mock.timers.enable({ apis: ["setTimeout", "Date"] })
  t.after(() => mock.timers.reset())
  const r = { at: { side: "right", height: 1 }, asked: [], logs: [], answer, typing: false, on: true, windows: [{ rect: area, front: true }] }
  const control = element({
    has: () => true,
    put: () => {},
    go: (to) => (r.at = { ...r.at, ...to }),
    screens: () => 1,
    now: Date.now,
  })
  r.control = control
  r.side = new OrbSide({
    on: () => r.on,
    rest: () => ({ ...r.at, area }),
    windows: async () => r.windows,
    pointer: () => ({ x: 700, y: 400 }),
    picture: () => false,
    typing: () => r.typing,
    keepWords: () => false,
    ask: async (l) => {
      r.asked.push(l)
      return typeof r.answer === "function" ? r.answer(l) : r.answer
    },
    move: async (ask) => control.call(ask, "side"),
    log: (m) => r.logs.push(m),
    ...over,
  })
  // As the app does: the page's own state first, then the side model.
  r.view = async (v) => {
    control.call({ state: v.state }, "voice")
    r.side.view(v)
    await flush()
  }
  r.pass = async (ms) => {
    mock.timers.tick(ms)
    await flush()
  }
  return r
}
const answerView = { state: "speaking", text: "The train leaves at 9:40." }

test("it is asked with the windows, the place and the talk, and its answer moves the orb", async (t) => {
  const r = rig(t, { at: { side: "left", height: 0 }, size: "words" })
  await r.view({ state: "thinking", full: "When does the train leave?" })
  assert.equal(r.asked.length, 1)
  assert.deepEqual(r.asked[0].at, { side: "right", height: 1 })
  assert.deepEqual(r.asked[0].talk, { state: "thinking", words: "When does the train leave?", answer: "" })
  assert.deepEqual(r.asked[0].windows, [{ rect: area, front: true }])
  assert.deepEqual(r.at, { side: "left", height: 0 })
  assert.equal(r.control.want.size, "words")
})

test("after the talk the orb goes back to where the person had it, once the control lets it", async (t) => {
  const r = rig(t, { at: { side: "left", height: 0 } })
  await r.view(answerView)
  assert.equal(r.at.side, "left")
  await r.view({ state: "idle" })
  assert.equal(r.at.side, "left") // too soon after its last move
  await r.pass(4_000)
  assert.deepEqual(r.at, { side: "right", height: 1 })
})

test("an orb the person moved stays where they put it, during the talk and after", async (t) => {
  const r = rig(t, { at: { side: "left", height: 0 } })
  await r.view(answerView)
  r.at = { side: "right", height: 0.3 }
  r.control.call({ at: {} }, "person")
  r.answer = { at: { side: "left", height: 1 } }
  await r.pass(5_000)
  await r.view({ state: "speaking", text: "Another answer." })
  assert.deepEqual(r.at, { side: "right", height: 0.3 })
  await r.view({ state: "idle" })
  await r.pass(10_000)
  assert.deepEqual(r.at, { side: "right", height: 0.3 })
})

test("an answer that comes after the talk changes nothing", async (t) => {
  let give
  const r = rig(t, () => new Promise((ok) => (give = ok)))
  await r.view(answerView)
  await r.view({ state: "idle" })
  give({ at: { side: "left", height: 0 }, size: "words" })
  await flush()
  await r.pass(10_000)
  assert.deepEqual(r.at, { side: "right", height: 1 })
  assert.equal(r.control.want.size, "auto")
})

test("a model that fails changes nothing, and is logged once without the words", async (t) => {
  const r = rig(t, () => Promise.reject(new Error("down")))
  await r.view(answerView)
  await r.pass(3_000)
  await r.view({ state: "speaking", text: "A second answer." })
  assert.equal(r.asked.length, 2)
  assert.deepEqual(r.at, { side: "right", height: 1 })
  assert.equal(r.logs.length, 1)
  assert.ok(!r.logs.join().includes("train"))
})

test("many changes while it waits become one question, and it acts at most once in 4 seconds", async (t) => {
  const r = rig(t, (l) => ({ at: { side: l.at.side === "left" ? "right" : "left", height: 0 } }))
  await r.view(answerView)
  assert.equal(r.at.side, "left")
  for (const text of ["a", "b", "c"]) await r.view({ state: "speaking", text })
  await r.pass(3_900)
  assert.equal(r.asked.length, 1)
  await r.pass(400)
  assert.equal(r.asked.length, 2)
  assert.equal(r.asked[1].talk.answer, "c")
  assert.equal(r.at.side, "right")
  assert.ok(!r.logs.some((l) => l.includes("too soon")))
})

test("nothing new: no second question; a long talk stops asking", async (t) => {
  const r = rig(t, null)
  await r.view(answerView)
  await r.pass(5_000)
  await r.view(answerView)
  assert.equal(r.asked.length, 1)
  for (let i = 0; i < MOST_ASKS + 10; i++) {
    await r.pass(5_000)
    r.side.said(`line ${i}`)
    await flush()
  }
  assert.equal(r.asked.length, MOST_ASKS)
})

test("off, while typing, or for the app's own notes: nothing is read or sent", async (t) => {
  const r = rig(t, { at: { side: "left", height: 0 } })
  r.on = false
  await r.view(answerView)
  r.on = true
  r.typing = true
  await r.view({ state: "speaking", text: "More." })
  r.typing = false
  await r.view({ state: "idle" })
  await r.view({ state: "speaking", text: "No sound", tone: "error" })
  await r.pass(5_000)
  assert.equal(r.asked.length, 0)
})

test("words the person always wants in sight are not taken away", async (t) => {
  const r = rig(t, { size: "orb" }, { keepWords: () => true })
  await r.view(answerView)
  assert.equal(r.control.want.size, "auto")
})

test("only a known size and a full place pass", () => {
  assert.equal(checkAsk(null), null)
  assert.equal(checkAsk("left"), null)
  assert.equal(checkAsk({ size: "full", state: "idle", content: { kind: "words", text: "x" } }), null)
  assert.equal(checkAsk({ at: { side: "middle", height: 0 } }), null)
  assert.equal(checkAsk({ at: { side: "left", height: 4 } }), null)
  assert.deepEqual(checkAsk({ size: "orb", at: { side: "left", height: 0.5, screen: 3 }, state: "idle" }), { size: "orb", at: { side: "left", height: 0.5 } })
})

test("the window list: one window in front, no tiny ones, no names or titles; a broken list is none", () => {
  const w = (pid, app, X, Width, Height = 500) => ({ pid, app, title: "secret", at: { X, Y: 0, Width, Height } })
  const list = look.parseWindows(JSON.stringify({ front: 2, windows: [w(1, "Chat", 0, 400), w(2, "Editor", 400, 800), w(2, "Editor", 0, 800), w(3, "Status", 0, 279, 22)] }))
  assert.deepEqual(list.map((x) => [x.rect.x, x.front]), [[0, false], [400, true], [0, false]])
  assert.doesNotMatch(JSON.stringify(list), /secret|Editor/)
  assert.equal(look.parseWindows("not json"), null)
  assert.equal(look.parseWindows("{}"), null)
  assert.equal(look.onArea(list, { x: 1300, y: 0, width: 500, height: 500 }).length, 0)
})

test("the seat on the node: off or unknown is off; the note says where it goes", () => {
  assert.equal(node.seatOf({ mode: "off", backend: "typesafe" }), null)
  assert.equal(node.seatOf(null), null)
  assert.deepEqual(node.seatOf({ mode: "shadow", backend: "jev" }), { backends: ["jev"] })
  assert.deepEqual(node.seatOf({ mode: "active", backend: "jev", backends: ["jev", "typesafe"] }), { backends: ["jev", "typesafe"] })
  assert.match(node.sideNote({ backends: ["typesafe"] }), /words of the talk go to TypeSafe, to choose/)
  assert.match(node.sideNote({ backends: ["jev", "typesafe"] }), /go to OpenRouter \(to TypeSafe if that fails or is late\), to choose/)
  assert.match(node.sideNote({ backends: [] }), /no key .* the words of the talk go nowhere/)
})

// --- Stay, follow the cursor, or beside the thing (#3942) ---
const thing = { x: 200, y: 150, width: 120, height: 30 }
/** A follower that only writes down what it is told. */
function followRig(t, answer, over = {}) {
  const did = []
  const follow = {
    start: (at) => did.push(["start", at]),
    resize: (s) => did.push(["resize", s]),
    first: () => over.first ?? null,
    sent: (done) => did.push(["sent", done?.ok]),
    stop: () => did.push(["stop"]),
    end: () => did.push(["end"]),
  }
  const lines = []
  const r = rig(t, answer, { follow, thing: async (line) => (lines.push(line), over.find ? over.find(line) : null) })
  return Object.assign(r, { did, lines })
}

test("#3942: follow starts with the talk's answer and ends with the talk; its own place waits meanwhile", async (t) => {
  const r = followRig(t, { where: "follow", at: { side: "left", height: 0 } })
  await r.view(answerView)
  assert.deepEqual(r.did, [["start", null]])
  assert.deepEqual(r.at, { side: "right", height: 1 })
  await r.view({ state: "idle" })
  assert.deepEqual(r.did.slice(1), [["stop"], ["end"]])
  assert.deepEqual(r.lines, [], "no thing to look for")
})

test("#3942: beside: each line is looked for, a line that names nothing leaves it, and the mark goes at the end", async (t) => {
  const r = followRig(t, { where: "beside" }, { find: (l) => (l.includes("Save") ? thing : null) })
  r.side.phrase("First open the file.")
  await r.view(answerView)
  assert.deepEqual(r.lines, ["First open the file."])
  assert.ok(!r.did.some(([k]) => k === "start"))
  r.side.phrase("Then press the Save button.")
  await flush()
  assert.deepEqual(r.did.at(-1), ["start", thing])
  r.side.phrase("")
  await flush()
  assert.equal(r.lines.at(-1), "", "in step: the voice stopped, so the mark goes")
  r.side.phrase("And press Save.")
  await flush()
  await r.view({ state: "idle" })
  assert.equal(r.lines.at(-1), "")
  assert.deepEqual(r.did.slice(-2), [["stop"], ["end"]])
})

test("#3942: a late look for an older line moves nothing", async (t) => {
  const waits = []
  const r = followRig(t, { where: "beside" }, { find: (l) => (l ? new Promise((done) => waits.push(done)) : null) })
  await r.view(answerView)
  r.side.phrase("Press the Save button.")
  r.side.phrase("Now wait.")
  await flush()
  waits[0](thing)
  await flush()
  assert.ok(!r.did.some(([k]) => k === "start"))
})

test("#3942: staying asks the node for nothing, whatever the voice says", async (t) => {
  const r = followRig(t, { where: "stay" })
  await r.view(answerView)
  r.side.phrase("Press the Save button.")
  await flush()
  assert.deepEqual(r.lines, [])
})

test("#3942: a size and the first step go in one call, so the 4 s rule takes them as one move", async (t) => {
  const r = followRig(t, { where: "follow", size: "words" }, { first: { x: 300, y: 300 } })
  await r.view(answerView)
  assert.deepEqual(r.at.near, { x: 300, y: 300 })
  assert.equal(r.control.want.size, "words")
  assert.deepEqual(r.did, [["start", null], ["resize", "words"], ["sent", true]])
})

test("#3942: where comes from the fixed list, and a broken thing is dropped", () => {
  assert.deepEqual(checkAsk({ where: "follow", thing }), { where: "follow" })
  assert.deepEqual(checkAsk({ where: "beside", thing }), { where: "beside", thing })
  assert.deepEqual(checkAsk({ where: "beside", thing: { x: 1, y: 2, width: 0, height: 3 } }), { where: "beside" })
  assert.equal(checkAsk({ where: "everywhere" }), null)
})

test("#3942: an answer without a sure place leaves it as it was", async (t) => {
  const answers = [{ size: "words" }, { where: "follow" }, { size: "orb" }]
  const r = followRig(t, () => answers.shift())
  const placed = () => r.did.filter(([k]) => k === "start" || k === "stop")
  await r.view(answerView)
  assert.deepEqual(placed(), [], "at the start of a talk: its own place")
  await r.pass(6000)
  await r.view({ ...answerView, text: "Now open the File menu." })
  await r.pass(6000)
  assert.deepEqual(placed(), [["start", null]])
  await r.view({ ...answerView, text: "And then press Save." })
  await r.pass(6000)
  assert.equal(answers.length, 0, "all three were asked")
  assert.deepEqual(placed(), [["start", null]], "it goes on following")
})

test("#3942: made room, then full screen, then the talk ends: it goes home once full screen is left", async (t) => {
  const r = rig(t, { at: { side: "left", height: 0 } })
  await r.view(answerView)
  assert.equal(r.at.side, "left")
  r.control.call({ size: "full" }, "person")
  await r.pass(5_000)
  await r.view({ state: "idle" })
  await r.pass(20_000)
  assert.deepEqual(r.at, { side: "left", height: 0 }, "not under the picture")
  r.control.call({ size: "orb" }, "person")
  await r.pass(4_000)
  assert.deepEqual(r.at, { side: "right", height: 1 })
  // Once: a place the person gives it after that stays.
  r.at = { side: "left", height: 0 }
  await r.pass(20_000)
  assert.deepEqual(r.at, { side: "left", height: 0 })
})

test("#3942: made room, full screen, and a new talk before it is left: home is still the person's place", async (t) => {
  const r = rig(t, { at: { side: "left", height: 0 } })
  await r.view(answerView)
  r.control.call({ size: "full" }, "person")
  await r.pass(5_000)
  await r.view({ state: "idle" })
  await r.view({ state: "speaking", text: "Another answer." })
  r.answer = { at: { side: "left", height: 1 } }
  await r.pass(5_000)
  await r.view({ state: "speaking", text: "And one more." })
  await r.pass(5_000)
  assert.deepEqual(r.at, { side: "left", height: 0 })
  await r.view({ state: "idle" })
  r.control.call({ size: "orb" }, "person")
  await r.pass(8_000)
  assert.deepEqual(r.at, { side: "right", height: 1 })
})

test("#3942: a place asked for in full screen is not a move: nothing to go home from", async (t) => {
  const r = rig(t, { at: { side: "left", height: 0 } })
  r.control.call({ size: "full" }, "person")
  await r.view(answerView)
  assert.ok(r.logs.some((m) => m.includes("place kept: full screen")))
  await r.view({ state: "idle" })
  r.control.call({ size: "orb" }, "person")
  await r.pass(20_000)
  assert.deepEqual(r.at, { side: "right", height: 1 })
})
