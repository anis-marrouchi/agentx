/**
 * How long after a step may the screen be read (#3894)? Records what
 * real web pages draw after an open, a scroll, a key and a click on a link, in a
 * headless Chrome (nothing shows on this computer's screen), then replays
 * ways of waiting over the same recordings.
 *
 * Real: the pages, the network, when each picture was drawn, the helper's
 * own rule (Watch.swift: 16 x 16 grey grid, threshold, interval). Modelled:
 * the helper's start (60 ms) and one sample (40 ms). Not covered: Mac apps
 * and window animations.
 *
 *   npx tsx bench/screen-settle.ts [--save frames.json] [--load frames.json]
 */
import { spawn } from "child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import sharp from "sharp"
// @ts-expect-error a plain script, no types
import { closeChrome, pickChrome } from "../scripts/headless-chrome.mjs"

const SITES = [
  "https://en.wikipedia.org/wiki/Tunis", "https://developer.mozilla.org/en-US/docs/Web/API", "https://github.com/nodejs/node",
  "https://react.dev/learn", "https://news.ycombinator.com/", "https://www.bbc.com/news", "https://docs.python.org/3/library/index.html",
]
const WATCH_MS = 3_500
const THRESHOLD = 0.015, INTERVAL = 100, START = 60, SAMPLE = 40, LIMIT = 3_000

interface Clip { site: string; step: string; frames: { t: number; g: number[] }[] }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined }

async function record(): Promise<Clip[]> {
  const profile = mkdtempSync(join(tmpdir(), "settle-"))
  const chrome = spawn(pickChrome()!, ["--headless=new", "--mute-audio", "--no-first-run", "--window-size=1440,900", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" })
  let port = 0
  const clips: Clip[] = []
  try {
    const file = join(profile, "DevToolsActivePort")
    for (let i = 0; i < 100 && !port; i++) { if (existsSync(file)) port = Number(readFileSync(file, "utf8").split("\n")[0]); else await sleep(100) }
    const tab = ((await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as any[]).find((t) => t.type === "page")
    const ws = new WebSocket(tab.webSocketDebuggerUrl)
    await new Promise((r) => { ws.onopen = r })
    let id = 0
    const waiting = new Map<number, (v: any) => void>()
    let shots: { t: number; data: string }[] = []
    ws.onmessage = (m) => {
      const e = JSON.parse(String(m.data))
      if (e.id) { waiting.get(e.id)?.(e.result ?? {}); waiting.delete(e.id) }
      if (e.method === "Page.screencastFrame") {
        shots.push({ t: performance.now(), data: e.params.data })
        void send("Page.screencastFrameAck", { sessionId: e.params.sessionId })
      }
    }
    const send = (method: string, params: object = {}): Promise<any> => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
    const page = (expression: string) => send("Runtime.evaluate", { expression, returnByValue: true }).then((r) => r.result?.value)
    await send("Page.enable")
    await send("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: 480, maxHeight: 300, everyNthFrame: 1 })
    const clip = async (site: string, step: string, act: () => Promise<unknown>) => {
      const before = shots.at(-1)
      shots = before ? [before] : []
      const t0 = performance.now()
      void act()
      await sleep(WATCH_MS)
      const frames = []
      for (const s of shots) {
        const g = await sharp(Buffer.from(s.data, "base64")).greyscale().resize(16, 16, { fit: "fill" }).raw().toBuffer()
        frames.push({ t: Math.round(s.t - t0), g: [...g] })
      }
      clips.push({ site: new URL(site).hostname, step, frames })
    }
    const key = (code: string, vk: number) => async () => {
      for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: code, code, windowsVirtualKeyCode: vk })
    }
    for (const site of SITES) {
      await clip(site, "open", () => send("Page.navigate", { url: site }))
      await clip(site, "scroll", () => send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 700, y: 500, deltaX: 0, deltaY: 600 }))
      await clip(site, "key", key("PageDown", 34))
      const at = await page(`(() => { for (const a of document.querySelectorAll("main a[href], #content a[href], .titleline a[href], a[href]")) {
        const r = a.getBoundingClientRect(), u = new URL(a.href, location.href)
        if (r.width > 20 && r.height > 8 && r.top > 120 && r.bottom < innerHeight - 40 && r.left > 0 && u.protocol === "https:" && u.pathname !== location.pathname && a.target !== "_blank"
          && a.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) return { x: r.left + r.width / 2, y: r.top + r.height / 2 } }
        return null })()`)
      if (at) await clip(site, "click", async () => { for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 }) })
    }
    ws.close()
  } finally {
    await closeChrome(chrome, port)
    rmSync(profile, { recursive: true, force: true })
  }
  return clips
}

const diff = (a: number[], b: number[]) => a.reduce((s, x, i) => s + Math.abs(x - b[i]!), 0) / 255 / a.length
const at = (c: Clip, t: number) => (c.frames.filter((f) => f.t <= t).at(-1) ?? c.frames[0]!).g

/** When the wait ends. `known`: the picture from before the step is there, so
 *  a step that changed nothing yet is told from one that has finished. */
function wait(c: Clip, o: { floor: number; quiet: number; known?: number }, from = 0): number {
  let t = from + o.floor + START
  const end = t + LIMIT
  let last = at(c, t), since = t, changed = diff(c.frames[0]!.g, last) > THRESHOLD
  while (t < end) {
    t += INTERVAL + SAMPLE
    const s = at(c, t)
    if (diff(last, s) > THRESHOLD) since = t
    changed ||= diff(c.frames[0]!.g, s) > THRESHOLD
    last = s
    if (t - since >= o.quiet && (o.known === undefined || changed || t >= o.known)) break
  }
  return t + SAMPLE
}

const RULES: Record<string, Parameters<typeof wait>[1]> = {
  "now: 500 ms, then still for 400": { floor: 500, quiet: 400 },
  "no floor, still for 400": { floor: 0, quiet: 400 },
  "no floor, still for 600 (a scroll now)": { floor: 0, quiet: 600 },
  "no floor, still for 800": { floor: 0, quiet: 800 },
  "changed since before, still for 400": { floor: 0, quiet: 400, known: 1_000 },
}

async function main() {
  const load = arg("--load"), save = arg("--save")
  const clips: Clip[] = (load ? JSON.parse(readFileSync(load, "utf8")) : await record()).filter((c: Clip) => c.frames.length)
  if (save) writeFileSync(save, JSON.stringify(clips))
  const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]
  const moved = (c: Clip) => c.frames.find((f) => f.t > 0 && diff(f.g, c.frames[0]!.g) > THRESHOLD)?.t
  for (const step of ["open", "scroll", "key", "click"]) {
    // AgentX answers a scroll when it sees the first movement, and refuses
    // one that moved nothing: its wait starts at that movement.
    const seen = step === "scroll"
    const some = clips.filter((c) => c.step === step && (!seen || (moved(c) ?? Infinity) < 1_200))
    const first = some.map(moved).filter((t) => t !== undefined) as number[]
    console.log(`\n${step}: ${some.length} pages, first change ${first.sort((a, b) => a - b).join(", ")} ms`)
    for (const [name, rule] of Object.entries(RULES)) {
      const ends = some.map((c) => ({ c, t: wait(c, rule, seen ? moved(c) : 0) }))
      const later = ends.filter(({ c, t }) => c.frames.some((f) => f.t > t && diff(f.g, at(c, t)) > THRESHOLD))
      const old = later.filter(({ c, t }) => diff(at(c, t), c.frames[0]!.g) <= THRESHOLD)
      console.log(`  ${name.padEnd(40)} median ${String(median(ends.map((e) => e.t - (seen ? moved(e.c)! : 0)))).padStart(5)} ms | read too early ${later.length} (nothing had changed yet: ${old.length})`)
    }
  }
}
main().catch((e) => { console.error(e); process.exit(1) })
