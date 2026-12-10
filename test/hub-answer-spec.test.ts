// Hub parts inside an agent's answer (#2755, #3081): an ```openui block is
// OpenUI Lang, drawn with Hub parts. Invented data.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { AnswerSpec, parsesCleanly, splitAnswer } from "../src/hub/shell/AnswerSpec"
import { TooltipProvider } from "../src/hub/ui"

const H = 3600_000
const now = Date.now()
const usage = [
  'root = Stack([t, u])',
  't = Text("Claude is at 40% of this week.")',
  `u = UsageMeter([{id: "w", label: "Claude, this week", used: 0.4, startAt: ${now - 48 * H}, resetsAt: ${now + 72 * H}, active: true}], "Usage now")`,
].join("\n")
const dashboard = [
  'root = Stack([m, c, k, f])',
  'm = MetricsRow([{label: "Spend", value: "€4,200", change: "+12% on last week"}, {label: "Clicks", value: "18,400"}])',
  'c = Chart("Spend by week", "bar", ["W1", "W2", "W3"], [{name: "Search", values: [1200, 1500, 1500]}, {name: "Social", values: [300, 900, 400]}])',
  'k = Cards([{title: "Hotel Lune", body: "Near the river", meta: "€180 a night"}, {title: "Hotel Soleil"}])',
  'f = Form("Plan the trip", [{label: "City", kind: "text", placeholder: "Paris"}, {label: "Nights", kind: "number"}, {label: "Room", kind: "select", options: ["Single", "Double"]}])',
].join("\n")
const fence = (body: string) => "```openui\n" + body + "\n```"

function draw(source: string, streaming = false): string {
  return renderToStaticMarkup(createElement(TooltipProvider, null, createElement(AnswerSpec, { source, streaming })))
}

describe("splitAnswer", () => {
  it("keeps an answer with no block as one markdown part", () => {
    expect(splitAnswer("Hello **there**")).toEqual([{ kind: "md", text: "Hello **there**" }])
  })
  it("cuts a closed block out as UI, with the text around it", () => {
    const parts = splitAnswer("Here it is:\n" + fence(usage) + "\nDone.")
    expect(parts.map((p) => p.kind)).toEqual(["md", "ui", "md"])
    expect(parts[1]).toEqual({ kind: "ui", source: usage, streaming: false })
  })
  it("draws a block still being written only while the reply streams", () => {
    const md = "Your usage:\n```openui\nroot = Stack([t])\n"
    expect(splitAnswer(md, true)).toEqual([{ kind: "md", text: "Your usage:\n" }, { kind: "ui", source: "root = Stack([t])\n", streaming: true }])
    expect(splitAnswer(md, false)).toEqual([{ kind: "md", text: md }])
  })
  it("leaves a closed block that does not parse as code", () => {
    expect(splitAnswer(fence("{not openui")).map((p) => p.kind)).toEqual(["md"])
    expect(splitAnswer(fence('root = Stack([r])\nr = Rocket("x")')).map((p) => p.kind)).toEqual(["md"])
    expect(splitAnswer(fence("root = Stack([t])"), true).map((p) => p.kind)).toEqual(["md"])
  })
  it("does not touch other code blocks", () => {
    expect(splitAnswer("```json\n{\"root\":\"s\"}\n```", true).map((p) => p.kind)).toEqual(["md"])
  })
})

describe("parsesCleanly", () => {
  it("takes the five parts with the right arguments", () => {
    expect(parsesCleanly(usage)).toBe(true)
    expect(parsesCleanly(dashboard)).toBe(true)
  })
  it("refuses a part not in the library, wrong arguments or a missing name", () => {
    expect(parsesCleanly('root = Stack([r])\nr = Rocket("x")')).toBe(false)
    expect(parsesCleanly("root = Stack([t])\nt = Text(3)")).toBe(false)
    expect(parsesCleanly('root = Stack([c])\nc = Chart("T", "pie", ["a"], [{name: "s", values: [1]}])')).toBe(false)
    expect(parsesCleanly("root = Stack([t])")).toBe(false)
    expect(parsesCleanly("")).toBe(false)
  })
})

describe("AnswerSpec", () => {
  it("draws the Hub usage meter and the text", () => {
    const html = draw(usage)
    expect(html).toContain('data-shell="answer-spec"')
    expect(html).toContain("Claude is at 40% of this week.")
    expect(html).toContain("Usage now")
    expect(html).toContain("Claude, this week")
  })
  it("draws metrics, a chart with its table switch, cards and a form shown only", () => {
    const html = draw(dashboard)
    expect(html).toContain('data-slot="metrics-row"')
    expect(html).toContain("€4,200")
    expect(html).toContain('data-view-name="answer-chart"')
    expect(html).toContain("Highest: W2 (Search), 1,500")
    expect(html).toContain('aria-label="W2, Social: 900"')
    expect(html).toContain("Show as table")
    expect(html).toContain('data-slot="answer-card"')
    expect(html).toContain("€180 a night")
    expect(html).toContain('data-slot="answer-form"')
    expect(html).toMatch(/<select name="f2" disabled=""/)
    expect(html).toMatch(/<button type="submit" disabled=""/)
  })
  it("draws a line chart as one line per series and matches the view switch icon to the chart kind", () => {
    const barHtml = draw(dashboard)
    expect(barHtml).toContain("lucide-chart-column")
    const html = draw('root = Stack([c])\nc = Chart("Visits", "line", ["Mon", "Tue", "Wed"], [{name: "Site", values: [3, 5, 4]}], "Visits peak on Tuesday")')
    expect(html).toContain('data-slot="chart-lines"')
    expect(html).toContain("lucide-chart-line")
    expect(html).toContain("Visits peak on Tuesday")
    expect(html.match(/<polyline/g)).toHaveLength(1)
  })
  it("draws a visible dot for a single-value line chart", () => {
    const html = draw('root = Stack([c])\nc = Chart("Today", "line", ["Mon"], [{name: "Visits", values: [7]}])')
    expect(html).toContain('data-slot="chart-lines"')
    expect(html).toContain('data-slot="chart-dot"')
    expect(html).toContain('stroke-linecap="round"')
    expect(html).not.toContain("<polyline")
  })
  it("draws what has arrived of a block still streaming", () => {
    const html = draw('root = Stack([t, u])\nt = Text("First line")\n', true)
    expect(html).toContain("First line")
    expect(html).toContain('aria-busy="true"')
  })
})

// The finance dashboard of openui.com's demos, as one block (#3081 review).
const finance = [
  'root = Stack([m, c, k])',
  'm = MetricsRow([{label: "Revenue", value: "€48,000", change: "+8% on last month"}, {label: "Costs", value: "€31,500"}, {label: "Cash", value: "€22,100"}])',
  'c = Chart("Revenue and costs by month", "line", ["Jan", "Feb", "Mar"], [{name: "Revenue", values: [41000, 44500, 48000]}, {name: "Costs", values: [30000, 30800, 31500]}])',
  'k = Cards([{title: "Largest cost", body: "Payroll", meta: "€19,000"}, {title: "Unpaid invoices", meta: "€6,400"}])',
].join("\n")

describe("ChatMarkdown", () => {
  async function reply(md: string, streaming: boolean): Promise<string> {
    const { default: ChatMarkdown } = await import("../src/hub/shell/ChatMarkdown")
    return renderToStaticMarkup(createElement(TooltipProvider, null, createElement(ChatMarkdown, { md, streaming })))
  }

  it("draws a finance dashboard as one block: metrics, chart and cards together", async () => {
    const md = "Here is March:\n\n" + fence(finance) + "\n\nCosts grew slower than revenue."
    expect(splitAnswer(md).filter((p) => p.kind === "ui")).toHaveLength(1)
    const html = await reply(md, false)
    expect(html.match(/data-shell="answer-spec"/g)).toHaveLength(1)
    const block = html.slice(html.indexOf('data-shell="answer-spec"'))
    expect(block).toContain('data-slot="metrics-row"')
    expect(block).toContain('data-view-name="answer-chart"')
    expect(block).toContain('data-slot="answer-card"')
    expect(html.indexOf("€48,000")).toBeLessThan(html.indexOf("Payroll"))
  })

  it("never shows the block as code while it streams in, then draws it", async () => {
    const md = "Here is March:\n\n" + fence(finance) + "\n\nCosts grew slower than revenue."
    const start = md.indexOf("```")
    for (let n = start; n <= md.length; n++) {
      const html = await reply(md.slice(0, n), n < md.length)
      expect(html, `at ${n} chars`).not.toContain("```")
      expect(html, `at ${n} chars`).not.toContain("openui")
      expect(html, `at ${n} chars`).not.toContain("root =")
      expect(html, `at ${n} chars`).not.toContain("<pre")
    }
    expect(await reply(md, false)).toContain('data-slot="metrics-row"')
  })

  it("draws the block of an answer with Hub parts, between its text", async () => {
    const { default: ChatMarkdown } = await import("../src/hub/shell/ChatMarkdown")
    const md = "Here is your usage:\n\n" + fence(usage) + "\n\nAsk me to switch account."
    const html = renderToStaticMarkup(createElement(TooltipProvider, null, createElement(ChatMarkdown, { md, streaming: false })))
    expect(html).toContain('data-shell="answer-spec"')
    expect(html).toContain("Here is your usage")
    expect(html).toContain("Ask me to switch account.")
    expect(html).not.toContain("openui")
  })
})

// Step 2 parts (#3081): Table, Row, cards with pictures and a button. Invented data.
const finance2 = [
  'root = Stack([m, r])',
  'm = MetricsRow([{label: "Revenue", value: "€48,000"}, {label: "Costs", value: "€31,500"}])',
  'r = Row([c, t])',
  'c = Chart("Revenue by month", "bar", ["Jan", "Feb", "Mar"], [{name: "Revenue", values: [41000, 44500, 48000]}])',
  't = Table("Largest costs", ["Cost", "March", "Share"], [["Payroll", 19000, "60%"], ["Rent", 4500, "14%"]], "Payroll is most of it")',
].join("\n")
const hotels = [
  'root = Stack([k])',
  'k = Cards([{title: "Hotel Lune", meta: "€180 a night", image: "https://example.com/lune.jpg", button: "Book"}, {title: "Hotel Soleil", image: "javascript:alert(1)"}, {title: "Hotel Rive", image: "http://example.com/rive.jpg"}])',
].join("\n")

describe("Step 2 parts", () => {
  it("parses a dashboard with a Row of a chart and a table, and cards with pictures", () => {
    expect(parsesCleanly(finance2)).toBe(true)
    expect(parsesCleanly(hotels)).toBe(true)
    expect(parsesCleanly('root = Stack([t])\nt = Table("T", ["a"], "not rows")')).toBe(false)
  })
  it("draws the dashboard as one block: metrics, then chart and table side by side", async () => {
    const { default: ChatMarkdown } = await import("../src/hub/shell/ChatMarkdown")
    const md = "March:\n\n" + fence(finance2) + "\n\nCosts held."
    expect(splitAnswer(md).filter((p) => p.kind === "ui")).toHaveLength(1)
    const html = renderToStaticMarkup(createElement(TooltipProvider, null, createElement(ChatMarkdown, { md, streaming: false })))
    expect(html.match(/data-shell="answer-spec"/g)).toHaveLength(1)
    const row = html.slice(html.indexOf('data-slot="answer-row"'))
    expect(row).toContain('data-view-name="answer-chart"')
    expect(row).toContain('data-slot="answer-table"')
    expect(row).toContain("<th scope=\"col\" class=\"py-1.5 pr-4 font-normal\">Share</th>")
    expect(row).toContain("19,000")
    expect(row).toContain("Payroll is most of it")
  })
  it("draws only https pictures on cards, and a card button disabled where there is no send", () => {
    const html = draw(hotels)
    expect(html.match(/data-slot="answer-card-image"/g)).toHaveLength(1)
    expect(html).toContain('src="https://example.com/lune.jpg"')
    expect(html).toContain('alt="Hotel Lune"')
    expect(html).not.toContain("javascript:")
    expect(html).not.toContain("http://example.com")
    expect(html).toMatch(/<button type="button" disabled=""[^>]*>Book<\/button>/)
  })
  it("never shows the new parts as code while they stream in", async () => {
    const { default: ChatMarkdown } = await import("../src/hub/shell/ChatMarkdown")
    const both = finance2.replace("root = Stack([m, r])", "root = Stack([m, r, k])") + "\n" + hotels.split("\n")[1]
    expect(parsesCleanly(both)).toBe(true)
    const md = "Here:\n\n" + fence(both) + "\n\nDone."
    const start = md.indexOf("```")
    for (let n = start; n <= md.length; n += 3) {
      const html = renderToStaticMarkup(createElement(TooltipProvider, null, createElement(ChatMarkdown, { md: md.slice(0, n), streaming: n < md.length })))
      expect(html, `at ${n} chars`).not.toContain("```")
      expect(html, `at ${n} chars`).not.toContain("root =")
      expect(html, `at ${n} chars`).not.toContain("<pre")
    }
  })
})
