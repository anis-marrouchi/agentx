#!/usr/bin/env node
// Records one desktop simulator example (#2639) to an MP4, for AgentX Studio
// clips. It opens /try/record in a headless Chrome at the clip size, plays the
// example, keeps every painted frame (DevTools screencast) with its time, and
// joins them with ffmpeg. Needs ffmpeg on the PATH and a docs server running
// (`pnpm docs:dev` or `pnpm docs:preview`).
//
//   node docs/.scripts/record-sim.mjs --example say-yes [--size 1080p|phone]
//     [--theme light|dark] [--url http://localhost:5173] [--out say-yes-1080p.mp4]
//
// 1080p: the page is 1280x720 drawn at 1.5x, so the clip is 1920x1080.
// phone: the page is 390x844 drawn at 3x, so the clip is 1170x2532.
import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { setTimeout as sleep } from "node:timers/promises"
import { closeChrome, pickChrome } from "../../scripts/headless-chrome.mjs"

const { values: a } = parseArgs({
  options: {
    example: { type: "string", default: "say-yes" },
    size: { type: "string", default: "1080p" },
    theme: { type: "string", default: "light" },
    url: { type: "string", default: "http://localhost:5173" },
    out: { type: "string" },
    port: { type: "string", default: "9333" },
  },
})
const SIZES = {
  "1080p": { width: 1280, height: 720, deviceScaleFactor: 1.5, mobile: false, form: "computer" },
  phone: { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, form: "phone" },
}
const size = SIZES[a.size]
if (!size) throw new Error(`--size must be ${Object.keys(SIZES).join(" or ")}`)
const outW = Math.round(size.width * size.deviceScaleFactor)
const outH = Math.round(size.height * size.deviceScaleFactor)
const out = resolve(a.out ?? `${a.example}-${a.size}${a.theme === "dark" ? "-dark" : ""}.mp4`)
if (spawnSync("ffmpeg", ["-version"]).status !== 0) throw new Error("ffmpeg is not on the PATH")

const dir = mkdtempSync(join(tmpdir(), "record-sim-"))
const port = Number(a.port)
const chrome = spawn(pickChrome(), [
  "--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${join(dir, "profile")}`,
  "--no-first-run", "--use-mock-keychain", "--password-store=basic", "--hide-scrollbars", "--mute-audio", "--disable-gpu", `--window-size=${size.width},${size.height}`,
  "about:blank",
], { stdio: "ignore" })

async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const page = pages.find((p) => p.type === "page")
      if (page) return page.webSocketDebuggerUrl
    } catch { /* not up yet */ }
    await sleep(200)
  }
  throw new Error("Chrome did not start")
}

let ws
try {
  ws = new WebSocket(await connect())
  await new Promise((ok, fail) => { ws.addEventListener("open", ok, { once: true }); ws.addEventListener("error", fail, { once: true }) })
  let id = 0
  const pending = new Map()
  const frames = []
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) {
      const { ok, fail } = pending.get(m.id)
      pending.delete(m.id)
      if (m.error) fail(new Error(m.error.message)); else ok(m.result)
    } else if (m.method === "Page.screencastFrame") {
      const file = join(dir, `f${String(frames.length).padStart(5, "0")}.jpg`)
      writeFileSync(file, Buffer.from(m.params.data, "base64"))
      frames.push({ file, t: m.params.metadata.timestamp })
      ws.send(JSON.stringify({ id: ++id, method: "Page.screencastFrameAck", params: { sessionId: m.params.sessionId } }))
    }
  })
  const cdp = (method, params = {}) => new Promise((ok, fail) => {
    const n = ++id
    pending.set(n, { ok, fail })
    ws.send(JSON.stringify({ id: n, method, params }))
  })
  const evaluate = async (expression) => {
    const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r.result.value
  }

  await cdp("Page.enable")
  await cdp("Runtime.enable")
  const { form, ...metrics } = size
  await cdp("Emulation.setDeviceMetricsOverride", metrics)
  const url = `${a.url.replace(/\/$/, "")}/try/record?example=${encodeURIComponent(a.example)}&form=${form}&theme=${a.theme}`
  await cdp("Page.navigate", { url })
  for (let i = 0; !(await evaluate("typeof window.simPlay === 'function'")); i++) {
    if (i > 150) throw new Error(`the recording page did not start: ${url}`)
    await sleep(200)
  }
  await sleep(800) // fonts and the first paint settle before frame one

  await cdp("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: outW, maxHeight: outH, everyNthFrame: 1 })
  await sleep(300)
  const result = await evaluate("window.simPlay()")
  await sleep(700) // hold the last frame a moment
  await cdp("Page.stopScreencast")
  if (result !== "done") throw new Error(`the example did not play to the end (${result}); open ${url} to see where it stops`)
  if (frames.length < 2) throw new Error("no frames were recorded")

  // Each frame lasts until the next one; the last one holds for a second.
  const list = frames.map((f, i) => `file '${f.file}'\nduration ${((frames[i + 1]?.t ?? f.t + 1) - f.t).toFixed(4)}`)
  writeFileSync(join(dir, "frames.txt"), `ffconcat version 1.0\n${list.join("\n")}\nfile '${frames.at(-1).file}'\n`)
  const ff = spawnSync("ffmpeg", [
    "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", join(dir, "frames.txt"),
    "-vf", `scale=${outW}:${outH}:flags=lanczos,fps=30,format=yuv420p`,
    "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-movflags", "+faststart", out,
  ], { stdio: "inherit" })
  if (ff.status !== 0) throw new Error("ffmpeg failed")
  const secs = frames.at(-1).t - frames[0].t
  console.log(`record-sim: ${out} (${outW}x${outH}, ${secs.toFixed(1)} s, ${frames.length} frames)`)
} finally {
  try { ws?.close() } catch { /* already closed */ }
  await closeChrome(chrome, port)
  rmSync(dir, { recursive: true, force: true })
}
