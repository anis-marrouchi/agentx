import { describe, it, expect } from "vitest"
import Database from "better-sqlite3"
import { askedFirstOf, askedFirstOfRoot, handoffRootReader } from "../src/jobs/asked-first"
import type { JobRecord } from "../src/jobs/store"
import type { RootInitiator } from "../src/a2a/initiator"

const job = (o: Partial<JobRecord>): JobRecord => ({
  id: "j1", door: "api", state: "working", requester: "agent-x", assignee: "coder-agent", channel: "a2a", chatId: "c",
  text: "t", headline: null, home: null, parentId: null, wakeAt: null, wakeCount: 0, waitingOn: null, until: null, note: null,
  proof: null, declaredAt: null, declaredRun: null, stateAskedAt: null, stalledAt: null, requesterToldAt: null,
  peer: null, remoteId: null, createdAt: 1, updatedAt: 1, closedAt: null, closedBy: null, ownerRequest: false, ...o,
})
const person: RootInitiator = { kind: "human", channel: "requests", sender: "operator", person: "anis" }
const agent: RootInitiator = { kind: "agent", channel: "cron", sender: "cron:daily", agentId: "pm-agent" }

function deps(jobs: JobRecord[], roots: Record<string, RootInitiator>) {
  return { job: (id: string) => jobs.find((j) => j.id === id) ?? null, handoffRoot: (d: string) => roots[d] ?? null }
}

describe("askedFirstOfRoot", () => {
  it("names a person by the known person, not by 'operator'", () => {
    expect(askedFirstOfRoot(person)).toEqual({ kind: "person", name: "anis" })
  })
  it("names an agent by its id", () => {
    expect(askedFirstOfRoot(agent)).toEqual({ kind: "agent", name: "pm-agent" })
  })
  it("names no one when the root has no name", () => {
    expect(askedFirstOfRoot({ kind: "agent", channel: "api" })).toBeNull()
  })
})

describe("askedFirstOf", () => {
  it("reads the hand-off root through job-<dlg id>, with no migration (AC1, AC3)", () => {
    const j = job({ id: "job-dlg-1" })
    expect(askedFirstOf(j, deps([j], { "dlg-1": person }))).toEqual({ kind: "person", name: "anis" })
  })

  it("walks parentId up to a hand-off job", () => {
    const top = job({ id: "job-dlg-1" })
    const child = job({ id: "j2", parentId: top.id, requester: "last-hop" })
    expect(askedFirstOf(child, deps([top, child], { "dlg-1": agent }))).toEqual({ kind: "agent", name: "pm-agent" })
  })

  it("says not recorded, never the last requester (AC3)", () => {
    const j = job({ id: "j3", requester: "last-hop" })
    expect(askedFirstOf(j, deps([j], {}))).toBeNull()
  })

  it("names the owner for the owner's own turn", () => {
    const j = job({ id: "j4", door: "owner", ownerRequest: true, requester: "anis" })
    expect(askedFirstOf(j, deps([j], {}))).toEqual({ kind: "person", name: "anis" })
  })

  it("follows a promise to the job of its turn (AC2)", () => {
    const top = job({ id: "job-dlg-9" })
    const promise = job({ id: "prm-abc", door: "owner", ownerRequest: true, requester: "owner", parentId: top.id })
    expect(askedFirstOf(promise, deps([top, promise], { "dlg-9": person }))).toEqual({ kind: "person", name: "anis" })
  })

  it("says not recorded for a promise with no parent, not 'owner' (AC3)", () => {
    const promise = job({ id: "prm-abc", door: "owner", ownerRequest: true, requester: "owner" })
    expect(askedFirstOf(promise, deps([promise], {}))).toBeNull()
  })

  it("does not loop on a parent cycle", () => {
    const a = job({ id: "a", parentId: "b" })
    const b = job({ id: "b", parentId: "a" })
    expect(askedFirstOf(a, deps([a, b], {}))).toBeNull()
  })
})

describe("handoffRootReader", () => {
  it("reads root_json from the handoffs table and tolerates a missing table or bad row", () => {
    const db = new Database(":memory:")
    const read = handoffRootReader(db)
    expect(read("dlg-1")).toBeNull()
    db.exec("CREATE TABLE handoffs (id TEXT PRIMARY KEY, root_json TEXT)")
    db.prepare("INSERT INTO handoffs VALUES (?, ?)").run("dlg-1", JSON.stringify(person))
    db.prepare("INSERT INTO handoffs VALUES (?, ?)").run("dlg-2", "{not json")
    expect(read("dlg-1")).toMatchObject({ kind: "human", person: "anis" })
    expect(read("dlg-2")).toBeNull()
  })
})
