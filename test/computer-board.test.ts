import { describe, it, expect } from "vitest"
import { diffBoard, parseBoard } from "../src/computer-use/board"
import { describeComputer, handleComputer, type ComputerDeps, type ComputerScreen } from "../src/daemon/computer-api"
import type { Presence } from "../src/voice/presence"

const rect = (v: unknown) => (v as any)?.width > 0 ? (v as any) : null
const REGION = { x: 100, y: 100, width: 400, height: 400 }

describe("board: parse and diff (#3612 cases 3 and 4)", () => {
  it("parses cols and rows 1 to 32 and an optional rect", () => {
    expect(parseBoard(undefined, rect)).toBeNull()
    expect(parseBoard({ cols: 4, rows: 4 }, rect)).toEqual({ cols: 4, rows: 4, rect: null })
    expect(parseBoard({ cols: 4, rows: 4, rect: REGION }, rect)).toEqual({ cols: 4, rows: 4, rect: REGION })
    expect(parseBoard({ cols: 0, rows: 4 }, rect)).toHaveProperty("error")
    expect(parseBoard({ cols: 33, rows: 4 }, rect)).toHaveProperty("error")
    expect(parseBoard({ cols: 4, rows: 4, rect: { x: 1 } }, rect)).toHaveProperty("error")
    expect(parseBoard("4x4", rect)).toHaveProperty("error")
  })

  it("names the changed cells and the box around them", () => {
    const a = [["aaaaaa", "bbbbbb"], ["cccccc", "dddddd"]]
    const b = [["aaaaaa", "bbbbbb"], ["cccccc", "EEEEEE"]]
    const d = diffBoard(a, b, REGION)!
    expect(d).toMatchObject({ changed: 1, total: 4, cells: [{ col: 1, row: 1, was: "dddddd", now: "eeeeee" }] })
    expect(d.region).toEqual({ x: 300, y: 300, width: 200, height: 200 })
    expect(diffBoard(a, a, REGION)).toMatchObject({ changed: 0, cells: [], region: null })
  })

  it("claims nothing when the two reads are not the same shape", () => {
    expect(diffBoard([["aaaaaa"]], [["aaaaaa", "bbbbbb"]], REGION)).toBeNull()
    expect(diffBoard([], [], REGION)).toBeNull()
  })
})

const TREE: ComputerScreen = {
  app: "Safari", window: "Maps", ocr: false,
  items: [
    { id: 1, role: "AXButton", label: "Open", rect: { x: 10, y: 10, width: 40, height: 20 } },
    { id: 2, role: "AXButton", label: "Open", rect: { x: 10, y: 60, width: 40, height: 20 } },
  ],
}

function setup(over: Partial<ComputerDeps> = {}, grids: string[][][] = []) {
  let clock = 0
  const pressed: string[] = []
  const pointer: Presence = { moveTo() {}, say() {}, clear() {}, park() {}, close() {} }
  const deps: ComputerDeps = {
    isRunningTurn: () => true, allowActions: () => true, floorHeldByOther: () => null,
    pointer: () => pointer,
    read: async () => TREE,
    scroll: async () => null, open: async (t) => ({ opened: t, error: null }),
    press: async (s) => { pressed.push(s.action); return { error: null, changed: true } },
    log: () => {}, now: () => clock, sleep: async (ms) => { clock += ms },
    desk: {
      displays: async () => [], windows: async () => [], banners: async () => [],
      grid: async () => ({ cells: grids.shift() ?? [["000000"]], region: REGION }),
    } as any,
    ...over,
  }
  const call = (body: Record<string, unknown>) => handleComputer(deps, "POST", { agentId: "a", ...body }, { taskId: "t" })
  return { call, pressed, tick: (ms: number) => { clock += ms } }
}

describe("act with a board", () => {
  it("reads the colours before and after, and says which cells changed", async () => {
    const s = setup({}, [[["111111", "222222"], ["333333", "444444"]], [["111111", "222222"], ["333333", "999999"]]])
    const r = await s.call({ action: "key", keys: "right", board: { cols: 2, rows: 2, rect: REGION } })
    expect(r.status).toBe(200)
    const b = (r.body as any).board
    expect(b).toMatchObject({ changed: 1, total: 4, cols: 2, rows: 2, frameAgeMs: 0 })
    expect(b.after[1][1]).toBe("999999")
    expect(describeComputer({ ...(r.body as any) }, 200)).toMatch(/Board: 1 of 4 cells changed in 300,300 200x200 \(frame 0 ms old\)\. col 1 row 1 444444 to 999999/)
    expect(s.pressed).toEqual(["key"])
  })

  it("a press that moved no cell says so, though the window changed", async () => {
    const same = [["111111"]]
    const s = setup({}, [same, same])
    const r = await s.call({ action: "key", keys: "right", board: { cols: 1, rows: 1, rect: REGION } })
    expect((r.body as any).board.changed).toBe(0)
    expect((r.body as any).note).toMatch(/No cell of the board changed/)
  })

  it("presses nothing when the board cannot be read first", async () => {
    const s = setup({ desk: { displays: async () => [], windows: async () => [], banners: async () => [] } as any })
    const r = await s.call({ action: "key", keys: "right", board: { cols: 2, rows: 2, rect: REGION } })
    expect(r.status).toBe(400)
    expect((r.body as any).error).toMatch(/Nothing was pressed/)
    expect(s.pressed).toEqual([])
  })

  it("refuses a bad board before anything", async () => {
    const s = setup()
    expect((await s.call({ action: "key", keys: "right", board: { cols: 99, rows: 2 } })).status).toBe(400)
    expect(s.pressed).toEqual([])
  })
})

describe("wait (#3612 case 10)", () => {
  it("is ready when the words show, and presses nothing", async () => {
    const s = setup()
    const r = await s.call({ action: "wait", target: "Open", seconds: 5 })
    expect(r.body).toMatchObject({ ok: true, ready: true, waited: { for: "Open" } })
    expect(s.pressed).toEqual([])
  })

  it("says the page is slow when the words never show, within the limit", async () => {
    const s = setup({ read: async () => ({ ...TREE, items: [] }) })
    const r = await s.call({ action: "wait", target: "Checkout", seconds: 3 })
    expect(r.status).toBe(409)
    expect((r.body as any).error).toMatch(/is slow/)
    expect((r.body as any).error).toMatch(/do not press anything/)
  })

  it("answers within its limit while the text reader hangs, and says why (#3880)", async () => {
    const started = Date.now()
    const s = setup({ now: () => Date.now(), read: ({ ocr }) => ocr ? new Promise(() => {}) : Promise.resolve({ ...TREE, items: [] }) })
    const r = await s.call({ action: "wait", target: "Checkout", seconds: 1 })
    expect(Date.now() - started).toBeLessThan(2500)
    expect(r.status).toBe(409)
    expect((r.body as any).error).toMatch(/could not be read in time.*is slow just now.*do not press anything/s)
  })

  it("finds a declared control without the text reader (#3880)", async () => {
    const reads: boolean[] = []
    const s = setup({ read: async ({ ocr }) => { reads.push(ocr); return TREE } })
    expect((await s.call({ action: "wait", target: "Open", seconds: 5 })).status).toBe(200)
    expect(reads).toEqual([false])
  })

  it("with no words waits for the screen to stop changing", async () => {
    let n = 0
    const s = setup({ settle: async () => ({ stable: ++n >= 3 }) })
    const r = await s.call({ action: "wait", seconds: 10 })
    expect(r.body).toMatchObject({ ok: true, ready: true })
    expect(n).toBe(3)
  })

  it("an unwatchable screen is not ready", async () => {
    const s = setup({ settle: async () => null })
    expect((await s.call({ action: "wait", seconds: 2 })).status).toBe(409)
  })

  it("limits seconds to 1 to 30", async () => {
    const s = setup()
    expect((await s.call({ action: "wait", seconds: 60 })).status).toBe(400)
  })
})

describe("an unclear instruction (#3612 case 11)", () => {
  it("two matches: nothing is pressed, and the agent is told to ask one short question", async () => {
    const s = setup()
    const r = await s.call({ action: "click", target: "Open" })
    expect(r.status).toBe(409)
    expect((r.body as any).error).toMatch(/ask the person one short question/)
    expect(s.pressed).toEqual([])
  })
})
