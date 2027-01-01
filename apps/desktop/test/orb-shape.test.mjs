import assert from "node:assert/strict"
import { createRequire } from "node:module"
import test from "node:test"

// The one element (#3941): how large the shape is at every place, how it moves,
// and the one control that everyone uses to change it.
const { BALL, BAR, MIC, SPEAKER, LINE, goal, rectOf, aside, rest, step, element } = createRequire(import.meta.url)("../resources/orb/orb-shape.js")

const screens = [
  { screen: { x: 0, y: 0, width: 1440, height: 900 }, area: { x: 0, y: 25, width: 1440, height: 805 } },
  { screen: { x: 1440, y: -180, width: 1920, height: 1080 }, area: { x: 1440, y: -155, width: 1920, height: 1055 } },
  { screen: { x: -1024, y: 0, width: 1024, height: 640 }, area: { x: -1024, y: 25, width: 1024, height: 615 } },
]
/** The ball at every edge and corner of every screen, and a line of places between. */
const places = screens.flatMap(({ screen, area }) =>
  ["left", "right"].flatMap((side) =>
    [0, 0.2, 0.49, 0.51, 0.8, 1].map((h) => ({
      x: side === "left" ? area.x + 35 : area.x + area.width - 35,
      y: area.y + 35 + h * (area.height - 70),
      side,
      up: h > 0.5,
      area,
      screen,
    })),
  ),
)
const shown = [{}, { open: true }, { open: true, line: 60 }, { open: true, line: 175, words: 40 }, { open: true, line: 175, words: 5000 }]

test("#3941: in every size, at every edge of every screen, the shape stays on its screen", () => {
  for (const at of places)
    for (const has of shown)
      for (const size of ["orb", "words", "picture", "full"]) {
        const r = rectOf(goal(size, at, { open: false, line: 0, words: 0, ...has }), at.side, at.up)
        const s = size === "full" ? at.screen : at.area
        const where = `${size} ${JSON.stringify(has)} at ${at.x},${at.y}`
        assert.ok(r.left >= s.x && r.right <= s.x + s.width && r.top >= s.y && r.bottom <= s.y + s.height, where)
        assert.ok(r.right - r.left >= 2 * BALL && r.bottom - r.top >= 2 * BALL, where)
      }
})

test("#3941: the ball stays where it is as the shape grows; the two buttons are always inside it", () => {
  for (const at of places)
    for (const size of ["orb", "words", "picture"]) {
      const to = goal(size, at, { open: true, line: 60, words: 80 })
      assert.deepEqual([to.x, to.y], [at.x, at.y])
      assert.ok(to.fx > SPEAKER + 14, "room for both")
    }
  assert.ok(MIC - 14 > BALL && SPEAKER - MIC >= 28 && LINE >= SPEAKER + 14, "ball, microphone, speaker and words: side by side")
  const at = places[0]
  assert.equal(goal("orb", at, { open: false, line: 60, words: 0 }).fx, BALL, "closed: the ball alone")
  assert.equal(goal("orb", at, { open: true, line: 0, words: 0 }).fx, LINE - 1)
  assert.equal(goal("words", at, { open: true, line: 60, words: 0 }).fy, BAR, "no words: the bar")
})

test("#3941: the picture is 16:9 and smaller where the room is", () => {
  const at = places[0]
  const shape = (a) => {
    const to = goal("picture", a, {})
    return [to.nx + to.fx, to.fy - BAR]
  }
  assert.deepEqual(shape(at), [520, 292.5])
  const [w, h] = shape({ ...at, area: { ...at.area, height: 250 } })
  assert.ok(w < 520 && Math.abs(w / h - 16 / 9) < 0.01)
})

const at = places[3]
const has = { open: true, line: 60, words: 120 }
const run = (now, to, frames) => {
  for (let i = 0; i < frames; i++) if (!step(now, to, 1 / 60, false)) return i
  return frames
}

test("#3941: the motion arrives, and settles in well under a second", () => {
  const to = goal("words", at, has)
  const now = rest(goal("orb", at, {}))
  const frames = run(now, to, 300)
  assert.ok(frames < 60, `${frames} frames`)
  for (const k of Object.keys(now)) assert.equal(now[k].v, to[k])
})

test("#3941: turned round at any moment, it goes on from where it is, at the speed it has", () => {
  const ball = goal("orb", at, {})
  const big = goal("picture", at, has)
  for (let n = 1; n < 40; n += 3) {
    const now = rest(ball)
    run(now, big, n)
    const before = structuredClone(now)
    step(now, ball, 1 / 60, false)
    for (const k of Object.keys(now)) {
      const most = Math.abs(before[k].s) / 60 + Math.abs(big[k] - ball[k]) * 0.05 + 0.2
      assert.ok(Math.abs(now[k].v - before[k].v) <= most, `${k} jumps after ${n} frames`)
    }
    assert.ok(run(now, ball, 300) < 90, "and it comes to rest")
  }
})

test("#3941: a slow frame does not throw it off; Reduce motion is there at once", () => {
  const to = goal("full", at, has)
  const slow = rest(goal("orb", at, {}))
  for (let i = 0; i < 40; i++) {
    step(slow, to, 0.1, false)
    for (const k of Object.keys(slow)) assert.ok(Number.isFinite(slow[k].v) && Math.abs(slow[k].v - to[k]) <= Math.abs(goal("orb", at, {})[k] - to[k]) * 1.05 + 1, k)
  }
  const calm = rest(goal("orb", at, {}))
  assert.equal(step(calm, to, 1 / 60, true), false)
  for (const k of Object.keys(calm)) assert.deepEqual(calm[k], { v: to[k], s: 0 })
})

// --- The one control ---
function make(kinds = ["words", "picture"]) {
  const did = []
  let clock = 0
  const e = element({
    has: (k) => kinds.includes(k),
    put: (c) => did.push(["put", c.kind]),
    go: (to) => did.push(["go", to]),
    screens: () => 2,
    now: () => clock,
  })
  return { ...e, did, later: (ms) => (clock += ms) }
}

test("#3941: one call changes state, size, place and content; what it leaves out stays", () => {
  const e = make()
  assert.deepEqual(e.call({ state: "speaking", size: "words", content: { kind: "words", text: "Hi" }, at: { side: "left", height: 2 } }, "voice"), { ok: true, changed: [] })
  assert.deepEqual(e.want, { state: "speaking", size: "words" })
  assert.deepEqual(e.did, [["put", "words"], ["go", { side: "left", height: 1 }]], "never off the screen")
  e.call({ state: "listening" }, "voice")
  assert.equal(e.want.size, "words")
})

test("#3941: a wrong call changes nothing and says why", () => {
  const e = make()
  const before = { ...e.want }
  for (const [ask, by, why] of [
    [null, "agent", "nothing asked"],
    [{ size: "orb" }, "someone", "unknown caller"],
    [{ size: "huge" }, "agent", "unknown size"],
    [{ state: "speaking" }, "agent", "only the voice sets the state"],
    [{ state: "asleep" }, "voice", "unknown state"],
    [{ at: { screen: 2 } }, "agent", "unknown place"],
    [{ at: { side: "top" } }, "agent", "unknown place"],
    [{ at: { height: NaN } }, "agent", "unknown place"],
    [{ size: "words", content: { kind: "page" } }, "agent", "unknown content"],
  ])
    assert.deepEqual(e.call(ask, by), { ok: false, why })
  assert.deepEqual(e.want, before)
  assert.deepEqual(e.did, [])
})

test("#3941: what the person chose stays until the talk is over", () => {
  const e = make()
  e.call({ state: "listening" }, "voice")
  e.call({ size: "picture", at: { side: "left" } }, "person")
  assert.deepEqual(e.call({ size: "orb", at: { side: "right" } }, "agent").changed, ["size kept: the person chose it", "place kept: the person chose it"])
  assert.equal(e.want.size, "picture")
  assert.equal(e.did.length, 1)
  e.call({ state: "idle" }, "voice")
  assert.equal(e.want.size, "picture", "the picture stays until it is put away")
  e.call({ size: "orb" }, "agent")
  assert.equal(e.want.size, "orb")
})

test("#3941: what the person chose between talks does not hold in the next one", () => {
  const e = make()
  e.call({ size: "picture" }, "agent")
  e.call({ size: "orb", at: { side: "left" } }, "person")
  e.call({ state: "listening" }, "voice")
  assert.deepEqual(e.call({ size: "picture", at: { side: "right" } }, "agent").changed, [])
  assert.equal(e.want.size, "picture")
})

test("#3941: no picture to show: words; no words either: the ball", () => {
  const words = make(["words"])
  assert.deepEqual(words.call({ size: "full" }), { ok: true, changed: ["no picture: words"] })
  assert.equal(words.want.size, "words")
  const none = make([])
  assert.deepEqual(none.call({ size: "picture" }).changed, ["no picture: words", "nothing to show: ball"])
  assert.equal(none.want.size, "orb")
})

test("#3941: the side model may move it once in a while, not all the time", () => {
  const e = make()
  assert.equal(e.call({ size: "words" }, "side").ok, true)
  e.later(3999)
  assert.deepEqual(e.call({ size: "orb" }, "side"), { ok: false, why: "too soon after the last move" })
  assert.equal(e.call({ size: "picture" }, "agent").ok, true, "the others may")
  e.later(1)
  assert.equal(e.call({ size: "orb" }, "side").ok, true)
})

// Out of the way of the text cursor and of typing (rules 4 and 5).
const held = { open: true, line: 175, words: 120 }
const still = { typing: false, caret: null, must: false, stay: null }
const covers = (way, has, c) => {
  const r = rectOf(goal(way.size, way.at, { ...has, open: way.shut ? false : has.open }), way.at.side, way.at.up)
  return r.left < c.x + c.width && r.right > c.x && r.top < c.y + c.height && r.bottom > c.y
}

test("#3941: with no cursor and no typing, what is shown and its place stay as they are", () => {
  for (const at of places)
    for (const size of ["orb", "words", "picture", "full"]) assert.deepEqual(aside(size, at, held, still), { size, at, shut: false })
})

test("#3941: it never covers the text cursor, in any size, at any place", () => {
  let over = 0
  for (const at of places)
    for (const size of ["orb", "words", "picture"])
      for (let fx = 0.01; fx < 1; fx += 0.07)
        for (let fy = 0.01; fy < 1; fy += 0.09) {
          const caret = { x: at.area.x + fx * at.area.width, y: at.area.y + fy * at.area.height, width: 2, height: 18 }
          const way = aside(size, at, held, { ...still, caret })
          assert.ok(!covers(way, held, caret), `${size} at ${at.x},${at.y}, cursor at ${caret.x},${caret.y}`)
          if (way.at !== at) over++
          // It moves or shrinks only when it must.
          if (!covers({ size, at, shut: false }, held, { x: caret.x - 12, y: caret.y - 12, width: 26, height: 42 })) assert.deepEqual(way, { size, at, shut: false })
        }
  assert.ok(over > 0, "the other side was used")
})

test("#3941: the other side first, and the ball when both sides are taken", () => {
  const at = places.find((p) => p.side === "right" && p.up)
  const near = { x: at.x - 100, y: at.y, width: 2, height: 18 }
  const way = aside("words", at, held, { ...still, caret: near })
  assert.deepEqual([way.size, way.at.side, way.at.y, way.shut], ["words", "left", at.y, false])
  const wide = { x: at.area.x + 90, y: at.y, width: at.area.width - 180, height: 18 } // a field as wide as the screen
  assert.deepEqual(aside("words", at, held, { ...still, caret: wide }), { size: "orb", at, shut: true })
})

test("#3941: typing makes it the ball, also from full screen; a call still shows", () => {
  const at = places[0]
  for (const size of ["orb", "words", "picture", "full"]) assert.deepEqual(aside(size, at, held, { ...still, typing: true }), { size: "orb", at, shut: true })
  assert.deepEqual(aside("words", at, held, { ...still, typing: true, must: true }), { size: "words", at, shut: false })
  const near = { x: at.x + 100, y: at.y, width: 2, height: 18 }
  const call = aside("words", at, held, { typing: true, must: true, stay: null, caret: near })
  assert.deepEqual([call.size, call.at.side], ["words", "right"], "a call takes the free side")
  const wide = { x: at.area.x, y: at.y, width: at.area.width, height: 18 }
  assert.equal(aside("words", at, held, { ...still, must: true, caret: wide }).size, "words", "with no free side it is still shown")
})

test("#3941: full screen covers what it was asked to cover, and the pointer on it keeps its side", () => {
  const at = places[0]
  const near = { x: at.x + 100, y: at.y, width: 2, height: 18 }
  assert.equal(aside("full", at, held, { ...still, caret: near }).size, "full")
  assert.deepEqual(aside("words", at, held, { ...still, caret: near, stay: at }), { size: "orb", at, shut: true })
})

// --- Beside the pointer or a thing (#3942) ---
const near = { at: { near: { x: 300, y: 300 } } }
/** A control in a talk. */
const talking = () => {
  const e = make()
  e.call({ state: "speaking" }, "voice")
  return e
}

test("#3942: only the side model follows something, only in a talk, and never from full screen", () => {
  const e = make()
  assert.equal(e.call(near, "side").ok, false, "no talk")
  e.call({ state: "speaking" }, "voice")
  for (const by of ["voice", "person", "agent"]) assert.match(e.call(near, by).why, /only the side model/)
  for (const at of [{ near: { x: NaN, y: 1 } }, { near: { x: 1 } }, { near: true }, { near: { x: 1, y: 1 }, side: "left" }, { near: null, height: 1 }]) assert.deepEqual(e.call({ at }, "side"), { ok: false, why: "unknown place" }, JSON.stringify(at))
  assert.deepEqual(e.did, [])
  e.call({ size: "full" }, "person")
  e.later(5000)
  assert.match(e.call(near, "side").why, /full screen/)
  assert.deepEqual(e.did, [])
})

test("#3942: the first step counts for the 4 s, the steps after it do not; a size keeps its wait", () => {
  const e = talking()
  e.later(5000)
  assert.ok(e.call({ size: "words" }, "side").ok)
  assert.match(e.call(near, "side").why, /too soon/, "starting to follow is a move")
  e.later(4001)
  assert.ok(e.call(near, "side").ok)
  for (let i = 0; i < 5; i++) assert.ok(e.call(near, "side").ok, "free once it follows")
  assert.match(e.call({ size: "picture", ...near }, "side").why, /too soon/)
  e.later(3900)
  assert.ok(e.call(near, "side").ok)
  e.later(200)
  assert.ok(e.call({ size: "picture", ...near }, "side").ok, "a step does not start the 4 s again")
  assert.ok(e.call({ at: { near: null } }, "side").ok, "going home never waits")
  assert.match(e.call(near, "side").why, /too soon/)
})

test("#3942: the person's move ends it until the talk is over", () => {
  const e = talking()
  e.later(5000)
  e.call(near, "side")
  e.call({ at: {} }, "person") // took hold of it
  assert.deepEqual(e.did.at(-1), ["go", { near: null }])
  e.later(5000)
  const did = e.did.length
  assert.ok(e.call(near, "side").changed.some((c) => c.startsWith("place kept")))
  assert.equal(e.did.length, did)
  e.call({ state: "idle" }, "voice")
  e.call({ state: "speaking" }, "voice")
  e.later(5000)
  assert.deepEqual(e.call(near, "side").changed, [])
})

test("#3942: the end of the talk takes it home, once; another place ends it too", () => {
  const e = talking()
  e.later(5000)
  e.call(near, "side")
  e.call({ state: "idle" }, "voice")
  e.call({ state: "idle" }, "voice")
  assert.deepEqual(e.did, [["go", near.at], ["go", { near: null }]])
  const f = talking()
  f.later(5000)
  f.call(near, "side")
  f.call({ at: { side: "left" } }, "voice")
  f.call({ state: "idle" }, "voice")
  assert.deepEqual(f.did.at(-1), ["go", { side: "left" }], "no way home from a place it was given")
})

test("#3942: beside something, the text cursor only turns the shape: the ball stays there", () => {
  let turnedTo = 0
  for (const p of places)
    for (const size of ["orb", "words", "picture"])
      for (let fx = 0.05; fx < 1; fx += 0.1)
        for (let fy = 0.05; fy < 1; fy += 0.1) {
          const at = { ...p, x: p.area.x + p.area.width / 2, y: p.area.y + p.area.height / 2, near: true }
          const caret = { x: at.area.x + fx * at.area.width, y: at.area.y + fy * at.area.height, width: 2, height: 18 }
          const way = aside(size, at, held, { ...still, caret })
          assert.deepEqual([way.at.x, way.at.y], [at.x, at.y])
          if (way.at !== at) {
            turnedTo++
            assert.equal(way.size, size, "turned, not smaller")
            assert.ok(!covers(way, held, caret))
          }
        }
  assert.ok(turnedTo > 0)
})

test("#3942: in full screen the way home waits until full screen is left", () => {
  const go = (e) => e.did.filter(([k]) => k === "go").map(([, to]) => to)
  // The talk ends in full screen.
  const e = talking()
  e.later(5000)
  e.call(near, "side")
  e.call({ size: "full" }, "person")
  e.call({ state: "idle" }, "voice")
  e.call({ at: { near: null } }, "side")
  assert.deepEqual(go(e), [near.at], "not under the picture")
  e.call({ size: "picture" }, "person")
  e.call({ size: "orb" }, "person")
  assert.deepEqual(go(e), [near.at, { near: null }], "home once")
  // Sent home in full screen that an agent asked for, in the middle of the talk.
  const f = talking()
  f.later(5000)
  f.call(near, "side")
  f.call({ size: "full" }, "agent")
  assert.match(f.call(near, "side").why, /full screen/)
  assert.ok(f.call({ at: { near: null } }, "side").ok)
  assert.deepEqual(go(f), [near.at])
  f.call({ size: "words" }, "person")
  assert.deepEqual(go(f), [near.at, { near: null }])
})

test("#3942: full screen that goes because its picture goes lets it go home too", () => {
  const kinds = ["words", "picture"]
  const e = make(kinds)
  e.call({ state: "speaking" }, "voice")
  e.later(5000)
  e.call(near, "side")
  e.call({ size: "full" }, "person")
  e.call({ state: "idle" }, "voice")
  kinds.pop()
  e.call({}, "voice")
  assert.deepEqual(e.did, [["go", near.at], ["go", { near: null }]])
})

test("#3942: a size the person chooses ends following: it stays there, and goes home after the talk", () => {
  for (const size of ["orb", "words", "picture"]) {
    const e = talking()
    e.later(5000)
    e.call(near, "side")
    e.call({ size }, "person")
    e.later(5000)
    for (const at of [near.at, { near: null }, { side: "left" }]) assert.deepEqual(e.call({ at }, "side").changed, ["place kept: the person chose it"])
    assert.deepEqual(e.did, [["go", near.at]], size)
    e.call({ state: "idle" }, "voice")
    assert.deepEqual(e.did.at(-1), ["go", { near: null }])
  }
  // Chosen before it follows: it does not start, and the rules may still choose its own place.
  const f = talking()
  f.call({ size: "words" }, "person")
  f.later(5000)
  assert.deepEqual(f.call(near, "side").changed, ["place kept: the person chose it"])
  f.later(5000)
  assert.deepEqual(f.call({ at: { side: "left" } }, "side").changed, [])
  assert.deepEqual(f.did, [["go", { side: "left" }]])
})

test("#3942: in full screen the side model's own places wait too; a size that leaves it takes its place along", () => {
  const e = talking()
  e.later(5000)
  e.call({ size: "full" }, "agent")
  assert.deepEqual(e.call({ at: { side: "left" } }, "side"), { ok: true, changed: ["place kept: full screen"] })
  e.later(5000)
  e.call({ size: "picture" }, "person")
  e.call({ state: "idle" }, "voice")
  assert.deepEqual(e.did, [], "it does not move there later by itself")
  const f = talking()
  f.later(5000)
  f.call({ size: "full" }, "agent")
  assert.deepEqual(f.call({ size: "words", at: { side: "left" } }, "side").changed, [])
  assert.deepEqual(f.did, [["go", { side: "left" }]])
  // Without a picture there is no full screen.
  const g = make(["words"])
  g.call({ state: "speaking", size: "full" }, "voice")
  g.later(5000)
  assert.deepEqual(g.call({ at: { side: "left" } }, "side").changed, [])
  // The person still moves it as they like.
  const h = talking()
  h.call({ size: "full" }, "person")
  h.call({ at: { side: "left" } }, "person")
  assert.deepEqual(h.did, [["go", { side: "left" }]])
})
