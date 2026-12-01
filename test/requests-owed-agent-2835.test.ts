import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { OWNER_ASKED, RequestStore } from "../src/requests/store"
import { RequestTracker, type RequestSettings } from "../src/requests/tracker"
import { handleRequestsApi } from "../src/requests/daemon-api"
import { JobStore } from "../src/jobs/store"

// #2835: a promise owed to an agent, closed as superseded and asked about,
// waited on the human owner only. The agent it is owed to answers it now.

const ID = "prm-2835"
const NEWER = "https://github.com/example/repo/pull/9"
const settings: RequestSettings = { enabled: true, channels: [], from: [], staleAfterHours: 24, retentionDays: 90 }
const AGENTS = ["dev-session", "pm-agent", "coder-agent"]

let tmp: string
let db: Database.Database
let store: RequestStore
let jobs: JobStore
const at = 10_000

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-owed-2835-"))
  db = new Database(path.join(tmp, "db.sqlite"))
  store = new RequestStore(db)
  jobs = new JobStore(db)
  store.addPromise({ id: ID, channel: "a2a", chatId: "dlg-1", agentId: "dev-session", text: "Ready PR for the fix", owedTo: "pm-agent", dueAt: at + 60_000, now: at })
  // Its due time armed a wake before the close (noqta#858).
  expect(store.armDueWake(ID, at + 60_000, "due", at)).toBe(true)
  // Closed as superseded, then asked about (#2082).
  expect(store.close(ID, "declined", "the newer PR replaced it", at + 1_000, { kind: "link", value: NEWER, ranAt: at + 1_000 }, "dev-session", "superseded")).toBe(true)
  expect(store.askOwnerOnClose(ID, `Closed as superseded by ${NEWER}. Agree?`, "Close it if you agree.", at + 2_000)).toBe(true)
})
afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

const api = (agentId: string, body: Record<string, unknown>) =>
  handleRequestsApi("POST", "/requests", { agentId, id: ID, ...body }, {
    store, tracker: new RequestTracker(store, () => settings, () => {}, () => at + 3_000), enabled: true,
    hasAgent: (id) => AGENTS.includes(id), now: at + 3_000,
    runningTurn: (a) => (AGENTS.includes(a) ? { channel: "a2a", chatId: `dlg-${a}` } : null),
  }, { taskId: "t1" })

describe("a promise owed to an agent, asked whether its superseded close stands (#2835)", () => {
  it("is waiting on the check", () => {
    expect(store.get(ID)).toMatchObject({ state: "waiting_owner", ownerCheck: OWNER_ASKED, promise: true, owedTo: "pm-agent" })
  })

  it("the agent it is owed to agrees with done: the close stands, as superseded, and is not judged again", () => {
    const res = api("pm-agent", { action: "done", evidence: "agreed in chat dlg-mx46al6n" })
    expect(res.status).toBe(200)
    expect((res.body as any).agreed).toBe(true)
    expect(store.get(ID)).toMatchObject({
      state: "declined", closeKind: "superseded", proof: { kind: "link", value: NEWER }, closedBy: "pm-agent", ownerCheck: "match",
    })
    expect(store.get(ID)!.closeReason).toContain("pm-agent agreed: agreed in chat dlg-mx46al6n")
    expect(store.pendingOwnerChecks(0, 10)).toEqual([])
  })

  it("decline from the agent it is owed to is the same yes", () => {
    expect(api("pm-agent", { action: "decline", reason: "agreed" }).status).toBe(200)
    expect(store.get(ID)).toMatchObject({ state: "declined", closedBy: "pm-agent", ownerCheck: "match" })
  })

  it("any other action from it is refused with what to do", () => {
    const res = api("pm-agent", { action: "wait", question: "?" })
    expect(res.status).toBe(409)
    expect((res.body as any).error).toContain("Agree with done or decline")
    expect(store.get(ID)?.state).toBe("waiting_owner")
  })

  it("a third agent's agree is refused, and the agent that owes it still cannot close it", () => {
    expect(api("coder-agent", { action: "decline", reason: "agreed" }).status).toBe(403)
    const own = api("dev-session", { action: "decline", reason: "again", reasonKind: "superseded", link: NEWER })
    expect(own.status).toBe(409)
    expect((own.body as any).ownerAsked).toBe(true)
    expect(store.get(ID)).toMatchObject({ state: "waiting_owner", ownerCheck: OWNER_ASKED })
  })

  it("its due time does not wake its agent while it is asked", () => {
    expect(store.get(ID)).toMatchObject({ state: "waiting_owner" })
    expect(jobs.dueWakes(at + 120_000).map((j) => j.id)).not.toContain(ID)
    // A plain due wake still fires.
    store.addPromise({ id: "prm-other", channel: "a2a", chatId: "dlg-2", agentId: "dev-session", text: "other", owedTo: "pm-agent", dueAt: at + 60_000, now: at })
    expect(store.armDueWake("prm-other", at + 60_000, "due", at)).toBe(true)
    expect(jobs.dueWakes(at + 120_000).map((j) => j.id)).toContain("prm-other")
  })
})
