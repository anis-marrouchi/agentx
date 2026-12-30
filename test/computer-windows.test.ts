import { describe, it, expect } from "vitest"
import { describeComputer, handleComputer, type ComputerDeps, type DeskDeps } from "../src/daemon/computer-api"
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { BANNERS_JS, maskBoxes, pickDisplay, sweepShots, tileRect, type Display, type WindowInfo } from "../src/computer-use/windows"
import type { Presence, Rect } from "../src/voice/presence"

// #3412: window placement, layout, drag and screenshots for agentx_computer.

const MAIN: Display = { index: 0, name: "Built-in Retina Display", primary: true, frame: { x: 0, y: 0, width: 1440, height: 900 }, visible: { x: 0, y: 25, width: 1440, height: 800 } }
const SIDE: Display = { index: 1, name: "DELL U2720Q", primary: false, frame: { x: 1440, y: 0, width: 1920, height: 1080 }, visible: { x: 1440, y: 25, width: 1920, height: 1055 } }

function setup(o: { allow?: boolean; running?: WindowInfo[]; listFails?: boolean; maskFails?: boolean; front?: string | null; banners?: WindowInfo[]; bannersFail?: boolean; over?: Partial<ComputerDeps> } = {}) {
  const log: string[] = [], moves: string[] = [], did: string[] = []
  let running = [...(o.running ?? [])]
  const pointer: Presence = {
    moveTo: (r, opt) => moves.push(`move ${r.x},${r.y}${opt?.highlight ? " highlight" : ""}`),
    say: (t) => moves.push(`say ${t}`), clear() {}, park() {}, close() {},
  }
  let clock = 0
  const desk: DeskDeps = {
    displays: async () => [MAIN, SIDE],
    windows: async (apps) => {
      if (o.listFails) throw new Error("System Events said no")
      return running.filter((w) => apps.some((a) => w.app.toLowerCase().includes(a.toLowerCase())))
    },
    banners: async () => { if (o.bannersFail) throw new Error("Notification Center said no"); return o.banners ?? [] },
    place: async (app, index, rect) => { did.push(`place ${app}#${index} ${rect.x},${rect.y} ${rect.width}x${rect.height}`); return { rect, error: null } },
    launch: async (app) => {
      did.push(`launch ${app}`)
      running.push({ app, index: 1, title: app, rect: { x: 100, y: 100, width: 800, height: 600 }, minimized: false })
      return { app, error: null }
    },
    drag: async (f, t) => { did.push(`drag ${f.x},${f.y} -> ${t.x},${t.y}`); return { error: null } },
    capture: async (region) => { did.push(`capture ${region ? `${region.x},${region.y} ${region.width}x${region.height}` : "window"}`); return { path: "/tmp/shot.png", region: region ?? { x: 0, y: 0, width: 10, height: 10 } } },
    mask: async (_p, _r, ws) => { if (o.maskFails) throw new Error("sharp broke"); did.push(`mask ${ws.map((w) => w.app).join(",")}`); return ws.length },
    grid: async (region, cols, rows) => { did.push(`grid ${region ? `${region.x},${region.y} ${region.width}x${region.height}` : "window"} ${cols}x${rows}`); return { cells: Array.from({ length: rows }, () => Array.from({ length: cols }, () => "eee4da")), region: region ?? { x: 0, y: 0, width: 10, height: 10 } } },
    remove: (p) => { did.push(`remove ${p}`) },
    sleep: async (ms) => { clock += ms },
  }
  const deps: ComputerDeps = {
    isRunningTurn: () => true,
    allowActions: () => o.allow ?? true,
    floorHeldByOther: () => null,
    pointer: () => pointer,
    read: async () => ({ app: "Finder", window: "Downloads", ocr: true, items: [
      { id: 1, role: "AXImage", label: "report.pdf", rect: { x: 10, y: 10, width: 40, height: 40 } },
      { id: 2, role: "AXRow", label: "Archive", rect: { x: 300, y: 300, width: 100, height: 20 } },
    ] }),
    scroll: async () => null,
    open: async (t) => { did.push(`open ${t}`); return { opened: t, error: null } },
    press: async () => ({ error: null }),
    frontApp: async () => ("front" in o ? o.front ?? null : "Google Chrome"),
    log: (m) => log.push(m),
    now: () => clock,
    desk,
    ...o.over,
  }
  const call = (body: Record<string, unknown>) => handleComputer(deps, "POST", { agentId: "coder-agent", ...body }, { taskId: "t1" })
  return { call, log, moves, did }
}

const win = (app: string, rect: Rect, extra: Partial<WindowInfo> = {}): WindowInfo => ({ app, index: 1, title: app, rect, minimized: false, ...extra })

describe("tiles and displays", () => {
  it("tiles split the visible frame, never under the menu bar", () => {
    expect(tileRect("top-left", MAIN.visible)).toEqual({ x: 0, y: 25, width: 720, height: 400 })
    expect(tileRect("bottom-right", MAIN.visible)).toEqual({ x: 720, y: 425, width: 720, height: 400 })
    expect(tileRect("right", SIDE.visible)).toEqual({ x: 2400, y: 25, width: 960, height: 1055 })
  })

  it("a display is named by index, main, or words of its name; unset follows the window", () => {
    expect(pickDisplay([MAIN, SIDE], "1")).toBe(SIDE)
    expect(pickDisplay([MAIN, SIDE], "main")).toBe(MAIN)
    expect(pickDisplay([MAIN, SIDE], "dell")).toBe(SIDE)
    expect(pickDisplay([MAIN, SIDE], "projector")).toBeNull()
    expect(pickDisplay([MAIN, SIDE], undefined, { x: 2000, y: 100, width: 50, height: 50 })).toBe(SIDE)
  })

  it("mask boxes land in image pixels, also when the shot was scaled down", () => {
    const boxes = maskBoxes([win("Notes", { x: 100, y: 50, width: 200, height: 100 }), win("Mail", { x: 0, y: 0, width: 50, height: 50 }, { minimized: true })],
      { x: 0, y: 0, width: 1440, height: 900 }, { width: 720, height: 450 })
    expect(boxes).toEqual([{ x: 50, y: 25, width: 100, height: 50 }])
  })
})

describe("POST /computer window, layout, drag (#3412)", () => {
  it("refuses without allowActions, and without the owner's yes; nothing moves", async () => {
    const off = setup({ allow: false, running: [win("Safari", { x: 0, y: 0, width: 500, height: 500 })] })
    for (const body of [{ action: "window", app: "Safari", tile: "left", confirmed: true }, { action: "drag", rect: { x: 1, y: 1, width: 2, height: 2 }, toRect: { x: 9, y: 9, width: 2, height: 2 }, confirmed: true }, { action: "layout", items: [{ app: "Safari", tile: "left" }], confirmed: true }]) {
      const r = await off.call(body)
      expect(r.status).toBe(403)
      expect((r.body as any).error).toContain("allowActions")
    }
    const on = setup({ running: [win("Safari", { x: 0, y: 0, width: 500, height: 500 })] })
    const r = await on.call({ action: "window", app: "Safari", tile: "left" })
    expect(r.status).toBe(409)
    expect((r.body as any).error).toContain("confirmed: true")
    expect([...off.did, ...on.did]).toEqual([])
  })

  it("moves a window to a tile of a named display, saying so in the bubble first", async () => {
    const s = setup({ running: [win("Google Chrome", { x: 10, y: 30, width: 800, height: 600 })] })
    const r = await s.call({ action: "window", app: "Chrome", tile: "top-right", display: "dell", confirmed: true })
    expect(r.status).toBe(200)
    expect(s.did).toEqual(["place Google Chrome#1 2400,25 960x527"])
    // The last step's line goes first ("say "), then this move says its own.
    expect(s.moves).toEqual(["say ", "move 2400,25", "say Moving Google Chrome to top-right of DELL U2720Q"])
    expect(describeComputer(r.body, 200)).toMatch(/^Moved Google Chrome "Google Chrome" to top-right of DELL U2720Q \(2400,25 960x527\) \(place 0 ms, total 0 ms\)\.$/)
  })

  it("a display alone keeps the window's size, centered; an unknown display lists them", async () => {
    const s = setup({ running: [win("Safari", { x: 0, y: 30, width: 800, height: 600 })] })
    expect((await s.call({ action: "window", app: "Safari", display: "1", confirmed: true })).status).toBe(200)
    expect(s.did).toEqual(["place Safari#1 2000,253 800x600"])
    const bad = await s.call({ action: "window", app: "Safari", display: "projector", confirmed: true })
    expect(bad.status).toBe(404)
    expect((bad.body as any).error).toContain("0 Built-in Retina Display (main), 1 DELL U2720Q")
  })

  it("starts an app that is not running, and never touches an excluded app", async () => {
    const s = setup()
    expect((await s.call({ action: "window", app: "Maps", tile: "top-left", confirmed: true })).status).toBe(200)
    expect(s.did).toEqual(["launch Maps", "place Maps#1 0,25 720x400"])
    expect((await s.call({ action: "window", app: "1Password", tile: "left", confirmed: true })).status).toBe(403)
  })

  it("layout places four windows in the four quarters in one call", async () => {
    const s = setup({ running: [win("Notes", { x: 0, y: 0, width: 300, height: 300 })] })
    const r = await s.call({ action: "layout", confirmed: true, items: [
      { app: "Maps", tile: "top-left" }, { app: "Music", tile: "top-right" },
      { url: "weather.com", tile: "bottom-left" }, { app: "Notes", tile: "bottom-right" },
    ] })
    expect(r.status).toBe(200)
    expect(s.did).toEqual([
      "launch Maps", "place Maps#1 0,25 720x400",
      "launch Music", "place Music#1 720,25 720x400",
      "open weather.com", "launch Google Chrome", "place Google Chrome#1 0,425 720x400",
      "place Notes#1 720,425 720x400",
    ])
    expect(describeComputer(r.body, 200).split("\n")[0]).toBe("Placed 4 windows (layout 750 ms, total 750 ms):")
  })

  it("layout checks every item before anything moves", async () => {
    const s = setup()
    const r = await s.call({ action: "layout", confirmed: true, items: [{ app: "Maps", tile: "top-left" }, { app: "Music", tile: "middle-ish" }] })
    expect(r.status).toBe(400)
    expect(s.did).toEqual([])
  })

  it("open on a named display moves what opened there", async () => {
    const s = setup({ running: [win("Google Chrome", { x: 0, y: 30, width: 800, height: 600 })] })
    const r = await s.call({ action: "open", target: "meet.google.com", display: "dell", tile: "full", confirmed: true })
    expect(r.status).toBe(200)
    expect(s.did).toEqual(["open meet.google.com", "place Google Chrome#1 1440,25 1920x1055"])
    expect(describeComputer(r.body, 200)).toContain("Opened meet.google.com, Google Chrome")
  })

  it("drag by words shows the drawn cursor at both ends", async () => {
    const s = setup()
    const r = await s.call({ action: "drag", target: "report.pdf", to: "Archive", confirmed: true })
    expect(r.status).toBe(200)
    expect(s.did).toEqual(["drag 10,10 -> 300,300"])
    expect(s.moves).toEqual(["move 10,10 highlight", "say Dragging report.pdf to Archive", "move 300,300 highlight"])
  })

  it("drag with both rects reads nothing, so an unknown front app is a no", async () => {
    const s = setup({ front: null })
    const r = await s.call({ action: "drag", rect: { x: 1, y: 1, width: 2, height: 2 }, toRect: { x: 9, y: 9, width: 2, height: 2 }, confirmed: true })
    expect(r.status).toBe(409)
    expect((r.body as any).error).toContain("could not be read")
    expect(s.did).toEqual([])
  })

  it("layout refuses a url item that names an excluded app before anything opens", async () => {
    const s = setup()
    const r = await s.call({ action: "layout", confirmed: true, items: [{ app: "Maps", tile: "left" }, { url: "/Applications/1Password.app/", tile: "right" }] })
    expect(r.status).toBe(403)
    expect((r.body as any).error).toContain("1Password")
    expect(s.did).toEqual([])
  })
})

describe("POST /computer screenshot (#3412)", () => {
  it("works with actions off, and covers Notes, Messages, Mail and excluded apps", async () => {
    const s = setup({ allow: false, front: "1Password", running: [win("Notes", { x: 0, y: 0, width: 100, height: 100 }), win("1Password", { x: 0, y: 0, width: 50, height: 50 }), win("Safari", { x: 0, y: 0, width: 50, height: 50 })] })
    const r = await s.call({ action: "screenshot" })
    expect(r.status).toBe(200)
    expect(s.did).toEqual(["capture 0,0 3360x1080", "mask Notes,1Password"])
    expect(describeComputer(r.body, 200)).toMatch(/^Screenshot of the screen at 0,0 3360x1080, 2 private windows covered \(shot 0 ms, mask 0 ms, total 0 ms\):\n\/tmp\/shot.png\n/)
  })

  it("grid answers cells of colour with no picture file", async () => {
    const s = setup({ running: [win("Safari", { x: 0, y: 0, width: 800, height: 600 })] })
    const r = await s.call({ action: "screenshot", app: "Safari", grid: { cols: 2, rows: 2 } })
    expect(r.status).toBe(200)
    expect((r.body as any).cells).toEqual([["eee4da", "eee4da"], ["eee4da", "eee4da"]])
    expect(s.did).toEqual(["grid 0,0 800x600 2x2"])
    expect(describeComputer(r.body, 200)).toMatch(/^Colours of the window at 0,0 800x600, 2x2 cells.*:\neee4da eee4da\neee4da eee4da$/)
  })

  it("grid refuses a bad size and any area with a private window in it", async () => {
    const s = setup({ running: [win("Notes", { x: 0, y: 0, width: 100, height: 100 })] })
    expect((await s.call({ action: "screenshot", grid: { cols: 0, rows: 4 } })).status).toBe(400)
    expect((await s.call({ action: "screenshot", grid: { cols: 40, rows: 4 } })).status).toBe(400)
    expect((await s.call({ action: "screenshot", rect: { x: 50, y: 50, width: 200, height: 200 }, grid: { cols: 4, rows: 4 } })).status).toBe(403)
    expect((await s.call({ action: "screenshot", rect: { x: 500, y: 500, width: 200, height: 200 }, grid: { cols: 4, rows: 4 } })).status).toBe(200)
  })

  it("covers notification banners too, whatever app they preview", async () => {
    const banner = win("Notification Center", { x: 1080, y: 40, width: 344, height: 89 }, { title: "banner" })
    const s = setup({ banners: [banner] })
    expect((await s.call({ action: "screenshot" })).status).toBe(200)
    expect(s.did).toEqual(["capture 0,0 3360x1080", "mask Notification Center"])
    const fail = setup({ bannersFail: true })
    expect((await fail.call({ action: "screenshot" })).status).toBe(502)
    expect(fail.did).toEqual([])
  })

  it("old screenshots in the temp folder are swept, others kept", () => {
    const dir = mkdtempSync(join(tmpdir(), "agentx-sweep-"))
    try {
      const now = 10 * 3600_000
      for (const n of [`agentx-screenshot-${now - 2 * 3600_000}-1.png`, `agentx-screenshot-${now - 60_000}-1.png`, "other.png"]) writeFileSync(join(dir, n), "x")
      expect(sweepShots(dir, now)).toBe(1)
      expect(readdirSync(dir).sort()).toEqual([`agentx-screenshot-${now - 60_000}-1.png`, "other.png"])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it("one display, one app's window, or a framed region", async () => {
    const s = setup({ running: [win("Safari", { x: 40, y: 60, width: 500, height: 400 })] })
    await s.call({ action: "screenshot", display: "dell" })
    await s.call({ action: "screenshot", app: "Safari" })
    await s.call({ action: "screenshot", rect: { x: 5, y: 6, width: 70, height: 80 } })
    expect(s.did.filter((d) => d.startsWith("capture"))).toEqual(["capture 1440,0 1920x1080", "capture 40,60 500x400", "capture 5,6 70x80"])
  })

  it("an app's window is its largest, not a small panel listed first (#3475)", async () => {
    const s = setup({ running: [win("AgentX", { x: 625, y: 395, width: 312, height: 244 }), win("AgentX", { x: 0, y: 30, width: 1200, height: 800 })] })
    await s.call({ action: "screenshot", app: "AgentX" })
    expect(s.did.filter((d) => d.startsWith("capture"))).toEqual(["capture 0,30 1200x800"])
  })

  it("never shoots a private app's own window; no shot when private windows cannot be listed or covered", async () => {
    expect((await setup().call({ action: "screenshot", app: "Messages" })).status).toBe(403)
    const list = setup({ listFails: true })
    expect((await list.call({ action: "screenshot" })).status).toBe(502)
    expect(list.did).toEqual([])
    const mask = setup({ maskFails: true })
    const r = await mask.call({ action: "screenshot" })
    expect(r.status).toBe(502)
    expect(mask.did).toEqual(["capture 0,0 3360x1080", "remove /tmp/shot.png"])
  })
})

describe("window, layout and drag change the screen (#3407)", () => {
  const box = { x: 0, y: 0, width: 500, height: 500 }
  function watched() {
    const events: string[] = []
    const pointer: Presence = {
      moveTo: (_r, o) => events.push(o?.highlight ? "highlight" : "move"), say: () => {}, clear: () => events.push("clear"), park() {}, close() {},
    }
    const s = setup({
      running: [win("Google Chrome", box)],
      over: {
        state: {}, pointer: () => pointer,
        settle: async () => { events.push("settle"); return { stable: true } },
      },
    })
    return { ...s, events }
  }

  const moving: Array<[string, Record<string, unknown>]> = [
    ["window", { action: "window", app: "Chrome", tile: "left" }],
    ["layout", { action: "layout", items: [{ app: "Chrome", tile: "left" }] }],
    ["open on a display", { action: "open", target: "https://example.com/", display: "dell" }],
    ["drag", { action: "drag", target: "report.pdf", to: "Archive" }],
  ]

  it.each(moving)("%s: drops the outline, and starts watching the screen settle at once", async (_name, body) => {
    const s = watched()
    expect((await s.call({ ...body, confirmed: true })).status).toBe(200)
    expect(s.events).toContain("clear")
    expect(s.events).toContain("settle")
    s.events.length = 0
    const r = await s.call({ action: "point", target: "Archive" })
    // The wait began with the change (#3410): the point takes it, no new one.
    expect(s.events).toEqual(["highlight"])
    expect((r.body as any).ms).toHaveProperty("settleMs")
  })

  it("a screenshot after a move waits, so the covers match where windows are", async () => {
    let done!: () => void
    const events: string[] = []
    const s = setup({
      running: [win("Google Chrome", box)],
      over: {
        state: {},
        settle: () => { events.push("settle"); return new Promise((ok) => { done = () => { events.push("settled"); ok({ stable: true }) } }) },
      },
    })
    await s.call({ action: "window", app: "Chrome", tile: "left", confirmed: true })
    expect(events).toEqual(["settle"])
    const shot = s.call({ action: "screenshot" })
    await new Promise((ok) => setTimeout(ok, 10))
    expect(s.did.some((d) => d.startsWith("capture"))).toBe(false)
    done()
    expect((await shot).status).toBe(200)
    expect(events).toEqual(["settle", "settled"])
    expect(s.did.some((d) => d.startsWith("capture"))).toBe(true)
  })

  it("the next step takes the wait once; a later step does not wait again", async () => {
    const s = watched()
    await s.call({ action: "window", app: "Chrome", tile: "left", confirmed: true })
    await s.call({ action: "point", target: "Archive" })
    s.events.length = 0
    const r = await s.call({ action: "point", target: "Archive" })
    expect((r.body as any).ms ?? {}).not.toHaveProperty("settleMs")
  })
})

describe("banners beside desktop widgets (#3817)", () => {
  type El = { sub: string; rect: number[]; kids: El[] }
  const el = (sub: string, rect: number[], kids: El[] = []): El => ({ sub, rect, kids })
  /** Runs the osascript text against a made-up Notification Center;
   *  `walked` lists the windows whose inside was read. */
  function banners(windows: Array<El & { layer: number }>, listFails = false) {
    const walked: number[] = []
    const wrap = (e: El, top?: number): any => ({
      subrole: () => e.sub, position: () => e.rect.slice(0, 2), size: () => e.rect.slice(2),
      get uiElements() { if (top !== undefined) walked.push(top); return e.kids.map((k) => wrap(k)) },
    })
    const ws = Object.assign(windows.map((w, i) => wrap(w, i)), { position: () => windows.map((w) => w.rect.slice(0, 2)), size: () => windows.map((w) => w.rect.slice(2)) })
    const Application = () => ({ processes: { whose: () => [{ unixId: () => 7, windows: ws }] } })
    const list = windows.map((w) => ({ kCGWindowOwnerPID: 7, kCGWindowLayer: w.layer, kCGWindowBounds: { X: w.rect[0], Y: w.rect[1], Width: w.rect[2], Height: w.rect[3] } }))
    const ObjC = { import() {}, castRefToObject: (v: unknown) => v, deepUnwrap: (v: unknown) => v }
    const $ = { CGWindowListCopyWindowInfo: () => { if (listFails) throw new Error("no list"); return list } }
    const out = new Function("Application", "ObjC", "$", `${BANNERS_JS}\nreturn run()`)(Application, ObjC, $)
    return { rects: JSON.parse(out), walked }
  }
  const DESKTOP = -2147483601
  const widget = (x: number, y: number) => ({ ...el("AXUnknown", [x, y, 180, 180], [el("AXHostingView", [x, y, 180, 180])]), layer: DESKTOP })
  const banner = { ...el("AXSystemDialog", [0, 0, 1440, 900], [el("AXHostingView", [0, 0, 1440, 900], [el("AXNotificationCenterBanner", [1080, 42, 344, 58])])]), layer: 23 }
  const covered = [{ x: 1080, y: 42, width: 344, height: 58 }]

  it("never reads inside a widget, and still finds the banner", () => {
    expect(banners([banner, widget(8, 38), widget(188, 38)])).toEqual({ rects: covered, walked: [0] })
    expect(banners([widget(8, 38), widget(188, 38)])).toEqual({ rects: [], walked: [] })
  })

  it("reads every window when the layers cannot be told, or a banner window has a widget's place", () => {
    expect(banners([banner, widget(8, 38)], true)).toEqual({ rects: covered, walked: [0, 1] })
    expect(banners([banner, { ...widget(0, 0), rect: [0, 0, 1440, 900] }]).rects).toEqual(covered)
  })
})

describe("a key meant for one app or window (#3817)", () => {
  function keys(front: { app: string; title: string | null } | null) {
    const pressed: unknown[] = []
    const s = setup({ over: { frontWindow: async () => front, press: async (p) => { pressed.push(p); return { error: null, changed: true } } } })
    return { pressed, call: (b: Record<string, unknown>) => s.call({ action: "key", keys: "down", ...b }) }
  }

  it("is pressed when that app and window are in front", async () => {
    const s = keys({ app: "Google Chrome", title: "Orbit demo - Google Chrome" })
    for (const b of [{ app: "Google Chrome" }, { app: "chrome", title: "orbit demo" }, { title: "Orbit" }, { app: "Chrome", sequence: "up,down" }]) {
      expect((await s.call(b)).status).toBe(200)
    }
    expect(s.pressed).toHaveLength(4)
  })

  it("is refused, and nothing pressed, when another one is, or it cannot be read", async () => {
    const s = keys({ app: "Google Chrome", title: "Sign in" })
    for (const b of [{ title: "Orbit" }, { app: "Chrome", title: "Orbit" }, { app: "Safari", drive: true }, { app: "Safari", sequence: "up,down", drive: true }]) {
      const r = await s.call(b)
      expect(r.status).toBe(409)
      expect((r.body as any).error).toContain("is in front, not")
    }
    const unread = keys(null), secret = keys({ app: "1Password", title: "Vault" })
    expect((await unread.call({ app: "Safari" })).status).toBe(409)
    expect((await secret.call({ app: "1Password" })).status).toBe(409)
    expect([...s.pressed, ...unread.pressed, ...secret.pressed]).toEqual([])
    // Named by nobody, a key goes where it always did.
    expect((await unread.call({})).status).toBe(200)
  })

  it("goes to the named app in the background while another one is in front (#3504)", async () => {
    // Whole words: "Code" is not the Xcode in front.
    const s = keys({ app: "Xcode", title: "main.swift" })
    const one = await s.call({ app: "Code" })
    expect(one.body).toMatchObject({ ok: true, pressed: "down", sentTo: "Code" })
    expect(describeComputer(one.body, 200)).toContain("sent to Code in the background")
    expect((await s.call({ app: "Chrome", title: "2048", sequence: "up,down" })).body).toMatchObject({ ok: true, sentTo: "Chrome" })
    expect(s.pressed).toMatchObject([
      { action: "key", keys: "down", to: { app: "Code" } },
      { action: "keys", keys: ["up", "down"], to: { app: "Chrome", title: "2048" } },
    ])
    // The helper checks these again on the name the window gives.
    expect((s.pressed[0] as any).to.refuse).toEqual(expect.arrayContaining(["Messages", "1Password"]))
  })

  it("never sends one to a private or excluded app in the background, and still asks before Enter (#3504)", async () => {
    const s = keys({ app: "Xcode", title: "main.swift" })
    for (const b of [{ app: "Messages" }, { app: "1Password" }, { app: "Chrome", keys: "enter" }, { app: "Chrome", sequence: "up,enter" }]) {
      expect((await s.call(b)).status).toBe(409)
    }
    expect(s.pressed).toEqual([])
    // One of them in front does not stop a key meant for another app.
    const v = keys({ app: "1Password", title: "Vault" })
    expect((await v.call({ app: "Chrome" })).status).toBe(200)
  })
})
