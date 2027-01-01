import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { setTimeout as rest } from "node:timers/promises"
import vm from "node:vm"

// The open picture is pulled (#3941), from Lumen's "drag" to the place that is
// kept. Electron is stood in for; the page in between is orb-page.test.mjs.
const require = createRequire(import.meta.url)

/** The preload in the picture's frame, and a hand on it. */
function picture(width = 520) {
  const sent = []
  const heard = {}
  const window = { innerWidth: width, screen: { width: 1440 }, addEventListener: (k, fn, capture) => (heard[k] = Object.assign(fn, { capture })) }
  const world = {}
  const electron = { contextBridge: { exposeInMainWorld: (k, v) => (world[k] = v) }, ipcRenderer: { send: (...a) => sent.push(a), on() {} }, webFrame: {} }
  vm.runInNewContext(readFileSync(new URL("../dist/orb-preload.js", import.meta.url), "utf8"), { window, Date: { now: () => clock.now }, process: { isMainFrame: false }, exports: {}, require: () => electron })
  const hand = (k, x, y, buttons = 1) => heard[k]({ screenX: x, screenY: y, buttons })
  /** True when Lumen's page gets the click. */
  const click = () => {
    let gets = true
    heard.click({ stopImmediatePropagation: () => (gets = false) })
    return gets
  }
  const clock = { now: 1000 }
  const pulls = () => sent.filter((m) => m[0] === "orb:picture-pull")
  return { sent, clock, pulls, heard, hand, click, says: world.webkit.messageHandlers.win.postMessage }
}

test("#3941: a press that moved pulls the picture from where it began, until it is let go", () => {
  const p = picture()
  p.hand("mousedown", 100, 100)
  p.hand("mousemove", 103, 100)
  assert.deepEqual(p.sent, [], "a tap that shakes is a tap")
  p.says("drag")
  p.hand("mousemove", 110, 90)
  p.hand("mouseup", 110, 90, 0)
  p.hand("mousemove", 300, 300, 0)
  const pull = "orb:picture-pull"
  assert.deepEqual(p.pulls(), [[pull, "start", 100, 100], [pull, "move", 110, 90], [pull, "end", undefined, undefined]])
  assert.ok(p.heard.click.capture, "before Lumen's own")
  assert.equal(p.click(), false, "the end of a pull is no tap: nothing pauses or opens")
  assert.equal(p.click(), true)
})

test("#3941: a pull always ends, and taps and the other words pass", () => {
  for (const end of [(p) => p.hand("mousemove", 1, 1, 0), (p) => p.heard.pagehide(), (p) => p.hand("mousedown", 1, 1)]) {
    const p = picture()
    p.hand("mousedown", 1, 1)
    p.says("drag")
    end(p)
    assert.equal(p.pulls().at(-1)[1], "end")
    p.hand("mouseup", 1, 1, 0)
    assert.equal(p.pulls().length, 2)
  }
  const p = picture()
  p.hand("mousedown", 1, 1)
  p.hand("mouseup", 1, 1, 0)
  assert.equal(p.click(), true)
  p.says("full")
  assert.deepEqual(p.sent, [["orb:picture-says", "full"]])
})

test("#3941: the picture says that the pointer came, now and then that it is still there, and once that it left", () => {
  const p = picture()
  for (const x of [1, 2, 3]) p.hand("mousemove", x, 1, 0)
  assert.equal(p.sent.length, 1)
  p.clock.now += 250
  p.hand("mousemove", 4, 1, 0)
  p.heard.mouseout({ relatedTarget: {} }) // from one part of it to another
  p.heard.mouseout({ relatedTarget: null })
  p.hand("mousemove", 1, 1, 1) // something dragged across it
  assert.deepEqual(p.sent.map((m) => m[1]), ["over", "over", "out"])
})

test("#3941: in full screen nothing is pulled, and the click stays a click", () => {
  const p = picture(1440)
  p.hand("mousedown", 1, 1)
  p.says("drag")
  p.hand("mousemove", 50, 50)
  assert.deepEqual(p.sent, [])
  assert.equal(p.click(), true)
})

test("#3941: the app moves the ball with the picture, by the hand's screen, and keeps the place", { skip: process.platform !== "darwin" && "the picture is on macOS only" }, async (t) => {
  const userData = mkdtempSync(join(tmpdir(), "orb-pull-"))
  t.after(() => rmSync(userData, { recursive: true, force: true }))
  const one = { x: 0, y: 0, width: 1440, height: 900 }
  const two = { x: 1440, y: 0, width: 1920, height: 1080 }
  const displays = [one, two].map((b) => ({ bounds: b, workArea: b }))
  const handlers = {}
  const sent = []
  let bounds
  const mainFrame = {}
  const webContents = { mainFrame, send: (...a) => sent.push(a), on() {}, setWindowOpenHandler() {} }
  class BrowserWindow {
    webContents = webContents
    isDestroyed = () => false
    setBounds = (b) => (bounds = b)
    loadFile = async () => {}
  }
  for (const k of ["setAlwaysOnTop", "setVisibleOnAllWorkspaces", "setIgnoreMouseEvents", "once", "on"]) BrowserWindow.prototype[k] = () => {}
  const middle = (r) => r.x + r.width / 2
  const screen = { getAllDisplays: () => displays, getPrimaryDisplay: () => displays[0], getDisplayMatching: (r) => displays[middle(r) < 1440 ? 0 : 1], on() {} }
  require.cache[require.resolve("electron")] = { exports: { BrowserWindow, screen, ipcMain: { on: (k, fn) => (handlers[k] = fn) }, systemPreferences: { getAnimationSettings: () => ({}) } } }
  const orb = require("../dist/orb-window.js")
  orb.setupOrb({ resources: "", userData, log: (m) => assert.fail(m), onChange() {} })
  orb.showOrb()
  const says = (k, ...a) => handlers[k]({ sender: webContents, senderFrame: mainFrame }, ...a)
  const place = () => sent.filter((m) => m[0] === "orb:place").at(-1)[1]
  const saved = () => JSON.parse(readFileSync(join(userData, "orb-state.json"), "utf8"))
  const pull = { x: -400, y: -100, left: -491, right: 29, top: -321.5, bottom: 29 }

  says("orb:drag", "start", { x: 1405, y: 865 }, pull)
  says("orb:drag", "move", 300, -500)
  let p = place()
  assert.deepEqual([p.x, p.y, p.side, p.up, p.held, p.screen], [1705, 365, "right", true, true, one], "as it was, and on the hand's screen")
  says("orb:drag", "move", 600, -500)
  assert.equal(place().screen, two)
  says("orb:hop")
  assert.deepEqual(bounds, two, "the window goes where the hand is")
  await rest(150) // the hand rests: not thrown
  says("orb:drag", "end")
  p = place()
  assert.deepEqual([p.x, p.side, p.held, p.screen], [1440 + 35, "left", false, two])
  assert.deepEqual(saved(), { x: 1440, y: p.y - 35 })

  // A pull that moved nothing ends too, so the page is not left waiting.
  sent.length = 0
  says("orb:drag", "start", { x: p.x, y: p.y }, pull)
  says("orb:drag", "end")
  assert.equal(place().held, false)

  // It stepped aside for the text cursor: a press there keeps the saved place.
  const home = saved()
  const other = { x: 1440 + 1920 - 35, y: p.y, aside: true }
  says("orb:drag", "start", other, null)
  says("orb:drag", "end")
  assert.deepEqual(saved(), home)
  // And it is pulled from where it stood, not from the saved place.
  says("orb:drag", "start", other, null)
  says("orb:drag", "move", -10, 0)
  assert.equal(place().x, other.x - 10)
  await rest(150)
  says("orb:drag", "end")
  assert.equal(saved().x, 1440 + 1920 - 70, "a real move is saved, on the side it was let go")
  says("orb:drag", "start", { ...other, x: 1440 + 35 }, null)
  says("orb:drag", "end")
  says("orb:drag", "start")
  says("orb:drag", "move", 0, -100)
  assert.equal(place().x, other.x, "the press before changed nothing")
  says("orb:drag", "end")
})
