import assert from "node:assert/strict"
import { createRequire } from "node:module"
import test from "node:test"

// Lumen's picture in the orb (#3941): who may say what. Electron is stood in
// for by a list of handlers.
const require = createRequire(import.meta.url)
const handlers = {}
const ipcMain = { on: (c, fn) => (handlers[c] = fn), handle: (c, fn) => (handlers[c] = fn) }
require.cache[require.resolve("electron")] = { exports: { ipcMain } }
const { isAt, setupPicture } = require("../dist/orb-picture.js")

const URL_ = "http://127.0.0.1:18882/"

test("#3941: only Lumen's own server is its page", () => {
  assert.equal(isAt(URL_, "http://127.0.0.1:18882/live.html?x=1"), true)
  for (const page of ["http://127.0.0.1:18883/", "https://127.0.0.1:18882/", "http://127.0.0.1:18882.example.com/", "http://127.0.0.1:18882@example.com/", "about:blank", ""]) assert.equal(isAt(URL_, page), false, page)
})

test("#3941: the picture may say a few words, from its own frame only", () => {
  const sent = []
  let focused = 0
  let looks = []
  const orb = { mainFrame: { frames: [] } }
  const frame = { parent: orb.mainFrame, url: URL_, executeJavaScript: async (s) => looks.push(s) }
  orb.mainFrame.frames.push(frame)
  let url = URL_
  setupPicture({ url: URL_, shown: () => url, isOrb: (e) => e.sender === orb && e.senderFrame === orb.mainFrame, isOrbContents: (wc) => wc === orb, send: (...a) => sent.push(a), focus: () => focused++ })
  const says = (what, from = frame, sender = orb) => handlers["orb:picture-says"]({ sender, senderFrame: from }, what)
  says("full")
  says("key")
  assert.deepEqual(sent, [["orb:picture-said", "full"]])
  assert.equal(focused, 1, "typing there gives the orb's window the keyboard")
  says("quit")
  says({ toString: () => "full" })
  says("full", null)
  says("full", orb.mainFrame)
  says("full", { parent: orb.mainFrame, url: "https://example.com/" })
  says("full", { parent: frame, url: URL_ })
  says("full", frame, {})
  assert.equal(sent.length, 1)

  const main = { sender: orb, senderFrame: orb.mainFrame }
  assert.equal(handlers["orb:picture"](main), URL_)
  assert.equal(handlers["orb:picture"]({ sender: orb, senderFrame: frame }), "")
  handlers["orb:picture-look"](main, "picture")
  handlers["orb:picture-look"](main, '");evil("')
  handlers["orb:picture-look"]({ sender: orb, senderFrame: frame }, "full")
  assert.deepEqual(looks, ['window.looks?.("window")', 'window.looks?.("orb")'])
})
