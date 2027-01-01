// Run with `npm test` (compiles src/ to dist/ first).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import place from "../dist/orb-place.js"

const { CELL, GLIDE_MS, dockOf, glideAt, orbPlace, parsePlace, parsePull, placeIn, settle, settlePicture, speedOf, windowAt } = place
const main = { x: 0, y: 25, width: 1440, height: 875 }
const second = { x: 1440, y: 0, width: 1920, height: 1080 }
const still = { x: 0, y: 0 }
const RIGHT = 1440 - CELL
const BOTTOM = 25 + 875 - CELL

test("a saved place is read back; anything else is no place", () => {
  assert.deepEqual(parsePlace({ x: 10.4, y: 20 }), { x: 10, y: 20 })
  assert.equal(parsePlace({ x: "1", y: 2 }), null)
  assert.equal(parsePlace(null), null)
})

test("first launch: the bottom right corner of the main screen", () => {
  assert.deepEqual(orbPlace(null, [main], main), { x: RIGHT, y: BOTTOM })
})

test("#3920: a place saved by an older orb, in the middle, comes back at its nearest side", () => {
  assert.deepEqual(orbPlace({ x: 300, y: 400 }, [main], main), { x: 0, y: 400 })
  assert.deepEqual(orbPlace({ x: 900, y: 400 }, [main], main), { x: RIGHT, y: 400 })
})

test("the saved place stays on its own screen; when that screen is gone, the default place", () => {
  const onSecond = { x: 1440, y: 500 } // the left side of the second screen
  assert.deepEqual(orbPlace(onSecond, [main, second], main), onSecond)
  assert.deepEqual(orbPlace(onSecond, [main], main), { x: RIGHT, y: BOTTOM })
})

test("#3920: let go, it goes to the nearest side at the same height", () => {
  assert.deepEqual(settle({ x: 600, y: 300 }, still, main), { x: 0, y: 300 })
  assert.deepEqual(settle({ x: 760, y: 300 }, still, main), { x: RIGHT, y: 300 })
  assert.equal(settle({ x: 760, y: 2000 }, still, main).y, BOTTOM, "never under the Dock")
  assert.equal(settle({ x: 760, y: -50 }, still, main).y, 25, "never under the menu bar")
})

test("#3920: a throw goes where it points", () => {
  assert.equal(settle({ x: 600, y: 300 }, { x: 2000, y: 0 }, main).x, RIGHT)
  assert.equal(settle({ x: 760, y: 300 }, { x: -2000, y: 500 }, main).x, 0)
  assert.equal(settle({ x: 760, y: 300 }, { x: 0, y: 500 }, main).y, 380)
})

test("#3920: the speed is that of the last moment; held still before letting go is no throw", () => {
  const trail = [{ x: 0, y: 0, t: 0 }, { x: 100, y: 0, t: 1000 }, { x: 150, y: 10, t: 1050 }]
  assert.deepEqual(speedOf(trail, 1060), { x: 1000, y: 200 })
  assert.deepEqual(speedOf(trail, 1500), still)
  assert.deepEqual(speedOf([], 0), still)
})

test("#3920: the glide starts where it was let go and lands exactly on its place", () => {
  const from = { x: 700, y: 400 }
  const to = { x: RIGHT, y: 420 }
  assert.deepEqual(glideAt(from, to, 0), from)
  const mid = glideAt(from, to, 100).x
  assert.ok(mid > from.x && mid < to.x)
  assert.deepEqual(glideAt(from, to, GLIDE_MS), to)
  const before = glideAt(from, to, GLIDE_MS - 1)
  assert.ok(Math.abs(before.x - to.x) <= 1, "no jump at the end")
})

test("#3920: the words open towards the inside, and the ball does not move", () => {
  const size = { width: 380, height: 200 }
  for (const [cell, dock] of [
    [{ x: 0, y: 25 }, { side: "left", up: false }],
    [{ x: RIGHT, y: 25 }, { side: "right", up: false }],
    [{ x: 0, y: BOTTOM }, { side: "left", up: true }],
    [{ x: RIGHT, y: BOTTOM }, { side: "right", up: true }],
  ]) {
    assert.deepEqual(dockOf(cell, main), dock)
    const b = windowAt(cell, size, dock, main)
    assert.ok(b.x >= main.x && b.x + b.width <= main.x + main.width && b.y >= main.y && b.y + b.height <= main.y + main.height, "on the screen")
    // The page draws the ball in the docked corner: that corner is the cell.
    assert.equal(dock.side === "left" ? b.x : b.x + b.width - CELL, cell.x)
    assert.equal(dock.up ? b.y + b.height - CELL : b.y, cell.y)
  }
})

test("C2: a window taller than the room it has is kept on the screen", () => {
  const low = { x: 0, y: 0, width: 1000, height: 300 }
  const cell = { x: 0, y: 100 }
  const b = windowAt(cell, { width: 300, height: 280 }, dockOf(cell, low), low)
  assert.deepEqual(b, { x: 0, y: 20, width: 300, height: 280 })
})

test("#3941: asked to go somewhere, what is left out stays as it is", () => {
  const now = { side: "right", cell: { x: RIGHT, y: 25 + (875 - CELL) / 2 }, area: main }
  assert.deepEqual(placeIn(main, { side: "left" }, now), { x: 0, y: Math.round(now.cell.y) })
  assert.deepEqual(placeIn(main, { height: 1 }, now), { x: RIGHT, y: BOTTOM })
  assert.deepEqual(placeIn(main, { height: 9 }, now), { x: RIGHT, y: BOTTOM }, "never off the screen")
  assert.deepEqual(placeIn(main, { height: NaN }, now), placeIn(main, {}, now))
  assert.deepEqual(placeIn(second, {}, now), { x: 1440 + 1920 - CELL, y: (1080 - CELL) / 2 }, "the same height on the other screen")
})

// The picture at the right side, opened upwards: 520 wide, the ball in its lower right corner.
const pull = { x: -200, y: -200, left: -491, right: 29, top: -321.5, bottom: 29 }
const H = 350.5
/** The cell for a picture whose upper left corner is at x, y. */
const cellOf = (x, y) => ({ x: x - pull.left - CELL / 2, y: y - pull.top - CELL / 2 })

test("#3941: a picture let go stays at its height and goes to the side it is nearest to", () => {
  const low = settlePicture(cellOf(700, 480), still, main, pull)
  assert.deepEqual(low, { x: RIGHT, y: Math.round(480 + H - 29 - CELL / 2) }, "the ball in its lower corner")
  assert.deepEqual(settlePicture(cellOf(400, 480), still, main, pull).x, 0, "the ball is right of the middle, the picture is not")
  const high = settlePicture(cellOf(700, 100), still, main, pull)
  assert.deepEqual(high, { x: RIGHT, y: 100 + 29 - CELL / 2 }, "the ball in its upper corner")
  assert.equal(settlePicture(cellOf(400, 480), { x: 3000, y: 0 }, main, pull).x, RIGHT, "thrown")
})

test("#3941: a picture let go over any edge, on either screen, comes back whole", () => {
  for (const area of [main, second]) {
    for (const [x, y] of [[-400, 300], [area.width - 100, 300], [300, -300], [300, area.height - 40], [-400, -300], [area.width, area.height]]) {
      const cell = settlePicture(cellOf(area.x + x, area.y + y), still, area, pull)
      const { up } = dockOf(cell, area)
      const ball = cell.y + CELL / 2
      const [top, bottom] = up ? [ball + pull.top, ball + 29] : [ball - 29, ball - pull.top]
      assert.ok(top >= area.y + 7 && bottom <= area.y + area.height - 7, `${x},${y}: ${top}..${bottom}`)
      assert.ok(cell.x === area.x || cell.x === area.x + area.width - CELL)
      assert.deepEqual(orbPlace(cell, [main, second], main), cell, "the saved place is the same place")
    }
  }
})

test("#3941: a pull is six numbers that make a box", () => {
  assert.deepEqual(parsePull({ ...pull, more: 1 }), pull)
  for (const bad of [null, 1, {}, { ...pull, x: NaN }, { ...pull, top: "1" }, { ...pull, left: 40 }]) assert.equal(parsePull(bad), null)
})

test("#3941: the page keeps the cell's half around the ball where the window is small", () => {
  const css = readFileSync(new URL("../resources/orb/orb.css", import.meta.url), "utf8")
  assert.match(css, new RegExp(`\\.stage \\{[^}]*left: ${CELL / 2}px; top: ${CELL / 2}px;`))
  assert.match(readFileSync(new URL("../resources/orb/orb.js", import.meta.url), "utf8"), new RegExp(`const CELL = ${CELL / 2}\\b`))
})
