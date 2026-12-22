import { describe, it, expect } from "vitest"
import { describeComputer, handleComputer, type ComputerDeps, type ComputerScreen } from "../src/daemon/computer-api"
import { editLanded, firstWordAim, notText, parseZoom, sameWords, ZOOM_KEYS, ZOOM_MENU, type Hit } from "../src/computer-use/text"
import type { Presence } from "../src/voice/presence"

// Zoom and text selection (#3416), in the three apps the issue names.

const LINE = "The quick brown fox jumps over the lazy dog."
// Each app shows the line at its own place; OCR gives one rect per line.
// What the accessibility hit test reports on the words in each app.
const APPS: Record<string, { menu: string | null; at: { x: number; y: number }; hit: Omit<Hit, "app"> }> = {
  "Google Chrome": { menu: "View > Zoom In", at: { x: 220, y: 340 }, hit: { role: "AXStaticText", label: "", ancestors: ["AXGroup ", "AXWebArea demo"] } },
  Notes: { menu: "View > Zoom In", at: { x: 480, y: 160 }, hit: { role: "AXTextArea", label: "", ancestors: ["AXScrollArea "] } },
  TextEdit: { menu: "View > Zoom In", at: { x: 141, y: 91 }, hit: { role: "AXTextArea", label: "", ancestors: ["AXScrollArea "] } },
}

function setup(app: string, over: { allow?: boolean; noMenu?: boolean; readBack?: string | null; lines?: string[]; hit?: Omit<Hit, "app"> | null; closes?: boolean; field?: () => Promise<string | null> } = {}) {
  const at = APPS[app].at
  const lines = over.lines ?? [LINE]
  const per = 296 / LINE.length
  const items = lines.map((label, i) => ({ id: i + 1, role: "OCRText", label, rect: { x: at.x, y: at.y + i * 20, width: label.length * per, height: 13 }, ...(over.closes ? { closes: true as const } : {}) }))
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
      ...(over.field ? { field: over.field } : {}),
      under: async () => {
        const h = over.hit === undefined ? APPS[app].hit : over.hit
        return h ? { ...h, app } : null
      },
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
      expect(Object.keys((r.body as any).ms)).toEqual(["readMs", "hitMs", "selectMs", "readBackMs", "totalMs"])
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

  // A double-click presses what is under it (#3416 review): each of these
  // must refuse before anything is pressed.
  it("refuses a risky button without the yes, and presses nothing", async () => {
    const button = { role: "AXButton", label: "Pay now", ancestors: ["AXGroup ", "AXWebArea shop"] }
    const s = setup("Google Chrome", { lines: ["Pay now"], hit: button })
    const r = await s.call({ action: "select", target: "Pay now" })
    expect(r.status).toBe(409)
    expect((r.body as any).error).toMatch(/"Pay now" may commit something/)
    expect(s.pressed).toEqual([])
    // Even with the yes, a button is not text to select.
    const yes = await s.call({ action: "select", target: "Pay now", confirmed: true })
    expect((yes.body as any).error).toMatch(/not text to select: it is a AXButton/)
    expect(s.pressed).toEqual([])
  })

  it("refuses a close control, and presses nothing", async () => {
    // A tab's close control read off the window as its title.
    const s = setup("TextEdit", { lines: ["Untitled"], closes: true, hit: { role: "AXButton", label: "close button", ancestors: ["AXTabGroup "] } })
    const r = await s.call({ action: "select", target: "Untitled" })
    expect(r.status).toBe(409)
    expect((r.body as any).error).toMatch(/closes a window, tab or app/)
    expect(s.pressed).toEqual([])
    // Asked to close, it is still a button, not text.
    const asked = setup("TextEdit", { lines: ["Close"], closes: true, hit: { role: "AXButton", label: "close button", ancestors: ["AXWindow demo"] } })
    expect(((await asked.call({ action: "select", target: "Close" })).body as any).error).toMatch(/it is a AXButton/)
    expect(asked.pressed).toEqual([])
  })

  it("refuses a Finder item, and presses nothing", async () => {
    const s = setup("Notes", { lines: ["report.pdf"], hit: { role: "AXTextField", label: "report.pdf", ancestors: ["AXCell ", "AXRow ", "AXOutline "] } })
    const r = await s.call({ action: "select", target: "report.pdf" })
    expect(r.status).toBe(409)
    expect((r.body as any).error).toMatch(/not text to select: it is inside a AXCell/)
    expect(s.pressed).toEqual([])
    expect(notText({ role: "AXStaticText", label: "report.pdf", app: "Finder", ancestors: [] })).toMatch(/Finder/)
  })

  it("refuses link text in Chrome, and when the point cannot be read", async () => {
    const link = await setup("Google Chrome", { hit: { role: "AXStaticText", label: "", ancestors: ["AXLink quick brown fox", "AXWebArea demo"] } }).call({ action: "select", target: "quick brown fox" })
    expect((link.body as any).error).toMatch(/inside a AXLink/)
    const none = setup("TextEdit", { hit: null })
    expect((await none.call({ action: "select", target: "lazy dog" })).status).toBe(409)
    expect(none.pressed).toEqual([])
  })

  it("allows text in a table on a web page", () => {
    expect(notText({ role: "AXStaticText", label: "", app: "Google Chrome", ancestors: ["AXCell ", "AXRow ", "AXTable ", "AXWebArea demo"] })).toBeNull()
  })
})

describe("an edit is read back (#3612 case 5)", () => {
  it("editLanded tells landed, missing and not known apart", () => {
    expect(editLanded("Hello", "", "hello")).toBe(true)
    expect(editLanded("Hello", "Hello", "Hello Hello")).toBe(true)
    expect(editLanded("Hello", "", "Help")).toBe(false)
    // There already, never read before, unreadable, empty, no letters.
    expect(editLanded("Hello", "Hello", "Hello")).toBeNull()
    expect(editLanded("Hello", null, "Hello")).toBeNull()
    expect(editLanded("Hello", "", null)).toBeNull()
    expect(editLanded("Hello", "", "")).toBeNull()
    expect(editLanded("!!", "", "!!")).toBeNull()
  })

  it("editLanded forgives a phone number's format, not a decimal point", () => {
    expect(editLanded("98765432", "", "98 765 432")).toBe(true)
    expect(editLanded("1.5", "", "15")).toBe(false)
    expect(editLanded("1.5", "", "1.5 kg")).toBe(true)
  })

  it("editLanded for a delete wants the words gone, once", () => {
    expect(editLanded("fox", "a fox", "a", true)).toBe(true)
    expect(editLanded("fox", "fox fox", "fox", true)).toBe(true)
    expect(editLanded("fox", "a fox", "a fox", true)).toBe(false)
    expect(editLanded("fox", null, "a fox", true)).toBeNull()
  })

  const reads = (...all: Array<string | null>) => async () => (all.length > 1 ? all.shift()! : all[0])

  it("a replace the field shows is changed, one it does not show is refused", async () => {
    const good = setup("Notes", { field: reads(LINE, LINE.replace("quick", "slow")) })
    const r = await good.call({ action: "select", target: "quick", edit: "replace", text: "slow" })
    expect(r.body).toMatchObject({ ok: true, replaced: "slow", effect: "changed" })
    const bad = setup("Notes", { field: reads(LINE) })
    const b = await bad.call({ action: "select", target: "quick", edit: "replace", text: "slow" })
    expect(b.status).not.toBe(200)
    expect(b.body).toMatchObject({ effect: "unknown", error: expect.stringContaining("does not show the edit") })
    expect(bad.pressed.filter((p) => p === "type slow")).toHaveLength(1)
  })

  it("a delete that left the words is refused", async () => {
    const s = setup("Notes", { field: reads(LINE) })
    const r = await s.call({ action: "select", target: "quick", edit: "delete", confirmed: true })
    expect(r.status).not.toBe(200)
    expect(s.pressed.filter((p) => p === "key delete")).toHaveLength(1)
  })
})
