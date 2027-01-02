// The link to Lumen, the answer window (src/lumen.ts), against a stand-in server.
import { test } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import lumenModule from "../dist/lumen.js"

const { Lumen, readLumen, readMoment } = lumenModule

const until = async (ok, what) => {
  for (let i = 0; i < 200; i++) {
    if (ok()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.fail(`never: ${what}`)
}

/** A Lumen that answers as the real one does; `heard` and `windows` as set. */
async function setup(t, first = { on: true, playing: false, opens: false }) {
  const s = { got: [], heard: false, windows: 1, launched: 0, say: () => {} }
  const server = http.createServer((req, res) => {
    if (req.url === "/button") {
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      s.say = (state) => res.write(`data: ${JSON.stringify(state)}\n\n`)
      return s.say(first)
    }
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", () => {
      s.got.push([req.url, JSON.parse(body)])
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify(req.url === "/heard" ? { heard: s.heard } : { windows: s.windows }))
    })
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const lumen = new Lumen({ url: `http://127.0.0.1:${server.address().port}`, launch: () => s.launched++, onChange: () => {}, log: () => {} })
  t.after(() => {
    lumen.close()
    server.closeAllConnections()
    server.close()
  })
  lumen.follow()
  await until(() => lumen.state.running, "connected")
  return { s, lumen }
}

const live = () => true

test("only a state line is a state; the window opens by itself only when it says so", () => {
  assert.equal(readLumen(": hello"), null)
  assert.equal(readLumen("data: nonsense"), null)
  assert.deepEqual(readLumen('data: {"on":true,"playing":false}'), { running: true, on: true, playing: false, opens: false, joined: false })
  assert.equal(readLumen('data: {"on":true,"joined":true}').joined, true, "its drawing is shown inside the orb (#3941)")
})

test("an answer's words start and end in Lumen with the orb's voice", async (t) => {
  const { s, lumen } = await setup(t)
  assert.equal(await lumen.turn("Done.", live), true)
  lumen.started("Done.")
  lumen.ended()
  lumen.ended() // nothing is on any more
  await until(() => s.got.length >= 3, "start and end")
  const [heard, start, end] = s.got
  assert.deepEqual(heard, ["/heard", { text: "Done." }])
  assert.deepEqual([start[1].state, start[1].text, start[1].line, typeof start[1].startsAt], ["start", "Done.", 0, "number"])
  assert.deepEqual([end[1].state, end[1].talk], ["end", start[1].talk])
  assert.ok(end[1].ms >= 1)
  assert.equal(s.got.length, 3)
})

test("a drawing goes with the words, or after them while they are said", async (t) => {
  const { s, lumen } = await setup(t)
  const draw = { kind: "steps", items: [{ t: "One", at: "one" }, { t: "Two", at: "two" }] }
  assert.equal(lumen.drawing(draw), false, "nothing is being said")
  lumen.started("One and two.", draw)
  assert.equal(lumen.drawing(draw), true)
  lumen.ended()
  assert.equal(lumen.drawing(draw), false, "the words are over")
  await until(() => s.got.length >= 3, "start, drawing and end")
  const [start, late, end] = s.got.map(([, b]) => b)
  assert.deepEqual(start.draw, draw)
  assert.deepEqual(late, { talk: start.talk, line: 0, state: "draw", draw })
  assert.deepEqual([end.state, "draw" in end, end.over], ["end", false, true])
})

test("a drawing that is too long is left out, and its words still show", async (t) => {
  const { s, lumen } = await setup(t)
  lumen.started("One.", { kind: "steps", items: [], x: "y".repeat(60_000) })
  await until(() => s.got.length, "the words")
  assert.deepEqual([s.got[0][1].text, "draw" in s.got[0][1]], ["One.", false])
})

test("an answer Lumen has said itself is not said again", async (t) => {
  const { s, lumen } = await setup(t)
  s.heard = true
  assert.equal(await lumen.turn("Done.", live), false)
})

test("the orb waits while Lumen plays, and a dropped turn stops waiting", async (t) => {
  const { s, lumen } = await setup(t, { on: true, playing: true, opens: false })
  let done = false
  const waiting = lumen.turn("Done.", live).then((v) => ((done = true), v))
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(done, false)
  s.say({ on: true, playing: false, opens: false })
  assert.equal(await waiting, true)
  s.say({ on: true, playing: true, opens: false })
  await until(() => lumen.state.playing, "playing")
  assert.equal(await lumen.turn("Done.", () => false), false)
})

test("switched off, Lumen is told nothing and the orb speaks as before", async (t) => {
  const { s, lumen } = await setup(t, { on: false, playing: false, opens: false })
  assert.equal(await lumen.turn("Done.", live), true)
  lumen.started("Done.")
  lumen.ended()
  await new Promise((r) => setTimeout(r, 50))
  assert.deepEqual(s.got, [])
})

test("the person talks: the line is cut and Lumen's own voice pauses", async (t) => {
  const { s, lumen } = await setup(t)
  lumen.started("Done.")
  s.say({ on: true, playing: true, opens: false })
  await until(() => lumen.state.playing, "playing")
  lumen.hush()
  await until(() => s.got.length === 3, "cut and pause")
  assert.deepEqual([s.got[1][1].state, s.got[2][1].do], ["cut", "pause"])
})

test("Open Lumen shows its window, or starts the app when there is none", async (t) => {
  const { s, lumen } = await setup(t)
  await lumen.open()
  assert.equal(s.launched, 0)
  s.windows = 0
  await lumen.open()
  assert.equal(s.launched, 1)
  const gone = new Lumen({ url: "http://127.0.0.1:1", launch: () => s.launched++, onChange: () => {}, log: () => {} })
  await gone.open()
  assert.equal(s.launched, 2, "not running at all")
})

test("a muted speaker is told to a Lumen that starts later, and its settings are set there", async (t) => {
  const { s, lumen } = await setup(t)
  lumen.mute(true)
  lumen.setOn(false)
  lumen.setOpens(true)
  await until(() => s.got.length === 3, "told")
  assert.deepEqual(s.got, [["/do", { do: "mute" }], ["/settings", { on: false }], ["/settings", { opens: true }]])
  s.got.length = 0
  lumen.set({ running: false, on: false, playing: false, opens: false }) // it went
  lumen.set({ running: true, on: true, playing: false, opens: false, joined: false })
  assert.equal(readLumen('data: {"on":true,"joined":true}').joined, true, "its drawing is shown inside the orb (#3941)") // and came back
  await until(() => s.got.length === 1, "told again")
  assert.deepEqual(s.got[0], ["/do", { do: "mute" }])
})

// --- A drawing that is played with (#3980) ---

test("the moment of a drawing is kept as it is now, and Why? is passed on once", async (t) => {
  const { s, lumen } = await setup(t)
  let why = 0
  lumen.o.onWhy = () => why++
  assert.equal(lumen.moment(), "")
  s.say({ on: true, moment: "It rolls." })
  await until(() => lumen.moment() === "It rolls.", "the moment")
  assert.equal(why, 0)
  s.say({ on: true, moment: "It rolls.", why: true })
  await until(() => why === 1, "why")
  s.say({ on: true, moment: "", why: true })
  await until(() => lumen.moment() === "", "gone")
  assert.equal(why, 1, "nothing is on the screen to ask about")
  assert.equal(readMoment("data: nonsense"), null)
  assert.deepEqual(readMoment('data: {"moment":5,"why":"yes"}'), { text: "", why: false, part: false })
  assert.equal(readMoment('data: {"moment":"They touched White.","why":true,"part":true}').part, true)
  assert.equal(readMoment(`data: ${JSON.stringify({ moment: "a".repeat(5000) })}`).text.length, 1000)
})
