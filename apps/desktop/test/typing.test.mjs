import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { connect } from "node:net"
import { dirname } from "node:path"
import test from "node:test"
import { setTimeout as rest } from "node:timers/promises"

// When the person types and where the text cursor is (#3941): what the app
// takes from AgentX Helper, and how the two start and end together.
const { parseWriting, watchWriting, STILL } = createRequire(import.meta.url)("../dist/typing.js")
const skip = process.platform === "win32" && "the helper is on macOS only"
const caret = { x: 10, y: 20, width: 2, height: 18 }

async function until(what, why) {
  for (let i = 0; i < 300; i++) {
    if (what()) return
    await rest(10)
  }
  assert.fail(why)
}

/** A watch with a stand-in for the helper, that connects when told. */
function watch(t, more = {}) {
  const starts = []
  const heard = []
  const logs = []
  const w = watchWriting({ binary: "/x/helper", onChange: (v) => heard.push(v), log: (m) => logs.push(m), run: (file, args) => starts.push([file, ...args]), againMs: 20, ...more })
  t.after(() => w.stop())
  const path = () => starts.at(-1).at(-1)
  const helper = async () => {
    await until(() => starts.length, "the helper is started")
    const s = connect(path())
    await new Promise((ok, no) => s.once("connect", ok).once("error", no))
    s.on("error", () => {})
    return s
  }
  return { ...w, starts, heard, logs, path, helper }
}

test("#3941: only the two facts are taken from a line", () => {
  assert.deepEqual(parseWriting(JSON.stringify({ typing: true, caret, key: "a" })), { typing: true, caret })
  assert.deepEqual(parseWriting('{"typing":false,"caret":null}'), STILL)
  assert.deepEqual(parseWriting('{"typing":true,"caret":{"x":1}}'), { typing: true, caret: null })
  for (const bad of ["", "null", "{}", "[1]", '{"typing":1}', '{"typing"']) assert.equal(parseWriting(bad), null)
})

test("#3941: the helper's lines arrive whole, also in pieces", { skip }, async (t) => {
  const w = watch(t)
  const s = await w.helper()
  s.write('{"typing":true,"ca')
  await rest(20)
  assert.deepEqual(w.heard, [])
  s.write(`ret":null}\nnot a line\n${JSON.stringify({ typing: false, caret })}\n`)
  await until(() => w.heard.length === 2, "both lines")
  assert.deepEqual(w.heard, [{ typing: true, caret: null }, { typing: false, caret }])
})

test("#3941: stopping ends the helper's line, removes the folder and says that nobody types", { skip }, async (t) => {
  const w = watch(t)
  const s = await w.helper()
  s.write('{"typing":true,"caret":null}\n')
  await until(() => w.heard.length, "the line")
  const closed = new Promise((ok) => s.once("close", ok))
  s.resume()
  w.stop()
  await closed
  assert.deepEqual(w.heard.at(-1), STILL)
  await until(() => !existsSync(dirname(w.path())), "the folder is gone")
  await rest(40)
  assert.equal(w.starts.length, 1, "not started again")
})

test("#3941: a helper that ended leaves no typing behind and is started again", { skip }, async (t) => {
  const w = watch(t)
  const s = await w.helper()
  s.write('{"typing":true,"caret":null}\n')
  await until(() => w.heard.length, "the line")
  s.destroy()
  await until(() => w.starts.length === 2, "started again")
  assert.deepEqual(w.heard.at(-1), STILL)
  const again = await w.helper()
  again.write('{"typing":true,"caret":null}\n')
  await until(() => w.heard.at(-1).typing, "heard again")
})

test("#3941: an older helper that never connects is started once", { skip }, async (t) => {
  const w = watch(t, { run: (file, args, failed) => (w.starts.push([file, ...args]), failed(new Error("unknown verb"))) })
  await until(() => w.starts.length, "started")
  await rest(60)
  assert.equal(w.starts.length, 1)
  assert.equal(w.logs.length, 1, "said once in the log")
  assert.deepEqual(w.heard, [])
})

test("#3941: the installed helper is started as the app, so it keeps its own access", { skip }, async (t) => {
  const w = watch(t, { binary: "/Applications/AgentX Helper.app/Contents/MacOS/agentx-mac-helper" })
  await until(() => w.starts.length, "started")
  assert.deepEqual(w.starts[0].slice(0, -1), ["/usr/bin/open", "-n", "-g", "-a", "/Applications/AgentX Helper.app", "--args", "typing", "--socket"])
})
