// The orb beside the pointer or a thing (#3942): where it goes, when it keeps
// still, and who may stop it. The one control is the real one.
import { test, mock } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import follow from "../dist/orb-follow.js"
import place from "../dist/orb-place.js"

const { element, goal, rectOf } = createRequire(import.meta.url)("../resources/orb/orb-shape.js")
const { spotFor, OrbFollow } = follow
const { CELL, dockOf } = place

const area = { x: 0, y: 25, width: 1440, height: 875 }
const second = { x: 1440, y: -155, width: 1920, height: 1055 }
const held = { open: true, line: 175, words: 120 }

/** What the page really draws with the ball there, at its largest for that size. */
function drawn(p, size, a) {
  const dock = dockOf({ x: p.x - CELL / 2, y: p.y - CELL / 2 }, a)
  return rectOf(goal(size, { ...p, ...dock, area: a }, { ...held, open: size !== "orb" }), dock.side, dock.up)
}
const on = (r, b) => r.left < b.x + b.width && r.right > b.x && r.top < b.y + b.height && r.bottom > b.y
const gap = (p, b) => Math.hypot(Math.max(b.x - p.x, 0, p.x - b.x - b.width), Math.max(b.y - p.y, 0, p.y - b.y - b.height))

test("#3942: beside the pointer, never on it and never off the screen, in every size", () => {
  let found = 0
  let tried = 0
  for (const a of [area, second])
    for (const size of ["orb", "words", "picture"])
      for (let fx = 0.02; fx < 1; fx += 0.08)
        for (let fy = 0.02; fy < 1; fy += 0.08) {
          const pointer = { x: a.x + fx * a.width, y: a.y + fy * a.height }
          const now = { x: a.x + (fx < 0.5 ? a.width - 35 : 35), y: a.y + a.height - 35 }
          const at = spotFor({ pointer, thing: null, size, area: a, now })
          tried++
          if (!at) continue
          found++
          assert.ok(!on(drawn(at, size, a), { ...pointer, width: 0, height: 0 }), `${size} at ${JSON.stringify(at)}, pointer ${JSON.stringify(pointer)}`)
          assert.ok(at.x - 21 >= a.x && at.x + 21 <= a.x + a.width && at.y - 21 >= a.y && at.y + 21 <= a.y + a.height, "the ball is on the screen")
        }
  assert.ok(found > tried * 0.8, `a spot for most pointers (${found} of ${tried})`)
})

test("#3942: beside the thing, and never on it, on the pointer or on the text cursor", () => {
  let found = 0
  for (const size of ["orb", "words", "picture"])
    for (const thing of [{ x: 200, y: 150, width: 120, height: 30 }, { x: 900, y: 600, width: 200, height: 40 }, { x: 1340, y: 30, width: 90, height: 24 }, { x: 500, y: 300, width: 400, height: 250 }]) {
      const caret = { x: thing.x + 20, y: thing.y + thing.height + 60, width: 2, height: 18 }
      const pointer = { x: 700, y: 500 }
      const at = spotFor({ pointer, thing, avoid: [caret], size, area, now: { x: 1405, y: 865 } })
      if (!at) continue
      found++
      const r = drawn(at, size, area)
      for (const b of [thing, caret, { ...pointer, width: 0, height: 0 }]) assert.ok(!on(r, b), `${size} at ${JSON.stringify(at)} is on ${JSON.stringify(b)}`)
      assert.ok(gap(at, thing) < 520, "next to it")
    }
  assert.ok(found >= 9, `found ${found} of 12`)
})

test("#3942: it keeps still while it is near enough, and when the person goes to it", () => {
  const now = { x: 600, y: 300 }
  assert.equal(spotFor({ pointer: { x: 520, y: 300 }, thing: null, size: "orb", area, now }), null, "near enough")
  assert.equal(spotFor({ pointer: { x: 610, y: 305 }, thing: null, size: "orb", area, now }), null, "the hand is on the ball")
  assert.notEqual(spotFor({ pointer: { x: 100, y: 800 }, thing: null, size: "orb", area, now }), null, "far away")
})

test("#3942: nowhere free: it stays", () => {
  assert.equal(spotFor({ pointer: { x: 700, y: 400 }, thing: area, size: "words", area, now: { x: 1405, y: 865 } }), null)
})

/** The follower with the real control and a page that puts the ball where it is told. */
function rig(t, over = {}) {
  mock.timers.enable({ apis: ["setTimeout", "Date"] })
  t.after(() => mock.timers.reset())
  const home = { x: 1405, y: 865 }
  const r = { pointer: { x: 200, y: 200 }, ball: home, went: [], logs: [], moved: 0, typing: false }
  const control = element({
    has: () => true,
    put: () => {},
    go: (to) => {
      r.went.push(to)
      if ("near" in to) r.ball = to.near ?? home
    },
    screens: () => 1,
    now: Date.now,
  })
  r.control = control
  r.follow = new OrbFollow({
    pointer: () => r.pointer,
    ball: () => r.ball,
    area: () => area,
    caret: () => null,
    typing: () => r.typing,
    move: async (ask) => control.call(ask, "side"),
    moved: () => r.moved++,
    log: (m) => r.logs.push(m),
    ...over,
  })
  r.pass = async (ms) => {
    for (let gone = 0; gone < ms; gone += 20) {
      mock.timers.tick(20)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    }
  }
  control.call({ state: "speaking" }, "voice")
  return r
}

test("#3942: it goes after the pointer without the 4 s wait, and home at the end of the talk", async (t) => {
  const r = rig(t)
  r.follow.start(null)
  await r.pass(400)
  assert.equal(r.went.length, 1)
  r.pointer = { x: 1300, y: 150 }
  await r.pass(1000)
  assert.equal(r.went.length, 2, "the second step comes within 4 s")
  assert.equal(r.moved, 1, "one move of the side model, however many steps")
  r.control.call({ state: "idle" }, "voice")
  r.follow.end()
  await r.pass(400)
  assert.deepEqual(r.went.at(-1), { near: null })
  const so = r.went.length
  r.pointer = { x: 100, y: 800 }
  await r.pass(5000)
  assert.equal(r.went.length, so, "nothing after the talk")
  assert.deepEqual(r.logs, [])
})

test("#3942: a pointer that never rests is followed in calm steps", async (t) => {
  const r = rig(t)
  r.follow.start(null)
  for (let i = 0; i < 70; i++) {
    r.pointer = { x: 200 + ((i * 97) % 1000), y: 150 + ((i * 61) % 600) }
    await r.pass(100)
  }
  assert.ok(r.went.length > 2 && r.went.length <= 11, `${r.went.length} steps in 7 s`)
})

test("#3942: what the person does with the orb wins until the talk is over", async (t) => {
  const r = rig(t)
  r.follow.start(null)
  await r.pass(400)
  r.control.call({ at: { side: "left", height: 0 } }, "person")
  const so = r.went.length
  r.pointer = { x: 1300, y: 800 }
  await r.pass(6000)
  r.follow.start(null) // the side model asks again
  await r.pass(1000)
  assert.ok(!r.went.slice(so).some((to) => to.near), "never again in this talk")
  r.control.call({ state: "idle" }, "voice")
  r.follow.end()
  r.control.call({ state: "speaking" }, "voice")
  r.follow.start(null)
  r.pointer = { x: 700, y: 400 }
  await r.pass(5000)
  assert.ok(r.went.at(-1).near, "the next talk is a new one")
})

test("#3942: it holds still while the person types", async (t) => {
  const r = rig(t)
  r.typing = true
  r.follow.start(null)
  await r.pass(2000)
  assert.equal(r.went.length, 0)
})

test("#3942: a broken bridge is logged once, not thrown", async (t) => {
  const b = rig(t, { move: async () => { throw new Error("gone") } })
  b.follow.start(null)
  await b.pass(3000)
  assert.deepEqual(b.logs, ["orb: could not follow"])
})

test("#3942: in full screen it neither steps nor goes home; after it, it goes on", async (t) => {
  const r = rig(t)
  r.follow.start(null)
  await r.pass(400)
  assert.equal(r.went.length, 1)
  r.control.call({ size: "full" }, "agent")
  r.pointer = { x: 1300, y: 150 }
  await r.pass(3000)
  assert.equal(r.went.length, 1, "no step, and not home")
  r.control.call({ size: "picture" }, "agent")
  await r.pass(1000)
  assert.equal(r.went.length, 2)
  assert.ok(r.went[1].near, "after the pointer again")
  assert.deepEqual(r.logs, [])
})

test("#3942: full screen the person opens: it stays there, and goes home once the talk is over and full screen is left", async (t) => {
  const r = rig(t)
  r.follow.start(null)
  await r.pass(400)
  r.control.call({ size: "full" }, "person")
  r.pointer = { x: 1300, y: 150 }
  await r.pass(3000)
  r.control.call({ state: "idle" }, "voice")
  r.follow.end()
  await r.pass(1000)
  assert.equal(r.went.length, 1, "not in full screen")
  r.control.call({ size: "orb" }, "person")
  assert.deepEqual(r.went.slice(1), [{ near: null }])
})

test("#3942: a size the person chooses stops it for this talk, where it is", async (t) => {
  const r = rig(t)
  r.follow.start(null)
  await r.pass(400)
  r.control.call({ size: "orb" }, "person")
  r.pointer = { x: 1300, y: 800 }
  await r.pass(6000)
  r.follow.start(null) // the side model asks again
  await r.pass(1000)
  assert.equal(r.went.length, 1)
  r.control.call({ state: "idle" }, "voice")
  r.follow.end()
  await r.pass(400)
  assert.deepEqual(r.went.at(-1), { near: null })
})
