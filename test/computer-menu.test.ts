import { describe, it, expect } from "vitest"
import { describeComputer, handleComputer, type ComputerDeps, type ComputerState } from "../src/daemon/computer-api"
import { menuRisk, parseMenuPath, pickItem, type MenuResult } from "../src/computer-use/menu"
import type { Presence } from "../src/voice/presence"

// App menus by name and undo (#3418), in two apps.

const MENUS: Record<string, Record<string, string[]>> = {
  Photoshop: { "": ["Photoshop", "File", "Image"], Image: ["Mode", "Adjustments"], "Image > Adjustments": ["Gradient Map", "Levels"] },
  TextEdit: { "": ["TextEdit", "File", "Format"], Format: ["Font", "Text"], "Format > Text": ["Align Left", "Center"] },
}

function setup(start: string) {
  let front = start
  const pressed: string[] = []
  const chosen: string[] = []
  const pointer: Presence = { moveTo() {}, say() {}, clear() {}, park() {}, close() {} }
  const state: ComputerState = {}
  const deps: ComputerDeps = {
    isRunningTurn: () => true, allowActions: () => true, floorHeldByOther: () => null, pointer: () => pointer,
    read: async () => ({ app: front, window: "w", ocr: false, items: [] }),
    scroll: async () => null, open: async () => ({ opened: null, error: null }),
    press: async (s) => { pressed.push(s.action === "key" ? `key ${s.keys}` : s.action); return { error: null } },
    frontApp: async () => front, log() {}, state,
    menu: async (path): Promise<MenuResult> => {
      const menus = MENUS[front]
      let at = ""
      for (let d = 0; d < path.length; d++) {
        const names = menus[at] ?? []
        const hit = pickItem(names, path[d])
        if (!hit) return { missing: { at, items: names } }
        at = at ? `${at} > ${hit}` : hit
        if (d === path.length - 1) { chosen.push(at); return { clicked: at } }
      }
      return { error: "empty" }
    },
  }
  const call = (body: Record<string, unknown>) => handleComputer(deps, "POST", { agentId: "coder-agent", ...body })
  return { call, pressed, chosen, setFront: (a: string) => { front = a }, state }
}

describe("menu path (#3418)", () => {
  it("splits a path and flags items that close or delete", () => {
    expect(parseMenuPath("Image > Adjustments → Gradient Map")).toEqual(["Image", "Adjustments", "Gradient Map"])
    expect(menuRisk(["File", "Quit Photoshop"])).toBe("Quit Photoshop")
    expect(menuRisk(["Image", "Adjustments"])).toBeNull()
  })

  for (const [app, path, want] of [
    ["Photoshop", "Image > Adjustments > Gradient Map", "Image > Adjustments > Gradient Map"],
    ["TextEdit", "Format > Text > Center", "Format > Text > Center"],
  ] as const) {
    it(`chooses ${path} in ${app}`, async () => {
      const t = setup(app)
      const r = await t.call({ action: "menu", target: path, app })
      expect(r.status).toBe(200)
      expect(r.body.clicked).toBe(want)
      expect(r.body.app).toBe(app)
      expect(describeComputer(r.body, r.status)).toContain(`in ${app}`)
    })
  }

  it("lists the menu when the path is not found", async () => {
    const t = setup("Photoshop")
    const r = await t.call({ action: "menu", target: "Image > Filters" })
    expect(r.status).toBe(404)
    expect(String(r.body.error)).toContain("Mode, Adjustments")
    expect(t.chosen).toEqual([])
  })

  it("refuses when another app is in front than the one meant", async () => {
    const t = setup("TextEdit")
    const r = await t.call({ action: "menu", target: "Image > Adjustments > Levels", app: "Photoshop" })
    expect(r.status).toBe(409)
    expect(String(r.body.error)).toContain("TextEdit is in front, not Photoshop")
    expect(t.chosen).toEqual([])
  })

  it("needs a yes for Quit and a path of two parts", async () => {
    const t = setup("Photoshop")
    expect((await t.call({ action: "menu", target: "File > Quit Photoshop" })).status).toBe(409)
    expect((await t.call({ action: "menu", target: "File" })).status).toBe(400)
  })
})

describe("undo (#3418)", () => {
  it("presses cmd+z in the app it last acted in and says what it undid", async () => {
    const t = setup("Photoshop")
    await t.call({ action: "menu", target: "Image > Adjustments > Gradient Map" })
    const r = await t.call({ action: "undo" })
    expect(r.status).toBe(200)
    expect(t.pressed).toEqual(["key cmd+z"])
    expect(String(r.body.undone)).toContain("Gradient Map")
    expect(describeComputer(r.body, r.status)).toContain("Undid")
    // Only the last action: a second undo has nothing to undo.
    expect((await t.call({ action: "undo" })).status).toBe(409)
  })

  it("refuses in another app, and with nothing done", async () => {
    const t = setup("Photoshop")
    expect((await t.call({ action: "undo" })).status).toBe(409)
    await t.call({ action: "menu", target: "Image > Adjustments > Levels" })
    t.setFront("OBS")
    const r = await t.call({ action: "undo" })
    expect(r.status).toBe(409)
    expect(String(r.body.error)).toContain("last action was in Photoshop")
    expect(t.pressed).toEqual([])
  })
})
