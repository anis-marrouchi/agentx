import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { daemonConfigSchema, ESTIMATE_LEARNING_JOB, ESTIMATE_REPORT_JOB, withLearningJobs } from "../src/daemon/config"
import { JobStore } from "../src/jobs/store"
import { RequestStore } from "../src/requests/store"
import { ensureLabelTables, historyOf, labelRecordOf, learnedOf, undoRules } from "../src/requests/label-store"
import { acceptProposals, estimateReport, learn, narrowShare } from "../src/requests/label-learning"
import type { Labels } from "../src/requests/labels"

// The nightly learning and the weekly report (#3342).

const MIN = 60_000
const DAY = 86_400_000
const T0 = Date.UTC(2030, 0, 14, 8, 0, 0)

let tmp: string
let db: Database.Database
let n = 0

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-learning-"))
  db = new Database(path.join(tmp, "db.sqlite"))
  new RequestStore(db)
  new JobStore(db)
  ensureLabelTables(db)
  n = 0
})
afterEach(() => { db.close(); rmSync(tmp, { recursive: true, force: true }) })

/** Open work with no labels: what came in before this release. */
function open(agentId: string, text: string, at = T0 - MIN) {
  const id = `r${++n}`
  db.prepare("INSERT INTO requests (id, state, channel, chat_id, agent_id, text, created_at, updated_at) VALUES (?, 'in_progress', 'telegram', ?, ?, ?, ?, ?)")
    .run(id, `c${n}`, agentId, text, at, at)
  return id
}

/** Finished work with its record. */
function finished(agentId: string, labels: Labels, active: number, o: { text?: string; closedAt?: number; dueAt?: number; estimate?: number } = {}) {
  const closedAt = o.closedAt ?? T0 - DAY
  const id = open(agentId, o.text ?? "work", closedAt - active * MIN)
  db.prepare("UPDATE requests SET state = 'done', closed_at = ? WHERE id = ?").run(closedAt, id)
  const r = (m: number) => ({ p50: m, p90: m })
  const row: Record<string, unknown> = {
    request_id: id, agent_id: agentId, labels: JSON.stringify(labels), runs: 1, active_minutes: active, elapsed_minutes: active,
    closed_at: closedAt, due_at: o.dueAt ?? null,
    estimate: o.estimate ? JSON.stringify({ on: labels, sample: 5, active: r(o.estimate), elapsed: r(o.estimate) }) : null,
  }
  const cols = db.prepare("PRAGMA table_info(job_durations)").all() as Array<{ name: string; notnull: number; dflt_value: unknown; type: string }>
  for (const c of cols) if (!(c.name in row) && c.notnull && c.dflt_value === null) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 0 : "{}"
  const use = Object.keys(row).filter((k) => cols.some((c) => c.name === k))
  db.prepare(`INSERT INTO job_durations (${use.join(", ")}) VALUES (${use.map(() => "?").join(", ")})`).run(...use.map((k) => row[k]))
  return id
}

describe("the nightly learning", () => {
  it("gives every active agent labels on its open work", () => {
    const a = open("writer", "Write the release post")
    const b = open("builder", "Fix the bug and open a PR")
    const out = learn(db, T0)
    expect(out.labelled).toBe(2)
    expect(out.agents.map((x) => x.agentId)).toEqual(["builder", "writer"])
    expect(labelRecordOf(db, a)).toBeTruthy()
    expect(labelRecordOf(db, b)?.labels.kind).toBe("coding")
  })

  it("learns which label to drop first, per agent", () => {
    for (let i = 0; i < 12; i++) finished("builder", { kind: "coding", project: i % 2 ? "a/x" : "a/y", channel: i % 3 ? "a2a" : "telegram" }, i % 2 ? 200 : 10)
    learn(db, T0)
    const order = learnedOf(db, "builder").dropOrder
    expect(order.indexOf("channel")).toBeLessThan(order.indexOf("project"))
  })

  it("proposes to merge two values that take the same time, and applies it only when accepted; undo takes it back", () => {
    for (let i = 0; i < 8; i++) finished("builder", { project: "a/x" }, 30)
    for (let i = 0; i < 5; i++) finished("builder", { project: "a/y" }, 30)
    for (let i = 0; i < 5; i++) finished("builder", { project: "a/z" }, 300)
    const proposals = learn(db, T0).agents[0].proposals
    expect(proposals.map((p) => p.rule)).toEqual([{ type: "merge", facet: "project", from: "a/y", to: "a/x" }])
    expect(learnedOf(db, "builder").rules.merges).toEqual([])

    expect(acceptProposals(db, [proposals[0].key, "nope"], T0)).toMatchObject({ accepted: [{ key: proposals[0].key }], unknown: ["nope"] })
    const merged = () => historyOf(db, "builder", T0).filter((h) => h.labels.project === "a/x").length
    expect(merged()).toBe(13)
    expect(undoRules(db, "builder")).toBe(true)
    expect(merged()).toBe(8)
  })

  it("proposes to split a value on the word that tells its slow work apart; finished work moves with it, and back", () => {
    for (let i = 0; i < 18; i++) finished("builder", { area: "voice" }, 5, { text: "small fix" })
    for (let i = 0; i < 6; i++) finished("builder", { area: "voice" }, 300, { text: "the phone calls" })
    const split = learn(db, T0).agents[0].proposals.find((p) => p.rule.type === "split")!
    expect(split.rule).toMatchObject({ facet: "area", from: "voice" })
    acceptProposals(db, [split.key], T0)
    const values = () => historyOf(db, "builder", T0).filter((h) => h.labels.area !== "voice").length
    expect(values()).toBe(6)
    undoRules(db, "builder")
    expect(values()).toBe(0)
  })

  it("its number: new work with an estimate narrower than the agent alone", () => {
    const ids = ["one", "two", "three"].map((t) => open("writer", t))
    learn(db, T0)
    const set = (id: string, on: object) => db.prepare("UPDATE job_labels SET estimate = ? WHERE request_id = ?").run(JSON.stringify({ on, sample: 5 }), id)
    set(ids[0], { kind: "content" })
    set(ids[1], {})
    expect(narrowShare(db, T0 - DAY)).toEqual({ narrow: 1, all: 3 })
  })
})

describe("the weekly report", () => {
  it("says per agent what was used, how long it took, what was on time and if the error went down", () => {
    const on: Labels = { kind: "coding" }
    for (const m of [10, 20, 30]) finished("builder", on, m, { estimate: 20, dueAt: T0 - DAY + (m - 20) * MIN })
    finished("builder", on, 5)
    finished("builder", on, 60, { estimate: 20, closedAt: T0 - 9 * DAY })
    const [a] = estimateReport(db, T0, 7)
    expect(a).toMatchObject({
      agentId: "builder", jobs: 4, noEstimate: 1, onTime: { kept: 2, dated: 3 }, error: 0.5, errorBefore: 2,
      combinations: [{ on: "coding", jobs: 3, active: { p50: 20 }, onTime: { kept: 2, dated: 3 } }],
    })
    expect(estimateReport(db, T0, 7, "nobody")).toEqual([])
  })
})

describe("its schedules", () => {
  const base = { node: { id: "node-1", name: "Node" }, agents: { planner: { name: "P", workspace: "/w" } } }
  const jobs = (more: object) => withLearningJobs(daemonConfigSchema.parse({ ...base, ...more }), "agentx").crons
  const on = { requests: { learning: { agent: "planner" } } }

  it("none until an agent is named", () => expect(jobs({})[ESTIMATE_LEARNING_JOB]).toBeUndefined())

  it("wake the agent with a brief that names the goal and the number, in the middle of the calls' quiet hours", () => {
    const crons = jobs({ ...on, calls: { quietHours: { start: "22:00", end: "06:30", timeZone: "Europe/Paris" } } })
    expect(crons[ESTIMATE_LEARNING_JOB]).toMatchObject({ agent: "planner", schedule: "15 2 * * *", timezone: "Europe/Paris" })
    expect(crons[ESTIMATE_REPORT_JOB]).toMatchObject({ agent: "planner", schedule: "0 8 * * 1" })
    for (const id of [ESTIMATE_LEARNING_JOB, ESTIMATE_REPORT_JOB]) {
      expect(crons[id].command).toBeUndefined()
      expect(crons[id].prompt).toContain("anis-marrouchi/agentx#3342")
      expect(crons[id].value?.metric).toBeTruthy()
    }
  })

  it("the shared quiet hours win over the calls' own, and an operator's job of the same id wins", () => {
    expect(jobs({ ...on, quietHours: { start: "00:00", end: "04:00", timeZone: "UTC" } })[ESTIMATE_LEARNING_JOB].schedule).toBe("0 2 * * *")
    const own = { schedule: "0 5 * * *", agent: "planner", prompt: "mine" }
    expect(jobs({ ...on, crons: { [ESTIMATE_LEARNING_JOB]: own } })[ESTIMATE_LEARNING_JOB]).toMatchObject(own)
  })
})
