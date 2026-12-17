import { describe, it, expect } from "vitest"
import { describeComputer, handleComputer, type ComputerDeps, type ComputerScreen } from "../src/daemon/computer-api"
import { firstWordAim, parseZoom, sameWords, ZOOM_KEYS, ZOOM_MENU } from "../src/computer-use/text"
import type { Presence } from "../src/voice/presence"

// Zoom and text selection (#3416), in the three apps the issue names.

const LINE = "The quick brown fox jumps over the lazy dog."
// Each app shows the line at its own place; OCR gives one rect per line.
const APPS: Record<string, { menu: string | null; at: { x: number; y: number } }> = {
  "Google Chrome": { menu: "View > Zoom In", at: { x: 220, y: 340 } },
  Notes: { menu: "View > Zoom In", at: { x: 480, y: 160 } },
  TextEdit: { menu: "View > Zoom In", at: { x: 141, y: 91 } },
}

function setup(app: string, over: { allow?: boolean; noMenu?: boolean; readBack?: string | null; lines?: string[] } = {}) {
  const at = APPS[app].at
  const lines = over.lines ?? [LINE]
  const per = 296 / LINE.length
  const items = lines.map((label, i) => ({ id: i + 1, role: "OCRText", label, rect: { x: at.x, y: at.y + i * 20, width: label.length * per, height: 13 } }))
  const screen: ComputerScreen = { app, window: "demo", ocr: true, items }
  const pressed: string[] = []
  // The app's selection: a double-click picks the word under it, each
  // shift+option+right adds the next word.
  let sel: { line: string; start: number; end: number } | null = null
  const wordAt = (line: string, i: number) => {
    let s = i, e = i
    while (s > 0 && /\w/.test(line[s - 1])) s--
    while (e < line.length && /\w/.test(line[e])) e++
    return { start: s, end: e }
  }
  const pointer: Presence = { moveTo() {}, say() {}, clear() {}, park() {}, close() {} }
  let clock = 0
  const deps: ComputerDeps = {
    isRunningTurn: () => true,
    allowActions: () => over.allow ?? true,
    floorHeldByOther: () => null,
    pointer: () => pointer,
    read: async () => { clock += 300; return screen },
    scroll: async () => null,
    open: async () => ({ opened: null, error: null }),
    press: async (s) => {
      clock += 40
      if (s.action === "key") {
        pressed.push(`key ${s.keys}`)
        if (s.keys === "shift+alt+right" && sel) {
          let e = sel.end
          while (e < sel.line.length && !/\w/.test(sel.line[e])) e++
          sel.end = wordAt(sel.line, e).end
        }
      } else if (s.action === "click") {
        pressed.push(`click ${s.label} x${s.clicks}`)
        const item = items.find((it) => s.rect.y >= it.rect.y && s.rect.y < it.rect.y + it.rect.height)!
        const cx = s.rect.x + s.rect.width / 2
        const i = Math.floor((cx - item.rect.x) / per)
        sel = { line: item.label, ...wordAt(item.label, i) }
      }
      return { error: null }
    },
    frontApp: async () => app,
    log() {},
    now: () => clock,
    text: {
      zoom: async (z) => { clock += 90; pressed.push(`zoom ${z}`); return { via: over.noMenu ? null : APPS[app].menu } },
      selected: async () => {
        clock += 60
        if (over.readBack !== undefined) return { text: over.readBack, role: "AXTextArea" }
        return { text: sel ? sel.line.slice(sel.start, sel.end) : "", role: "AXTextArea" }
      },
      typeHere: async (t) => { pressed.push(`type ${t}`); return { error: null } },
    },
  }
  const call = (body: Record<string, unknown>) => handleComputer(deps, "POST", { agentId: "coder-agent", ...body })
  return { call, pressed }
}

describe("zoom (#3416)", () => {
  it("reads in, out and reset in plain words", () => {
    expect(parseZoom("bigger")).toBe("in")
    expect(parseZoom("Zoom out")).toBe("out")
    expect(parseZoom("actual size")).toBe("reset")
    expect(parseZoom("sideways")).toBeNull()
    expect(ZOOM_MENU.reset).toContain("Actual Size")
    expect(ZOOM_KEYS).toEqual({ in: "cmd+=", out: "cmd+-", reset: "cmd+0" })
  })

  for (const app of Object.keys(APPS)) {
    it(`zooms ${app} through its View menu, with ms`, async () => {
      const s = setup(app)
      const r = await s.call({ action: "zoom", text: "in", steps: 2 })
      expect(r.body).toMatchObject({ ok: true, zoomed: "in", steps: 2, via: "View > Zoom In", app, ms: { zoomMs: 180 } })
      expect(s.pressed).toEqual(["zoom in", "zoom in"])
      expect(describeComputer(r.body, 200)).toBe(`Zoomed in 2 times in ${app} (View > Zoom In) (zoom 180 ms, total 180 ms).`)
    })
  }

  it("presses the zoom keys when the app has no zoom menu", async () => {
    const s = setup("TextEdit", { noMenu: true })
    const r = await s.call({ action: "zoom", text: "reset", steps: 4 })
    expect(r.body).toMatchObject({ ok: true, zoomed: "reset", steps: 1, via: "cmd+0" })
    expect(s.pressed).toEqual(["zoom reset", "key cmd+0"])
  })

  it("needs allowed actions and a known zoom", async () => {
    expect((await setup("Notes", { allow: false }).call({ action: "zoom", text: "in" })).status).toBe(403)
    expect((await setup("Notes").call({ action: "zoom", text: "sideways" })).status).toBe(400)
  })

  it("is refused where there is no text support", async () => {
    const r = await handleComputer({ ...({} as ComputerDeps), isRunningTurn: () => true, allowActions: () => true, floorHeldByOther: () => null, log() {} },
      "POST", { agentId: "a", action: "zoom", text: "in" })
    expect(r.status).toBe(501)
  })
})

describe("select (#3416)", () => {
  it("aims at the first word and counts the words to extend by", () => {
    const aim = firstWordAim(LINE, { x: 0, y: 0, width: 440, height: 13 }, "quick brown fox")
    expect(aim.first).toBe("quick")
    expect(aim.extend).toBe(2)
    expect(aim.rect.x).toBe(40)
    expect(aim.rect.width).toBe(50)
    expect(sameWords("Quick brown.", "quick  brown")).toBe(true)
    expect(sameWords("quick", "quick brown")).toBe(false)
  })

  for (const app of Object.keys(APPS)) {
    it(`selects words in ${app} and reads them back, with ms`, async () => {
      const s = setup(app)
      const r = await s.call({ action: "select", target: "quick brown fox" })
      expect(r.body).toMatchObject({ ok: true, selected: "quick brown fox", app })
      expect(Object.keys((r.body as any).ms)).toEqual(["readMs", "selectMs", "readBackMs", "totalMs"])
      expect(s.pressed).toEqual(["click quick x2", "key shift+alt+right", "key shift+alt+right"])
      expect(describeComputer(r.body, 200)).toMatch(new RegExp(`^Selected "quick brown fox" in ${app} \\(read 300 ms`))
    })

    it(`replaces the words in ${app} once read back`, async () => {
      const s = setup(app)
      const r = await s.call({ action: "select", target: "lazy dog", edit: "replace", text: "sleepy cat" })
      expect(r.body).toMatchObject({ ok: true, selected: "lazy dog", replaced: "sleepy cat" })
      expect(s.pressed.at(-1)).toBe("type sleepy cat")
      expect(describeComputer(r.body, 200)).toMatch(/^Replaced "lazy dog" with "sleepy cat" in /)
    })

    it(`deletes the words in ${app} only after the spoken yes`, async () => {
      const s = setup(app)
      const no = await s.call({ action: "select", target: "brown fox", edit: "delete" })
      expect(no.status).toBe(409)
      expect(s.pressed).toEqual([])
      const yes = await s.call({ action: "select", target: "brown fox", edit: "delete", confirmed: true })
      expect(yes.body).toMatchObject({ ok: true, deleted: "brown fox" })
      expect(s.pressed.at(-1)).toBe("key delete")
    })
  }

  it("changes nothing when the read-back is other words", async () => {
    const s = setup("Google Chrome", { readBack: "quick brown fox jumps" })
    const r = await s.call({ action: "select", target: "quick brown fox", edit: "replace", text: "x" })
    expect(r.status).toBe(409)
    expect((r.body as any).error).toMatch(/Selected "quick brown fox jumps" .* nothing is changed/)
    expect(s.pressed).not.toContain("type x")
  })

  it("changes nothing when the selection cannot be read back", async () => {
    const s = setup("Notes", { readBack: null })
    const r = await s.call({ action: "select", target: "lazy dog", edit: "delete", confirmed: true })
    expect(r.status).toBe(502)
    expect(s.pressed).not.toContain("key delete")
  })

  it("asks which one when several lines read the words", async () => {
    const s = setup("TextEdit", { lines: ["the lazy dog sleeps", "a lazy dog runs"] })
    const r = await s.call({ action: "select", target: "lazy dog" })
    expect(r.status).toBe(409)
    expect((r.body as any).error).toMatch(/2 lines in TextEdit read "lazy dog"/)
  })

  it("refuses words not on screen, a missing replacement and actions not allowed", async () => {
    expect((await setup("Notes").call({ action: "select", target: "purple elephant" })).status).toBe(404)
    expect((await setup("Notes").call({ action: "select", target: "lazy dog", edit: "replace" })).status).toBe(400)
    expect((await setup("Notes", { allow: false }).call({ action: "select", target: "lazy dog" })).status).toBe(403)
  })
})
