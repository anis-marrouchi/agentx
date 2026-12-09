// Run with `npm test` (compiles src/ to dist/ first).
import { test } from "node:test"
import assert from "node:assert/strict"
import dl from "../dist/deep-link.js"

const BASE = "http://127.0.0.1:4202"
const open = (path) => `agentx://open?path=${encodeURIComponent(path)}`

test("open: a dashboard path opens on the dashboard", () => {
  assert.deepEqual(dl.deepLinkTarget(open("/hub"), BASE), { ok: true, url: BASE + "/hub" })
  assert.deepEqual(dl.deepLinkTarget(open("/hub/tasks?id=42#top"), BASE), { ok: true, url: BASE + "/hub/tasks?id=42#top" })
  assert.deepEqual(dl.deepLinkTarget("agentx://open/?path=/hub", BASE), { ok: true, url: BASE + "/hub" })
  // A dashboard under a sub-path keeps it.
  assert.deepEqual(dl.deepLinkTarget(open("/hub"), "https://box.example/agentx"), { ok: true, url: "https://box.example/agentx/hub" })
})

test("open: paths that leave the dashboard are refused", () => {
  for (const path of ["", "hub", "//evil.example/x", "/\\evil.example", "@evil.example/", "http://evil.example/", "/hub\nx", "/hub\u0000"]) {
    const r = dl.deepLinkTarget(open(path), BASE)
    assert.equal(r.ok, false, `refused: ${JSON.stringify(path)}`)
  }
  // Even without the leading-slash check, the origin check holds.
  assert.equal(dl.deepLinkTarget(open("/x"), "not a url").ok, false)
})

test("only the open command exists", () => {
  for (const link of [
    "agentx://run?cmd=rm",
    "agentx://approve?id=1",
    "agentx://open/extra?path=/hub",
    "https://127.0.0.1:4202/hub",
    "agentx:open?path=/hub",
    "not a url",
  ]) {
    assert.equal(dl.deepLinkTarget(link, BASE).ok, false, link)
  }
})

test("argv: the first agentx:// link is found, else null", () => {
  assert.equal(dl.deepLinkFromArgv(["/Applications/AgentX", "--flag", "agentx://open?path=/hub", "agentx://open?path=/x"]), "agentx://open?path=/hub")
  assert.equal(dl.deepLinkFromArgv(["AgentX.exe", "AGENTX://open?path=/hub"]), "AGENTX://open?path=/hub")
  assert.equal(dl.deepLinkFromArgv(["AgentX.exe", "--hidden"]), null)
  assert.equal(dl.deepLinkFromArgv([]), null)
})

test("queue: links before ready wait, then run in order; after ready they run at once", () => {
  const ran = []
  const q = new dl.DeepLinkQueue((l) => ran.push(l))
  q.push("a")
  q.push("b")
  assert.deepEqual(ran, [])
  q.ready()
  assert.deepEqual(ran, ["a", "b"])
  q.push("c")
  q.ready() // a second ready runs nothing again
  assert.deepEqual(ran, ["a", "b", "c"])
})

test("log: long links are cut", () => {
  assert.equal(dl.linkForLog("abc", 5), "abc")
  assert.equal(dl.linkForLog("abcdefgh", 5), "abcde…")
})
