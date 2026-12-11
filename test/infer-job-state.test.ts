import { describe, it, expect, vi } from "vitest"
import { INFER_MODEL, INFER_OPTIONS, inferJobState, INFERRED_MARK } from "../src/agents/infer-job-state"
import { inferredDeclaration, recordRunState } from "../src/jobs/run-state-ledger"

// The default call, offline: which provider it asks for and with what options.
const providerCalls: Array<{ name: unknown; opts: Record<string, unknown> }> = []
vi.mock("../src/agent/providers", () => ({
  createProvider: (name: unknown) => ({
    generate: async (_messages: unknown, opts: Record<string, unknown>) => {
      providerCalls.push({ name, opts })
      return { content: "State: done — PR #12 merged" }
    },
  }),
}))

describe("a job's state read from the run's own answer (#3264)", () => {
  it("is a small model", () => {
    expect(INFER_MODEL).toMatch(/haiku/)
  })

  it("calls the model bare and without thinking, like the other one-line judgments", () => {
    expect(INFER_OPTIONS).toMatchObject({ model: INFER_MODEL, maxTokens: 200, bare: true, noThinking: true })
  })

  it("goes through the claude-code provider, which honours bare and noThinking, not the Messages API one", async () => {
    providerCalls.length = 0
    expect(await inferJobState("Merged #12.", [])).toEqual({ state: "done", proof: "PR #12 merged" })
    expect(providerCalls).toHaveLength(1)
    expect(providerCalls[0].name).toBe("claude-code")
    expect(providerCalls[0].opts).toMatchObject({ bare: true, noThinking: true, model: INFER_MODEL })
    expect(providerCalls[0].opts.abortSignal).toBeInstanceOf(AbortSignal)
  })

  it("sends only the answer and the tools, and reads the one line back", async () => {
    const calls: Array<{ system: string; user: string }> = []
    const s = await inferJobState("Merged #12. Live on 0.4.1.", ["Bash", "gh_pr_merge"], async (system, user) => {
      calls.push({ system, user })
      return "State: done — #12 merged, live on 0.4.1"
    })
    expect(s).toEqual({ state: "done", proof: "#12 merged, live on 0.4.1" })
    expect(calls).toHaveLength(1)
    expect(calls[0].user).toBe("Tools called: Bash, gh_pr_merge\n\nLast answer:\nMerged #12. Live on 0.4.1.")
  })

  it("gives no state when the model cannot tell", async () => {
    expect(await inferJobState("Looked at it.", [], async () => "UNKNOWN")).toBeNull()
    expect(await inferJobState("Looked at it.", [], async () => "I am not sure.")).toBeNull()
  })

  it("makes no call for an empty answer", async () => {
    let called = false
    expect(await inferJobState("  ", [], async () => { called = true; return "State: done — x" })).toBeNull()
    expect(called).toBe(false)
  })

  it("keeps the end of a long answer, where the outcome is", async () => {
    let user = ""
    await inferJobState(`${"x".repeat(5000)}END`, [], async (_s, u) => { user = u; return "UNKNOWN" })
    expect(user.endsWith("END")).toBe(true)
    expect(user.length).toBeLessThan(4100)
  })
})

describe("an inferred state on the job row", () => {
  it("carries the mark in its text, and keeps the waiter's name as it is", () => {
    expect(inferredDeclaration({ state: "done", proof: "PR #9" })).toEqual({ state: "done", proof: `${INFERRED_MARK} PR #9` })
    expect(inferredDeclaration({ state: "continue", wakeAt: 5, note: "docs" })).toEqual({ state: "continue", wakeAt: 5, note: `${INFERRED_MARK} docs` })
    expect(inferredDeclaration({ state: "waiting", on: "devops", until: 5 })).toEqual({ state: "waiting", on: "devops", until: 5, note: INFERRED_MARK })
    expect(inferredDeclaration({ state: "blocked", why: "no key" })).toEqual({ state: "blocked", why: `${INFERRED_MARK} no key` })
  })

  it("is written marked; a stated one is written as it is", () => {
    const declared: unknown[] = []
    const store = {
      byRun: () => ({ id: "job-1" }) as any,
      declare: (_id: string, d: unknown) => { declared.push(d); return true },
      markStateAsked: () => {}, markStalled: () => true, markRequesterTold: () => {},
    }
    recordRunState(store as any, ["r1"], { kind: "stated", state: { state: "blocked", why: "no key" }, inferred: true }, 0)
    recordRunState(store as any, ["r1"], { kind: "stated", state: { state: "blocked", why: "no key" } }, 0)
    expect(declared).toEqual([{ state: "blocked", why: `${INFERRED_MARK} no key` }, { state: "blocked", why: "no key" }])
  })
})
