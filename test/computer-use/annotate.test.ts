import { describe, it, expect, afterEach } from "vitest"
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "fs"
import { rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { AnnotateOverlay, BOARD_DEFAULT_FADE_SECONDS, MAX_SHAPES, isBoardShape, layered, parseShape, parseStyle, shapeLine, type Annotator, type DrawResult, type Shape } from "../../src/computer-use/annotate"
import { describeComputer, handleComputer, type ComputerDeps, type ComputerScreen } from "../../src/daemon/computer-api"
import { HELPER_VERBS } from "../../src/computer-use/contract"
import { PanelHost } from "../../src/computer-use/panel"
import type { Presence } from "../../src/voice/presence"

const TREE: ComputerScreen = {
  app: "Maps", window: "Map", ocr: true,
  items: [{ id: 1, role: "OCRText", label: "Main Street", rect: { x: 400, y: 300, width: 100, height: 20 } }],
}

class FakeAnnotator implements Annotator {
  lines: string[] = []
  shapes: Shape[] = []
  alive = true
  runs = 1
  private n = 0
  answer: DrawResult | null = null
  async draw(shapes: Shape[], opts: { fade?: number } = {}): Promise<DrawResult> {
    if (this.answer) return this.answer
    this.shapes.push(...shapes)
    return { ids: shapes.map((s) => { const id = s.id ?? `m${++this.n}`; this.lines.push(`draw ${id} ${s.kind}${opts.fade ? ` fade ${opts.fade}` : ""}`); return id }) }
  }
  clear(id?: string, group?: string) { this.lines.push(`clear ${id ?? (group ? `group ${group}` : "all")}`) }
  share(on: boolean) { this.lines.push(`share ${on}`) }
  close() {}
}

function setup(over: Partial<ComputerDeps> = {}) {
  const a = new FakeAnnotator()
  const reads: boolean[] = []
  const cleared: string[] = []
  const moves: unknown[] = []
  const pointer: Presence = { moveTo: (_r, o) => moves.push(o), say() {}, clear: () => cleared.push("square"), park() {}, close() {} }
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
  return { call, a, reads, cleared, moves }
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

describe("focus style, labels and groups (#3446)", () => {
  const box = { x: 10, y: 20, width: 100, height: 40 }

  it("parseStyle takes a colour or a gradient, a shape, a motion, and clamps numbers", () => {
    expect(parseStyle(undefined)).toBeUndefined()
    expect(parseStyle({ shape: "circle", color: "purple", animate: "pulse", width: 50, seconds: -1 }))
      .toEqual({ shape: "circle", colors: ["purple"], animate: "pulse", width: 12, seconds: 0 })
    expect(parseStyle({ colors: ["#22c55e", "#06B6D4AA"] })).toEqual({ colors: ["#22c55e", "#06B6D4AA"] })
    expect(parseStyle({ color: "chartreuse" })).toHaveProperty("error")
    expect(parseStyle({ shape: "star" })).toHaveProperty("error")
    expect(parseStyle({ animate: "wobble" })).toHaveProperty("error")
    expect(parseStyle("green")).toHaveProperty("error")
  })

  it("a focus mark takes a style and a label; a label goes only on an area", () => {
    expect(parseShape({ kind: "focus", rect: box, style: { shape: "rounded" }, label: " loss ", labelAt: "below", group: "l2" }))
      .toEqual({ kind: "focus", rect: box, style: { shape: "rounded" }, label: "loss", labelAt: "below", group: "l2" })
    expect(parseShape({ kind: "highlight", rect: box, label: "w" })).toMatchObject({ label: "w" })
    expect(parseShape({ kind: "arrow", points: [[0, 0], [1, 1]], label: "w" })).toHaveProperty("error")
    expect(parseShape({ kind: "rect", rect: box, label: "w", labelAt: "inside" })).toHaveProperty("error")
    expect(parseShape({ kind: "rect", rect: box, style: { shape: "circle" } })).toHaveProperty("error")
  })

  it("shapeLine carries style, label and group; a focus mark's seconds is its fade", () => {
    expect(shapeLine({ kind: "focus", rect: box, style: { seconds: 0 }, label: "loss", group: "l2" }, "f1", 30))
      .toEqual({ cmd: "shape", id: "f1", kind: "focus", x: 10, y: 20, w: 100, h: 40, style: { seconds: 0 }, label: "loss", group: "l2" })
    expect(shapeLine({ kind: "focus", rect: box, style: { seconds: 5 } }, "f2", 0)).toMatchObject({ fade: 5 })
  })

  it("follow: true reaches the helper line, and is off by default", () => {
    expect(parseShape({ kind: "rect", rect: box, follow: true })).toMatchObject({ follow: true })
    expect(parseShape({ kind: "rect", rect: box })).not.toHaveProperty("follow")
    expect(shapeLine({ kind: "rect", rect: box, follow: true }, "r1", 0)).toMatchObject({ follow: true })
    expect(shapeLine({ kind: "rect", rect: box }, "r2", 0)).not.toHaveProperty("follow")
  })

  it("a draw's group and style hold for its shapes without their own", async () => {
    const s = setup()
    const r = await s.call({ action: "draw", group: "l2", style: { color: "teal" }, shapes: [
      { kind: "focus", rect: box, label: "loss" },
      { kind: "focus", rect: box, style: { color: "pink" }, group: "other" },
      { kind: "text", rect: { x: 0, y: 0 }, text: "L2" },
    ] })
    expect(r.status).toBe(200)
    expect(s.a.shapes.map((x) => [x.group, x.style?.colors])).toEqual([["l2", ["teal"]], ["other", ["pink"]], ["l2", undefined]])
  })

  it("clear with a group takes that group only, and leaves the point square", async () => {
    const s = setup()
    await s.call({ action: "clear", group: "l2" })
    expect(s.a.lines).toEqual(["clear group l2"])
    expect(s.cleared).toEqual([])
    expect((await setup({ annotate: undefined }).call({ action: "clear", group: "l2" })).status).toBe(501)
  })

  it("point passes its style to the square; a bad style is refused", async () => {
    const s = setup()
    expect((await s.call({ action: "point", rect: box, style: { shape: "circle", colors: ["#22c55e", "#06b6d4"] } })).status).toBe(200)
    expect(s.moves).toEqual([{ highlight: true, style: { shape: "circle", colors: ["#22c55e", "#06b6d4"] } }])
    expect((await s.call({ action: "point", rect: box, style: { animate: "wobble" } })).status).toBe(400)
  })
})

describe("annotate verb (#3414)", () => {
  it("the helper has an annotate verb, long-lived (contract)", () => {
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

  it("a helper that could not draw is a refusal, never \"Drew\"", async () => {
    const s = setup()
    s.a.answer = { error: "The AgentX Helper on this computer is too old to draw.", ids: [] }
    const r = await s.call({ action: "draw", shapes: [{ kind: "rect", rect: { x: 1, y: 1, width: 5, height: 5 } }] })
    expect(r.status).toBe(502)
    expect(JSON.stringify(r.body)).toMatch(/too old to draw\. Nothing was drawn/)
    expect(describeComputer(r.body, r.status)).not.toMatch(/^Drew/)
  })

  it("clear takes every mark, or one id", async () => {
    const s = setup()
    await s.call({ action: "clear" })
    await s.call({ action: "clear", id: "sun" })
    expect(s.a.lines).toEqual(["clear all", "clear sun"])
  })

  it("clear of everything takes the point square too, even with no drawing helper", async () => {
    const s = setup()
    await s.call({ action: "clear", id: "sun" })
    expect(s.cleared).toEqual([])
    await s.call({ action: "clear" })
    expect(s.cleared).toEqual(["square"])
    const bare = setup({ annotate: undefined })
    expect((await bare.call({ action: "clear" })).status).toBe(200)
    expect(bare.cleared).toEqual(["square"])
    expect((await bare.call({ action: "clear", id: "sun" })).status).toBe(501)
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

describe("layered: what one draw paints first (#3537)", () => {
  const at = { x: 0, y: 0, width: 10, height: 10 }
  it("filled rects, ellipses and highlights go under; text on top; the rest keep their order", () => {
    const shapes: Shape[] = [
      { kind: "text", id: "t1", text: "a", rect: at },
      { kind: "arrow", id: "a", points: [[0, 0], [5, 5]] },
      { kind: "rect", id: "ring", rect: at },
      { kind: "rect", id: "card", rect: at, fill: true },
      { kind: "text", id: "t2", text: "b", rect: at },
      { kind: "highlight", id: "hl", rect: at },
      { kind: "ellipse", id: "dot", rect: at, fill: true },
    ]
    expect(layered(shapes).map((s) => s.id)).toEqual(["card", "hl", "dot", "a", "ring", "t1", "t2"])
  })
  it("does not change the list it is given", () => {
    const shapes: Shape[] = [{ kind: "text", text: "a", rect: at }, { kind: "rect", rect: at, fill: true }]
    layered(shapes)
    expect(shapes[0].kind).toBe("text")
  })
})

describe("AnnotateOverlay waits for the helper (#3414)", () => {
  const dirs: string[] = []
  const overlays: AnnotateOverlay[] = []
  // A closed helper may still be writing its log: the delete is tried again (ENOTEMPTY on CI).
  // Not rmSync: on Node 22 it does not retry this error.
  afterEach(async () => { overlays.splice(0).forEach((o) => o.close()); await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))) })

  // A new script can take over 100 ms to start: only a test of the limit sets a short one.
  function helper(script: string | null, limit = 3000) {
    const dir = mkdtempSync(join(tmpdir(), "annotate-"))
    dirs.push(dir)
    const path = join(dir, "agentx-mac-helper")
    if (script !== null) { writeFileSync(path, `#!/bin/sh\n${script}\n`); chmodSync(path, 0o755) }
    const o = new AnnotateOverlay(path, () => {}, join(dir, "presence"), { cold: limit, warm: limit })
    overlays.push(o)
    return o
  }
  const box: Shape = { kind: "rect", rect: { x: 1, y: 1, width: 5, height: 5 } }

  it("no helper: refused, nothing drawn", async () => {
    expect(await helper(null).draw([box])).toEqual({ error: expect.stringMatching(/not installed/), ids: [] })
  })

  it("an old helper without annotate exits at once: refused as too old", async () => {
    const r = await helper(`echo 'unknown verb "annotate"' >&2; exit 1`).draw([box])
    expect(r).toEqual({ error: expect.stringMatching(/too old to draw/), ids: [] })
  })

  it("a helper that never answers: refused at the time limit", async () => {
    const r = await helper("cat >/dev/null", 300).draw([box])
    expect(r).toEqual({ error: expect.stringMatching(/did not show mark m1 within 300 ms/), ids: [] })
  })

  it("shown answers the draw; refused names the mark", async () => {
    const o = helper(`while read l; do id=$(echo "$l" | sed 's/.*"id":"\\([^"]*\\)".*/\\1/'); case "$l" in *bad*) echo "{\\"event\\":\\"refused\\",\\"id\\":\\"$id\\"}";; *) echo "{\\"event\\":\\"shown\\",\\"id\\":\\"$id\\"}";; esac; done`)
    expect(await o.draw([box, { ...box, id: "sun" }])).toEqual({ ids: ["m1", "sun"] })
    expect(await o.draw([box, { ...box, id: "bad" }])).toEqual({ error: expect.stringMatching(/refused mark bad/), ids: ["m2"] })
  })

  it("a helper that exits before its answer is read: the mark is shown (#3723)", async () => {
    // The background shell keeps stdout open, so the answer always comes after the exit.
    const o = helper(`read l; (sleep 0.05; echo '{"event":"shown","id":"m1"}') & exit 0`)
    expect(await o.draw([box])).toEqual({ ids: ["m1"] })
  })

  it("one call paints filled areas first and text last; ids keep the caller's order (#3537)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "annotate-log-"))
    dirs.push(dir)
    const log = join(dir, "lines")
    const o = helper(`while read l; do echo "$l" >> '${log}'; id=$(echo "$l" | sed 's/.*"id":"\\([^"]*\\)".*/\\1/'); echo "{\\"event\\":\\"shown\\",\\"id\\":\\"$id\\"}"; done`)
    const r = await o.draw([
      { kind: "text", id: "words", text: "Hi", rect: { x: 10, y: 10, width: 0, height: 0 } },
      { kind: "rect", id: "card", fill: true, color: "#111111", rect: { x: 0, y: 0, width: 200, height: 60 } },
    ])
    expect(r).toEqual({ ids: ["words", "card"] })
    const sent = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l).id)
    expect(sent).toEqual(["card", "words"])
  })

  it("a panel drawn by a helper that exited is not up after a later draw restarts it (#3415)", async () => {
    // Answers every line; exits after the one that carries BYE (an idle exit).
    const o = helper(`while read l; do id=$(echo "$l" | sed 's/.*"id":"\\([^"]*\\)".*/\\1/'); echo "{\\"event\\":\\"shown\\",\\"id\\":\\"$id\\"}"; case "$l" in *BYE*) exit 0;; esac; done`)
    const p = new PanelHost(() => o)
    expect(await p.show({ text: "BYE", size: "L", at: "center", seconds: 0 })).toEqual({ error: null })
    expect(o.runs).toBe(1)
    for (let i = 0; i < 50 && o.alive; i++) await new Promise((r) => setTimeout(r, 20))
    expect(o.alive).toBe(false)
    expect(await o.draw([box])).toEqual({ ids: ["m1"] })
    expect(o.alive).toBe(true)
    expect(o.runs).toBe(2)
    expect(p.up).toBeNull()
    expect(p.close()).toBe(false)
  })

  it("a restarted helper is cold again: the warm limit is for a helper that already showed a mark (#3414)", async () => {
    const o = helper(`while read l; do id=$(echo "$l" | sed 's/.*"id":"\\([^"]*\\)".*/\\1/'); echo "{\\"event\\":\\"shown\\",\\"id\\":\\"$id\\"}"; exit 0; done`)
    const warmed = () => (o as unknown as { warmed: boolean }).warmed
    expect(await o.draw([box])).toEqual({ ids: ["m1"] })
    expect(warmed()).toBe(true)
    for (let i = 0; i < 50 && o.alive; i++) await new Promise((r) => setTimeout(r, 20))
    expect(o.alive).toBe(false)
    expect(warmed()).toBe(false)
  })

  it("a large filled board gets a default time limit, and another draw never resets its age (#3776)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "annotate-board-"))
    dirs.push(dir)
    const log = join(dir, "lines")
    const path = join(dir, "agentx-mac-helper")
    writeFileSync(path, `#!/bin/sh\nwhile read l; do echo "$l" >> '${log}'; case "$l" in *'"cmd":"shape"'*) id=$(echo "$l" | sed 's/.*"id":"\\([^"]*\\)".*/\\1/'); echo "{\\"event\\":\\"shown\\",\\"id\\":\\"$id\\"}";; esac; done\n`)
    chmodSync(path, 0o755)
    let now = 1_000_000
    const o = new AnnotateOverlay(path, () => {}, join(dir, "presence"), { cold: 1_500, warm: 1_500 }, () => now)
    overlays.push(o)

    const board: Shape = { kind: "rect", id: "bg", fill: true, color: "white", group: "board", rect: { x: 60, y: 80, width: 1320, height: 690 } }
    const title: Shape = { kind: "text", id: "title", text: "Notes", group: "board", rect: { x: 100, y: 100, width: 0, height: 0 } }
    expect(isBoardShape(board)).toBe(true)
    expect(isBoardShape(box)).toBe(false)

    // Draw 1: board + text with no fade -> both get BOARD_DEFAULT_FADE_SECONDS.
    expect(await o.draw([board, title], { runId: "run-1" })).toEqual({ ids: ["bg", "title"] })
    expect(o.hasMarks).toBe(true)

    // 40 s later, same run adds another label to group "board": inherits remaining time (80 s), never resets the board's age.
    now += 40_000
    const note: Shape = { kind: "text", id: "note", text: "More", group: "board", rect: { x: 100, y: 160, width: 0, height: 0 } }
    expect(await o.draw([note], { runId: "run-1" })).toEqual({ ids: ["note"] })

    // 20 s later, same run draws an unrelated focus mark: board is untouched and never re-sent.
    now += 20_000
    const focus: Shape = { kind: "focus", id: "f1", group: "tour", rect: { x: 20, y: 20, width: 100, height: 40 } }
    expect(await o.draw([focus], { runId: "run-1" })).toEqual({ ids: ["f1"] })

    const cmds = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l))
    expect(cmds.find((c) => c.id === "bg")).toMatchObject({ cmd: "shape", fade: BOARD_DEFAULT_FADE_SECONDS })
    expect(cmds.find((c) => c.id === "title")).toMatchObject({ cmd: "shape", fade: BOARD_DEFAULT_FADE_SECONDS })
    expect(cmds.find((c) => c.id === "note")).toMatchObject({ cmd: "shape", fade: BOARD_DEFAULT_FADE_SECONDS - 40 })
    expect(cmds.find((c) => c.id === "f1")).not.toHaveProperty("fade")
    expect(cmds.filter((c) => c.id === "bg")).toHaveLength(1)

    // Once the board's deadline passes, only the non-fading focus mark remains active.
    now += 65_000
    expect(o.hasMarks).toBe(true)
    o.clear("f1")
    expect(o.hasMarks).toBe(false)
  })

  it("a new run drawing marks clears an older run's board automatically (#3776)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "annotate-runs-"))
    dirs.push(dir)
    const log = join(dir, "lines")
    const path = join(dir, "agentx-mac-helper")
    writeFileSync(path, `#!/bin/sh\nwhile read l; do echo "$l" >> '${log}'; case "$l" in *'"cmd":"shape"'*) id=$(echo "$l" | sed 's/.*"id":"\\([^"]*\\)".*/\\1/'); echo "{\\"event\\":\\"shown\\",\\"id\\":\\"$id\\"}";; esac; done\n`)
    chmodSync(path, 0o755)
    const o = new AnnotateOverlay(path, () => {}, join(dir, "presence"), { cold: 1_500, warm: 1_500 })
    overlays.push(o)

    const board: Shape = { kind: "rect", id: "bg", fill: true, color: "white", group: "board", rect: { x: 60, y: 80, width: 1320, height: 690 } }
    const label: Shape = { kind: "text", id: "t1", text: "Old", group: "board", rect: { x: 100, y: 100, width: 0, height: 0 } }
    await o.draw([board, label], { runId: "run-1" })
    // Same run draws again: board stays.
    await o.draw([{ kind: "text", id: "t2", text: "Still run 1", group: "board", rect: { x: 100, y: 140, width: 0, height: 0 } }], { runId: "run-1" })
    // New run draws focus marks in another group without calling clear: old board group is cleared first.
    await o.draw([{ kind: "focus", id: "f1", group: "todo-tour", rect: { x: 40, y: 40, width: 120, height: 40 } }], { runId: "run-2" })

    const cmds = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l))
    const clearIdx = cmds.findIndex((c) => c.cmd === "clear" && c.group === "board")
    const focusIdx = cmds.findIndex((c) => c.cmd === "shape" && c.id === "f1")
    expect(clearIdx).toBeGreaterThan(-1)
    expect(clearIdx).toBeLessThan(focusIdx)
    // No clear happened during run-1's second draw.
    const t2Idx = cmds.findIndex((c) => c.cmd === "shape" && c.id === "t2")
    expect(clearIdx).toBeGreaterThan(t2Idx)
  })

  it("clearSince removes marks drawn during a talk and leaves earlier marks alone (#3776)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "annotate-talk-"))
    dirs.push(dir)
    const log = join(dir, "lines")
    const path = join(dir, "agentx-mac-helper")
    writeFileSync(path, `#!/bin/sh\nwhile read l; do echo "$l" >> '${log}'; case "$l" in *'"cmd":"shape"'*) id=$(echo "$l" | sed 's/.*"id":"\\([^"]*\\)".*/\\1/'); echo "{\\"event\\":\\"shown\\",\\"id\\":\\"$id\\"}";; esac; done\n`)
    chmodSync(path, 0o755)
    let now = 5_000
    const o = new AnnotateOverlay(path, () => {}, join(dir, "presence"), { cold: 1_500, warm: 1_500 }, () => now)
    overlays.push(o)

    // Pre-existing mark drawn before the talk.
    await o.draw([{ ...box, id: "before" }])
    const talkStarted = (now += 1_000)
    // Talk draws marks.
    now += 500
    await o.draw([{ ...box, id: "during-1" }, { ...box, id: "during-2" }])
    expect(o.clearSince(talkStarted)).toEqual(["during-1", "during-2"])
    expect(o.hasMarks).toBe(true)

    // Clearing since before everything clears all in one command.
    expect(o.clearSince(0)).toEqual(["before"])
    expect(o.hasMarks).toBe(false)
  })

  it("helper-side cleared events (Close button or Esc twice) drop hasMarks and notify listeners (#3776)", async () => {
    const o = helper(`while read l; do id=$(echo "$l" | sed 's/.*"id":"\\([^"]*\\)".*/\\1/'); echo "{\\"event\\":\\"shown\\",\\"id\\":\\"$id\\"}"; sleep 0.03; echo '{"event":"cleared","by":"esc"}'; done`)
    const p = new PanelHost(() => o)
    const reasons: string[] = []
    o.onCleared((by) => { reasons.push(by); p.forget() })
    expect(await p.show({ text: "Hi", size: "L", at: "center", seconds: 0 })).toEqual({ error: null })
    expect(o.hasMarks).toBe(true)
    for (let i = 0; i < 40 && o.hasMarks; i++) await new Promise((r) => setTimeout(r, 15))
    expect(o.hasMarks).toBe(false)
    expect(p.up).toBeNull()
    expect(reasons).toContain("esc")
  })
})
