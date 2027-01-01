import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createOrbHost, murmur, NOTES, spokenMs } from "../docs/.vitepress/theme/sim/orb/host"
import { CELL, placeIn } from "../apps/desktop/src/orb-place"
// @ts-expect-error a plain build script without types
import { buildSimOrb } from "../docs/.scripts/build-sim-orb.mjs"

const ORB = join(__dirname, "..", "apps", "desktop", "resources", "orb")
const SCENE = { width: 1000, height: 600, top: 26, bottom: 64 }
const AREA = { x: 0, y: 26, width: 1000, height: 510 }

function setup() {
  const notes: string[] = []
  const asked: unknown[] = []
  const touched = vi.fn()
  const full: boolean[] = []
  const host = createOrbHost({
    now: () => Date.now(),
    after: (ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t) },
    soon: (fn) => fn(),
    pictureUrl: (n) => `picture-${n}.html`,
    touched,
    note: (t) => notes.push(t),
    full: (on) => full.push(on),
    element: (ask) => asked.push(ask),
  })
  const views: any[] = []
  const places: any[] = []
  const pictures: string[] = []
  host.bridge.onState((v: unknown) => views.push(v))
  host.bridge.onPlace((p: unknown) => places.push(p))
  host.bridge.onPicture((u: string) => pictures.push(u))
  host.fit(SCENE)
  return { host, full, notes, asked, touched, views, places, pictures, view: () => views.at(-1), place: () => places.at(-1) }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe("the orb on /try is the app's own (#2664)", () => {
  it("answers every key the app's preload gives the page", () => {
    const preload = readFileSync(join(__dirname, "..", "apps", "desktop", "src", "orb-preload.ts"), "utf8")
    const body = preload.slice(preload.indexOf('exposeInMainWorld("agentxOrb"'))
    const keys = [...body.matchAll(/^ {2,4}([a-zA-Z]+)(?:: |\()/gm)].map((m) => m[1])
    expect(keys.length).toBeGreaterThan(40)
    expect(keys.filter((k) => !(k in setup().host.bridge))).toEqual([])
  })

  it("is the same page, styles and scripts, but for two lines", () => {
    const out = mkdtempSync(join(tmpdir(), "sim-orb-"))
    try {
      buildSimOrb(out)
      for (const f of ["orb.css", "orb.js", "orb-shape.js", "orb-ring.js", "orb-cues.js"]) {
        expect(readFileSync(join(out, f), "utf8")).toBe(readFileSync(join(ORB, f), "utf8"))
      }
      const was = readFileSync(join(ORB, "orb.html"), "utf8").split("\n")
      const now = readFileSync(join(out, "orb.html"), "utf8").split("\n")
      expect(now.filter((l) => !was.includes(l))).toEqual([expect.stringContaining("frame-src 'self'"), '<script src="sim-bridge.js"></script>'])
      expect(now).toHaveLength(was.length + 1)
      expect(readFileSync(join(out, "picture-rain.html"), "utf8")).toContain("<svg")
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })
})

describe("where the orb on /try is", () => {
  it("starts in the app's own corner, clear of the bars", () => {
    const p = setup().place()
    expect(p).toMatchObject({ side: "right", up: true, held: false })
    expect(p.x).toBeGreaterThan(900)
    expect(p.y).toBeLessThan(536)
  })

  it("goes with the hand and comes to rest at a side", () => {
    const { host, place } = setup()
    const from = place()
    host.bridge.dragStart()
    host.bridge.dragMove(-800, -200)
    expect(place()).toMatchObject({ x: from.x - 800, y: from.y - 200, held: true, side: "left" })
    vi.advanceTimersByTime(500)
    host.bridge.dragEnd()
    expect(place()).toMatchObject({ held: false, side: "left" })
    expect(place().x).toBeLessThan(from.x - 800)
  })

  it("a press that moves nothing leaves it there", () => {
    const { host, place, places } = setup()
    const n = places.length
    host.bridge.dragStart()
    host.bridge.dragEnd()
    expect(places).toHaveLength(n)
    expect(place().held).toBe(false)
  })

  it("goes where it is asked to, by the app's rules, but not out of a hand", () => {
    const { host, place, places } = setup()
    const now = { side: "right" as const, up: true, cell: { x: place().x - CELL / 2, y: place().y - CELL / 2 }, area: AREA }
    const to = placeIn(AREA, { side: "left" }, now)
    host.bridge.go({ side: "left" })
    expect(place()).toMatchObject({ side: "left", x: to.x + CELL / 2, y: to.y + CELL / 2 })
    host.bridge.dragStart()
    const n = places.length
    host.bridge.go({ side: "right" })
    expect(places).toHaveLength(n)
  })

  it("keeps its side when the scene changes size", () => {
    const { host, place } = setup()
    host.bridge.go({ side: "left" })
    host.fit({ ...SCENE, width: 500, height: 400 })
    expect(place()).toMatchObject({ side: "left", area: { width: 500, height: 310 } })
    expect(place().y).toBeLessThan(336)
  })
})

describe("what the orb on /try shows", () => {
  it("plays a step: the words, the drawing and the size", () => {
    const { host, view, pictures, asked } = setup()
    const ms = host.apply({ state: "speaking", say: "Rain falls down", draw: "rain", size: "picture" })
    expect(ms).toBe(spokenMs("Rain falls down"))
    expect(view()).toEqual({ state: "speaking", phrases: [{ text: "Rain falls down", ms }] })
    expect(pictures).toEqual(["picture-rain.html"])
    // The orb has no room for a drawing it has not got: the size waits for its page.
    expect(asked).toEqual([])
    host.picture.ready()
    expect(asked).toEqual([{ size: "picture" }])
    host.apply({ size: "full" })
    expect(asked.at(-1)).toEqual({ size: "full" })
  })

  it("a click starts a simulated talk, and it says that it is one", async () => {
    const { host, view, notes, pictures } = setup()
    const said: string[] = []
    const voice: Int16Array[] = []
    host.bridge.onLiveSaid((t: string) => said.push(t))
    host.bridge.onLiveAudio((b: Int16Array) => voice.push(b))
    expect(await host.bridge.liveStart()).toEqual({ ok: true })
    expect(notes).toEqual([NOTES.live])
    expect(NOTES.live).toMatch(/simulated.*no microphone/i)
    vi.advanceTimersByTime(3300)
    expect(notes.at(-1)).toMatch(/rain/)
    expect(view()).toMatchObject({ state: "listening", title: "Agent voice", working: true })
    vi.advanceTimersByTime(20_000)
    expect(said).toHaveLength(2)
    expect(voice).toHaveLength(2)
    expect(pictures.at(-1)).toBe("picture-rain.html")
    const asks: string[] = []
    host.bridge.onPictureSaid((w: string) => asks.push(w))
    host.picture.ready()
    expect(asks).toEqual(["new"])
    expect(host.live()).toBe(true)
    host.bridge.liveStop()
    expect(host.live()).toBe(false)
    expect(view()).toEqual({ state: "idle" })
    expect(notes.at(-1)).toBe(NOTES.ended)
  })

  it("nothing of a talk comes after its end", async () => {
    const { host, views } = setup()
    await host.bridge.liveStart()
    vi.advanceTimersByTime(1000)
    host.bridge.liveStop()
    const n = views.length
    vi.advanceTimersByTime(30_000)
    expect(views).toHaveLength(n)
  })

  it("Play ends the visitor's talk and brings back what the example showed", async () => {
    const { host, view, pictures } = setup()
    const ended = vi.fn()
    host.bridge.onLiveEnd(ended)
    host.apply({ state: "speaking", say: "One", draw: "rain", size: "picture" })
    await host.bridge.liveStart()
    host.resume()
    expect(ended).toHaveBeenCalledOnce()
    expect(view()).toMatchObject({ state: "speaking", phrases: [{ text: "One" }] })
    expect(pictures.at(-1)).toBe("picture-rain.html")
  })

  it("Play changes nothing when the visitor left the orb as it was", () => {
    const { host, views } = setup()
    host.apply({ state: "listening", you: "Hi" })
    const n = views.length
    host.resume()
    expect(views).toHaveLength(n)
  })

  it("a tap while the example shows it listening ends that, as in the app", () => {
    const { host, view } = setup()
    host.apply({ state: "listening", you: "Hi" })
    host.bridge.dragStart()
    host.bridge.dragEnd()
    expect(view()).toEqual({ state: "idle" })
  })

  it("so does a key while the example shows it listening, and only then", () => {
    const { host, view, views } = setup()
    host.apply({ state: "listening", you: "Hi" })
    host.endShown()
    expect(view()).toEqual({ state: "idle" })
    const n = views.length
    host.endShown()
    expect(views).toHaveLength(n)
  })

  it("says when its picture fills the scene, so it can cover the Dock", () => {
    const { host, full } = setup()
    host.bridge.full(true)
    host.bridge.full(false)
    expect(full).toEqual([true, false])
  })

  it("mutes show at once, and Restart puts everything back", async () => {
    const { host, view, place, pictures } = setup()
    const corner = place()
    const mutes: unknown[] = []
    host.bridge.onMutes((m: unknown) => mutes.push(m))
    host.bridge.mute("mic", true)
    expect(mutes.at(-1)).toEqual({ mic: true, speaker: false })
    host.bridge.go({ side: "left" })
    host.apply({ draw: "rain" })
    host.reset()
    expect(place()).toMatchObject({ x: corner.x, y: corner.y, side: "right" })
    expect(pictures.at(-1)).toBe("")
    expect(view()).toEqual({ state: "idle" })
    expect(await host.bridge.mutes()).toEqual({ mic: false, speaker: false })
  })

  it("the page with the drawing gets the words, and its asks reach the orb", () => {
    const { host } = setup()
    const words: string[] = []
    const said: string[] = []
    const pulls: unknown[] = []
    host.picture.onWords((t) => words.push(t))
    host.bridge.onPictureSaid((w: string) => said.push(w))
    host.bridge.onPicturePull((...a: unknown[]) => pulls.push(a))
    host.apply({ state: "speaking", say: "Hello there" })
    host.picture.says("full")
    host.picture.pull("start", 1, 2)
    expect(words).toEqual(["", "Hello there"])
    expect(said).toEqual(["full"])
    expect(pulls).toEqual([["start", 1, 2]])
  })

  it("the voice is as long as its words, and not silent for the ball", () => {
    const pcm = murmur(640)
    expect(pcm).toHaveLength(15360)
    expect(Math.max(...pcm)).toBeGreaterThan(5000)
  })
})
