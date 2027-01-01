// The window's side of following (#3942), with a stand-in for Electron: what is
// saved, what a press does, and where the orb is once it is over.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, existsSync, readFileSync, writeFileSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { EventEmitter } from "node:events"

const require = createRequire(import.meta.url)
const Module = require("node:module")
const one = { bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 25, width: 1440, height: 805 } }
const two = { bounds: { x: 1440, y: -180, width: 1920, height: 1080 }, workArea: { x: 1440, y: -155, width: 1920, height: 1055 } }
const displays = [one, two]
const away = (v, from, room) => Math.max(from - v, 0, v - from - room)
const nearest = (p) => [...displays].sort((a, b) => Math.hypot(away(p.x, a.bounds.x, a.bounds.width), away(p.y, a.bounds.y, a.bounds.height)) - Math.hypot(away(p.x, b.bounds.x, b.bounds.width), away(p.y, b.bounds.y, b.bounds.height)))[0]
const ipcMain = new EventEmitter()
const screen = Object.assign(new EventEmitter(), {
  getAllDisplays: () => displays,
  getPrimaryDisplay: () => one,
  getDisplayNearestPoint: nearest,
  getDisplayMatching: (r) => nearest({ x: r.x + r.width / 2, y: r.y + r.height / 2 }),
})
let page
class BrowserWindow extends EventEmitter {
  constructor() {
    super()
    this.webContents = Object.assign(new EventEmitter(), { mainFrame: {}, sent: [], send: (c, ...a) => this.webContents.sent.push([c, ...a]), setWindowOpenHandler() {}, isLoading: () => false })
    page = this.webContents
  }
  isDestroyed() { return false }
  isVisible() { return true }
  loadFile() { return Promise.resolve() }
}
for (const k of ["setBounds", "setIgnoreMouseEvents", "setAlwaysOnTop", "setVisibleOnAllWorkspaces", "showInactive", "setMinimumSize", "setHiddenInMissionControl"]) BrowserWindow.prototype[k] ??= () => {}

const load = Module._load
Module._load = (name, ...rest) => (name === "electron" ? { BrowserWindow, ipcMain, screen, systemPreferences: { getAnimationSettings: () => ({ prefersReducedMotion: true }) } } : load(name, ...rest))
const orb = require("../dist/orb-window.js")
Module._load = load

const dir = mkdtempSync(join(tmpdir(), "orb-near-"))
const file = join(dir, "orb-state.json")
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const OWN = { x: 1370, y: 700 } // its own cell, saved: at the right edge
const logs = []
orb.setupOrb({ dataDir: dir, userData: dir, stateDir: dir, resources: dir, preload: "", onChange() {}, log: (m, e) => logs.push([m, e]) })

const send = (channel, ...a) => ipcMain.emit(channel, { sender: page, senderFrame: page.mainFrame }, ...a)
const spot = () => page.sent.filter(([c]) => c === "orb:place").at(-1)[1]
const saved = () => JSON.parse(readFileSync(file, "utf8"))
const centre = { x: OWN.x + 35, y: OWN.y + 35 }
/** A fresh orb at its own place. */
function fresh() {
  writeFileSync(file, JSON.stringify(OWN))
  orb.showOrb()
  screen.emit("display-metrics-changed") // puts it back at the saved place
  assert.deepEqual([spot().x, spot().y], [centre.x, centre.y])
  assert.ok(!spot().near)
}

test("#3942: beside a point it is told so, the place is not saved, and its own place stays the saved one", () => {
  fresh()
  const rest = orb.orbRest()
  send("orb:go", { near: { x: 300, y: 300 } })
  assert.deepEqual([spot().x, spot().y, spot().near], [300, 300, true])
  assert.deepEqual(saved(), OWN)
  assert.deepEqual(orb.orbRest(), rest, "the side model still hears the own place")
  assert.deepEqual(orb.orbBall(), { x: 300, y: 300 })
  send("orb:go", { near: null })
  assert.deepEqual([spot().x, spot().y, spot().near], [centre.x, centre.y, undefined])
  assert.deepEqual(saved(), OWN)
})

test("#3942: the screen comes from the point, and the whole ball stays in its work area", () => {
  fresh()
  send("orb:go", { near: { x: 2000, y: -400 } })
  assert.deepEqual([spot().x, spot().y], [2000, two.workArea.y + 35])
  assert.deepEqual(spot().area, two.workArea)
  for (const bad of [{ near: { x: NaN, y: 1 } }, { near: "here" }, { near: {} }]) send("orb:go", bad)
  assert.equal(spot().x, 2000, "a broken point changes nothing")
})

test("#3942: another place during following counts from its own place, and is saved", () => {
  fresh()
  send("orb:go", { near: { x: 300, y: 300 } })
  send("orb:go", { side: "left" })
  assert.equal(spot().y, centre.y, "the height it had, not the one it followed to")
  assert.ok(!spot().near)
  assert.equal(saved().y, OWN.y)
  assert.ok(saved().x < 100)
})

test("#3942: a press that moves nothing saves nothing; the end of following waits for it", () => {
  fresh()
  send("orb:go", { near: { x: 300, y: 300 } })
  send("orb:drag", "start", { x: 300, y: 300 })
  send("orb:drag", "end")
  assert.deepEqual(saved(), OWN)
  assert.equal(spot().near, true, "it goes on following")
  send("orb:drag", "start", { x: 300, y: 300 })
  send("orb:go", { near: null })
  assert.equal(spot().x, 300, "the hand keeps it")
  send("orb:drag", "end")
  assert.deepEqual([spot().x, spot().y, spot().near], [centre.x, centre.y, undefined], "home once let go")
  assert.deepEqual(saved(), OWN)
})

test("#3942: a tap on its way home saves nothing, and it goes on home; a drag then is still the person's", () => {
  fresh()
  send("orb:go", { near: { x: 300, y: 300 } })
  send("orb:go", { near: null })
  send("orb:drag", "start", { x: 700, y: 450 }) // the page shows the ball half way
  send("orb:drag", "end")
  assert.deepEqual(saved(), OWN)
  assert.deepEqual([spot().x, spot().y, spot().near], [centre.x, centre.y, undefined])
  send("orb:drag", "start", { x: 700, y: 450 }) // caught a second time
  send("orb:drag", "move", -400, 0)
  send("orb:drag", "end")
  assert.ok(saved().x < 100, "dragged to the left edge")
  assert.ok(!spot().near)
})

test("#3942: a drag during following is the person's: that place is saved, and it stays there", () => {
  fresh()
  send("orb:go", { near: { x: 300, y: 300 } })
  send("orb:drag", "start", { x: 300, y: 300 })
  send("orb:drag", "move", 20, 150)
  send("orb:go", { near: { x: 900, y: 500 } })
  assert.notEqual(spot().x, 900)
  send("orb:drag", "end")
  assert.notDeepEqual(saved(), OWN)
  assert.ok(!spot().near)
  const at = saved()
  send("orb:go", { near: null })
  assert.deepEqual([spot().x, spot().y], [at.x + 35, at.y + 35])
})

test("#3942: a changed screen puts it back at its own place", () => {
  fresh()
  send("orb:go", { near: { x: 300, y: 300 } })
  screen.emit("display-metrics-changed")
  assert.deepEqual([spot().x, spot().y, spot().near], [centre.x, centre.y, undefined])
  assert.deepEqual(logs, [])
})
