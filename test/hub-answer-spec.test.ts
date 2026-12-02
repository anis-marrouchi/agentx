// Hub parts inside an agent's answer (#2755): a ```json-render block is
// drawn with Hub parts through json-render. Invented data.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { AnswerSpec, answerCatalog, parseSpec, splitAnswer } from "../src/hub/shell/AnswerSpec"
import { TooltipProvider } from "../src/hub/ui"

const H = 3600_000
const now = Date.now()
const usage = {
  root: "s",
  elements: {
    s: { type: "Stack", props: {}, children: ["t", "u"] },
    t: { type: "Text", props: { text: "Claude is at 40% of this week." } },
    u: {
      type: "UsageMeter",
      props: {
        title: "Usage now",
        windows: [{ id: "w", label: "Claude, this week", used: 0.4, startAt: now - 48 * H, resetsAt: now + 72 * H, active: true }],
      },
    },
  },
}
const fence = (body: string) => "```json-render\n" + body + "\n```"

function draw(spec: object): string {
  return renderToStaticMarkup(createElement(TooltipProvider, null, createElement(AnswerSpec, { spec: spec as never })))
}

describe("splitAnswer", () => {
  it("keeps an answer with no block as one markdown part", () => {
    expect(splitAnswer("Hello **there**")).toEqual([{ kind: "md", text: "Hello **there**" }])
  })
  it("cuts a closed block out as a spec, with the text around it", () => {
    const parts = splitAnswer("Here it is:\n" + fence(JSON.stringify(usage)) + "\nDone.")
    expect(parts.map((p) => p.kind)).toEqual(["md", "spec", "md"])
    expect(parts[1]).toMatchObject({ kind: "spec", spec: { root: "s" } })
  })
  it("leaves a block still being written, bad JSON or a non-spec as markdown", () => {
    expect(splitAnswer("```json-render\n{\"root\":")).toEqual([{ kind: "md", text: "```json-render\n{\"root\":" }])
    expect(splitAnswer(fence("{not json")).map((p) => p.kind)).toEqual(["md"])
    expect(splitAnswer(fence('{"root":"x","elements":{}}')).map((p) => p.kind)).toEqual(["md"])
  })
  it("does not touch other code blocks", () => {
    expect(splitAnswer("```json\n{\"root\":\"s\"}\n```").map((p) => p.kind)).toEqual(["md"])
  })
})

describe("parseSpec", () => {
  it("needs a root that is one of the elements", () => {
    expect(parseSpec(JSON.stringify(usage))?.root).toBe("s")
    expect(parseSpec('{"root":"a","elements":{"b":{}}}')).toBeNull()
    expect(parseSpec("null")).toBeNull()
  })
  it("gives a leaf its empty children list", () => {
    expect(parseSpec(JSON.stringify(usage))?.elements.t.children).toEqual([])
  })
  it("refuses a part not in the catalog or with wrong props", () => {
    expect(parseSpec('{"root":"x","elements":{"x":{"type":"Rocket","props":{}}}}')).toBeNull()
    expect(parseSpec('{"root":"x","elements":{"x":{"type":"Text","props":{"text":3}}}}')).toBeNull()
  })
})

describe("AnswerSpec", () => {
  it("draws the Hub usage meter and the text from a spec", () => {
    const html = draw(usage)
    expect(html).toContain('data-shell="answer-spec"')
    expect(html).toContain("Claude is at 40% of this week.")
    expect(html).toContain("Usage now")
    expect(html).toContain("Claude, this week")
  })
  it("shows a part the catalog does not know as text", () => {
    const html = draw({ root: "x", elements: { x: { type: "Rocket", props: {} } } })
    expect(html).toContain("Rocket is not a Hub part")
  })
  it("checks props with the repo's zod 3, part by part", () => {
    expect(answerCatalog.validate(parseSpec(JSON.stringify(usage))).success).toBe(true)
    const bad = { ...usage, elements: { ...usage.elements, u: { type: "UsageMeter", props: { title: null, windows: [{ id: "w" }] } } } }
    expect(parseSpec(JSON.stringify(bad))).toBeNull()
  })
})

describe("ChatMarkdown", () => {
  it("draws the spec block of an answer with Hub parts, between its text", async () => {
    const { default: ChatMarkdown } = await import("../src/hub/shell/ChatMarkdown")
    const md = "Here is your usage:\n\n" + fence(JSON.stringify(usage)) + "\n\nAsk me to switch account."
    const html = renderToStaticMarkup(createElement(TooltipProvider, null, createElement(ChatMarkdown, { md, streaming: false })))
    expect(html).toContain('data-shell="answer-spec"')
    expect(html).toContain("Here is your usage")
    expect(html).toContain("Ask me to switch account.")
    expect(html).not.toContain("json-render")
  })
})
