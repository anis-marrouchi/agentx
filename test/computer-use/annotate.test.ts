import { describe, it, expect } from "vitest"
import { MAX_SHAPES, parseShape, shapeLine, type Annotator, type Shape } from "../../src/computer-use/annotate"
import { describeComputer, handleComputer, type ComputerDeps, type ComputerScreen } from "../../src/daemon/computer-api"
import { HELPER_VERBS } from "../../src/computer-use/contract"
import type { Presence } from "../../src/voice/presence"

const TREE: ComputerScreen = {
  app: "Maps", window: "Map", ocr: true,
  items: [{ id: 1, role: "OCRText", label: "Main Street", rect: { x: 400, y: 300, width: 100, height: 20 } }],
}

class FakeAnnotator implements Annotator {
  lines: string[] = []
  alive = true
  private n = 0
  draw(shapes: Shape[], opts: { fade?: number } = {}) {
    return shapes.map((s) => { const id = s.id ?? `m${++this.n}`; this.lines.push(`draw ${id} ${s.kind}${opts.fade ? ` fade ${opts.fade}` : ""}`); return id })
  }
  clear(id?: string) { this.lines.push(`clear ${id ?? "all"}`) }
  share(on: boolean) { this.lines.push(`share ${on}`) }
  close() {}
}

function setup(over: Partial<ComputerDeps> = {}) {
  const a = new FakeAnnotator()
  const reads: boolean[] = []
  const pointer: Presence = { moveTo() {}, say() {}, clear() {}, park() {}, close() {} }
  const deps: ComputerDeps = {
    isRunningTurn: (id, p) => id === "coder-agent" && p.taskId === "t1",
    allowActions: () => false,
    floorHeldByOther: () => null,
    pointer: () => pointer,
    read: async ({ ocr }) => { reads.push(ocr); return TREE },
    scroll: async () => null,
    open: async (t) => ({ opened: t, error: null }),
    press: async () => ({ error: null }),
    log: () => {},
    sleep: async () => {},
    annotate: () => a,
    ...over,
  }
  const call = (body: Record<string, unknown>) => handleComputer(deps, "POST", { agentId: "coder-agent", ...body }, { taskId: "t1" })
  return { call, a, reads }
}

describe("parseShape (#3414)", () => {
  it("takes points for lines, arrows and paths, and caps width", () => {
    expect(parseShape({ kind: "arrow", points: [[0, 0], [10, 10]], width: 99, color: "red" }))
      .toEqual({ kind: "arrow", points: [[0, 0], [10, 10]], width: 40, color: "red" })
    expect(parseShape({ kind: "path", points: [[1, 1]] })).toHaveProperty("error")
  })

  it("takes a rect for boxes, and refuses a kind it does not know", () => {
    expect(parseShape({ kind: "rect", rect: { x: 1, y: 2, width: 3, height: 4 } })).toMatchObject({ rect: { x: 1, y: 2, width: 3, height: 4 } })
    expect(parseShape({ kind: "rect", rect: { x: 1, y: 2, width: 0, height: 4 } })).toHaveProperty("error")
    expect(parseShape({ kind: "star" })).toHaveProperty("error")
  })

  it("at a target: a ring just outside it, an underline under it, an arrow pointing at it", () => {
    const at = { x: 100, y: 100, width: 50, height: 20 }
    expect(parseShape({ kind: "ellipse" }, at)).toMatchObject({ rect: { x: 94, y: 94, width: 62, height: 32 } })
    expect(parseShape({ kind: "underline" }, at)).toMatchObject({ rect: at })
    expect(parseShape({ kind: "arrow" }, at)).toMatchObject({ points: [[20, 40], [96, 110]] })
  })

  it("text needs words and a place", () => {
    expect(parseShape({ kind: "text", rect: { x: 5, y: 5 } })).toHaveProperty("error")
    expect(parseShape({ kind: "text", text: "Home" })).toHaveProperty("error")
    expect(parseShape({ kind: "text", text: "Home", rect: { x: 5, y: 5 } })).toMatchObject({ text: "Home", rect: { x: 5, y: 5, width: 0, height: 0 } })
  })

  it("shapeLine is the helper's stdin line", () => {
    expect(shapeLine({ kind: "rect", rect: { x: 1, y: 2, width: 3, height: 4 }, fill: true }, "m1", 5))
      .toEqual({ cmd: "shape", id: "m1", kind: "rect", x: 1, y: 2, w: 3, h: 4, fill: true, fade: 5 })
  })

  it("the helper has an annotate verb, long-lived", () => {
    expect(HELPER_VERBS.find((r) => r.verb === "annotate")).toMatchObject({ longLived: true })
  })
})

describe("draw and clear (#3414)", () => {
  it("draw at points reads nothing and touches no app", async () => {
    const s = setup()
    const r = await s.call({ action: "draw", shapes: [{ kind: "line", points: [[0, 0], [100, 0]] }, { kind: "ellipse", id: "sun", rect: { x: 10, y: 10, width: 40, height: 40 } }], fade: 8 })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, drawn: ["m1", "sun"] })
    expect(s.a.lines).toEqual(["draw m1 line fade 8", "draw sun ellipse fade 8"])
    expect(s.reads).toEqual([])
    expect(describeComputer(r.body, 200)).toMatch(/^Drew 2 marks \(m1, sun\)/)
  })

  it("draw at a target finds it on screen and rings it", async () => {
    const s = setup()
    const r = await s.call({ action: "draw", target: "main street", shapes: [{ kind: "rect" }] })
    expect(r.body).toMatchObject({ drawn: ["m1"], at: { x: 400, y: 300 } })
    expect(s.reads).toEqual([true])
  })

  it("a bad shape draws nothing", async () => {
    const s = setup()
    const r = await s.call({ action: "draw", shapes: [{ kind: "line", points: [[0, 0], [1, 1]] }, { kind: "box" }] })
    expect(r.status).toBe(400)
    expect(s.a.lines).toEqual([])
    expect((await s.call({ action: "draw", shapes: Array(MAX_SHAPES + 1).fill({ kind: "rect" }) })).status).toBe(400)
  })

  it("clear takes every mark, or one id", async () => {
    const s = setup()
    await s.call({ action: "clear" })
    await s.call({ action: "clear", id: "sun" })
    expect(s.a.lines).toEqual(["clear all", "clear sun"])
  })

  it("not on this computer: 501", async () => {
    const s = setup({ annotate: undefined })
    expect((await s.call({ action: "draw", shapes: [{ kind: "rect" }] })).status).toBe(501)
  })

  it("a screenshot shows the marks only when asked, then hides them again", async () => {
    const shots: string[] = []
    const desk = { screenshot: async () => { shots.push("shot"); return { path: "/tmp/x.png", width: 1, height: 1 } } } as any
    const s = setup({ desk })
    await s.call({ action: "screenshot" }).catch(() => {})
    expect(s.a.lines).toEqual([])
    await s.call({ action: "screenshot", marks: true }).catch(() => {})
    expect(s.a.lines).toEqual(["share true", "share false"])
  })
})
