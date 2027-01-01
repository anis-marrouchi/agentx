import { describe, expect, it } from "vitest"
import { DrawTap } from "../src/voice/draw-tap"
import { chatAnswer } from "../src/channels/ui-directive"

const block = (json: string) => "```agentx:ui\n" + json + "\n```"
const DRAW = block('{"draw":{"kind":"steps","items":[{"t":"Boil","at":"boil"},{"t":"Pour","at":"pour"}]}}')
const BUTTONS = block('{"buttons":[{"label":"Docs","url":"https://example.com/docs"}]}')

/** The answer in pieces of `size`: what is said, and every drawing handed out. */
function run(text: string, size: number) {
  const tap = new DrawTap()
  const got: string[] = []
  const refused: string[] = []
  let said = ""
  const take = (end = false) => { const r = tap.take(end); if (r) { got.push(...r.draw.map((d) => d.kind)); refused.push(...r.refused) } }
  for (let i = 0; i < text.length; i += size) { said += tap.push(text.slice(i, i + size)); take() }
  said += tap.flush()
  take(true)
  return { said, got, refused }
}

describe("DrawTap (#3967)", () => {
  it.each([1, 3, 7, 1000])("keeps the block out of the spoken words and hands its drawing out once, in pieces of %i", (size) => {
    const r = run(`Boil the water, then pour it.\n${DRAW}`, size)
    expect(r.said.trim()).toBe("Boil the water, then pour it.")
    expect(r.got).toEqual(["steps"])
    expect(r.refused).toEqual([])
  })

  it("gives the last sentence and its newline before the block is written", () => {
    const tap = new DrawTap()
    expect(tap.push("Pour it.\n```agentx")).toBe("Pour it.\n")
    expect(tap.take()).toBeNull()
  })

  it("says words that come after a block", () => {
    const r = run(`Boil it.\n${DRAW}\nThen pour it.`, 4)
    expect(r.said.replace(/\s+/g, " ").trim()).toBe("Boil it. Then pour it.")
    expect(r.got).toEqual(["steps"])
  })

  it("keeps ordinary code and a lone backtick line as words", () => {
    expect(run("Use this:\n```js\na()\n```\nDone.", 2).said).toBe("Use this:\n```js\na()\n```\nDone.")
  })

  it("never says a block that is broken or never closed, and tells why there is no drawing", () => {
    const open = run('Pour it.\n```agentx:ui\n{"draw":{"kind":"steps"', 5)
    expect(open.said.trim()).toBe("Pour it.")
    expect(open.refused).toHaveLength(1)
    const bad = run(`Pour it.\n${block('{"draw":{"kind":"nosuch","items":[{"t":"a","at":"pour"}]}}')}`, 5)
    expect(bad.said.trim()).toBe("Pour it.")
    expect(bad.got).toEqual([])
    expect(bad.refused.length).toBeGreaterThan(0)
  })

  it("the chat keeps a block with buttons and loses one with a drawing", () => {
    expect(chatAnswer(`Here.\n${BUTTONS}`)).toContain("agentx:ui")
    expect(chatAnswer(`Here.\n${DRAW}`).trim()).toBe("Here.")
    expect(chatAnswer("Here.")).toBe("Here.")
  })
})
