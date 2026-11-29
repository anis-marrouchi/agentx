import { describe, it, expect } from "vitest"
import Database from "better-sqlite3"
import {
  UNSOURCED_FIGURE_PROMPT, UNSOURCED_FIGURE_RULE, figuresIn, judgeFigures, recordUnsourcedFigure, refsIn, unsourcedFigureCounts,
} from "../src/gates/unsourced-figure"
import { talkSystemPrompt } from "../src/voice/talk"

// #2646: every figure comes from a tool call this turn with its source
// named, or is labelled a guess. Week 1 logs a warn row, nothing else.

describe("figuresIn", () => {
  it("finds counts, percents, dates and versions", () => {
    expect(figuresIn("We are 60% done, 3 of 5 parts, due 29 Nov, on 0.325.0.")).toEqual(["60%", "3", "5", "29", "0.325.0"])
  })
  it("skips refs, ids, shas, links, code and list markers", () => {
    const text = "1. See #2467, !12, PR 40, HA-011, claim C7, rule R4, p0, req-01M8KA85, 7ecceefd, `v=3` and https://x.io/a/9."
    expect(figuresIn(text)).toEqual([])
  })
})

describe("judgeFigures", () => {
  const hakim = "Harmony is about 70 percent through and we have spent 40 dollars of the 120 budget."
  it("flags a figure with no tool call, no source and no guess label", () => {
    expect(judgeFigures("Harmony is 70% through and 40 of 120 dollars are spent.", 0)).toEqual({ flag: true, figures: ["70%", "40", "120"] })
    expect(judgeFigures(hakim, 0).flag).toBe(true)
  })
  it("passes when the turn made a tool call", () => {
    expect(judgeFigures("3 requests are open.", 1).flag).toBe(false)
  })
  it("passes a named source or a guess label", () => {
    expect(judgeFigures("3 requests are open, from the requests table.", 0).flag).toBe(false)
    expect(judgeFigures("5 of 9 boxes are ticked, from gh #2467.", 0).flag).toBe(false)
    expect(judgeFigures("~ 40 dollars spent, estimate, not checked.", 0).flag).toBe(false)
  })
  it("treats a spoken issue number as a ref, in the same line or named earlier in the talk", () => {
    // From the 29 Nov replay: speech drops the "#".
    expect(refsIn("Harmony issue 2467 and PR 40, ticket number 12, #9")).toEqual(["2467", "40", "12", "9"])
    expect(judgeFigures("Issue 2467: I'd have to check where 2467 sits.", 0).flag).toBe(false)
    expect(judgeFigures("I'd have to check where 2467 sits.", 0).flag).toBe(true)
    expect(judgeFigures("I'd have to check where 2467 sits.", 0, new Set(["2467"])).flag).toBe(false)
    expect(judgeFigures("2467 is 70% done.", 0, new Set(["2467"]))).toEqual({ flag: true, figures: ["70%"] })
  })
  it("passes text with no figure", () => {
    expect(judgeFigures("Issue #2467 waits on Hakim's review.", 0)).toEqual({ flag: false, figures: [] })
  })
})

describe("prompts carry the rule", () => {
  it("talk system prompt", () => {
    expect(talkSystemPrompt({ persona: "You are Hakim." } as any, "Anis")).toContain(UNSOURCED_FIGURE_PROMPT)
  })
})

describe("guardrail_decisions rows and counts", () => {
  const db = new Database(":memory:")
  db.exec(`CREATE TABLE guardrail_decisions (
    id TEXT PRIMARY KEY, ts INTEGER NOT NULL, agent_id TEXT, task_id TEXT, tool TEXT NOT NULL, command TEXT,
    resolved_target TEXT, matched_rule TEXT, verdict TEXT NOT NULL, effective_action TEXT NOT NULL, mode TEXT,
    severity TEXT, approver TEXT, ms INTEGER)`)

  it("writes warn rows and counts them per agent per day", () => {
    recordUnsourcedFigure({ agentId: "pm-agent", surface: "talk", where: "talk-1", figures: ["70%", "40"] }, db)
    recordUnsourcedFigure({ agentId: "pm-agent", surface: "reply", taskId: "t1", where: "telegram", figures: ["3"] }, db)
    recordUnsourcedFigure({ agentId: "secretary-agent", surface: "talk", where: "talk-1", figures: ["120"] }, db)
    const row = db.prepare("SELECT * FROM guardrail_decisions WHERE tool = 'talk' AND agent_id = 'pm-agent'").get() as any
    expect(row).toMatchObject({ matched_rule: UNSOURCED_FIGURE_RULE, verdict: "warn", effective_action: "allow", command: "figures: 70%, 40" })
    const today = new Date().toISOString().slice(0, 10)
    expect(unsourcedFigureCounts(db, 0)).toEqual([
      { day: today, agentId: "pm-agent", flags: 2 },
      { day: today, agentId: "secretary-agent", flags: 1 },
    ])
  })
  it("never throws on a failed write", () => {
    const closed = new Database(":memory:")
    expect(() => recordUnsourcedFigure({ agentId: "a", surface: "reply", figures: ["1"] }, closed)).not.toThrow()
  })
})

describe("quality report section", () => {
  it("reads counts from a store file and renders them in text and markdown", async () => {
    const { mkdtempSync, rmSync } = await import("fs")
    const { tmpdir } = await import("os")
    const { join } = await import("path")
    const { readUnsourcedFigureCounts } = await import("../src/gates/unsourced-figure")
    const { buildReport, renderReport, renderMarkdown } = await import("../src/quality/report")
    const dir = mkdtempSync(join(tmpdir(), "nsnn-"))
    try {
      const path = join(dir, "db.sqlite")
      expect(readUnsourcedFigureCounts(path, 0)).toBeNull()
      const file = new Database(path)
      file.exec(`CREATE TABLE guardrail_decisions (
        id TEXT PRIMARY KEY, ts INTEGER NOT NULL, agent_id TEXT, task_id TEXT, tool TEXT NOT NULL, command TEXT,
        resolved_target TEXT, matched_rule TEXT, verdict TEXT NOT NULL, effective_action TEXT NOT NULL, mode TEXT,
        severity TEXT, approver TEXT, ms INTEGER)`)
      recordUnsourcedFigure({ agentId: "secretary-agent", surface: "talk", figures: ["235"] }, file)
      file.close()
      const rows = readUnsourcedFigureCounts(path, 0)!
      expect(rows).toHaveLength(1)
      const report = buildReport([], { repo: "o/r", since: "2026-11-23", until: "2026-11-29" })
      report.unsourcedFigures = rows
      expect(renderReport(report)).toContain(`${rows[0].day} secretary-agent: 1`)
      expect(renderMarkdown(report)).toContain("**No source, no number")
      report.unsourcedFigures = []
      expect(renderReport(report)).toContain("none in this window")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
