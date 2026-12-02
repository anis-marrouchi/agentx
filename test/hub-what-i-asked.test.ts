// "What I asked" in the Hub chat (#2724): an icon button on every answer
// opens the recap of the question it replies to and his full words.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { ChatTurn, askedBefore, askedView } from "../src/hub/pages/ShellPage"
import { TooltipProvider } from "../src/hub/ui"
import { ICON_NAMES } from "../src/hub/ui/icons"
import { SUMMARY_PROMPT } from "../src/calls/service"

type Msg = { seq: number; role: "user" | "assistant"; content: string; status: "pending" | "done" | "error"; recap?: string }
const wrap = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(TooltipProvider, null, el))
const LONG = "Look at this morning's release\nand tell me why the dashboard went down."

describe("What I asked", () => {
  it("is on every finished answer, not only the last one", () => {
    const asked = { content: "Status?", recap: "Status?" }
    const older = wrap(createElement(ChatTurn, { m: { seq: 2, role: "assistant", content: "Fine", status: "done" }, asked }))
    expect(older).toContain('data-shell="what-i-asked"')
    expect(older).toContain(">What I asked</span>")
    expect(older).not.toContain('aria-label="Copy"')
    const last = wrap(createElement(ChatTurn, { m: { seq: 4, role: "assistant", content: "Fine", status: "done" }, asked, last: true }))
    // Next to Copy, in the same action row.
    expect(last).toMatch(/data-shell="actions"[\s\S]*aria-label="Copy"[\s\S]*data-shell="what-i-asked"/)
  })

  it("waits for the answer, and is never on a question", () => {
    const asked = { content: "Status?" }
    expect(wrap(createElement(ChatTurn, { m: { seq: 2, role: "assistant", content: "", status: "pending" }, asked }))).not.toContain("what-i-asked")
    expect(wrap(createElement(ChatTurn, { m: { seq: 2, role: "assistant", content: "boom", status: "error" }, asked }))).not.toContain("what-i-asked")
    expect(wrap(createElement(ChatTurn, { m: { seq: 1, role: "user", content: "Status?", status: "done" }, asked }))).not.toContain("what-i-asked")
  })

  it("uses an icon the Hub has", () => {
    expect(ICON_NAMES).toContain("message-square-quote")
  })

  it("finds the question each answer replies to", () => {
    const ms: Msg[] = [
      { seq: 0, role: "user", content: "First?", status: "done", recap: "First?" },
      { seq: 1, role: "assistant", content: "One", status: "done" },
      { seq: 2, role: "user", content: LONG, status: "done", recap: "Why the dashboard went down" },
      { seq: 3, role: "assistant", content: "Two", status: "done" },
    ]
    expect(askedBefore(ms, 1)?.seq).toBe(0)
    expect(askedBefore(ms, 3)?.recap).toBe("Why the dashboard went down")
    expect(askedBefore(ms, 0)).toBeNull()
  })

  it("has nothing for an answer to the daemon's own call prompt", () => {
    const ms: Msg[] = [
      { seq: 0, role: "user", content: SUMMARY_PROMPT, status: "done" },
      { seq: 1, role: "assistant", content: "Summary", status: "done" },
    ]
    expect(askedBefore(ms, 1)).toBeNull()
  })

  it("shows the recap on top and the full words below", () => {
    expect(askedView({ content: LONG, recap: "Why the dashboard went down" })).toEqual({ recap: "Why the dashboard went down", words: LONG })
  })

  it("shows a short request once", () => {
    expect(askedView({ content: "Status?", recap: "Status?" })).toEqual({ recap: "Status?", words: null })
  })

  it("shows the first line of a turn with no recap (stored before it, or still being made)", () => {
    expect(askedView({ content: LONG })).toEqual({ recap: "Look at this morning's release", words: LONG })
  })
})
