// "Orb makes room by itself" in Settings › Voice (src/node-switches.ts), against a stand-in node.
import { test } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import switchesModule from "../dist/node-switches.js"

const { NodeSwitches, readChange } = switchesModule

const until = async (ok, what) => {
  for (let i = 0; i < 200; i++) {
    if (ok()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.fail(`never: ${what}`)
}

test("only a true or false is a change", () => {
  assert.equal(readChange(": open"), null)
  assert.equal(readChange("data: nonsense"), null)
  assert.equal(readChange('data: {"orbSide":"no"}'), null)
  assert.equal(readChange('data: {"orbSide":false}'), false)
})

/** A node that keeps the value of the open line, and an app whose switch is `a.side`. */
async function setup(t, { take = () => {}, opening = () => {} } = {}) {
  const s = { opened: [], told: [], has: null, say: () => {} }
  const server = http.createServer(async (req, res) => {
    if (req.method === "GET") {
      const q = new URL(req.url, "http://x").searchParams
      s.opened.push(q.get("orbSide"))
      s.line = q.get("line")
      s.has = q.get("orbSide") === "true"
      await opening()
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      s.say = (d) => res.write(`data: ${JSON.stringify(d)}\n\n`)
      return res.write(": open\n\n")
    }
    let body = ""
    for await (const c of req) body += c
    const d = JSON.parse(body)
    const nth = s.told.push(d.orbSide)
    assert.equal(d.line, s.line)
    const status = (await take(nth)) ?? 200
    if (status === 200 || status === "lost") s.has = d.orbSide
    if (status === "lost") return req.socket.destroy()
    res.writeHead(status).end("{}")
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const a = { side: true, changes: [], click: (v) => { a.side = v; line.tell() } }
  const line = new NodeSwitches({
    daemon: `http://127.0.0.1:${server.address().port}`,
    side: () => a.side,
    change: (v) => { a.changes.push(v); a.click(v) }, // as main.ts: saved, then told
    log: () => {},
  })
  t.after(() => {
    line.close()
    server.closeAllConnections()
    server.close()
  })
  return { s, a, line }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

test("the node is told the switch, a change from the Hub goes the menu's way, and each is answered once", async (t) => {
  const { s, a, line } = await setup(t)
  line.tell()
  line.follow()
  await until(() => s.opened.length === 1, "opened")
  await wait(50)
  assert.deepEqual([s.opened, s.told], [["true"], []])

  s.say({ orbSide: false })
  await until(() => s.told.length === 1, "answered")
  await wait(50)
  s.say({ orbSide: false }) // nothing to change, and still answered
  await until(() => s.told.length === 2, "answered again")
  await wait(50)
  assert.deepEqual(a.changes, [false])
  assert.deepEqual(s.told, [false, false])

  a.click(true)
  line.tell()
  await until(() => s.told.length === 3, "told of the click")
  await wait(50)
  assert.deepEqual(s.told, [false, false, true])
})

test("a change the node did not take is sent again", async (t) => {
  const { s, a, line } = await setup(t, { take: (nth) => (nth === 1 ? 500 : 200) })
  line.follow()
  await until(() => s.opened.length === 1, "opened")
  await wait(50)
  a.click(false)
  await until(() => s.has === false, "the node has it")
  assert.deepEqual(s.told, [false, false])
})

test("a click while the line is still opening reaches the node", async (t) => {
  const { s, a, line } = await setup(t, { opening: () => wait(100) })
  line.follow()
  await until(() => s.opened.length === 1, "asked")
  a.click(false)
  await until(() => s.has === false, "the node has it")
})

test("two quick clicks end on the last one, also when the first is slow", async (t) => {
  const { s, a, line } = await setup(t, { take: (nth) => (nth === 1 ? wait(100) : undefined) })
  line.follow()
  await until(() => s.opened.length === 1, "opened")
  await wait(50)
  a.click(false)
  await until(() => s.told.length === 1, "the first is on its way")
  a.click(true)
  await until(() => s.told.length === 2, "the second follows")
  await wait(150)
  assert.deepEqual([s.told, s.has], [[false, true], true])
})

test("a click back after the node took the change but its answer got lost", async (t) => {
  const { s, a, line } = await setup(t, { take: (nth) => (nth === 1 ? "lost" : 200) })
  line.follow()
  await until(() => s.opened.length === 1, "opened")
  await wait(50)
  a.click(false)
  await until(() => s.has === false, "the node took it")
  a.click(true)
  await until(() => s.has === true, "the node has the click back")
  assert.deepEqual([s.told, a.side], [[false, true], true])
})
