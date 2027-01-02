// node scripts/lumen-drawcheck.mjs <out folder> [pictures|counts]   Drawings on a spoken line, in Lumen's own page in a headless browser: one picture per
// sample, taken when its last part is in. It starts its own server on a free port with an empty data folder, and stops it. Exit 1 on an error.
import { spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"

const out = path.resolve(process.argv[2] || "lumen-drawcheck"), only = process.argv[3]
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)) }) })

const plant = { kind: "flow", items: [{ t: "Seed", at: "seed" }, { t: "Water", at: "water" }, { t: "Flower", at: "flower", key: 1 }] }
const sum = { kind: "code", lang: "python", code: ["total = 0", "for p in prices:", "    total += p", "print(total)"] }
const SAMPLES = {
  code: { text: "We start at zero, then we take each price and add it to the total.", draw: { ...sum, items: [{ line: 1, at: "zero", val: "total = 0" }, { line: 2, part: "p", at: "each", note: "one price at a time" }, { line: 3, part: "+= p", at: "add", note: "the total grows", val: "total = 2" }] } },
  codechange: { text: "This prints the total, but when we double each price it prints twice as much.", draw: { ...sum, example: true, items: [{ line: 4, at: "prints", out: "5" }, { line: 3, to: "    total += p * 2", part: "* 2", at: "double", note: "only this is new" }, { line: 4, at: "twice", out: "10", val: "total = 10" }] } },
  codearabic: { text: "نبدأ من الصفر ثم نضيف كل سعر إلى المجموع ثم نطبع الناتج.", draw: { ...sum, items: [{ line: 1, at: "الصفر", note: "البداية من الصفر" }, { line: 3, part: "total += p", at: "نضيف", note: "نضيف كل سعر" }, { line: 4, at: "نطبع", note: "نطبع المجموع", out: "5" }] } },
  codelong: { text: "First we ask for the orders, then we keep the paid ones, and at the end we count them.", draw: { kind: "code", lang: "js", code: ["// how many orders are paid", "async function paidOrders(shop, day) {", "  const url = `/shops/${shop}/orders`;", "  const reply = await fetch(url);", "  const orders = await reply.json();", "  const paid = orders.filter(o => o.paid);", "  if (!paid.length) return 0;", "  console.log('paid', paid.length, day);", "  return paid.length;", "}"], items: [{ line: 4, part: "fetch(url)", at: "ask", note: "ask the shop" }, { line: 6, part: "o => o.paid", at: "keep", note: "only the paid ones are kept" }, { line: 9, at: "count", val: "paid.length = 3", out: "paid 3 2026-05-01\nfinished" }] } },
  codebroken: { text: "This code names a line that is not there, so its words show as they always did.", draw: { ...sum, items: [{ line: 9, at: "line" }] }, words: true },
  math: { text: "Twice a number plus three is eleven, so we subtract three on both sides, and then we divide by two and get four.", draw: { kind: "math", items: [{ tex: "\\hl{2x} + 3 = 11", at: "twice" }, { tex: "2x = 11 \\hl{- 3}", at: "subtract", note: "on both sides" }, { tex: "2x = \\hl{8}", at: "sides" }, { tex: "x = \\hl{\\frac{8}{2}} = 4", at: "divide", note: "by two" }] } },
  mathglide: { text: "Under the root stands b squared, and here we take away four a c, all of it over two a.", draw: { kind: "math", items: [{ tex: "x = \\frac{-b \\pm \\sqrt{\\hl{b^2} - 4ac}}{2a}", at: "squared" }, { tex: "x = \\frac{-b \\pm \\sqrt{b^2 - \\hl{4ac}}}{2a}", at: "four" }, { tex: "x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{\\hl{2a}}", at: "over", note: "twice the first one" }] } },
  matharabic: { text: "نجمع الأعداد من واحد إلى مئة ثم نضرب ثم نقسم على اثنين.", draw: { kind: "math", items: [{ tex: "\\hl{\\sum_{k=1}^{100} k} = \\frac{100 \\cdot 101}{2}", at: "نجمع", note: "مجموع الأعداد" }, { tex: "\\sum_{k=1}^{100} k = \\frac{\\hl{10100}}{2}", at: "نضرب", note: "نضرب أولا" }, { tex: "\\sum_{k=1}^{100} k = \\hl{5050}", at: "نقسم", note: "ثم نقسم" }] } },
  mathmatrix: { text: "Take the first row times the column, then the second and the last, and the result is this.", draw: { kind: "math", items: [{ tex: "\\begin{pmatrix} \\hl{1} & \\hl{2} \\\\ 3 & 4 \\\\ 5 & 6 \\\\ 7 & 8 \\end{pmatrix} \\begin{pmatrix} \\hl{1} \\\\ \\hl{2} \\end{pmatrix}", at: "first" }, { tex: "= \\left[\\begin{array}{c|c} 5 & 1 \\\\ 11 & 2 \\\\ 17 & 3 \\\\ 23 & 4 \\end{array}\\right]", at: "result" }] } },
  mathlong: { text: "One, two, three, four, five and six lines of it, each of them with a note.", draw: { kind: "math", example: true, items: ["one", "two", "three", "four", "five", "six"].map((at, i) => ({ at, tex: `(a+b)^${i + 2} = a^${i + 2} + \\hl{${i + 2}a^{${i + 1}}b} + \\cdots`, note: `line ${i + 1} of them all` })) } },
  mathbroken: { text: "This math cannot be set, so its words show as they always did.", draw: { kind: "math", items: [{ tex: "\\nonsense{2}", at: "math" }] }, words: true },
  flow: { text: "You plant the seed, you water it every day, and after some weeks comes the flower.", draw: plant },
  late: { text: "You plant the seed. Then you water it every day. After some weeks comes the flower.", draw: plant, late: 450 },
  bars: { text: "Say the small shop sells ten cakes a day, and the big shop sells forty.", draw: { kind: "bars", example: true, items: [{ t: "Small shop", v: 10, at: "ten" }, { t: "Big shop", v: 40, at: "forty", key: 1 }] } },
  curve: { text: "Your debt grows slowly at first, and then the same rate makes it climb fast.", draw: { kind: "curve", example: true, x: [0, 10], y: [0, 30], xl: "years", yl: "debt", items: [{ f: "exp(x/3)", at: "grows" }, { p: [8, 14.4], t: "climbs fast", at: "climb" }] } },
  versus: { text: "Renting keeps you free to move, but buying builds something of your own.", draw: { kind: "versus", items: [{ t: "Rent", at: "renting" }, { t: "Free to move", at: "free" }, { t: "Buy", at: "buying", side: 1 }, { t: "Your own", at: "own", side: 1 }] } },
  number: { text: "Light needs about eight minutes to come from the sun.", draw: { kind: "number", source: "NASA", items: [{ t: "minutes", v: 8, at: "eight" }] } },
  arabic: { text: "نزرع البذرة ثم نسقيها كل يوم ثم تظهر الزهرة.", draw: { kind: "flow", items: [{ t: "البذرة", at: "البذرة" }, { t: "الماء", at: "نسقيها" }, { t: "الزهرة", at: "الزهرة", key: 1 }] } },
  broken: { text: "This one has a drawing that is not valid, so its words show as they always did.", draw: { kind: "bars", items: [{ t: "a", v: "x", at: "one" }] }, words: true },
}

const port = await freePort(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-check-"))
fs.mkdirSync(out, { recursive: true })
const server = spawn(process.execPath, [path.join(import.meta.dirname, "../resources/lumen/live.mjs"), String(port)], { env: { ...process.env, LUMEN_DATA: `${tmp}/data`, LUMEN_APP: "", AGENTX_DAEMON_URL: "http://127.0.0.1:9" }, stdio: "ignore" })
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--mute-audio", "--autoplay-policy=no-user-gesture-required", "--use-angle=metal", "--enable-gpu", "--window-size=720,405", `--user-data-dir=${tmp}/chrome`, "about:blank"])
const stop = (code) => { server.kill(); chrome.kill(); setTimeout(() => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); process.exit(code) }, 500) }
setTimeout(() => { console.error("TIMEOUT"); stop(2) }, 150000)

const debug = await new Promise((ok) => { let s = ""; chrome.stderr.on("data", (d) => { s += d; const m = s.match(/127\.0\.0\.1:(\d+)/); if (m) ok(m[1]) }) })
let page
while (!page) { await sleep(100); page = (await (await fetch(`http://127.0.0.1:${debug}/json`)).json()).find((p) => p.type === "page") }
const ws = new WebSocket(page.webSocketDebuggerUrl), waiting = new Map(), errors = []
await new Promise((r) => (ws.onopen = r))
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text); waiting.get(d.id)?.(d) }
let n = 0
const cmd = (method, params = {}) => new Promise((ok) => { waiting.set(++n, ok); ws.send(JSON.stringify({ id: n, method, params })) })
const ev = async (expression) => { const { result } = await cmd("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) errors.push(result.exceptionDetails.exception?.description); return result.result.value }
const line = (body) => fetch(`http://127.0.0.1:${port}/line`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ line: 0, ...body }) })

await cmd("Runtime.enable")
await cmd("Page.enable")
await cmd("Emulation.setDeviceMetricsOverride", { width: 720, height: 405, deviceScaleFactor: 2, mobile: false })
for (let i = 0; i < 100 && !(await fetch(`http://127.0.0.1:${port}/state`).catch(() => null)); i++) await sleep(50)
await cmd("Page.navigate", { url: `http://127.0.0.1:${port}/` })
for (let i = 0; i < 80 && !(await ev("window.ST?.ready")); i++) await sleep(100)

const report = {}
if (only !== "counts") {
for (const [name, s] of Object.entries(SAMPLES)) {
  const ms = s.text.length * 20 // about three times as fast as speech
  await line({ talk: name, state: "start", text: s.text, startsAt: Date.now(), ...(s.late ? {} : { draw: s.draw }) })
  if (s.late) { await sleep(s.late); await line({ talk: name, state: "draw", draw: s.draw }) }
  await sleep(ms - (s.late ?? 0) - 100)
  await line({ talk: name, state: "end", ms })
  await sleep(800)
  fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from((await cmd("Page.captureScreenshot")).result.data, "base64"))
  const got = JSON.parse(await ev(`JSON.stringify({drawn: run.places.filter(p => p.draw).length, shown: run.places.filter(p => p.draw).flatMap(p => p.draw.items).filter(q => q.at <= clock).length, text: run.places.flatMap(p => p.lines.flat()).map(w => w.t).join(' '), errs: ST.errs.splice(0)})`))
  report[name] = got
  if (got.text !== s.text) errors.push(`${name}: the words changed`)
  if (s.words ? got.drawn || !got.errs.length : got.drawn !== 1 || got.shown !== s.draw.items.length || got.errs.length) errors.push(`${name}: ${JSON.stringify(got)}`)
}
// two lines with a pause between them: a part waits for its word in the next line, and so does a drawing sent late
for (const late of [false, true]) {
  const name = late ? "two-lines-late" : "two-lines", draw = { kind: "steps", items: [{ t: "Plant", at: "plant" }, { t: "Water", at: "water" }] }, seen = []
  const look = async () => seen.push(await ev("run.places.filter(p => p.draw).flatMap(p => p.draw.items).filter(q => q.at <= clock).length"))
  await line({ talk: name, state: "start", text: "Plant the seed.", startsAt: Date.now(), ...(late ? {} : { draw }) })
  if (late) { await sleep(300); await line({ talk: name, state: "draw", draw }) }
  await sleep(600)
  await line({ talk: name, state: "end", ms: late ? 900 : 600 })
  await sleep(700)
  await look()
  await line({ talk: name, line: 1, state: "start", text: "Then water it every day.", startsAt: Date.now() })
  await sleep(1400)
  await look()
  fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from((await cmd("Page.captureScreenshot")).result.data, "base64"))
  if (seen.join() !== (late ? "0,2" : "1,2")) errors.push(`${name}: parts shown ${seen}`)
}
// a line's end arrives while it is still heard: the wait for another line starts after its sound, and a cut ends it
await ev("window.waits = new Map(); const set = setTimeout, clear = clearTimeout; window.setTimeout = (f, ms) => { const id = set(f, ms); if (ms >= 6000) waits.set(id, ms); return id }; window.clearTimeout = (id) => { waits.delete(id); clear(id) }; 0")
const waits = async () => JSON.parse(await ev("JSON.stringify([...waits.values()])"))
await line({ talk: "timer", state: "start", text: "Plant the seed.", startsAt: Date.now() })
await line({ talk: "timer", state: "end", ms: 5000 })
await sleep(200)
const open = await waits()
await line({ talk: "timer", state: "cut" })
await sleep(200)
const left = await waits()
if (!open.some((ms) => ms > 10000) || left.some((ms) => ms > 10000)) errors.push(`timer: ${open} then ${left}`)
}
if (only !== "pictures") {
// what happened to a drawing is kept: seen once, put away while it still has words to come, nothing when it is put away after them
const counted = async () => (await (await fetch(`http://127.0.0.1:${port}/drawn`)).json()).kinds.ring ?? { shown: 0, closed: 0 }
const putAway = async (talk, ms, wait) => {
  await line({ talk, state: "start", text: "Rain fills the river and the river makes a cloud.", startsAt: Date.now(), draw: { kind: "ring", items: [{ t: "Rain", at: "rain" }, { t: "River", at: "river" }, { t: "Cloud", at: "cloud" }] } })
  await line({ talk, state: "end", ms })
  await sleep(wait)
  await ev("looks('orb'); looks('window'); 0")
  await sleep(150)
  return counted()
}
const before = await counted(), early = await putAway("away-early", 3000, 1500), late = await putAway("away-late", 800, 2200)
const kept = [early.shown - before.shown, early.closed - before.closed, late.shown - early.shown, late.closed - early.closed].join()
if (kept !== "1,1,1,0") errors.push(`kept: ${kept}`)
// two drawings of one talk, the second one's words said first: when the other one opens, it still counts
const log = () => fs.readFileSync(`${tmp}/data/drawn.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((o) => `${o.did} ${o.kind}`)
let from = log().length
/** What was counted since the last look. */
const counts = async (name, want) => { await sleep(150); const got = log().slice(from).sort().join(); from = log().length; if (got !== want) errors.push(`count, ${name}: ${got || "nothing"}, not ${want || "nothing"}`) }
await line({ talk: "swapped", state: "start", text: "Rain fills the river.", startsAt: Date.now(), draw: [{ kind: "steps", items: [{ t: "Plant", at: "plant" }, { t: "Water", at: "water" }] }, { kind: "ring", items: [{ t: "Rain", at: "rain" }, { t: "Fills", at: "fills" }, { t: "River", at: "river" }] }] })
await sleep(300)
await line({ talk: "swapped", state: "end", ms: 1500 })
await sleep(900)
await line({ talk: "swapped", line: 1, state: "start", text: "Plant the seed. Then water it every day.", startsAt: Date.now() + 700 })
await line({ talk: "swapped", line: 1, state: "end", ms: 1500 })
await sleep(2600)
await counts("a live talk", "shown ring,shown steps")

// a recorded answer: six silent seconds, steps in the first half, a cycle in the second, and the same with a photo at its end
const rate = 8000, wav = Buffer.alloc(44 + rate * 6, 128)
wav.write("RIFF", 0); wav.writeUInt32LE(36 + rate * 6, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write("data", 36); wav.writeUInt32LE(rate * 6, 40)
const set = await ev("run.places[0].set"), ID = "rplcount001", OTHER = "rplcount002", PHOTO = "rplcount003"
const place = (kind, names, at, to, more = {}) => ({ move: "plain", set, lines: [names.map((t, i) => ({ t, at: at + i * 0.5, to: i === names.length - 1 ? to : at + i * 0.5 + 0.4 }))], draw: { kind, items: names.map((t, i) => ({ t, at: at + i * 0.5, ...more })) } })
const first = () => place("steps", ["Plant", "Water", "Wait"], 0.2, 2.8), second = () => place("ring", ["Rain", "River", "Cloud"], 3, 5.6)
for (const dir of ["runs", "audio", "media"]) fs.mkdirSync(`${tmp}/data/${dir}`, { recursive: true })
fs.writeFileSync(`${tmp}/data/media/${PHOTO}-0.png`, Buffer.from((await cmd("Page.captureScreenshot")).result.data, "base64"))
const keep = (id, places) => { fs.writeFileSync(`${tmp}/data/runs/${id}.json`, JSON.stringify({ id, agent: "a", question: "q", places })); fs.writeFileSync(`${tmp}/data/audio/${id}.m4a`, wav) }
keep(ID, [first(), second()])
keep(OTHER, [place("tree", ["Trunk", "Branch", "Leaf"], 0.2, 5.6)])
keep(PHOTO, [first(), place("gallery", ["Garden"], 3, 5.6, { url: `/media/${PHOTO}-0.png`, ratio: 1.78 })])
// played one and a half times as fast, to its end
const play = (id) => ev(`load("${id}", false).then(() => { a.defaultPlaybackRate = a.playbackRate = 1.5; return start() }).then(() => 0)`)
const ended = async (and = "") => { for (let i = 0; i < 120 && !(await ev(`a.ended${and}`)); i++) await sleep(100) }
const at = (t) => ev(`$('seek').value = ${t}; $('seek').oninput({ target: { value: ${t} } }); $('seek').onchange({ target: { value: ${t} } }); 0`)
await play(ID)
await ended()
await counts("played to its end", "shown ring,shown steps")
await ev("$('play').click(); 0")
await sleep(300)
await ended()
await counts("Play again", "replayed ring,replayed steps")
for (const t of [5.9, 5.7, 5.5, 5.3, 5.1]) await at(t)
await counts("five key presses on the track", "")
await at(3.1)
await ev("$('play').click(); 0")
await ended()
await counts("played from there", "replayed ring")
await play(ID)
await sleep(700)
await ev("a.pause(); looks('orb'); looks('window'); 0")
await counts("closed while paused", "closed steps,shown steps")
await ev("change({ place: 0, item: 0, t: 'Sow' })")
await counts("a corrected word", "")
await ev("change({ place: 0, kind: 'flow' })")
await counts("another kind of drawing", "changed steps")
// the next answer opens before the question is answered
await ev(`{ const real = window.fetch; window.fetch = async (u, o) => { if (u !== '/ask') return real(u, o); await load("${OTHER}", false); return new Response('{"ok":true}') } } 0`)
await play(ID)
await ended()
await ev("tell({ again: true, place: 1 })")
await counts("another explanation of one part", "changed ring,shown flow,shown ring")
await play(ID)
await ended()
await ev("tell({ again: true })")
await counts("another explanation of it all", "changed flow,changed ring,shown flow,shown ring")
await play(PHOTO)
await ended(" && poster")
await ev("start().then(() => 0)")
await sleep(300)
await ended()
await counts("Play again with a photo", "replayed gallery,replayed steps,shown gallery,shown steps")
errors.push(...JSON.parse(await ev("JSON.stringify(ST.errs.splice(0))")))
}

console.log(JSON.stringify({ report, errors }, null, 1))
stop(errors.length ? 1 : 0)
