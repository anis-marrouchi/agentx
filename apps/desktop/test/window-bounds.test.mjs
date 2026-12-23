// #3769: the Hub window's size is kept. Run with `npm test`.
import { test, mock } from "node:test"
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import bounds from "../dist/window-bounds.js"

const now = { x: 0, y: 25, width: 1440, height: 875 }
const before = { x: 0, y: 25, width: 1128, height: 791 }
const win = (full) => ({ isFullScreen: () => full, getBounds: () => now, getNormalBounds: () => before })

test("macOS keeps the size on screen; full screen keeps the size from before", () => {
  assert.deepEqual(bounds.boundsToKeep(win(false), "darwin"), now)
  assert.deepEqual(bounds.boundsToKeep(win(true), "darwin"), before)
})

test("Windows and Linux keep the size from before maximize", () => {
  assert.deepEqual(bounds.boundsToKeep(win(false), "win32"), before)
  assert.deepEqual(bounds.boundsToKeep(win(false), "linux"), before)
})

test("a resize is saved once it stops, without closing the window", () => {
  mock.timers.enable({ apis: ["setTimeout"] })
  try {
    const w = new EventEmitter()
    let saves = 0
    bounds.keepBounds(w, () => saves++)
    w.emit("resize")
    mock.timers.tick(300)
    w.emit("resize")
    mock.timers.tick(300)
    assert.equal(saves, 0)
    mock.timers.tick(200)
    assert.equal(saves, 1)
    w.emit("move")
    w.emit("closed")
    mock.timers.tick(1000)
    assert.equal(saves, 1, "nothing is saved once the window is gone")
  } finally {
    mock.timers.reset()
  }
})
