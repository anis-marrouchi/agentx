// #3967: the rule for visuals, the check of a drawing, and the whole words
// that go out before the drawing is written.
import { readFileSync } from "fs"
import { resolve } from "path"
import { describe, expect, it } from "vitest"
import { CHANGE_WAYS, CHANGES_MAX, DIAGRAM_MEMBERS_MAX, DIAGRAMS, DRAW_CHARS_MAX, DRAW_KINDS, DRAWINGS_MAX, FIGURES, GEOMETRY_PARTS, HUB_VISUAL_PROMPT, LIVE_PARTS, MARK_PARTS_MAX, MARKS_MAX, MIND_DEEP, POINT_WAYS, POINTS_MAX, SOLID_AROUND, SOLIDS, SPOKEN_VISUAL_PROMPT, VISUAL_RULE, readDraw, visualsOn } from "../src/agents/visual-answers"
// @ts-expect-error plain JavaScript of the desktop app
import { FIGURES as LUMEN_FIGURES, GEOMETRY_PARTS as LUMEN_PARTS, POINT_WAYS as LUMEN_WAYS, POINTS_MAX as LUMEN_POINTS, geometryOf } from "../apps/desktop/resources/lumen/geometry-data.mjs"
// @ts-expect-error plain JavaScript of the desktop app
import { AROUND, SOLIDS as LUMEN_SOLIDS } from "../apps/desktop/resources/lumen/solid-data.mjs"
import { DEEP, DIAGRAMS as LUMEN_DIAGRAMS, HOWS, MEMBERS } from "../apps/desktop/resources/lumen/diagram-data.mjs"
// @ts-expect-error plain JavaScript of the desktop app
import { drawing, LIVE } from "../apps/desktop/resources/lumen/drawing.mjs"
// @ts-expect-error plain JavaScript of the desktop app
import { WAYS } from "../apps/desktop/resources/lumen/change.mjs"
// @ts-expect-error plain JavaScript of the desktop app
import { marksOf, MARKS_MAX as LUMEN_MARKS } from "../apps/desktop/resources/lumen/parts.mjs"
// @ts-expect-error plain JavaScript of the desktop app
import { setMath } from "../apps/desktop/resources/lumen/math.mjs"
import { chatAnswer, splitSpokenAnswer } from "../src/channels/ui-directive"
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

  it("knows the models of a drawing to play with, and their parts (#3980)", () => {
    expect(Object.fromEntries(Object.entries(LIVE as Record<string, { parts: string[] }>).map(([k, v]) => [k, v.parts]))).toEqual(LIVE_PARTS)
    for (const [model, parts] of Object.entries(LIVE_PARTS)) for (const word of [model, ...parts]) expect(SPOKEN_VISUAL_PROMPT, word).toContain(`"${word}"`)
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

  it("takes marks that point at parts, and leaves out the broken ones but not the drawing (#3993)", () => {
    const marks = [{ circle: ["Bus", "Bike"], at: "both" }, { point: "Bike", at: "bike" }]
    const marked = { ...bars, example: true, marks }
    expect(readDraw(marked)).toEqual({ draw: [marked], refused: [] })
    const broken = [null, "Bus", { at: "bus" }, { point: "Bus" }, { point: " ", at: "bus" }, { circle: [], at: "bus" }, { circle: Array(MARK_PARTS_MAX + 1).fill("Bus"), at: "bus" }]
    expect(readDraw({ ...marked, marks: [...broken, marks[1]] })).toEqual({ draw: [{ ...marked, marks: [marks[1]] }], refused: [] })
    for (const none of [broken, "Bus", {}]) expect(readDraw({ ...marked, marks: none }).draw[0]).not.toHaveProperty("marks")
    expect(readDraw({ ...marked, marks: Array(20).fill(marks[1]) }).draw[0].marks).toHaveLength(MARKS_MAX)
    expect(readDraw({ ...marked, marks: [{ point: "Bus", x: "2", at: "bus" }] }).draw[0].marks).toEqual([{ point: "Bus", x: 2, at: "bus" }])
    expect(MARKS_MAX).toBe(LUMEN_MARKS)
    // as many parts as Lumen takes in one mark
    const names = Array.from({ length: MARK_PARTS_MAX }, (_, i) => `Part ${"abcdef"[i]}`)
    const big = { ...drawing({ kind: "bars", example: true, items: names.map((t) => ({ t, v: 1 })) }, [{ at: 0, to: 1 }], 0, 1) }
    expect(marksOf(big, [{ circle: names, at: "all" }], () => 0)[0].ids).toHaveLength(MARK_PARTS_MAX)
  })

  it("marks the drawing that is already there, without sending it again (#3993)", () => {
    const sample = /\{"kind": "same", "marks": \[\{.*?\}\]\}/.exec(SPOKEN_VISUAL_PROMPT)![0]
    expect(readDraw(JSON.parse(sample))).toEqual({ draw: [{ ...JSON.parse(sample), items: [] }], refused: [] })
    expect(readDraw({ kind: "same" }).refused).toEqual(["same: no mark or change with a part and its spoken word"])
  })

  it("refuses figures with neither a source nor the label example", () => {
    const refused = (d: unknown) => readDraw(d).refused.join()
    expect(refused(bars)).toContain("without a source")
    expect(refused({ ...bars, source: "  " })).toContain("without a source")
    expect(refused({ ...bars, example: "no" })).toContain("without a source")
    expect(refused({ ...steps, items: [{ t: "Heat to 90 degrees", at: "heat" }, { t: "Pour", at: "pour" }] })).toContain("without a source")
    expect(refused({ kind: "curve", items: [{ p: [1, 2], at: "here" }] })).toContain("without a source")
    expect(readDraw({ ...bars, example: true }).refused).toEqual([])
    for (const t of ["H2O", "CO₂ rises", "CaCO3"]) expect(refused({ ...steps, items: [{ t, at: "water" }, { t: "Steam", at: "steam" }] }), t).toBe("")
  })

  it("takes a drawing to play with only with a model it knows, its parts, and a word on its figures (#3980)", () => {
    const live = { kind: "live", model: "hill", example: true, set: { height: 1.2 }, items: [{ part: "hill", t: "Hill", at: "hill" }] }
    expect(readDraw(live)).toEqual({ draw: [live], refused: [] })
    const refused = (d: unknown) => readDraw(d).refused.join()
    for (const model of ["rocket", "constructor", 4, undefined]) expect(refused({ ...live, model }), String(model)).toContain("no such model")
    expect(refused({ ...live, items: [{ part: "wing", t: "Wing", at: "wing" }] })).toContain("no such part")
    expect(refused({ ...live, example: undefined })).toContain("without a source")
  })

  it("finds figures after a letter, in a curve made by a formula, and amounts on a time line", () => {
    const refused = (d: unknown) => readDraw(d).refused.join()
    for (const t of ["USD40", "x2 faster", "Up 60%", "٤٠ دقيقة"]) expect(refused({ ...steps, items: [{ t, at: "a" }, { t: "b", at: "b" }] }), t).toContain("without a source")
    const curve = { kind: "curve", x: [0, 5], y: [0, 200], xl: "Years", yl: "Sales 2024", items: [{ f: "40*x", at: "grows" }] }
    expect(refused(curve)).toContain("without a source")
    expect(readDraw({ ...curve, example: true }).refused).toEqual([])
    const time = (t: string, when: string) => refused({ kind: "time", items: [{ t, when, at: "a" }, { t: "End", when: "2025", at: "b" }] })
    for (const [t, when] of [["Sales 400k", "2024"], ["Up 60%", "2024"], ["Start", "40%"], ["Start", "$5"]]) expect(time(t, when), `${t} ${when}`).toContain("without a source")
    for (const [t, when] of [["Start", "12 May 2024"], ["Games of 2024", "10:30"], ["Start", "Week 2"]]) expect(time(t, when), `${t} ${when}`).toBe("")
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

describe("figures that only name, and amounts in a time line (#3967)", () => {
  const reasons = (d: object) => readDraw(d).refused
  it.each(["Step 1", "COVID-19", "Étape 2"])("%s is not a figure", (t) => {
    expect(reasons({ kind: "steps", items: [{ t, at: "a" }, { t: "Pour", at: "b" }] })).toEqual([])
  })
  it.each(["Step 1: 40", "COVID-19 20%", "Part 1.5", "Sales-40", "sales-40", "Growth-20"])("%s is one", (t) => {
    expect(reasons({ kind: "steps", items: [{ t, at: "a" }, { t: "Pour", at: "b" }] })).toHaveLength(1)
  })
  it.each([["3 million", 1], ["40 percent", 1], ["30 people", 1], ["2M", 1], ["40 km", 1], ["12,000", 1], ["3 March", 0], ["1 May 2026", 0], ["9 am", 0], ["5 min", 0]])("time line at %s", (when, n) => {
    expect(reasons({ kind: "time", items: [{ t: "Start", when, at: "a" }, { t: "End", when: "2026", at: "b" }] })).toHaveLength(n as number)
  })
})

describe("code to teach with (#3978)", () => {
  const lines = ["total = 0", "for p in [2, 3]:", "    total += p"]
  const code = (items: object[], more: object = {}) => ({ kind: "code", lang: "python", code: lines, items, ...more })
  const words = [{ at: 0 }, { at: 1 }]
  const lumenTakes = (d: { items: object[] }) => {
    try {
      drawing({ ...d, items: d.items.map((i, n) => ({ ...i, at: n })) }, words, 0, 1)
      return true
    } catch {
      return false
    }
  }

  it.each<[string, ReturnType<typeof code>]>([
    ["a line and a part of a line", code([{ line: 1, at: "zero" }, { line: 3, part: "+= p", at: "adds", val: "total = 2", out: "5" }])],
    ["one step", code([{ line: 2, at: "each" }])],
    ["a text with line ends", code([{ line: 3, at: "adds" }], { code: lines.join("\n") + "\n" })],
    ["a part of the new text", code([{ line: 3, to: "    total += p * 2", part: "* 2", at: "double" }])],
  ])("takes %s, and so does Lumen", (_name, d) => {
    expect(readDraw(d)).toEqual({ draw: [d], refused: [] })
    expect(lumenTakes(d)).toBe(true)
  })

  it.each<[string, ReturnType<typeof code>]>([
    ["no code", code([{ line: 1, at: "a" }], { code: undefined })],
    ["empty code", code([{ line: 1, at: "a" }], { code: ["", " "] })],
    ["too many lines", code([{ line: 1, at: "a" }], { code: Array(11).fill("x") })],
    ["a line that is too long", code([{ line: 1, at: "a" }], { code: ["x".repeat(45)] })],
    ["a tab", code([{ line: 1, at: "a" }], { code: ["\tx"] })],
    ["a line that is not there", code([{ line: 4, at: "a" }])],
    ["a step without a line", code([{ at: "a" }])],
    ["a part that is not in its line", code([{ line: 1, part: "price", at: "a" }])],
    ["a part of the text before it changed", code([{ line: 1, to: "sum = 0", at: "a" }, { line: 1, part: "total", at: "b" }])],
    ["a new line that is too long", code([{ line: 1, to: "x".repeat(45), at: "a" }])],
    ["a value with a line end", code([{ line: 1, val: "1\n2", at: "a" }])],
  ])("refuses %s, and so does Lumen", (_name, d) => {
    expect(readDraw(d).refused).toHaveLength(1)
    expect(lumenTakes(d)).toBe(false)
  })

  it("digits in code are no figures, a figure in a note is one", () => {
    expect(readDraw(code([{ line: 1, note: "40% of shops", at: "a" }])).refused.join()).toContain("without a source")
    expect(readDraw(code([{ line: 1, note: "40% of shops", at: "a" }], { example: true })).refused).toEqual([])
  })

  it("the example in the guide passes the check", () => {
    const sample = JSON.parse(/Example: (\{"kind": "code".*?\]\})\. /.exec(SPOKEN_VISUAL_PROMPT)![1])
    expect(readDraw(sample).refused).toEqual([])
    expect(lumenTakes(sample)).toBe(true)
  })
})

describe("splitSpokenAnswer", () => {
  const draw = JSON.stringify({ draw: steps })

  it.each([
    ["a fence on the line of the words", 'Boil, add. ```agentx:ui\n{"draw": ['],
    ["JSON on the fence line", 'Boil, add.\n```agentx:ui {"draw": ['],
    ["a fence and nothing more", "Boil, add.\n```agentx:ui"],
    ["a fence cut inside its name", "Boil, add.\n```agen"],
    ["a fence cut before its name", "Boil, add.\n```"],
    ["JSON that is cut", 'Boil, add.\n```agentx:ui\n{"draw": ['],
    ["JSON that is wrong", 'Boil, add.\n```agentx:ui\n{"draw": [\n```'],
  ])("never says a piece of a broken block: %s", (_name, text) => {
    expect(splitSpokenAnswer(text)).toEqual({ text: "Boil, add.", refused: ["the block could not be read"] })
    expect(chatAnswer(text)).toBe("Boil, add.")
  })

  it("reads a whole block wherever its fence stands, and keeps the words after it", () => {
    for (const text of [`Boil, add.\n\`\`\`agentx:ui\n${draw}\n\`\`\``, `Boil, add. \`\`\`agentx:ui ${draw}\`\`\``]) expect(splitSpokenAnswer(text)).toEqual({ text: "Boil, add.", draw: [steps], refused: [] })
    expect(splitSpokenAnswer(`Boil, add.\n\`\`\`agentx:ui\n${draw}\n\`\`\`\n\nEnjoy it.`).text).toBe("Boil, add.\n\nEnjoy it.")
  })

  it("leaves ordinary code and other answers as they are", () => {
    for (const text of ["Run:\n```\nls\n```", "Run:\n```sh\nls\n```\nDone. ", "The `agentx:ui` block."]) expect(splitSpokenAnswer(text)).toEqual({ text, refused: [] })
  })

  it("the chat keeps a block that holds buttons", () => {
    const text = 'Here.\n```agentx:ui\n{"buttons":[{"label":"Docs","url":"https://example.com/docs"}]}\n```'
    expect(chatAnswer(text)).toBe(text)
  })
})

describe("watchWholeWords", () => {
  const tool = { type: "assistant", message: { content: [{ type: "tool_use", id: "t", name: "Read", input: {} }] } }
  const run = () => {
    const said: string[] = []
    const w = watchWholeWords((words) => said.push(words))
    let full = ""
    return { said, write: (s: string) => { full += s; w.onDelta(s, full) }, tool: () => w.onEvent(tool), answer: w.answer }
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

  it("takes the final answer from the same place as the words", () => {
    const r = run()
    r.write("Let me look.")
    r.tool()
    r.write("Now the second file.")
    r.tool()
    r.write("It is open.\n```agentx:ui\n{}\n```")
    const all = "Let me look.Now the second file.It is open.\n```agentx:ui\n{}\n```"
    expect(r.answer(all)).toBe("It is open.\n```agentx:ui\n{}\n```")
    expect(r.answer("Something else.")).toBe("Something else.") // not what was streamed: kept
  })

  it("keeps an answer whose words are out when a tool runs after it", () => {
    const r = run()
    r.write("Let me look.")
    r.tool()
    const answer = "It is open.\n```agentx:ui\n{}\n```"
    r.write(answer)
    r.tool()
    expect(r.answer("Let me look." + answer)).toBe(answer)
    expect(r.answer("")).toBe(answer)
    r.write("\nDone.")
    expect(r.answer("Let me look." + answer + "\nDone.")).toBe(answer + "\nDone.")
    expect(r.answer("Done.")).toBe(answer + "\nDone.") // only the last step came back
  })

  it("returns everything when nothing was written after the last tool call", () => {
    const r = run()
    r.write("It is open.")
    r.tool()
    expect(r.answer("It is open.")).toBe("It is open.")
  })

  it("waits until a fence has its name: it may be ordinary code", () => {
    const r = run()
    r.write("Run this:\n```")
    r.write("sh\nls\n```")
    expect(r.said).toEqual([])
  })

  it("says nothing for a block without words, or words without a block", () => {
    const a = run()
    a.write("```agentx:ui\n{}\n```")
    const b = run()
    b.write("Only words.")
    expect([...a.said, ...b.said]).toEqual([])
  })
})

describe("math to teach with (#3978)", () => {
  const math = (...tex: unknown[]) => ({ kind: "math", items: tex.map((t) => ({ tex: t, at: "a" })) })
  const words = [{ at: 0 }, { at: 1 }]
  const lumenTakes = (d: { items: object[] }) => {
    try {
      drawing(setMath({ ...d, items: d.items.map((i, n) => ({ ...i, at: n })) }), words, 0, 1)
      return true
    } catch {
      return false
    }
  }

  it.each<[string, ReturnType<typeof math>]>([
    ["steps of an equation", math("\\hl{2x} + 3 = 11", "x = \\hl{\\frac{8}{2}}")],
    ["a matrix", math("\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}")],
    ["a brace that is shown", math("\\{1, 2\\}")],
  ])("takes %s, and so does Lumen", (_name, d) => {
    const copy = structuredClone(d)
    expect(readDraw(d)).toEqual({ draw: [copy], refused: [] })
    expect(lumenTakes(d)).toBe(true)
  })

  it.each<[string, ReturnType<typeof math>]>([
    ["a part without math", math(undefined)],
    ["empty math", math(" ")],
    ["a line that is too long", math("x+".repeat(81))],
    ["an open brace", math("\\frac{1}{2")],
    ["a brace too many", math("2}{")],
  ])("refuses %s, and so does Lumen", (_name, d) => {
    expect(readDraw(d).refused).toHaveLength(1)
    expect(lumenTakes(d)).toBe(false)
  })

  it("gives back the backslashes an agent wrote only once", () => {
    const sent = (tex: string) => splitSpokenAnswer('Look at a.\n```agentx:ui\n{"draw": {"kind": "math", "items": [{"tex": "' + tex + '", "at": "a"}]}}\n```').draw?.[0].items[0].tex
    for (const tex of ["\\frac{1}{2} \\times \\sqrt{2}", "\\beta \\ne \\rho + \\nabla \\theta", "\\hl{2} \\cdot \\underline{x}"]) {
      expect(sent(tex)).toBe(tex)
      expect(sent(tex.replaceAll("\\", "\\\\"))).toBe(tex)
    }
    expect(sent("\\\\begin{matrix} 1 \\\\ 2 \\\\end{matrix}")).toBe("\\begin{matrix} 1 \\\\ 2 \\end{matrix}")
  })

  it("a figure in a note needs its source, the numbers of a calculation do not", () => {
    const d = { ...math("2x = 8"), items: [{ tex: "2x = 8", at: "a", note: "40% of shops" }] }
    expect(readDraw(d).refused.join()).toContain("without a source")
    expect(readDraw({ ...d, example: true }).refused).toEqual([])
  })

  it("the example in the guide passes the check", () => {
    const sample = JSON.parse(/Example: (\{"kind": "math".*?\]\})\. /.exec(SPOKEN_VISUAL_PROMPT)![1])
    expect(readDraw(sample).refused).toEqual([])
    expect(lumenTakes(sample)).toBe(true)
  })
})

describe("graphs to teach with (#3988)", () => {
  const graph = (...items: object[]) => ({ kind: "curve", example: true, x: [-3, 3], y: [-5, 5], items: items.map((i) => ({ ...i, at: "a" })) })
  const bow = { f: "x^2 - 1" }
  const line = { f: "x" }
  const lumenTakes = (d: { items: object[] }) => {
    try {
      drawing({ ...d, items: d.items.map((i, n) => ({ ...i, at: n })) }, [{ at: 0 }, { at: 1 }], 0, 1)
      return true
    } catch {
      return false
    }
  }

  it.each<[string, ReturnType<typeof graph>]>([
    ["marked places", graph(bow, { mark: "root" }, { mark: "lowest", t: "Lowest" }, { mark: "highest" })],
    ["two curves and what is between them", graph(bow, line, { mark: "meet" }, { area: [0, 1], between: true, t: "Area =" })],
    ["a tangent and the area under a curve", graph(bow, { tangent: 1, t: "Slope =" }, { area: [1, 2] })],
    ["asymptotes, without a curve too", graph({ asymptote: "x = 2" }, { asymptote: "y = x + 1" })],
    ["a point", graph(line, { p: [1, 1] })],
  ])("takes %s, and so does Lumen", (_name, d) => {
    expect(readDraw(d)).toEqual({ draw: [structuredClone(d)], refused: [] })
    expect(lumenTakes(d)).toBe(true)
  })

  it.each<[string, ReturnType<typeof graph>]>([
    ["a part that is nothing", graph(bow, { t: "Here" })],
    ["a part that is two things", graph(bow, { mark: "root", tangent: 1 })],
    ["a mark nobody knows", graph(bow, { mark: "middle" })],
    ["a mark before its curve", graph({ mark: "root" }, bow)],
    ["a meeting of one curve", graph(bow, { mark: "meet" })],
    ["an area between one curve", graph(bow, { area: [0, 1], between: true })],
    ["an area that runs backwards", graph(bow, { area: [2, 1] })],
    ["an area without an end", graph(bow, { area: [2] })],
    ["a tangent at a word", graph(bow, { tangent: "left" })],
    ["a point with one number", graph(bow, { p: [1] })],
    ["an asymptote without a side", graph(bow, { asymptote: "2" })],
  ])("refuses %s, and so does Lumen", (_name, d) => {
    expect(readDraw(d).refused).toHaveLength(1)
    expect(lumenTakes(d)).toBe(false)
  })

  it("the example in the guide passes the check", () => {
    const sample = JSON.parse(/Example: (\{"kind": "curve".*?\]\})\. /.exec(SPOKEN_VISUAL_PROMPT)![1])
    expect(readDraw(sample).refused).toEqual([])
    expect(lumenTakes(sample)).toBe(true)
  })
})

describe("variation tables (#3988)", () => {
  const table = (over: object = {}, ...items: object[]) => ({ kind: "vary", example: true, f: "x^3 - 3*x", x: [-3, 3], items: (items.length ? items : [{ row: "x" }, { row: "slope" }, { row: "f" }]).map((i) => ({ ...i, at: "a" })), ...over })
  const lumenTakes = (d: { items: object[] }) => {
    try {
      drawing({ ...d, items: d.items.map((i, n) => ({ ...i, at: n })) }, [{ at: 0 }, { at: 1 }], 0, 1)
      return true
    } catch {
      return false
    }
  }

  it.each<[string, object]>([
    ["all three rows", table()],
    ["one row", table({}, { row: "f" })],
    ["a formula without a turn", table({ f: "x^3", x: [-2, 2] })],
  ])("takes %s, and so does Lumen", (_name, d) => {
    expect(readDraw(d)).toEqual({ draw: [structuredClone(d)], refused: [] })
    expect(lumenTakes(d as { items: object[] })).toBe(true)
  })

  it.each<[string, object]>([
    ["no formula", table({ f: undefined })],
    ["axes that run backwards", table({ x: [3, -3] })],
    ["a row nobody knows", table({}, { row: "middle" })],
    ["a row twice", table({}, { row: "x" }, { row: "x" })],
  ])("refuses %s, and so does Lumen", (_name, d) => {
    expect(readDraw(d).refused).toHaveLength(1)
    expect(lumenTakes(d as { items: object[] })).toBe(false)
  })

  it("Lumen refuses a gap, a flat formula, more turns than fit and a formula it cannot read, which the check cannot see", () => {
    for (const bad of [table({ f: "1/x", x: [-1, 1] }), table({ f: "3" }), table({ f: "sin(x)", x: [0, 20] }), table({ f: "tan(x)" })]) expect(lumenTakes(bad as { items: object[] })).toBe(false)
  })

  it("the example in the guide passes the check", () => {
    const sample = JSON.parse(/Example: (\{"kind": "vary".*?\]\})\. /.exec(SPOKEN_VISUAL_PROMPT)![1])
    expect(readDraw(sample).refused).toEqual([])
    expect(lumenTakes(sample)).toBe(true)
  })
})

describe("cards (#3982)", () => {
  const card = (over: object = {}, ...rows: string[]) => ({ kind: "card", ref: "https://github.com/acme/shop/issues/12", lang: "en", items: (rows.length ? rows : ["title", "owner", "progress", "last"]).map((row) => ({ row, at: "a" })), ...over })
  const facts = { what: "issue", forge: "github", project: "acme/shop", number: 12, title: "Prices", url: "https://github.com/acme/shop/issues/12", state: "open", owners: [], done: 0, total: 0, moved: { at: 1 }, read: 2 }
  const lumenTakes = (d: any, filled: object = { card: facts, source: "github.com" }) => {
    try {
      drawing({ ...d, ...filled, items: d.items.map((i: object, n: number) => ({ ...i, at: n })) }, [{ at: 0 }, { at: 1 }], 0, 1)
      return true
    } catch {
      return false
    }
  }

  it.each<[string, object]>([["all rows", card()], ["one row", card({}, "progress")]])("takes %s, and so does Lumen once AgentX filled it in", (_name, d) => {
    expect(readDraw(d)).toEqual({ draw: [structuredClone(d)], refused: [] })
    expect(lumenTakes(d)).toBe(true)
    expect(lumenTakes(d, {})).toBe(false)
  })

  it.each<[string, object]>([["a row nobody knows", card({}, "price")], ["a row twice", card({}, "title", "title")]])("refuses %s, and so does Lumen", (_name, d) => {
    expect(readDraw(d).refused).toHaveLength(1)
    expect(lumenTakes(d)).toBe(false)
  })

  it("a pull or merge request has its own rows, and not those of an issue", () => {
    for (const ref of ["https://github.com/acme/shop/pull/12", "https://git.example.com/acme/shop/-/merge_requests/12"]) {
      expect(readDraw(card({ ref }, "title", "changes", "checks", "blocks")).refused).toEqual([])
      expect(readDraw(card({ ref }, "owner")).refused).toHaveLength(1)
    }
    expect(readDraw(card({}, "checks")).refused).toHaveLength(1)
    // a test is an issue too, and only its page says so
    expect(readDraw(card({}, "title", "steps", "tester", "proves")).refused).toEqual([])
  })

  it("takes the rows of a list for the address of a project, and no others", () => {
    for (const ref of ["https://github.com/acme/shop", "https://git.example.com/acme/shop/-/issues"]) {
      expect(readDraw(card({ ref }, "title", "work", "waits")).refused).toEqual([])
      expect(readDraw(card({ ref }, "owner")).refused).toHaveLength(1)
    }
    expect(readDraw(card({}, "work")).refused).toHaveLength(1)
  })

  it("refuses a card without an address, and one whose facts the agent wrote itself", () => {
    for (const d of [card({ ref: undefined }), card({ ref: "acme/shop#12" }), card({ card: facts })]) expect(readDraw(d).refused).toHaveLength(1)
  })

  it("the example in the guide passes the check", () => {
    const sample = JSON.parse(/Example: (\{"kind": "card".*?\]\})\. /.exec(SPOKEN_VISUAL_PROMPT)![1])
    expect(readDraw(sample).refused).toEqual([])
    expect(lumenTakes(sample)).toBe(true)
  })
})

describe("diagrams (#3995)", () => {
  type Diagram = { items: object[]; links?: object[] }
  const classes = (over: object = {}) => ({ kind: "diagram", type: "class", items: [{ id: "o", t: "Order", has: ["total: number"], does: ["pay()"], at: "a" }, { id: "l", t: "OrderLine", at: "a" }], links: [{ from: "o", to: "l", how: "owns", t: "1..*", at: "a" }], ...over })
  const sequence = (over: object = {}) => ({ kind: "diagram", type: "sequence", items: [{ id: "b", t: "Browser", at: "a" }, { id: "s", t: "Server", at: "a" }], links: [{ from: "b", to: "s", t: "POST /login", at: "a" }, { from: "s", to: "b", how: "reply", t: "200 OK, token", at: "a" }], ...over })
  const mind = (over: object = {}) => ({ kind: "diagram", type: "mind", items: [{ t: "Plan", at: "a" }, { t: "Food", at: "a", closed: true }, { t: "Fruit", in: "Food" }], ...over })
  const chain = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, t: `Part ${"abcdefghi"[i]}`, at: "a", ...(i ? { in: `p${i - 1}` } : {}) }))
  const lumenTakes = (d: Diagram) => {
    try {
      drawing({ ...d, items: d.items.map((i, n) => ({ ...i, at: n })), ...(Array.isArray(d.links) ? { links: d.links.map((l) => ({ ...l, at: 1 })) } : {}) }, [{ at: 0 }, { at: 1 }], 0, 1)
      return true
    } catch {
      return false
    }
  }
  const box = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i), t: `Box ${"abcdefghi"[i]}`, at: "a" }))

  it("knows the types, limits and relations Lumen can draw", () => {
    const own = Object.fromEntries(Object.entries(DIAGRAMS).map(([k, { items, links }]) => [k, { items, links }]))
    expect(own).toEqual(LUMEN_DIAGRAMS)
    for (const [type, { hows }] of Object.entries(DIAGRAMS)) expect([...hows]).toEqual(Object.keys(HOWS[type]))
    expect(DIAGRAM_MEMBERS_MAX).toBe(MEMBERS)
    expect(MIND_DEEP).toBe(DEEP)
    expect([...CHANGE_WAYS]).toEqual(WAYS)
  })

  it.each<[string, object]>([
    ["a class diagram", classes()],
    ["one class without links", classes({ items: box(1), links: undefined })],
    ["a box named by its title", classes({ items: [{ t: "Order", at: "a" }], links: [{ from: "Order", to: "Order", how: "has" }] })],
    ["a relation in other words", classes({ links: [{ from: "l", to: "o", how: "Depends on" }] })],
    ["a sequence", sequence()],
    ["a mind map", mind()],
    ["a branch that comes before the one it is in", mind({ items: [{ t: "Plan", at: "a" }, { t: "Fruit", in: "Food" }, { t: "Food" }] })],
    ["a mind map four levels deep", mind({ items: chain(5) })],
  ])("takes %s, and so does Lumen", (_name, d) => {
    expect(readDraw(d)).toEqual({ draw: [d], refused: [] })
    expect(lumenTakes(d as Diagram)).toBe(true)
  })

  it.each<[string, object]>([
    ["an unknown type", classes({ type: "cloud" })],
    ["a link to a box that is not there", classes({ links: [{ from: "o", to: "x", how: "owns" }] })],
    ["an unknown relation", classes({ links: [{ from: "o", to: "l", how: "likes" }] })],
    ["two boxes with one id", classes({ items: [{ id: "o", t: "A", at: "a" }, { id: "o", t: "B" }] })],
    ["links that are no list", classes({ links: "o to l" })],
    ["more than 12 links", classes({ links: Array(13).fill({ from: "o", to: "l" }) })],
    ["more than 6 lines in a box", classes({ items: [{ id: "o", t: "Order", has: Array(7).fill("x"), at: "a" }], links: [] })],
    ["a sequence of seven", sequence({ items: box(7), links: [{ from: "0", to: "1", t: "hi" }] })],
    ["a sequence of one", sequence({ items: box(1), links: [{ from: "0", to: "0", t: "hi" }] })],
    ["a sequence without messages", sequence({ links: [] })],
    ["a message without words", sequence({ links: [{ from: "b", to: "s" }] })],
    ["a class diagram of nine", classes({ items: box(9), links: [] })],
    ["a mind map with links", mind({ links: [{ from: "Plan", to: "Food" }] })],
    ["a mind map five levels deep", mind({ items: chain(6) })],
    ["a branch in nothing that is there", mind({ items: [{ t: "Plan", at: "a" }, { t: "Food", in: "Home" }] })],
    ["a centre that is in something", mind({ items: [{ t: "Plan", at: "a", in: "Food" }, { t: "Food" }] })],
    ["branches that hang on each other", mind({ items: [{ t: "Plan", at: "a" }, { t: "A", in: "B" }, { t: "B", in: "A" }] })],
    ["a mind map of one", mind({ items: [{ t: "Plan", at: "a" }] })],
  ])("refuses %s, and so does Lumen", (_name, d) => {
    expect(readDraw(d).refused).toHaveLength(1)
    expect(lumenTakes(d as Diagram)).toBe(false)
  })

  it("counts of a relation, answers of a server, paths and calls are no figures; amounts are", () => {
    const says = (t: string) => readDraw(sequence({ links: [{ from: "b", to: "s", t }] })).refused.length === 0
    const joins = (t: string) => readDraw(classes({ links: [{ from: "o", to: "l", how: "has", t }] })).refused.length === 0
    for (const t of ["200 OK", "HTTP 404", "POST /v2/login", "sha256(body)", "404 Not Found"]) expect(says(t), t).toBe(true)
    for (const t of ["pay 40 dinars", "40 %", "charge(40)", "200 orders", "1"]) expect(says(t), t).toBe(false)
    for (const t of ["1", "0..1", "1..*", "2..10"]) expect(joins(t), t).toBe(true)
    for (const t of ["40 %", "1000"]) expect(joins(t), t).toBe(false)
    expect(readDraw(classes({ items: [{ id: "o", t: "500 orders", at: "a" }, { id: "l", t: "B" }] })).refused).toHaveLength(1)
    expect(readDraw(sequence({ example: true, links: [{ from: "b", to: "s", t: "pay 40 dinars" }] })).refused).toEqual([])
  })

  it("the examples in the guide pass the check", () => {
    const samples = [...SPOKEN_VISUAL_PROMPT.matchAll(/Example: (\{"kind": "diagram".*?\]\})\. /g)].map((m) => JSON.parse(m[1]))
    expect(samples.map((s) => s.type)).toEqual(["class", "sequence", "mind"])
    for (const s of samples) {
      expect(readDraw(s).refused).toEqual([])
      expect(lumenTakes(s)).toBe(true)
    }
  })

  it("takes every change of a diagram, on a new one and on the one that is there", () => {
    const change = [{ open: "Food", at: "a" }, { close: "Food", at: "a" }, { add: { t: "Rest", in: "Plan" }, at: "a" }, { add: { t: "Tax" }, links: [{ from: "Tax", to: "o" }], at: "a" }, { links: [{ from: "o", to: "l" }], at: "a" }, { remove: { from: "o", to: "l" }, at: "a" }, { set: "o", has: ["id"], at: "a" }, { select: ["Food", "Plan"], at: "a" }]
    expect(change).toHaveLength(CHANGES_MAX)
    expect(readDraw({ kind: "same", change })).toEqual({ draw: [{ kind: "same", items: [], change }], refused: [] })
    expect(readDraw(mind({ change }))).toEqual({ draw: [mind({ change })], refused: [] })
  })

  it("leaves out a change that says nothing, says why, and keeps the diagram", () => {
    const good = { zoom: "all", at: "a" }
    const bad = [{ open: "Food" }, { open: "Food", close: "Plan", at: "a" }, { at: "a" }, { add: { id: "x" }, at: "a" }, { remove: { from: "o" }, at: "a" }, { add: { t: "Tax" }, links: [{ from: "Tax" }], at: "a" }, "open"]
    const got = readDraw(mind({ change: [...bad, good, good] }))
    expect(got.draw).toEqual([mind({ change: [good] })])
    expect(got.refused).toHaveLength(bad.length + 1)
    expect(readDraw({ kind: "same", change: bad }).draw).toEqual([])
    expect(readDraw({ ...steps, change: [good] }).draw).toEqual([steps])
  })

  it("a figure that comes with a change needs its source too", () => {
    const same = (c: object, more: object = {}) => readDraw({ kind: "same", change: [{ ...c, at: "a" }], ...more })
    for (const c of [{ add: { t: "500 orders" } }, { set: "o", t: "500 orders" }, { add: { t: "Tax" }, links: [{ from: "o", to: "Tax", t: "40 %" }] }]) {
      expect(same(c).refused).toHaveLength(1)
      expect(readDraw(mind({ change: [{ ...c, at: "a" }] })).draw).toEqual([])
      expect(same(c, { example: true }).draw).toMatchObject([{ kind: "same", example: true }])
      expect(same(c, { source: "The shop" }).draw).toMatchObject([{ kind: "same", source: "The shop" }])
    }
    expect(same({ links: [{ from: "o", to: "l", t: "1..*" }] }).refused).toEqual([])
  })

  it("the example of a change in the guide passes the check, and Lumen makes each one", () => {
    const d = JSON.parse(/Example: (\{"kind": "diagram", "type": "mind".*?\]\})\. /.exec(SPOKEN_VISUAL_PROMPT)![1])
    const same = JSON.parse(/Example: (\{"kind": "same", "change".*?\]\})\. /.exec(SPOKEN_VISUAL_PROMPT)![1])
    expect(readDraw(same).refused).toEqual([])
    const at = (q: object) => ({ ...q, at: 0 })
    const made = drawing({ ...d, items: d.items.map(at), change: same.change.map(at) }, [{ at: 0 }], 0, 0)
    expect(made.missed).toBeUndefined()
    expect(made.picks).toHaveLength(1)
  })
})

describe("solids (#3988)", () => {
  const ball = { kind: "solid", shape: "sphere", items: [{ part: "radius", t: "Radius", at: "radius" }, { part: "surface", t: "4πr²", at: "skin" }] }

  it("knows the same shapes, sizes and parts as Lumen, and names each in the guide", () => {
    expect(SOLIDS).toEqual(LUMEN_SOLIDS)
    expect(SOLID_AROUND).toEqual(AROUND)
    for (const word of [...Object.keys(SOLIDS), ...Object.values(SOLIDS).flatMap((s) => s.parts), ...AROUND]) expect(SPOKEN_VISUAL_PROMPT, word).toContain(`"${word}"`)
  })

  it("takes a solid without sizes, also with a formula on it", () => {
    expect(readDraw(ball).draw).toHaveLength(1)
  })

  it.each([
    ["no such shape", { shape: "ring" }], ["needs r and h", { shape: "cone", r: 2, example: true }], ["above 0", { r: -1, example: true }],
    ["too flat", { shape: "cone", r: 9, h: 1, example: true, items: [ball.items[0]] }], ["around a sphere", { shape: "cube", around: "cylinder", items: [{ part: "edge", t: "Edge", at: "edge" }] }],
    ["no such part", { items: [{ part: "slant", t: "Slant", at: "slant" }] }], ["no such part", { items: [ball.items[0], ball.items[0]] }], ["no such part", { items: [{ part: "side", t: "Side", at: "side" }] }],
    ["figures without a source", { r: 3 }], ["figures without a source", { items: [{ part: "radius", t: "Radius 3 cm", at: "radius" }] }],
  ])("refuses it: %s", (why, more) => {
    const r = readDraw({ ...ball, ...more })
    expect(r.draw).toEqual([])
    expect(r.refused[0]).toContain(why)
  })

  it("takes the cylinder around a sphere with its parts", () => {
    const items = ["around", "side", "height", "band"].map((part) => ({ part, t: part, at: part }))
    expect(readDraw({ ...ball, around: "cylinder", r: 2, example: true, items }).refused).toEqual([])
  })
})

describe("geometry (#3988)", () => {
  const plain = { kind: "geometry", shape: "triangle", given: { B: 90 }, points: [{ name: "H", foot: "B", on: "AC" }], items: [{ angle: "B", t: "90°", at: "right" }, { line: "BH", t: "Height", at: "height" }] }

  it("knows the same figures, ways and parts as Lumen, and names each in the guide", () => {
    expect(FIGURES).toEqual(LUMEN_FIGURES)
    expect([POINT_WAYS, GEOMETRY_PARTS, POINTS_MAX]).toEqual([LUMEN_WAYS, LUMEN_PARTS, LUMEN_POINTS])
    for (const word of [...Object.keys(FIGURES), ...POINT_WAYS, ...GEOMETRY_PARTS]) expect(SPOKEN_VISUAL_PROMPT, word).toContain(`"${word}"`)
  })

  it("takes a right angle without a source, and a figure with the letters of the answer", () => {
    expect(readDraw(plain).refused).toEqual([])
    const arabic = { kind: "geometry", shape: "triangle", names: "أبج", given: { "أب": 4, "بج": 3, "ب": 90 }, example: true, items: [{ line: "أج", t: "الوتر", at: "الوتر" }] }
    expect(readDraw(arabic).refused).toEqual([])
    expect(geometryOf(readDraw(arabic).draw[0]).sides).toHaveLength(3)
  })

  it.each([
    ["no such figure", { shape: "hexagon" }], ["one letter for each corner", { names: "PQ" }], ["not a size of this figure", { given: { AX: 2 }, example: true }], ["not a size above 0", { given: { AB: 0 }, example: true }],
    ["one letter of its own", { points: [{ name: "A", mid: "BC" }] }], ["one way", { points: [{ name: "H" }] }], ["one way", { points: [{ name: "H", mid: "AB", foot: "C", on: "AB" }] }], ["at most 8", { points: "H" }],
    ["no such point", { points: [] }], ["a part is one of", { items: [{ t: "Nothing", at: "x" }] }], ["a part is one of", { items: [{ line: "AB", angle: "B", t: "Two", at: "x" }] }],
    ["figures without a source", { given: { AB: 4 } }], ["figures without a source", { given: { B: 60 } }], ["figures without a source", { items: [{ line: "AB", t: "Side 4 cm", at: "x" }] }], ["figures without a source", { items: [{ angle: "A", t: "35°", at: "x" }] }],
    ["figures without a source", { shape: "points", given: {}, points: [{ name: "A", xy: [0, 0] }, { name: "B", xy: [3, 1] }], items: [{ line: "AB", t: "Line", at: "x" }] }],
  ])("refuses it: %s", (why, more) => {
    const r = readDraw({ ...plain, ...more })
    expect(r.draw).toEqual([])
    expect(r.refused[0]).toContain(why)
  })
})
