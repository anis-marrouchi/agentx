// #3967: the rule for visuals, the check of a drawing, and the whole words
// that go out before the drawing is written.
import { readFileSync } from "fs"
import { resolve } from "path"
import { describe, expect, it } from "vitest"
import { DRAW_CHARS_MAX, DRAW_KINDS, DRAWINGS_MAX, HUB_VISUAL_PROMPT, SPOKEN_VISUAL_PROMPT, VISUAL_RULE, readDraw, visualsOn } from "../src/agents/visual-answers"
import { splitSpokenAnswer } from "../src/channels/ui-directive"
import { watchWholeWords } from "../src/voice/whole-words"

const steps = { kind: "steps", items: [{ t: "Boil water", at: "boil" }, { t: "Add tea", at: "add" }] }
const bars = { kind: "bars", items: [{ t: "Bus", v: 40, at: "bus" }, { t: "Bike", v: 25, at: "bike" }] }

describe("the rule", () => {
  it("is the same on every surface and looks at what the answer is about, not its length", () => {
    expect(SPOKEN_VISUAL_PROMPT).toContain(VISUAL_RULE)
    expect(HUB_VISUAL_PROMPT).toContain(VISUAL_RULE)
    expect(VISUAL_RULE).toContain("short or long")
  })

  it("names every kind, and its sample passes the check", () => {
    for (const kind of Object.keys(DRAW_KINDS)) expect(SPOKEN_VISUAL_PROMPT, kind).toContain(kind)
    const sample = splitSpokenAnswer("Words. \n" + /```agentx:ui[\s\S]*?```/.exec(SPOKEN_VISUAL_PROMPT)![0])
    expect(sample).toMatchObject({ text: "Words.", refused: [], draw: [{ kind: "bars", example: true }, { kind: "ring" }] })
  })

  it("knows the kinds and sizes Lumen can draw", () => {
    const src = readFileSync(resolve(process.cwd(), "apps/desktop/resources/lumen/drawing.mjs"), "utf-8")
    const table = /const KIND=\{([^}]*)\}/.exec(src)![1]
    const lumen = Object.fromEntries([...table.matchAll(/(\w+):\[(\d+),(\d+)\]/g)].map((m) => [m[1], [Number(m[2]), Number(m[3])]]))
    for (const own of ["picture", "clip", "gallery"]) delete lumen[own] // recorded answers only
    expect(lumen).toEqual(DRAW_KINDS)
  })

  it("is on by default, off for all or one agent, and off without rich replies", () => {
    expect(visualsOn(undefined)).toBe(true)
    expect(visualsOn(false)).toBe(false)
    expect(visualsOn(false, { visualAnswers: true })).toBe(true)
    expect(visualsOn(true, { visualAnswers: false })).toBe(false)
    expect(visualsOn(true, { richMessages: false, visualAnswers: true })).toBe(false)
  })
})

describe("readDraw", () => {
  it("takes one drawing or a list", () => {
    expect(readDraw(steps)).toEqual({ draw: [steps], refused: [] })
    expect(readDraw({ kind: "steps", parts: steps.items }).draw).toEqual([steps]) // the other name agents use
    expect(readDraw([steps, { ...bars, source: "City timetable" }]).draw).toHaveLength(2)
  })

  it("refuses figures with neither a source nor the label example", () => {
    const refused = (d: unknown) => readDraw(d).refused.join()
    expect(refused(bars)).toContain("without a source")
    expect(refused({ ...bars, source: "  " })).toContain("without a source")
    expect(refused({ ...bars, example: "no" })).toContain("without a source")
    expect(refused({ ...steps, items: [{ t: "Heat to 90 degrees", at: "heat" }, { t: "Pour", at: "pour" }] })).toContain("without a source")
    expect(refused({ kind: "curve", items: [{ p: [1, 2], at: "here" }] })).toContain("without a source")
    expect(readDraw({ ...bars, example: true }).refused).toEqual([])
    expect(refused({ ...steps, items: [{ t: "H2O", at: "water" }, { t: "Steam", at: "steam" }] })).toBe("")
  })

  it("leaves out what cannot be drawn and keeps the rest", () => {
    const r = readDraw([steps, { kind: "map", items: [] }, { kind: "ring", items: steps.items }, null, { ...steps, items: [{ t: "a" }, { t: "b" }] }, { ...steps, items: "x" }])
    expect(r.draw).toEqual([steps])
    expect(r.refused).toHaveLength(5)
    expect(readDraw({ kind: "constructor", items: [] }).draw).toEqual([])
  })

  it("has limits", () => {
    const many = readDraw(Array(DRAWINGS_MAX + 2).fill(steps))
    expect(many.draw).toHaveLength(DRAWINGS_MAX)
    expect(many.refused).toHaveLength(1)
    expect(readDraw({ ...steps, x: "y".repeat(DRAW_CHARS_MAX) }).draw).toEqual([])
  })
})

describe("watchWholeWords", () => {
  const tool = { type: "assistant", message: { content: [{ type: "tool_use", id: "t", name: "Read", input: {} }] } }
  const run = () => {
    const said: string[] = []
    const w = watchWholeWords((words) => said.push(words))
    let full = ""
    return { said, write: (s: string) => { full += s; w.onDelta(s, full) }, tool: () => w.onEvent(tool) }
  }

  it("gives the words once, when the block starts", () => {
    const r = run()
    r.write("Two parts. ")
    r.write("Both matter.\n")
    expect(r.said).toEqual([])
    r.write("```agentx:ui\n{\"draw\"")
    r.write(": []}\n```")
    expect(r.said).toEqual(["Two parts. Both matter."])
  })

  it("leaves out what was written before a tool call", () => {
    const r = run()
    r.write("Let me look.")
    r.tool()
    r.write("It is open.\n```agentx:ui\n{")
    expect(r.said).toEqual(["It is open."])
  })

  it("says nothing for a block without words, or words without a block", () => {
    const a = run()
    a.write("```agentx:ui\n{}\n```")
    const b = run()
    b.write("Only words.")
    expect([...a.said, ...b.said]).toEqual([])
  })
})
