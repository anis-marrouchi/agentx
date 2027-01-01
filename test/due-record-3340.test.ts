import { describe, it, expect, beforeEach, afterEach } from "vitest"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { RequestTracker, type RequestSettings } from "../src/requests/tracker"
import { handleRequestsCall, type RequestsApiDeps } from "../src/requests/daemon-api"
import { describeOpen } from "../src/requests/tool"
import { dueWords, NO_ESTIMATE } from "../src/requests/due-words"
import { dueCounts } from "../src/requests/due-record"
import { describeFlow, flowReport } from "../src/requests/flow"
import { dueWord, shortAgo, taskFacts, type TaskPost } from "../src/hub/task/task-data"

// #3340: a promise has one due time, its doer's. Anyone else's is a guess.

const HOUR = 3_600_000
const T0 = Date.parse("2030-03-01T12:00:00Z")
const settings: RequestSettings = { enabled: true, channels: [], from: [], staleAfterHours: 24, retentionDays: 90 }
const utc = (at: number) => new Date(at).toISOString().slice(11, 16)

let db: Database.Database
let store: RequestStore
let tracker: RequestTracker

beforeEach(() => {
  db = new Database(":memory:")
  store = new RequestStore(db)
  tracker = new RequestTracker(store, () => settings, () => {}, () => T0)
})
afterEach(() => db.close())

const call = (body: Record<string, unknown>, now = T0) => handleRequestsCall("POST", "/requests", body, {
  store, tracker, enabled: true, hasAgent: (id) => id === "coder" || id === "planner", now,
  runningTurn: () => ({ channel: "telegram", chatId: "chat-1" }), check: async () => ({ verdict: "not_met", detail: "" }),
} as RequestsApiDeps)

const promise = async (extra: Record<string, unknown> = {}) => {
  const r = await call({ action: "promise", agentId: "coder", owedTo: "client-a", text: "Send the signed file", ...extra })
  return (r!.body as any).request.id as string
}

describe("one due time, set by the doer", () => {
  it("the doer sets a time", async () => {
    const id = await promise({ due: new Date(T0 + HOUR).toISOString() })
    const r = store.get(id)!
    expect(r).toMatchObject({ dueAt: T0 + HOUR, dueBy: "coder" })
    expect(dueWords(r, utc)).toBe("due 13:00")
  })

  it("the doer changes it: one current time, the old one only in the history", async () => {
    const id = await promise({ due: new Date(T0 + HOUR).toISOString() })
    store.setDue(id, T0 + 2 * HOUR, "coder", T0 + 1000)
    expect(store.get(id)!.dueAt).toBe(T0 + 2 * HOUR)
    expect(dueWords(store.get(id)!, utc)).toBe("due 14:00")
    expect(store.dueHistory(id).map((h) => [h.dueAt, h.by, h.guess, h.applied])).toEqual([
      [T0 + HOUR, "coder", false, true], [T0 + 2 * HOUR, "coder", false, true],
    ])
    // Written again unchanged: not a change.
    store.setDue(id, T0 + 2 * HOUR, "coder", T0 + 2000)
    expect(store.dueHistory(id)).toHaveLength(2)
  })

  it("a time from anyone else is a guess with its author, and gives way to the doer's", async () => {
    const id = await promise()
    expect(store.setDue(id, T0 + HOUR, "planner", T0)).toBe(true)
    expect(dueWords(store.get(id)!, utc)).toBe("no estimate yet (guess: 13:00 by planner)")
    store.setDue(id, T0 + 3 * HOUR, "coder", T0 + 1)
    expect(dueWords(store.get(id)!, utc)).toBe("due 15:00")
    // And never replaces it: kept beside it, once.
    for (const at of [T0 + 2, T0 + 3]) expect(store.setDue(id, T0 + 2 * HOUR, "planner", at)).toBe(false)
    expect(store.get(id)).toMatchObject({ dueAt: T0 + 3 * HOUR, dueBy: "coder" })
    expect(store.dueHistory(id).at(-1)).toMatchObject({ dueAt: T0 + 2 * HOUR, by: "planner", guess: true, applied: false })
    expect(store.dueHistory(id)).toHaveLength(3)
  })

  it("no time: no estimate yet, also in the agent tool's list", async () => {
    const id = await promise()
    expect(dueWords(store.get(id)!, utc)).toBe(NO_ESTIMATE)
    store.setDue(await promise({ text: "Write the second page" }), T0 + HOUR, "planner", T0)
    const said = describeOpen(store.listOpen())
    expect(said).toContain("No estimate yet.")
    expect(said).toContain("No estimate yet (guess: 2030-03-01 13:00 UTC by planner).")
  })

  it("the Hub shows the one time, the guess with its author, and the history folded", () => {
    const post = (loop: TaskPost["loop"]) => ({ id: "req-1", state: "in_progress", owner: "coder", createdAt: T0, loop } as unknown as TaskPost)
    const due = (loop: TaskPost["loop"]) => taskFacts(post(loop)).find((f) => f.label === "Due")
    expect(dueWord(post({ promise: true }), T0)).toBe(NO_ESTIMATE)
    expect(due({ promise: true })!.value).toBe(NO_ESTIMATE)
    const guessed = { promise: true, dueAt: T0 + 3 * HOUR, dueBy: "planner", guess: true }
    expect(dueWord(post(guessed), T0, () => "Planner")).toBe("no estimate yet (guess: in 3h by Planner)")
    expect(due(guessed)!.note).toContain("a guess by planner")
    const own = { promise: true, dueAt: T0 + 3 * HOUR, dueBy: "coder", guess: false }
    expect(dueWord(post(own), T0)).toBe("due in 3h")
    // The facts give the same distance as the line under the title, never "now".
    expect(shortAgo(T0 + 3 * HOUR, T0)).toBe("in 3h")
    expect(shortAgo(T0 - 3 * HOUR, T0)).toBe("3h")
    const entry = { setAt: T0, by: "coder", guess: false, applied: true }
    const facts = taskFacts(post({ ...own, history: [{ ...entry, dueAt: T0 + HOUR }, { ...entry, dueAt: T0 + 3 * HOUR }] }))
    expect(facts.filter((f) => f.label === "Due")).toHaveLength(1)
    expect(facts.find((f) => f.label === "Due time history")!.more).toMatchObject({ summary: "2 times written" })
    expect(taskFacts(post({ ...own, history: [{ ...entry, dueAt: T0 + 3 * HOUR }] })).some((f) => f.label === "Due time history")).toBe(false)
  })
})

describe("the two figures of the issue", () => {
  it("counts the doer's times, the guesses, none, and the changes", async () => {
    const a = await promise({ due: new Date(T0 + HOUR).toISOString() })
    const b = await promise({ text: "Write the second page" })
    await promise({ text: "Book the meeting room" })
    store.setDue(b, T0 + HOUR, "planner", T0)
    store.setDue(a, T0 + 2 * HOUR, "coder", T0 + 1)
    expect(dueCounts(db, T0 - 24 * HOUR, T0 + 2)).toMatchObject({ open: 3, doer: 1, guess: 1, none: 1, changes: 1 })
    expect(describeFlow(flowReport(store, { days: 1, zone: "UTC", now: T0 + 2 }))).toContain("Due time from the doer: 1 (33%)")
  })
})

describe("a database from before the record", () => {
  it("names the author only where something recorded it", async () => {
    const dated = await promise({ due: new Date(T0 + HOUR).toISOString() })
    const job = await promise({ text: "Wait for the deploy", due: new Date(T0 + 2 * HOUR).toISOString() })
    db.prepare("UPDATE requests SET kind = 'job' WHERE id = ?").run(job)
    db.exec("DROP TABLE due_times; ALTER TABLE requests DROP COLUMN due_by")
    const again = new RequestStore(db)
    expect(again.get(job)).toMatchObject({ dueAt: T0 + 2 * HOUR, dueBy: "coder" })
    expect(dueWords(again.get(dated)!, utc)).toBe("no estimate yet (guess: 13:00, author not recorded)")
    // The doer's next time takes over, and the old one stays as history.
    again.setDue(dated, T0 + 3 * HOUR, "coder", T0)
    expect(again.dueHistory(dated).map((h) => [h.setAt, h.dueAt])).toEqual([[null, T0 + HOUR], [T0, T0 + 3 * HOUR]])
  })
})
