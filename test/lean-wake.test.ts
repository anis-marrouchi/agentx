import { describe, it, expect } from "vitest"
import { FULL_RUN_MARK, leanWakeNote, leanWakeNoteFor, wantsFullRun } from "../src/jobs/lean-wake"
import { toDeclaration } from "../src/jobs/run-state-ledger"
import { jobStateInText } from "../src/agents/run-state"
import { sameModel } from "../src/agents/session-model"

const T0 = Date.UTC(2026, 11, 10, 10, 0, 0)
const same = sameModel

describe("lean job wakes (#2891 cut 2)", () => {
  it("only a job wake on its table row's model gets the lean line", () => {
    const row = "claude-sonnet-5-5"
    expect(leanWakeNoteFor({ wakeKind: "job", rowModel: row, turnModel: row, same })).toBe(leanWakeNote(row))
    // No row: the agent's own model, no line.
    expect(leanWakeNoteFor({ wakeKind: "job", rowModel: undefined, turnModel: "claude-opus-5-5", same })).toBeUndefined()
    // An edge upgrade or a warm resume kept the run on another model.
    expect(leanWakeNoteFor({ wakeKind: "job", rowModel: row, turnModel: "claude-opus-5-5", same })).toBeUndefined()
    // The hand-over itself, and other wakes, never.
    expect(leanWakeNoteFor({ wakeKind: "job-full", rowModel: row, turnModel: row, same })).toBeUndefined()
    expect(leanWakeNoteFor({ wakeKind: "plan-nudge", rowModel: row, turnModel: row, same })).toBeUndefined()
    expect(leanWakeNoteFor({ wakeKind: undefined, rowModel: row, turnModel: row, same })).toBeUndefined()
  })

  it("the line says how to hand over, with the mark the daemon reads", () => {
    const note = leanWakeNote("claude-sonnet-5-5")
    expect(note).toContain("[Lean wake]")
    expect(note).toContain(`State: continue — <what is left> ${FULL_RUN_MARK}`)
    expect(wantsFullRun(note)).toBe(true)
  })

  it("reads the mark in a state line, in any case, and nowhere else", () => {
    expect(wantsFullRun("write the fix [Full Run]")).toBe(true)
    expect(wantsFullRun("write the fix, full run later")).toBe(false)
    expect(wantsFullRun(null)).toBe(false)
  })

  it("a hand-over state wakes the job now, whatever time it names; other continues keep theirs", () => {
    const handOver = jobStateInText("Checked it.\n\nState: continue — write the fix for the parser [full run]")
    expect(handOver).toMatchObject({ state: "continue" })
    const d = toDeclaration(handOver as any, T0)
    expect(d).toMatchObject({ state: "continue", wakeAt: T0 })
    expect(wantsFullRun((d as any).note)).toBe(true)
    expect(toDeclaration({ state: "continue", left: "fix [full run]", when: "2026-12-10T15:00:00Z" }, T0)).toMatchObject({ wakeAt: T0 })
    expect(toDeclaration({ state: "continue", left: "fix", when: "2026-12-10T15:00:00Z" }, T0)).toMatchObject({ wakeAt: Date.UTC(2026, 11, 10, 15, 0, 0) })
  })
})
