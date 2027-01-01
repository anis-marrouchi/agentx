// #3967: the rule for visuals, the check of a drawing, and the whole words
// that go out before the drawing is written.
import { readFileSync } from "fs"
import { resolve } from "path"
import { describe, expect, it } from "vitest"
import { DRAW_CHARS_MAX, DRAW_KINDS, DRAWINGS_MAX, HUB_VISUAL_PROMPT, SPOKEN_VISUAL_PROMPT, VISUAL_RULE, readDraw, visualsOn } from "../src/agents/visual-answers"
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
    for (const t of ["H2O", "CO₂ rises", "CaCO3"]) expect(refused({ ...steps, items: [{ t, at: "water" }, { t: "Steam", at: "steam" }] }), t).toBe("")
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
    r.tool()
    expect(r.answer(all)).toBe(all) // nothing after the last tool call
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
