import { describe, it, expect } from "vitest"
import Database from "better-sqlite3"
import {
  promptRefs, proposeForCron, cronProposals, proposalId, gitHubReposOf, proposalLine, PROPOSAL_REFS_MAX,
} from "../src/events/cron-proposals"
import { ListenerStore } from "../src/events/listeners"
import { matchesFilters } from "../src/events/subscriptions"
import type { EventEnvelope } from "../src/events/envelope"

const cron = (id: string, prompt: string, extra: Record<string, unknown> = {}) => ({
  id, agent: "pm-agent", schedule: "0 9 * * *", enabled: false, prompt, ...extra,
})

describe("promptRefs (#3194 PR 7)", () => {
  it("reads exact issue and MR refs and lower-cases them", () => {
    const r = promptRefs("Check noqta/noqta#872 and wa-crm/pipeline!161, then Noqta/Noqta#350.")
    expect(r.issues).toEqual(["noqta/noqta#872", "noqta/noqta#350"])
    expect(r.mrs).toEqual(["wa-crm/pipeline!161"])
  })

  it("reads GitLab URLs in the ref form the event log writes", () => {
    const r = promptRefs("see https://gitlab.noqta.tn/ksi/int.ksi.tn/-/issues/581 and https://gitlab.noqta.tn/noqta/web/-/merge_requests/12")
    expect(r.issues).toEqual(["ksi/int.ksi.tn#581"])
    expect(r.mrs).toEqual(["noqta/web!12"])
  })

  it("keeps GitHub refs apart: by URL and by a routed repo name", () => {
    const gh = gitHubReposOf([{ repo: "anis-marrouchi/agentx" }, { repo: "*" }])
    const r = promptRefs("PR https://github.com/anis-marrouchi/agentx/pull/3315 and anis-marrouchi/agentx#2046", gh)
    expect(r.github).toEqual(["anis-marrouchi/agentx#3315", "anis-marrouchi/agentx#2046"])
    expect(r.issues).toEqual([])
  })

  it("does not take a bare #number or a one-segment name as a ref", () => {
    const r = promptRefs("issue #12 and wa-crm-pipeline!161")
    expect(r.issues).toEqual([])
    expect(r.mrs).toEqual([])
    expect(r.bare).toBe(true)
  })

  it("reads whole hand-off ids only", () => {
    expect(promptRefs("waiting on dlg-mxi53k37-fbfb7695.").handoffs).toEqual(["dlg-mxi53k37-fbfb7695"])
    expect(promptRefs("waiting on dlg-mxi53k37").handoffs).toEqual([])
  })
})

describe("proposeForCron (#3194 PR 7)", () => {
  it("proposes a wake listener on the refs the prompt names", () => {
    const p = proposeForCron(cron("noqta-872-calendar-check", "noqta/noqta#872 check: is noqta/web!161 merged?"))
    expect(p.listener).toMatchObject({
      id: "cron:noqta-872-calendar-check",
      kinds: ["issue.commented", "issue.labeled", "mr.commented", "mr.labeled"],
      refs: ["noqta/noqta#872", "noqta/web!161"],
      delivery: "wake",
    })
    expect(p.listener!.why).toContain("noqta-872-calendar-check")
  })

  it("adds handoff.answered for a hand-off id", () => {
    const p = proposeForCron(cron("c", "follow up dlg-mxi53k37-fbfb7695"))
    expect(p.listener).toMatchObject({ kinds: ["handoff.answered"], refs: ["dlg-mxi53k37-fbfb7695"] })
    expect(p.reason).toContain("only once")
  })

  it("listens to comments and reviews on a GitHub ref (#3881)", () => {
    const p = proposeForCron(cron("gh", "https://github.com/o/r/pull/1"))
    expect(p.listener).toMatchObject({ kinds: ["issue.commented", "pr.commented", "pr.reviewed"], refs: ["o/r#1"] })
    expect(p.reason).toContain("comment or review")
  })

  it("caps the refs and says how many were left out", () => {
    const prompt = Array.from({ length: PROPOSAL_REFS_MAX + 2 }, (_, i) => `g/p#${i + 1}`).join(" ")
    const p = proposeForCron(cron("c", prompt))
    expect(p.listener!.refs).toHaveLength(PROPOSAL_REFS_MAX)
    expect(p.reason).toContain("2 more refs left out")
  })

  it("gives no listener, with the reason, when nothing fits", () => {
    expect(proposeForCron(cron("digest", "Compile the daily brief.")).reason).toMatch(/no issue, merge request or hand-off/)
    expect(proposeForCron(cron("bare", "look at #12")).reason).toMatch(/bare #number/)
    expect(proposeForCron(cron("sh", "x", { command: "echo g/p#1" })).reason).toMatch(/script/)
    for (const id of ["digest", "bare"]) expect(proposeForCron(cron(id, "")).listener).toBeNull()
  })

  it("makes an id agentx_listen accepts", () => {
    expect(proposalId("Once-2026-11-23T18:00 Coder")).toBe("cron:once-2026-11-23t18:00-coder")
    expect(proposalId("x".repeat(100))).toHaveLength(64)
  })
})

describe("cronProposals (#3194 PR 7)", () => {
  const crons = [
    cron("b-digest", "daily brief"),
    cron("a-watch", "watch g/p#1"),
    cron("other", "g/p#2", { agent: "coder-agent" }),
    cron("one-time", "g/p#3", { runAt: "2026-12-11T09:00:00Z" }),
    cron("retired", "g/p#4", { endedAt: "2026-12-01" }),
  ]

  it("keeps only the agent's own running crons, those with a listener first", () => {
    expect(cronProposals(crons, "pm-agent").map((p) => p.cronId)).toEqual(["a-watch", "b-digest"])
  })

  it("never changes the crons it reads", () => {
    const before = JSON.stringify(crons)
    cronProposals(crons, "pm-agent")
    expect(JSON.stringify(crons)).toBe(before)
  })

  it("prints one line per proposal", () => {
    const [watch, digest] = cronProposals(crons, "pm-agent")
    expect(proposalLine(watch)).toContain("add: id cron:a-watch")
    expect(proposalLine(digest)).toContain("no listener")
  })
})

describe("an adopted proposal (#3194 PR 7)", () => {
  it("is accepted by the listener store and hears its ref only", () => {
    const db = new Database(":memory:")
    const store = new ListenerStore(db, () => 1_000)
    const p = proposeForCron(cron("noqta-872-check", "noqta/noqta#872"))
    const added = store.add("pm-agent", p.listener!)
    expect(added.ok).toBe(true)
    const row = store.list("pm-agent").find((r) => r.id === "cron:noqta-872-check")!
    const ev = (ref: string): EventEnvelope => ({
      id: "event:1", kind: "fact", type: "issue.commented", node: "mac", at: new Date(0).toISOString(), summary: "note", ref,
    } as EventEnvelope)
    expect(matchesFilters(row, ev("noqta/noqta#872"))).toBe(true)
    expect(matchesFilters(row, ev("noqta/noqta#8721"))).toBe(false)
    db.close()
  })

  it("hears the answer of the hand-off it names", () => {
    const db = new Database(":memory:")
    const store = new ListenerStore(db, () => 1_000)
    const p = proposeForCron(cron("handoff-check", "follow up dlg-mxi53k37-fbfb7695"))
    expect(store.add("pm-agent", p.listener!).ok).toBe(true)
    const row = store.list("pm-agent").find((r) => r.id === "cron:handoff-check")!
    const answered = {
      id: "event:2", kind: "fact", type: "handoff.answered", node: "mac", at: new Date(0).toISOString(),
      summary: "answered", ref: "dlg-mxi53k37-fbfb7695",
    } as EventEnvelope
    expect(matchesFilters(row, answered)).toBe(true)
    db.close()
  })
})
