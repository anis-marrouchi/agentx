// #3769: the orb floats over the Hub and never changes the Hub's bounds.
// #3920: let go, it glides to the nearest side of the screen and rests there.
// src/orb-window.ts with a stand-in for Electron. Run with `npm test`.
import { mock, test } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { EventEmitter } from "node:events"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const require = createRequire(import.meta.url)
const area = { x: 0, y: 25, width: 1440, height: 875 }
const RIGHT = 1440 - 70 // the ball's cell against the right side
const handlers = {}
const screenEvents = {}
let orb
let calm = false // Reduce Motion
let sent = []

class FakeWindow extends EventEmitter {
  constructor(o) {
    super()
    this.b = { x: o.x, y: o.y, width: o.width, height: o.height }
    this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, send: (...a) => sent.push(a), isLoading: () => false })
    orb = this
  }
  getBounds() { return { ...this.b } }
  setBounds(b) {
    this.b = { ...this.b, ...b }
    this.set = [...(this.set ?? []), b]
  }
  setIgnoreMouseEvents(on, o) { this.through = on && o?.forward === true }
  getPosition() { return [this.b.x, this.b.y] }
  setPosition(x, y) { Object.assign(this.b, { x, y }) }
  close() { this.emit("closed") }
  isDestroyed() { return false }
  isVisible() { return true }
  isMinimized() { return false }
  isFullScreen() { return false }
  setAlwaysOnTop() {}
  setVisibleOnAllWorkspaces() {}
  showInactive() {}
  loadFile(_f, o) { return (this.query = o?.query, Promise.resolve()) }
}

const electronPath = require.resolve("electron")
require.cache[electronPath] = {
  id: electronPath,
  filename: electronPath,
  loaded: true,
  exports: {
    BrowserWindow: FakeWindow,
    ipcMain: { on: (ch, fn) => (handlers[ch] = fn) },
    systemPreferences: { getAnimationSettings: () => ({ prefersReducedMotion: calm }) },
    screen: {
      on: (ev, fn) => (screenEvents[ev] = fn),
      getPrimaryDisplay: () => ({ workArea: area }),
      getAllDisplays: () => [{ workArea: area }],
      getDisplayMatching: () => ({ workArea: area }),
    },
  },
}
const orbWindow = require("../dist/orb-window.js")

const userData = mkdtempSync(join(tmpdir(), "orb-over-hub-"))
const file = join(userData, "orb-state.json")
const saved = () => JSON.parse(readFileSync(file, "utf8"))
orbWindow.setupOrb({ resources: "", userData, log: () => {}, onChange: () => {} })
process.on("exit", () => rmSync(userData, { recursive: true, force: true }))

/** A fresh orb whose saved place is `at`, with the clock in the test's hands. */
function show(t, at, platform = "linux") {
  orbWindow.hideOrb()
  const was = Object.getOwnPropertyDescriptor(process, "platform")
  Object.defineProperty(process, "platform", { ...was, value: platform })
  t.after(() => Object.defineProperty(process, "platform", was))
  calm = false
  if (at) writeFileSync(file, JSON.stringify(at))
  else rmSync(file, { force: true })
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 })
  t.after(() => mock.timers.reset())
  orbWindow.showOrb()
  orb.emit("ready-to-show")
  sent = []
}
const drag = (...a) => handlers["orb:drag"]({ sender: orb.webContents }, ...a)
/** Drags by dx, dy and lets go after a pause, so it is not a throw. */
function drop(dx, dy) {
  drag("start")
  drag("move", dx, dy)
  mock.timers.tick(200)
  drag("end")
}

test("#3769: a Hub that fills the screen keeps its size while the orb is dropped on it", (t) => {
  const hub = new FakeWindow({ ...area })
  show(t, null)
  assert.deepEqual(orb.getPosition(), [RIGHT, 830])
  drop(-500, -400)
  for (const ev of ["moved", "resized", "show", "restore", "maximize", "unmaximize"]) hub.emit(ev)
  mock.timers.tick(1000)
  handlers["orb:resize"]({ sender: orb.webContents }, 400, 300) // the voice card opens
  assert.deepEqual(hub.getBounds(), area)
})

test("#3920: let go, the orb glides to the nearest side, rests there, and the place is kept", (t) => {
  show(t, { x: RIGHT, y: 400 })
  drop(-900, 50) // to x 470: the left half
  assert.deepEqual(orb.getPosition(), [470, 450], "it starts where it was let go")
  assert.deepEqual(saved(), { x: 0, y: 450 }, "kept at once, also when the app quits in the glide")
  mock.timers.tick(100)
  const [x] = orb.getPosition()
  assert.ok(x > 0 && x < 470, `on its way (${x})`)
  mock.timers.tick(1000)
  assert.deepEqual(orb.getPosition(), [0, 450])
  orbWindow.hideOrb()
  orbWindow.showOrb()
  assert.deepEqual(orb.getPosition(), [0, 450], "the next launch shows it there")
})

test("#3920: a grab in the glide stops it, and letting go sends it to a side again", (t) => {
  show(t, { x: RIGHT, y: 400 })
  drop(-600, 0)
  mock.timers.tick(48)
  drag("start")
  const held = orb.getPosition()
  mock.timers.tick(500)
  assert.deepEqual(orb.getPosition(), held)
  drag("end")
  mock.timers.tick(1000)
  assert.deepEqual(orb.getPosition(), [RIGHT, 400])
})

test("#3920: a tap or a hold to talk moves nothing and saves nothing", (t) => {
  show(t, null)
  const at = orb.getPosition()
  drag("start")
  drag("end")
  mock.timers.tick(1000)
  assert.deepEqual(orb.getPosition(), at)
  assert.equal(existsSync(file), false)
})

test("#3920: with Reduce Motion the orb is at the side at once", (t) => {
  show(t, { x: RIGHT, y: 400 })
  calm = true
  drop(-900, 0)
  assert.deepEqual(orb.getPosition(), [0, 400])
})

test("#3920: the words open towards the inside, and the page is told which side", (t) => {
  show(t, { x: RIGHT, y: 800 })
  const e = { sender: orb.webContents }
  handlers["orb:resize"](e, 380, 200)
  assert.deepEqual(orb.getBounds(), { x: 1440 - 380, y: 800 + 70 - 200, width: 380, height: 200 })
  handlers["orb:resize"](e, 70, 70)
  drop(-1000, -600)
  mock.timers.tick(1000)
  assert.deepEqual(sent.filter((m) => m[0] === "orb:dock").at(-1), ["orb:dock", { side: "left", up: false }])
  handlers["orb:resize"](e, 380, 200)
  assert.deepEqual(orb.getBounds(), { x: 0, y: 200, width: 380, height: 200 })
})

// On macOS a window that changes size shows the ball in the wrong place for a frame.
test("#3920: on macOS the window never changes size, and the ball is always in its middle", (t) => {
  for (const at of [{ x: 0, y: 100 }, { x: RIGHT, y: 100 }, { x: 0, y: 800 }, { x: RIGHT, y: 800 }]) {
    show(t, at, "darwin")
    const e = { sender: orb.webContents }
    const first = orb.getBounds()
    assert.deepEqual([first.x + first.width / 2, first.y + first.height / 2], [at.x + 35, at.y + 35])
    assert.equal(orb.query.room, "1", "the page is told to lay itself out in it")
    handlers["orb:resize"](e, 104, 70) // pointed at: the marks
    handlers["orb:resize"](e, 398, 200) // and the words
    handlers["orb:resize"](e, 70, 70)
    assert.equal(orb.set, undefined, "pointing at it does not touch the window")
    drop(at.x ? -1000 : 1000, 20) // across the middle of the screen
    for (let i = 0; i < 10; i++) mock.timers.tick(100)
    assert.ok(orb.set.length > 2)
    for (const b of orb.set) assert.deepEqual([b.width, b.height], [first.width, first.height])
    assert.equal(orb.getBounds().x + first.width / 2, (at.x ? 0 : RIGHT) + 35)
    mock.timers.reset()
  }
})

test("#3920: on macOS clicks go through the window except where the page takes them", (t) => {
  show(t, { x: RIGHT, y: 400 }, "darwin")
  const hold = (on, sender = orb.webContents) => handlers["orb:hold"]({ sender }, on)
  assert.equal(orb.through, true, "from the start, and the page still hears the pointer")
  hold(true)
  assert.equal(orb.through, false)
  hold(false)
  assert.equal(orb.through, true)
  hold(true, {})
  assert.equal(orb.through, true, "only the orb page may ask")
  mock.timers.reset()
  show(t, null, "linux")
  hold(false)
  assert.equal(orb.through, undefined, "elsewhere the window is as large as what is shown")
})

test("#3920: a screen that changes size takes the orb with it to its side", (t) => {
  show(t, { x: RIGHT, y: 800 })
  const was = { ...area }
  t.after(() => Object.assign(area, was))
  Object.assign(area, { width: 1200, height: 700 })
  screenEvents["display-metrics-changed"]()
  const [x, y] = orb.getPosition()
  assert.ok(x === 0 || x === 1200 - 70, `at a side (${x})`)
  assert.ok(y >= area.y && y + 70 <= area.y + area.height)
})
