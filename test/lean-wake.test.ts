import { describe, it, expect } from "vitest"
import { FULL_RUN_MARK, fullKindOf, fullRunHandOver, isFullRunKind, jobHandOver, LEAN_REQUEST_KINDS, leanWakeNote, leanWakeNoteFor, requestHandOver, wantsFullRun, withoutFullRun } from "../src/jobs/lean-wake"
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

describe("job wake hand-over (#2891, after cut 2b)", () => {
  it("only a lean job run hands over; a job-full run that echoes [full run] does not", () => {
    const hand = { content: "State: continue — fix it [full run]" }
    expect(jobHandOver("job", hand)).toMatchObject({ state: "continue" })
    expect(jobHandOver("job-full", hand)).toBeNull()
    expect(jobHandOver("job", { content: "State: continue — check again at 14:00Z" })).toBeNull()
  })
})

describe("lean request wakes (#2891 cut 2b)", () => {
  const row = "claude-sonnet-5-5"
  const ask = "[agentx:plan-nudge id=prm-1 step=2]\nStep 2 of the plan has been quiet for 90 min."

  it("plan-nudge, pr-due, overdue and no-due get the lean line on their row's model; their full runs and other wakes do not", () => {
    expect([...LEAN_REQUEST_KINDS]).toEqual(["plan-nudge", "pr-due", "overdue", "no-due"])
    for (const kind of LEAN_REQUEST_KINDS) {
      expect(leanWakeNoteFor({ wakeKind: kind, rowModel: row, turnModel: row, same })).toBe(leanWakeNote(row))
      expect(leanWakeNoteFor({ wakeKind: kind, rowModel: undefined, turnModel: "claude-opus-5-5", same })).toBeUndefined()
      expect(leanWakeNoteFor({ wakeKind: kind, rowModel: row, turnModel: "claude-opus-5-5", same })).toBeUndefined()
      expect(leanWakeNoteFor({ wakeKind: fullKindOf(kind), rowModel: row, turnModel: row, same })).toBeUndefined()
      expect(isFullRunKind(fullKindOf(kind))).toBe(true)
    }
    for (const kind of ["pickup", "owner-words", "pr-lead", "plan-dispatch", "no-proof", "request-batch"]) {
      expect(leanWakeNoteFor({ wakeKind: kind, rowModel: row, turnModel: row, same })).toBeUndefined()
    }
    expect(isFullRunKind("job-full")).toBe(true)
    expect(isFullRunKind("pickup-full")).toBe(false)
    expect(isFullRunKind("plan-nudge")).toBe(false)
  })

  it("each kind's hand-over starts the same wake again as <kind>-full, with what the check left", () => {
    const res = { content: "CI is red on the PR; the fix needs code.\n\nState: continue — fix the failing test in sweep.ts [full run]" }
    for (const kind of LEAN_REQUEST_KINDS) {
      const full = requestHandOver(kind, ask, res)
      expect(full?.kind).toBe(`${kind}-full`)
      expect(full?.text).toContain("handed it over for a full run")
      expect(full?.text).toContain("What the check left: fix the failing test in sweep.ts")
      expect(full?.text).not.toContain("[full run]")
      // The wake's own words follow, unchanged.
      expect(full?.text.endsWith(ask)).toBe(true)
    }
  })

  it("reads a hand-over given with the tool, not only on the last line", () => {
    const res = { content: "Checked.", jobState: { state: "continue" as const, left: "rebase and fix [full run]" } }
    expect(requestHandOver("pr-due", ask, res)?.kind).toBe("pr-due-full")
  })

  it("no hand-over: another state, no mark, an error, a full run, or a kind that is never lean", () => {
    const hand = { content: "State: continue — fix it [full run]" }
    expect(requestHandOver("plan-nudge", ask, { content: "State: done — CI green, https://x.tld/pr/1" })).toBeNull()
    expect(requestHandOver("plan-nudge", ask, { content: "State: continue — check again at 14:00Z" })).toBeNull()
    expect(requestHandOver("plan-nudge", ask, { content: "State: waiting — on Hakim, until 2026-12-10T16:00Z [full run]" })).toBeNull()
    expect(requestHandOver("plan-nudge", ask, { ...hand, error: "time limit" })).toBeNull()
    expect(requestHandOver("plan-nudge", ask, { content: "No state here, [full run] in the middle.\nDone." })).toBeNull()
    // A full run never hands over again; other wakes never were lean.
    expect(requestHandOver("plan-nudge-full", ask, hand)).toBeNull()
    expect(requestHandOver("pickup", ask, hand)).toBeNull()
    expect(requestHandOver("job", ask, hand)).toBeNull()
    // A stalled mark from the registry falls back to the answer's own line.
    expect(fullRunHandOver({ ...hand, jobState: { state: "stalled" } })).toMatchObject({ state: "continue" })
  })

  it("takes the mark off a note, in any case", () => {
    expect(withoutFullRun("write the fix [Full Run]")).toBe("write the fix")
    expect(withoutFullRun("[full run]")).toBeNull()
    expect(withoutFullRun(null)).toBeNull()
    expect(withoutFullRun("nothing to take")).toBe("nothing to take")
  })
})
