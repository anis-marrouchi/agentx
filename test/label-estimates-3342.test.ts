import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { JobStore } from "../src/jobs/store"
import { RequestStore } from "../src/requests/store"
import { noteIssueLabels, setIssueLabelKeeper } from "../src/channels/issue-labels"
import { combinations, estimateFrom, estimateInWords, learnDropOrder, type HistoryRow } from "../src/requests/label-estimates"
import {
  durationOf, durationsOf, ensureLabelTables, labelLines, labelRecordOf, labelWork, recordDurations, rememberIssueLabels, saveRules, undoRules, learnedOf,
} from "../src/requests/label-store"
import { applyRules, labelsOf, sizeAtArrival, type Labels } from "../src/requests/labels"

// Labels at arrival, estimates from work with the same labels, and the
// record of what finished work took (#3342).

const MIN = 60_000
const HOUR = 60 * MIN
const T0 = Date.UTC(2030, 0, 14, 8, 0, 0)

const rows = (n: number, labels: Labels, active: number, elapsed = active * 2): HistoryRow[] =>
  Array.from({ length: n }, (_, i) => ({ labels, active, elapsed, home: null, closedAt: T0 - i }))

describe("labels", () => {
  const ask = { text: "", channel: "a2a", chatId: "c" }

  it("come from the issue's address, its labels and the words of the ask", () => {
    expect(labelsOf({ ...ask, text: "Build it. Draft PR.", homeLink: "https://github.com/acme/shop/issues/7", requester: "planner", issueLabels: ["area/hub-ui"] }))
      .toEqual({ project: "acme/shop", kind: "coding", area: "hub-ui", requester: "planner", channel: "a2a" })
  })

  it("an ask to review a fix is a review; the doer's own word wins", () => {
    expect(labelsOf({ ...ask, text: "Please review PR 4", issueLabels: ["bug"] }).kind).toBe("review")
    expect(labelsOf({ ...ask, text: "Please review PR 4", work: "writing" }).kind).toBe("content")
  })

  it("what cannot be read is left out", () => {
    const l = labelsOf({ ...ask, text: "hello" })
    expect(l).not.toHaveProperty("kind")
    expect(l).not.toHaveProperty("area")
  })

  it("size: the issue's label, then the minutes said, then earlier work, else none", () => {
    const cuts = { small: 10, medium: 45 }
    expect(sizeAtArrival({ issueLabels: ["diff-XL"], estimateMinutes: 5 }, cuts)).toBe("large")
    expect(sizeAtArrival({ estimateMinutes: 5, earlierMinutes: 300 }, cuts)).toBe("small")
    expect(sizeAtArrival({ earlierMinutes: 30 }, cuts)).toBe("medium")
    expect(sizeAtArrival({}, cuts)).toBeNull()
  })

  it("learned splits apply, then merges", () => {
    const rules = { splits: [{ facet: "area" as const, from: "voice", word: "phone", to: "voice: phone" }], merges: [{ facet: "project" as const, from: "a/b", to: "a/c" }] }
    expect(applyRules({ area: "voice", project: "a/b" }, rules, "the phone rings")).toEqual({ area: "voice: phone", project: "a/c" })
    expect(applyRules({ area: "voice" }, rules, "phones")).toEqual({ area: "voice" })
  })
})

describe("the estimate", () => {
  const want: Labels = { kind: "coding", size: "medium", area: "hub-ui", project: "acme/shop" }
  const less: Labels = { kind: "coding", size: "medium", project: "acme/shop" }

  it("four labels with 3 finished jobs back off to three labels with 7", () => {
    const history = [...rows(3, want, 500), ...rows(4, { ...less, area: "voice" }, 60), ...rows(20, { kind: "ops" }, 5)]
    expect(estimateFrom(history, want)).toMatchObject({ on: less, sample: 7, active: { p50: 60 } })
  })

  it("uses the most specific combination that has enough", () => {
    expect(estimateFrom([...rows(5, want, 90), ...rows(50, less, 10)], want)).toMatchObject({ on: want, sample: 5, active: { p50: 90, p90: 90 } })
  })

  it("each step down: every label, one less each time, agent and kind, the agent alone, then nothing", () => {
    const steps = combinations(want)
    expect(steps.map((s) => Object.keys(s).sort())).toEqual([
      ["area", "kind", "project", "size"], ["kind", "project", "size"], ["kind", "size"], ["kind"], [],
    ])
    for (const on of steps) expect(estimateFrom(rows(5, on, 30), want)).toMatchObject({ on, sample: 5 })
    expect(estimateFrom(rows(4, want, 30), want)).toBeNull()
    expect(estimateInWords(null)).toBe("no estimate yet")
  })

  it("gives typical and slow times, work and ask-to-done, and names what it was read from", () => {
    const history = [10, 20, 30, 40, 50].map((m): HistoryRow => ({ labels: { kind: "coding" }, active: m, elapsed: m * 10, home: null, closedAt: T0 }))
    const e = estimateFrom(history, { kind: "coding" })!
    expect(e).toMatchObject({ active: { p50: 30, p90: 46 }, elapsed: { p50: 300, p90: 460 } })
    expect(estimateInWords(e)).toBe("about 30 min of work, usually done within 7.7 h (from 5 jobs: coding; half are done within 5 h, slow ones take 46 min of work)")
  })

  it("the label that says least about the time is learned as the first to drop", () => {
    const history = [
      ...rows(10, { kind: "coding", project: "a/a", channel: "a2a" }, 10), ...rows(10, { kind: "coding", project: "b/b", channel: "a2a" }, 200),
      ...rows(1, { kind: "coding", channel: "a2a" }, 50),
    ]
    const order = learnDropOrder(history)
    expect(order.at(-1)).toMatchObject({ facet: "project" })
    expect(order[0].change).toBe(0)
  })
})

describe("kept with the work", () => {
  let tmp: string
  let db: Database.Database
  let jobs: JobStore
  let store: RequestStore

  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), "agentx-labels-"))
    db = new Database(path.join(tmp, "db.sqlite"))
    store = new RequestStore(db)
    jobs = new JobStore(db)
    db.exec("CREATE TABLE IF NOT EXISTS task_traces (task_id TEXT PRIMARY KEY, started_at INTEGER, finished_at INTEGER, workflow_id TEXT)")
  })
  afterEach(() => { setIssueLabelKeeper(null); db.close(); rmSync(tmp, { recursive: true, force: true }) })

  function done(id: string, runs: Array<[number, number | null]>, closedAt = T0, askedAt = T0 - 2 * HOUR) {
    db.prepare(
      `INSERT INTO requests (id, state, channel, chat_id, agent_id, text, created_at, updated_at, closed_at, work)
       VALUES (?, 'done', 'a2a', 'c', 'writer', 'x', ?, ?, ?, 'writing')`,
    ).run(id, askedAt, closedAt, closedAt)
    runs.forEach(([from, to], i) => {
      store.link(id, "run", `${id}-${i}`, askedAt)
      db.prepare("INSERT INTO task_traces VALUES (?, ?, ?, NULL)").run(`${id}-${i}`, from, to)
    })
  }

  it("a job is labelled in the call that opens it", () => {
    for (let i = 0; i < 5; i++) done(`d${i}`, [[T0 - HOUR, T0 - HOUR + 20 * MIN]])
    recordDurations(db, T0)
    const id = "job-1"
    jobs.open({ id, door: "a2a", requester: "planner", assignee: "writer", channel: "a2a", chatId: "c", text: "Write a post about the launch", now: T0 })
    expect(labelRecordOf(db, id)).toMatchObject({ labels: { kind: "content", channel: "a2a", requester: "planner" }, estimate: { sample: 5, active: { p50: 20 } } })
    expect(labelLines(db, id)[1]).toContain("about 20 min of work")
  })

  it("an issue's labels are kept when its event comes in, whichever way it is named later", () => {
    setIssueLabelKeeper((home, labels) => rememberIssueLabels(db, home, labels, T0))
    noteIssueLabels("https://github.com/Acme/Shop/issues/7", [{ name: "area/voice" }, { name: "diff-L" }])
    db.prepare(
      `INSERT INTO requests (id, state, channel, chat_id, agent_id, text, created_at, updated_at, home_link)
       VALUES ('j1', 'in_progress', 'a2a', 'c', 'writer', 'do it', ?, ?, 'acme/shop#7')`,
    ).run(T0, T0)
    expect(labelWork(db, "j1", T0)?.labels).toMatchObject({ area: "voice", size: "large", project: "acme/shop" })
  })

  it("records runs, active, elapsed, waiting and minutes per day once the work is done", () => {
    done("two", [[T0 - 110 * MIN, T0 - 100 * MIN], [T0 - 40 * MIN, T0 - 10 * MIN]])
    expect(recordDurations(db, T0)).toBe(1)
    expect(durationOf(db, "two")).toMatchObject({ runs: 2, activeMinutes: 40, elapsedMinutes: 120, waitingMinutes: 60, days: 1 })
    expect(recordDurations(db, T0)).toBe(0)
  })

  it("waits for a run still going, and keeps the record when the request is pruned", () => {
    done("busy", [[T0 - 30 * MIN, null]])
    expect(recordDurations(db, T0)).toBe(0)
    db.prepare("UPDATE task_traces SET finished_at = ? WHERE task_id = 'busy-0'").run(T0)
    expect(recordDurations(db, T0)).toBe(1)
    db.prepare("DELETE FROM requests").run()
    expect(durationOf(db, "busy")).toMatchObject({ activeMinutes: 30 })
  })

  it("splits a run over midnight between its days", () => {
    const midnight = new Date(2030, 0, 15).getTime()
    const d = durationsOf([{ runId: "a", startedAt: midnight - 20 * MIN, finishedAt: midnight + 10 * MIN }], midnight - HOUR, midnight + HOUR)
    expect(d.byDay).toEqual({ "2030-01-14": 20, "2030-01-15": 10 })
    expect(d.days).toBe(2)
  })

  it("learned merges and splits can be undone once", () => {
    ensureLabelTables(db)
    const rules = { merges: [{ facet: "project" as const, from: "a", to: "b" }], splits: [] }
    saveRules(db, "writer", rules, T0)
    expect(learnedOf(db, "writer").rules).toEqual(rules)
    expect(undoRules(db, "writer")).toBe(true)
    expect(learnedOf(db, "writer").rules.merges).toEqual([])
    expect(undoRules(db, "writer")).toBe(false)
  })
})
