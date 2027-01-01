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

test("the node is told the switch, a change from the Hub goes the menu's way, and each is answered once", async (t) => {
  const s = { opened: [], told: [], say: () => {} }
  const server = http.createServer((req, res) => {
    if (req.method === "GET") {
      s.opened.push(req.url)
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      s.say = (d) => res.write(`data: ${JSON.stringify(d)}\n\n`)
      return res.write(": open\n\n")
    }
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", () => {
      s.told.push(JSON.parse(body))
      res.end("{}")
    })
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  let side = true
  const clicks = []
  const line = new NodeSwitches({
    daemon: `http://127.0.0.1:${server.address().port}`,
    side: () => side,
    change: (v) => { clicks.push(v); side = v; line.tell() }, // as main.ts: saved, then told
    log: () => {},
  })
  t.after(() => {
    line.close()
    server.closeAllConnections()
    server.close()
  })
  line.tell()
  line.follow()
  await until(() => s.opened.length === 1, "opened")
  assert.deepEqual(s.opened, ["/voice/switches/app?orbSide=true"])

  s.say({ orbSide: false })
  await until(() => s.told.length === 1, "answered")
  s.say({ orbSide: false }) // nothing to change, and still answered
  await until(() => s.told.length === 2, "answered again")
  assert.deepEqual(clicks, [false])
  assert.deepEqual(s.told, [{ orbSide: false }, { orbSide: false }])

  side = true // a click in the menu
  line.tell()
  line.tell()
  await until(() => s.told.length === 3, "told of the click")
  assert.deepEqual(s.told.at(-1), { orbSide: true })
})
