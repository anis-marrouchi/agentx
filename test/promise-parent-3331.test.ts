import { describe, it, expect } from "vitest"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { JobStore } from "../src/jobs/store"
import { openPromise } from "../src/requests/promise"
import { askedFirstOf } from "../src/jobs/asked-first"

// #3331 AC2: a promise links to the job of the turn that made it and
// shows the same first asker.
describe("a promise's parent", () => {
  it("is stored and read back through askedFirstOf", () => {
    const db = new Database(":memory:")
    const requests = new RequestStore(db)
    const jobs = new JobStore(db)
    const now = Date.now()
    jobs.open({ id: "job-dlg-1", door: "a2a", requester: "pm-agent", assignee: "coder-agent", channel: "a2a", chatId: "a2a:pm-agent:coder-agent:dlg-1", text: "do it", now })
    const withParent = openPromise(requests, { channel: "a2a", chatId: "a2a:pm-agent:coder-agent:dlg-1", agentId: "coder-agent", owedTo: "pm-agent", text: "PR by Friday", parentId: "job-dlg-1", now })
    const orphan = openPromise(requests, { channel: "app", chatId: "c", agentId: "coder-agent", owedTo: "owner", text: "no parent", now })
    const root = { kind: "human" as const, channel: "requests", person: "anis" }
    const deps = { job: (id: string) => jobs.get(id), handoffRoot: (d: string) => (d === "dlg-1" ? root : null) }
    expect(jobs.get(withParent.id)?.parentId).toBe("job-dlg-1")
    expect(askedFirstOf(jobs.get(withParent.id)!, deps)).toEqual({ kind: "person", name: "anis" })
    expect(askedFirstOf(jobs.get(orphan.id)!, deps)).toBeNull()
  })
})
