import { describe, it, expect } from "vitest"
import { PanelHost, PANEL_ID, CAPTION_SIZE, PANEL_SIZES, stepSize } from "../../src/computer-use/panel"
import { parseShape, shapeLine, type Annotator, type DrawResult, type Shape } from "../../src/computer-use/annotate"
import { describeComputer, handleComputer, type ComputerDeps } from "../../src/daemon/computer-api"
import { instantCommand } from "../../src/voice/instant"

class FakeAnnotator implements Annotator {
  lines: string[] = []
  shapes: Shape[] = []
  alive = true
  runs = 1
  answer: DrawResult | null = null
  async draw(shapes: Shape[], opts: { fade?: number } = {}): Promise<DrawResult> {
    if (this.answer) return this.answer
    this.shapes.push(...shapes)
    for (const s of shapes) this.lines.push(`draw ${s.id} ${s.kind} ${s.size}${opts.fade ? ` fade ${opts.fade}` : ""}`)
    return { ids: shapes.map((s) => s.id ?? "m1") }
  }
  clear(id?: string, group?: string) { this.lines.push(`clear ${id ?? (group ? `group ${group}` : "all")}`) }
  share(on: boolean) { this.lines.push(`share ${on}`) }
  close() {}
}

describe("panel shape (#3415)", () => {
  it("needs text, trims it to 200 characters and places it", () => {
    expect(parseShape({ kind: "panel" })).toHaveProperty("error")
    expect(parseShape({ kind: "panel", text: "   " })).toHaveProperty("error")
    expect(parseShape({ kind: "panel", text: "x".repeat(300) })).toMatchObject({ kind: "panel", text: "x".repeat(200), at: "center" })
    expect(parseShape({ kind: "panel", text: "hi", at: "top-right" })).toMatchObject({ at: "top-right" })
    expect(parseShape({ kind: "panel", text: "hi", at: "middle" })).toHaveProperty("error")
  })

  it("sends its place to the helper", () => {
    const s = parseShape({ kind: "panel", text: "Hello", at: "bottom", size: 64 }) as Shape
    expect(shapeLine(s, "p1", 0)).toMatchObject({ at: "bottom", text: "Hello" })
  })
})

describe("stepSize", () => {
  it("walks XXS to XXL and stops at the ends; captions start at 22, with room both ways (#3822)", () => {
    expect(stepSize("L", "bigger")).toBe("XL")
    expect(stepSize("L", "smaller")).toBe("M")
    expect(stepSize("XXL", "bigger")).toBeNull()
    expect(stepSize("XXS", "smaller")).toBeNull()
    expect(PANEL_SIZES[CAPTION_SIZE]).toBe(22)
    expect(stepSize(CAPTION_SIZE, "bigger")).toBe("S")
    expect(stepSize(CAPTION_SIZE, "smaller")).toBe("XXS")
  })
})

describe("PanelHost", () => {
  it("shows, resizes, times out and closes", async () => {
    const a = new FakeAnnotator()
    let t = 1_000
    const p = new PanelHost(() => a, () => t)
    expect(p.up).toBeNull()
    expect(await p.resize("bigger")).toEqual({ error: "Nothing is shown. Show text first." })

    expect(await p.show({ text: "Hello", size: "L", at: "center", seconds: 30 })).toEqual({ error: null })
    expect(a.lines).toEqual([`draw ${PANEL_ID} panel ${PANEL_SIZES.L} fade 30`])
    expect(p.up).toEqual({ text: "Hello", size: "L", at: "center", seconds: 30 })

    t += 10_000
    expect(await p.resize("bigger")).toEqual({ error: null, size: "XL" })
    expect(a.shapes.at(-1)).toMatchObject({ text: "Hello", size: PANEL_SIZES.XL })
    expect(await p.resize("bigger")).toEqual({ error: null, size: "XXL" })
    expect((await p.resize("bigger")).error).toBe("It is already the biggest size, XXL.")

    t += 31_000
    expect(p.up).toBeNull()

    await p.show({ text: "Again", size: "M", at: "top", seconds: 30 })
    expect(p.close()).toBe(true)
    expect(a.lines.at(-1)).toBe(`clear ${PANEL_ID}`)
    expect(p.close()).toBe(false)
  })

  it("is gone when the overlay exits, even with no timeout", async () => {
    const a = new FakeAnnotator()
    const p = new PanelHost(() => a)
    await p.show({ text: "Hi", size: "L", at: "center", seconds: 0 })
    expect(p.up).not.toBeNull()
    a.alive = false // the helper's idle exit: its marks go with it
    expect(p.up).toBeNull()
    expect(await p.resize("bigger")).toEqual({ error: "Nothing is shown. Show text first." })
    expect(p.close()).toBe(false)
  })

  it("is gone when the helper exited and a later draw restarted it", async () => {
    const a = new FakeAnnotator()
    const p = new PanelHost(() => a)
    await p.show({ text: "Hi", size: "L", at: "center", seconds: 0 })
    a.alive = false // idle exit
    a.alive = true; a.runs++ // a later draw or point starts a new helper
    expect(p.up).toBeNull()
    expect(p.close()).toBe(false)
    expect(a.lines.some((l) => l.startsWith("clear"))).toBe(false)
    expect(await p.resize("bigger")).toEqual({ error: "Nothing is shown. Show text first." })
  })

  it("refuses negative seconds", async () => {
    const a = new FakeAnnotator()
    const p = new PanelHost(() => a)
    expect((await p.show({ text: "Hi", size: "L", at: "center", seconds: -5 })).error).toBeTruthy()
    expect(a.lines).toEqual([])
    expect(p.up).toBeNull()
  })

  it("close with nothing up leaves the overlay alone", () => {
    let asked = 0
    const p = new PanelHost(() => { asked++; return new FakeAnnotator() })
    expect(p.close()).toBe(false)
    expect(asked).toBe(0)
  })

  it("keeps the old panel when the helper refuses", async () => {
    const a = new FakeAnnotator()
    const p = new PanelHost(() => a)
    a.answer = { ids: [], error: "no screen" } as DrawResult
    expect((await p.show({ text: "Hi", size: "L", at: "center", seconds: 30 })).error).toBeTruthy()
    expect(p.up).toBeNull()
  })

  it("says so off the Mac", async () => {
    const p = new PanelHost(() => undefined)
    expect((await p.show({ text: "Hi", size: "L", at: "center", seconds: 30 })).error).toBeTruthy()
  })
})

function setup() {
  const a = new FakeAnnotator()
  const panel = new PanelHost(() => a)
  const deps: ComputerDeps = {
    isRunningTurn: (id, p) => id === "coder-agent" && p.taskId === "t1",
    allowActions: () => false,
    floorHeldByOther: () => null,
    pointer: () => ({ moveTo() {}, say() {}, clear() {}, park() {}, close() {} }),
    read: async () => { throw new Error("unused") },
    scroll: async () => null,
    open: async (t) => ({ opened: t, error: null }),
    press: async () => ({ error: null }),
    log: () => {},
    sleep: async () => {},
    annotate: () => a,
    panel,
  }
  const call = (body: Record<string, unknown>) => handleComputer(deps, "POST", { agentId: "coder-agent", ...body }, { taskId: "t1" })
  return { call, a, panel }
}

describe("computer show (#3415)", () => {
  it("shows text big without the right to act, then sizes and closes it", async () => {
    const s = setup()
    const r = await s.call({ action: "show", text: "Meeting at 3 pm 🎉" })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ shown: "Meeting at 3 pm 🎉", size: "L", at: "center", seconds: 30 })
    expect(describeComputer(r.body, r.status)).toContain(`Showing "Meeting at 3 pm 🎉" at size L, center for 30 s`)

    expect((await s.call({ action: "show", size: "bigger" })).body).toMatchObject({ shown: "Meeting at 3 pm 🎉", size: "XL" })
    expect((await s.call({ action: "show", text: "New", at: "top" })).body).toMatchObject({ shown: "New", size: "XL", at: "top" })
    expect((await s.call({ action: "show", close: true })).body).toMatchObject({ closed: true })
    expect(s.panel.up).toBeNull()
  })

  it("refuses bad sizes, bad places and nothing to show", async () => {
    const s = setup()
    expect((await s.call({ action: "show", text: "x", size: "huge" })).status).toBe(400)
    expect((await s.call({ action: "show", text: "x", at: "middle" })).status).toBe(400)
    expect((await s.call({ action: "show" })).status).toBe(400)
  })

  it("clear with no group closes the panel too", async () => {
    const s = setup()
    await s.call({ action: "show", text: "Hi" })
    await s.call({ action: "clear" })
    expect(s.panel.up).toBeNull()
  })

  it("clear of the panel's group or id forgets it; another group does not", async () => {
    const s = setup()
    await s.call({ action: "show", text: "Hi" })
    await s.call({ action: "clear", group: "other" })
    expect(s.panel.up).not.toBeNull()
    await s.call({ action: "clear", group: PANEL_ID })
    expect(s.panel.up).toBeNull()
    await s.call({ action: "show", text: "Hi" })
    await s.call({ action: "clear", id: PANEL_ID })
    expect(s.panel.up).toBeNull()
  })

  it("refuses negative seconds", async () => {
    const s = setup()
    expect((await s.call({ action: "show", text: "x", seconds: -1 })).status).toBe(400)
  })
})

describe("instant panel words (#3415)", () => {
  it.each([
    ["make it bigger", "bigger"], ["plus grand", "bigger"], ["كبرها", "bigger"],
    ["smaller please", "smaller"], ["plus petit", "smaller"], ["صغرها", "smaller"],
    ["close it", "close"], ["hide the text", "close"], ["ferme-le", "close"], ["خبيها", "close"],
  ])("%s → %s", (said, step) => {
    expect(instantCommand(said, () => null)).toMatchObject({ kind: "panel", step })
  })

  it("zoom in stays a key", () => {
    expect(instantCommand("zoom in", () => null)).toMatchObject({ kind: "key", keys: "cmd+=" })
  })
})
