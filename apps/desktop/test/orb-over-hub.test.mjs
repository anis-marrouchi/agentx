// #3769: the orb floats over the Hub and never changes the Hub's bounds.
// src/orb-window.ts with a stand-in for Electron. Run with `npm test`.
import { test } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { EventEmitter } from "node:events"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const require = createRequire(import.meta.url)
const area = { x: 0, y: 25, width: 1440, height: 875 }
const handlers = {}
let orb

class FakeWindow extends EventEmitter {
  constructor(o) {
    super()
    this.b = { x: o.x, y: o.y, width: o.width, height: o.height }
    this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, send() {}, isLoading: () => false })
    orb = this
  }
  getBounds() { return { ...this.b } }
  setBounds(b) { this.b = { ...this.b, ...b } }
  getPosition() { return [this.b.x, this.b.y] }
  setPosition(x, y) { Object.assign(this.b, { x, y }) }
  isDestroyed() { return false }
  isVisible() { return true }
  isMinimized() { return false }
  isFullScreen() { return false }
  setAlwaysOnTop() {}
  setVisibleOnAllWorkspaces() {}
  showInactive() {}
  loadFile() { return Promise.resolve() }
}

const electronPath = require.resolve("electron")
require.cache[electronPath] = {
  id: electronPath,
  filename: electronPath,
  loaded: true,
  exports: {
    BrowserWindow: FakeWindow,
    ipcMain: { on: (ch, fn) => (handlers[ch] = fn) },
    screen: {
      getPrimaryDisplay: () => ({ workArea: area }),
      getAllDisplays: () => [{ workArea: area }],
      getDisplayMatching: () => ({ workArea: area }),
    },
  },
}
const orbWindow = require("../dist/orb-window.js")

test("a Hub that fills the screen keeps its size, and the orb stays where it was dropped", () => {
  const userData = mkdtempSync(join(tmpdir(), "orb-over-hub-"))
  try {
    const hub = new FakeWindow({ ...area })
    orbWindow.setupOrb({ resources: "", userData, log: () => {}, onChange: () => {} })
    // The docking of #3743 hung on this call; without it that code would pass by accident.
    orbWindow.followHub?.(() => hub, hub)
    orbWindow.showOrb()
    orb.emit("ready-to-show")
    const e = { sender: orb.webContents }

    handlers["orb:drag"](e, "start")
    orb.setPosition(700, 400)
    handlers["orb:drag"](e, "end")
    for (const ev of ["moved", "resized", "show", "restore", "maximize", "unmaximize"]) hub.emit(ev)
    assert.deepEqual(orb.getPosition(), [700, 400])
    assert.deepEqual(JSON.parse(readFileSync(join(userData, "orb-state.json"), "utf8")), { x: 700, y: 400 })

    handlers["orb:resize"](e, 400, 300) // the voice card opens
    assert.equal(orb.getBounds().width, 400)
    assert.deepEqual(hub.getBounds(), area)
  } finally {
    rmSync(userData, { recursive: true, force: true })
  }
})
