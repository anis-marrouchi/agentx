// Checks the design's rules on every frame of every film and on every size in
// every place, and records the films. Nothing here is part of the app.
//   PLAYWRIGHT=<path to playwright-core> node check.mjs            checks only
//   PLAYWRIGHT=… node check.mjs --record <folder> [film …]         checks, and writes <film>.mp4
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createRequire } from "node:module"
import { mkdirSync } from "node:fs"
import { join } from "node:path"

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? "playwright-core")
const at = process.argv.indexOf("--record")
const out = at > 0 ? process.argv[at + 1] : null
const only = at > 0 ? process.argv.slice(at + 2) : []
const FPS = 30
const page0 = new URL("prototype.html?rec", import.meta.url).href
const browser = await chromium.launch({ executablePath: process.env.CHROME })

/** What is wrong in the frame now on the page. */
const LOOK = () => {
  const bad = [], n = (id, k) => parseFloat(document.getElementById(id).style[k])
  const box = (id) => { const s = document.getElementById(id), l = n(id, "left"), t = n(id, "top"); return { l, t, r: l + (n(id, "width") || s.offsetWidth), b: t + (n(id, "height") || s.offsetHeight), o: +s.style.opacity } }
  const S = box("shape"), B = box("ball"), M = box("mic"), K = box("spk"), L = box("line")
  const inside = (a, b, e = 0.6) => a.l >= b.l - e && a.t >= b.t - e && a.r <= b.r + e && a.b <= b.b + e
  const homes = screens.map((s) => ({ l: s.x, t: s.y, r: s.x + s.w, b: s.y + s.h }))
  const ballOnly = S.r - S.l < 60 && S.b - S.t < 60
  if (!ballOnly && !homes.some((h) => inside(S, h))) bad.push(`off the screen ${JSON.stringify(S)}`)
  if (!inside(B, S)) bad.push("the ball is outside the shape")
  const c = (r) => [(r.l + r.r) / 2, (r.t + r.b) / 2], [bx, by] = c(B)
  for (const [name, r, d] of [["mic", M, 43], ["speaker", K, 78]]) {
    const [x, y] = c(r)
    if (Math.abs(Math.abs(x - bx) - d) > 0.1 || Math.abs(y - by) > 0.1) bad.push(`${name} is not in its place`)
    if (r.o > 0.5 && !inside(r, S)) bad.push(`${name} is outside the shape`)
  }
  if (L.o > 0.3) { if (!inside(L, S)) bad.push("the line is outside the shape"); if (L.l < K.r && L.r > K.l) bad.push("the line covers the speaker") }
  const G = box("grow"); if (G.o > 0.5 && !inside(G, S)) bad.push("the size button is outside the shape")
  const say = document.getElementById("say")
  if (+say.style.opacity > 0.5) { const clip = document.getElementById("text"), t = S.t + clip.offsetTop, b = t + clip.offsetHeight; if (t < by + 21 && b > by - 21) bad.push("the words cover the ball's row") }
  return { bad, pos: [now.x.v, now.y.v, now.nx.v, now.fx.v, now.ny.v, now.fy.v] }
}

let wrong = 0
const say = (name, list, frames, top) => { wrong += list.length; console.log(`${list.length ? "FAIL" : "ok"}  ${name}: ${frames} frames${top != null ? `, biggest step ${top.toFixed(0)}px` : ""}${list.length ? "\n      " + [...new Set(list)].slice(0, 6).join("\n      ") : ""}`) }

async function film(name) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const errors = []; page.on("pageerror", (e) => errors.push(String(e)))
  await page.goto(page0); await page.evaluate(() => document.fonts.ready)
  await page.evaluate((n) => { film(n).catch((e) => { window.broke = String(e) }) }, name)
  let enc
  if (out) { enc = spawn("ffmpeg", ["-v", "error", "-y", "-f", "image2pipe", "-c:v", "mjpeg", "-r", String(FPS), "-i", "-", "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", join(out, `${name}.mp4`)], { stdio: ["pipe", "inherit", "inherit"] }) }
  let i = 0, top = 0, last = null
  for (; i < 60 * FPS; i++) {
    await page.evaluate((d) => step(d), 1 / FPS)
    const r = await page.evaluate(LOOK); errors.push(...r.bad.map((b) => `${b} (at ${(i / FPS).toFixed(2)}s)`))
    if (last && name !== "calm") top = Math.max(top, ...r.pos.map((v, k) => Math.abs(v - last[k])))
    last = r.pos
    if (enc && !enc.stdin.write(await page.screenshot({ type: "jpeg", quality: 92 }))) await once(enc.stdin, "drain")
    if (await page.evaluate(() => window.finished || window.broke)) break
  }
  const broke = await page.evaluate(() => window.broke); if (broke) errors.push(broke)
  if (i >= 60 * FPS) errors.push("the film did not end")
  if (enc) { enc.stdin.end(); const [code] = await once(enc, "close"); if (code) errors.push(`ffmpeg ended with ${code}`) }
  await page.close(); say(name, errors, i + 1, top)
}

/** Every size, in every place, on one and two screens: on the way and once there. */
async function matrix(two) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  await page.goto(page0); await page.evaluate(() => document.fonts.ready)
  const r = await page.evaluate(async ({ two, look }) => {
    const see = new Function(`return (${look})()`), bad = []; let frames = 0
    reset(two ? TWO : ONE); document.querySelectorAll(".caret").forEach((c) => c.remove()); words()
    for (const screen of two ? [0, 1, 0] : [0]) for (const side of ["right", "left"]) for (const height of [0, .25, .5, .51, .75, 1]) for (const size of ["orb", "words", "picture", "full", "picture", "words"]) for (const gap of [70, 7]) {
      element({ state: "speaking", size, at: { screen, side, height }, content: { kind: size === "picture" || size === "full" ? "picture" : "words", you: YOU, text: A1 } }, "voice")
      for (let i = 0; i < gap; i++) { tick(1 / 30); frames++; for (const b of see().bad) bad.push(`${b}: ${size} ${side} ${height} screen ${screen}`) }
      if (gap === 70) { const g = goal(want), h = screens[screen], R = rectOf(g, g.dock); if (R.l < h.x - .1 || R.t < h.y - .1 || R.r > h.x + h.w + .1 || R.b > h.y + h.h + .1) bad.push(`its place is off the screen: ${size} ${side} ${height}`); if (Math.hypot(now.x.v - g.ball.x, now.y.v - g.ball.y) > 1 || Math.abs(now.fx.v - g.fx) > 1) bad.push(`did not arrive: ${size} ${side} ${height}`) }
    }
    return { bad, frames }
  }, { two, look: LOOK.toString() })
  await page.close(); say(two ? "every size and place, two screens" : "every size and place, one screen", r.bad, r.frames)
}

/** The control refuses or corrects what it must. */
async function control() {
  const page = await browser.newPage(); await page.goto(page0)
  const bad = await page.evaluate(() => {
    const bad = [], is = (name, v) => v || bad.push(name)
    const pic = { kind: "picture", text: "x" }
    reset(); is("unknown size refused", !element({ size: "huge" }).ok); is("side model cannot set the state", !element({ state: "listening" }, "side").ok)
    is("unknown screen refused", !element({ at: { screen: 4 } }).ok); is("no picture gives the ball or words", (element({ size: "picture" }), want.size === "orb"))
    is("a height that is no number is put right", (element({ at: { height: NaN } }), want.at.height === 1))
    reset(); element({ size: "words", content: pic }, "person"); element({ size: "picture" }, "side"); is("the person's size is kept", want.size === "words")
    element({ state: "rest" }, "voice"); tick(5); element({ size: "picture" }, "side"); is("after the talk it is free again", want.size === "picture")
    is("two moves at once refused", !element({ size: "words" }, "side").ok)
    return bad
  })
  await page.close(); say("the control", bad, 0)
}

if (out) mkdirSync(out, { recursive: true })
const films = only.length ? only : ["talk", "cut", "mute", "places", "screens", "calm"]
const jobs = [...films.map((n) => () => film(n)), ...(only.length ? [] : [() => matrix(false), () => matrix(true), control])]
await Promise.all([0, 1, 2].map(async () => { while (jobs.length) await jobs.shift()() })) // three at a time, to leave the computer room
await browser.close()
console.log(wrong ? `${wrong} problems` : "All good."); process.exitCode = wrong ? 1 : 0
