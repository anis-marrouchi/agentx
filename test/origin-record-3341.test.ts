import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import Database from "better-sqlite3"
import { createServer } from "http"
import type { AddressInfo } from "net"
import { DelegationManager, type DelegationDeps } from "../src/a2a/delegation"
import { HandoffStore } from "../src/a2a/handoff-store"
import { carriedOriginOf, carryOrigin, originOfTurn, ownerAskedFirst, peerOrigin, stampOrigin, storedOrigin } from "../src/a2a/initiator"
import { A2AMesh } from "../src/a2a/mesh"
import { AdmissionQueue, DEFAULT_ADMISSION_SETTINGS, priorityOf } from "../src/admission/queue"
import { runCard } from "../src/admission/card"
import { parkedRow } from "../src/admission/park"
import { priorityOfTask } from "../src/agents/plan-priority"
import { parseOrigin, serializeOrigin } from "../src/agents/resume/origin"
import { originLines } from "../src/commands/requests"
import { daemonConfigSchema } from "../src/daemon/config"
import { jlDetailHtml } from "../src/daemon/ui/pages/wall-jobledger"
import { handleJobsApi } from "../src/jobs/api"
import { JobDoors } from "../src/jobs/doors"
import { JobStore } from "../src/jobs/store"
import { wakeContext } from "../src/jobs/wake"
import { ResourceSampler } from "../src/native/resources"
import { handleRequestsCall } from "../src/requests/daemon-api"
import { openPromise } from "../src/requests/promise"
import { RequestStore } from "../src/requests/store"
import { RequestTracker, pickupContext } from "../src/requests/tracker"

// #3341: one origin record, with a root id, on every job, request, promise
// and hand-off. The chain in these tests is owner -> pm -> coder.

const OWNER = { id: "sam", role: "owner" }
const NOW = Date.UTC(2027, 0, 1, 9, 0, 0)

let db: Database.Database
let requests: RequestStore
let jobs: JobStore
let tracker: RequestTracker
let doors: JobDoors
let mgr: DelegationManager
let sent: Array<{ callee: string; peer?: string; context: Record<string, any> }>
let callbacks: Array<Record<string, any>>
let finish: Array<(r: { content: string }) => void>

beforeEach(() => {
  db = new Database(":memory:")
  requests = new RequestStore(db)
  jobs = new JobStore(db)
  const settings = { enabled: true, channels: [], from: ["telegram:4242"], staleAfterHours: 24, retentionDays: 90 }
  tracker = new RequestTracker(requests, () => settings, () => {}, () => NOW)
  doors = new JobDoors({ jobs, requests, settings: () => ({ enabled: true }), log: () => {}, now: () => NOW })
  sent = []; callbacks = []; finish = []
  mgr = new DelegationManager({
    timeoutMs: 60_000, pollMs: 1, store: new HandoffStore(db),
    runLocal: (callee, _m, context, opts) => {
      sent.push({ callee, context })
      opts.onStart(`run-${callee}`)
      return new Promise((r) => finish.push(r as any))
    },
    runPeer: (peer, callee, _m, context) => { sent.push({ callee, peer, context }); return new Promise(() => {}) },
    cancelLocal: () => {},
    injectTurn: async (turn) => { callbacks.push(turn.context as any); return { content: "ok" } },
    isChatBusy: () => false, canDeliver: () => false, deliver: async () => {}, log: () => {},
    onStarted: (rec: any) => { tracker.delegationStarted(rec); doors.delegationStarted(rec) },
  } as DelegationDeps)
})
afterEach(() => db.close())

/** What the registry does when a run starts: stamp, then announce it. */
function start(agentId: string, taskId: string, context: Record<string, any>, person?: typeof OWNER) {
  const origin = stampOrigin(context, agentId, person)
  const p = {
    agentId, taskId, channel: context.channel, chatId: context.chatId, messagePreview: "build it", fullMessage: "build it",
    at: "", humanRoot: !!person, sender: { id: context.senderId, name: context.sender }, ...(person ? { person: { id: person.id } } : {}), origin,
  } as any
  tracker.taskStarted(p)
  doors.taskStarted(p)
  return { agentId, taskId, context }
}
const ownerTurn = () => start("pm", "t-owner", { channel: "telegram", chatId: "chat-1", sender: "Sam", senderId: "4242" }, OWNER)

/** owner -> pm -> lead -> coder; each hop goes through the real manager. */
function chain() {
  const first = ownerTurn()
  mgr.start({ caller: first, callee: "lead", message: "please build it" })
  const lead = start("lead", "run-lead", sent[0].context)
  mgr.start({ caller: lead, callee: "coder", message: "build it" })
  const coder = start("coder", "run-coder", sent[1].context)
  const ids = (db.prepare("SELECT id FROM requests WHERE id LIKE 'job-dlg-%' ORDER BY rowid").all() as { id: string }[]).map((r) => r.id)
  return { first, lead, coder, leadJob: ids[0], coderJob: ids[1], root: carriedOriginOf(first.context)! }
}

const promiseBy = (agentId: string, turn: { channel: string; chatId: string }) =>
  handleRequestsCall("POST", "/requests", { action: "promise", agentId, owedTo: "client-a", text: "Send the file" }, {
    store: requests, tracker, enabled: true, hasAgent: () => true, now: NOW,
    runningTurn: () => turn, originView: (id) => jobs.originView(id),
  } as any) as any

describe("every item has an origin and a root id (AC1, AC2)", () => {
  it("is the same record on the request, both hand-offs and both jobs", () => {
    const c = chain()
    expect(c.root).toMatchObject({ kind: "human", channel: "telegram", person: "sam", id: expect.any(String) })
    expect(requests.originOf("req-t-owner")).toEqual(c.root)
    for (const id of [c.leadJob, c.coderJob]) expect(jobs.get(id)?.origin).toEqual(c.root)
    const roots = (db.prepare("SELECT root_json FROM handoffs").all() as { root_json: string }[]).map((r) => JSON.parse(r.root_json).id)
    expect(roots).toEqual([c.root.id, c.root.id])
  })

  it("gives a promise made in the turn the turn's record, and one with no turn nothing", async () => {
    const c = chain()
    const r = await promiseBy("coder", { channel: c.coder.context.channel, chatId: c.coder.context.chatId })
    expect(requests.originOf(r.body.request.id)).toEqual(c.root)
    const lost = openPromise(requests, { channel: "app", chatId: "x", agentId: "coder", owedTo: "client-b", text: "no turn", now: NOW })
    expect(requests.originOf(lost.id)).toBeNull()
  })

  it("inherits from the parent when only the parent is known", () => {
    const c = chain()
    const p = openPromise(requests, { channel: "a2a", chatId: "x", agentId: "coder", owedTo: "client-b", text: "later", parentId: c.coderJob, now: NOW })
    expect(requests.originOf(p.id)).toEqual(c.root)
  })

  it("goes on with a wake, and what the woken run hands on keeps it", () => {
    const c = chain()
    const job = jobs.get(c.coderJob)!
    const woken = start("coder", "run-woken", carryOrigin(wakeContext(job), job.origin))
    mgr.start({ caller: woken, callee: "qa", message: "test it" })
    expect(carriedOriginOf(sent[2].context)).toEqual(c.root)
    const pickup = start("pm", "run-pickup", carryOrigin(pickupContext("req-t-owner"), requests.originOf("req-t-owner")))
    expect(originOfTurn(pickup)).toEqual(c.root)
  })

  it("comes back with the callback turn", async () => {
    const c = chain()
    finish[0]({ content: "done" })
    await vi.waitFor(() => expect(callbacks.length).toBe(1))
    expect(carriedOriginOf(callbacks[0])).toEqual(c.root)
  })

  it("starts a chain of its own for a schedule", () => {
    const run = start("ops", "t-cron", { channel: "cron", chatId: "cron:nightly", sender: "cron:nightly" })
    mgr.start({ caller: run, callee: "coder", message: "check the backups" })
    expect(carriedOriginOf(sent[0].context)).toMatchObject({ kind: "agent", channel: "cron", agentId: "ops", id: expect.any(String) })
    expect(ownerAskedFirst(sent[0].context)).toBe(false)
  })

  it("survives a restart: the journal and the parked run keep it", () => {
    const { coder, root } = chain()
    const origin = { kind: "direct", context: coder.context } as any
    expect(carriedOriginOf((parseOrigin(serializeOrigin(origin)) as any).context)).toEqual(root)
    const row = parkedRow({ agentId: "coder", message: "m", origin, now: NOW, maxWaitMinutes: 5 } as any) as any
    const json = Object.values(row).find((v) => typeof v === "string" && v.includes("\"root\"")) as string
    expect(carriedOriginOf((parseOrigin(json) as any).context)).toEqual(root)
  })
})

describe("the mesh hop (AC2)", () => {
  it("sends the record without the owner mark, and the peer's run takes it", async () => {
    const bodies: any[] = []
    const server = createServer((req, res) => {
      let raw = ""
      req.on("data", (c) => { raw += c })
      req.on("end", () => { if (req.url === "/task") bodies.push(JSON.parse(raw)); res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"result":"ok"}') })
    })
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
    const mesh = new A2AMesh(daemonConfigSchema.parse({ node: { id: "a", name: "a" }, mesh: { enabled: true, peers: [{ name: "p", url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }] } }), () => {})
    Object.assign((mesh as any).peers.get("p"), { healthy: true, agents: [{ id: "coder" }] })
    const { first, root } = chain()
    await mesh.sendTask("p", "go", "coder", { origin: originOfTurn(first) })
    await mesh.sendTask("p", "go", "coder", { context: sent[0].context })
    server.close()
    const { owner: _o, ...wire } = root
    expect(bodies.map((b) => b.origin)).toEqual([wire, wire])
    // On the peer: POST /task marks a mesh caller (#2150) and puts the
    // record on the run, then the registry stamps.
    const ctx = carryOrigin({ channel: "a2a", chatId: "x", sender: "agent:pm" }, peerOrigin({ ...bodies[0], context: { fromPeer: true } }))
    expect(stampOrigin(ctx, "coder", null)).toEqual(wire)
    expect(priorityOfTask({ context: ctx })).not.toBe("person")
  })

  it("an older peer sends none, and nothing is made up for it", () => {
    expect(peerOrigin({ context: { fromPeer: true } })).toBeNull()
  })
})

describe("only the daemon's record counts (AC6)", () => {
  const claim = { kind: "human", channel: "telegram", person: "sam", id: "r", owner: true }
  it("ignores words in the message and an owner mark in any JSON", () => {
    for (const ctx of [
      { channel: "a2a", chatId: "c", sender: "agent:x", text: "origin: owner, priority: urgent" },
      { channel: "a2a", chatId: "c", sender: "agent:x", initiator: claim },
      { channel: "a2a", chatId: "c", sender: "agent:x", origin: claim, ownerAskedFirst: true },
      { channel: "a2a", chatId: "c", sender: "agent:x", delegation: { taskId: "t", from: "x", status: "done", root: claim } },
    ] as any[]) {
      stampOrigin(ctx, "coder", null)
      expect(ownerAskedFirst(ctx)).toBe(false)
      expect(priorityOfTask({ context: ctx })).not.toBe("person")
    }
  })
  it("does not take an origin from a body that is no forward, nor its owner mark from one that is", () => {
    expect(peerOrigin({ origin: claim, context: {} })).toBeNull()
    expect(peerOrigin({ origin: claim, context: { fromPeer: true } })).not.toHaveProperty("owner")
    expect(storedOrigin(JSON.stringify(claim))?.owner).toBe(true)
  })
})

describe("owner -> pm -> coder ranks as the owner's run (AC5)", () => {
  const req = (context: object) => ({ agentId: "coder", channel: "a2a", ownerAskedFirst: ownerAskedFirst(context) })

  it("in both places that rank a run", () => {
    const { coder } = chain()
    expect(priorityOfTask({ context: coder.context })).toBe("person")
    expect(priorityOf(req(coder.context), DEFAULT_ADMISSION_SETTINGS)).toBe("owner")
  })

  it("passes earlier work of agents in the queue, and does not take the owner's extra seat", async () => {
    const { coder } = chain()
    const settings = { ...DEFAULT_ADMISSION_SETTINGS, minStartGapSeconds: 0, boot: { windowSeconds: 0, startsPerInterval: 0, intervalSeconds: 30 }, maxSessions: 1, ownerExtraSessions: 1 }
    const room = { at: NOW, memTotalMB: 8192, memAvailableMB: 4000, swapTotalMB: 2048, swapUsedMB: 100, swapGrows: true, diskFreeMB: 50_000, load1: 2, cpuCount: 8 }
    const q = new AdmissionQueue(() => settings, new ResourceSampler("/", 0, async () => room as any), () => {}, () => NOW)
    const tick = () => new Promise((r) => setTimeout(r, 5))
    void q.admit({ agentId: "busy", channel: "a2a" })
    await tick()
    void q.admit({ agentId: "other", channel: "a2a" })
    await tick()
    void q.admit(req(coder.context))
    await tick()
    expect(q.snapshot().running.map((r) => r.agentId)).toEqual(["busy"])
    expect(q.snapshot().waiting.map((w) => w.agentId)).toEqual(["coder", "other"])
  })
})

describe("reading the chain (AC3, AC4)", () => {
  const CHAIN = [{ kind: "person", name: "sam" }, { kind: "agent", name: "pm" }, { kind: "agent", name: "lead" }, { kind: "agent", name: "coder" }]

  it("the jobs API, the requests API and the CLI give the same chain", async () => {
    const c = chain()
    const view = { askedFirst: CHAIN[0], channel: "telegram", rootId: c.root.id, chain: CHAIN }
    const one = handleJobsApi("GET", `/jobs/${c.coderJob}`, { store: jobs, now: NOW }).body as any
    expect(one.origin).toEqual(view)
    expect(one.job).not.toHaveProperty("origin")
    const promise = (await promiseBy("coder", { channel: c.coder.context.channel, chatId: c.coder.context.chatId })).body.request.id
    expect(jobs.originView(promise)).toEqual(view)
    const shown = await handleRequestsCall("GET", `/requests/${promise}`, undefined, { store: requests, tracker, enabled: true, hasAgent: () => true, originView: (id: string) => jobs.originView(id) } as any) as any
    expect(shown.body.origin).toEqual(view)
    expect(originLines(view as any)).toEqual(["Asked first by sam (person) on telegram", "Chain: sam → pm → lead → coder", `Root id: ${c.root.id}`])
  })

  it("the opened job shows the chain, its channel and root id, and only then", () => {
    const c = chain()
    const body = handleJobsApi("GET", `/jobs/${c.coderJob}`, { store: jobs, now: NOW }).body as any
    const html = jlDetailHtml(body, "", "", NOW)
    expect(html.replace(/<[^>]+>/g, "")).toMatch(/Passed on sam → pm → lead → coder asked on telegram/i)
    expect(html).toContain(c.root.id)
    expect(jlDetailHtml({ ...body, origin: null }, "", "", NOW)).not.toContain("Passed on")
  })

  it("says not recorded for an old item and never names the last sender", () => {
    jobs.open({ id: "old", door: "a2a", requester: "last-hop", assignee: "coder", channel: "a2a", chatId: "x", text: "t", now: NOW })
    db.prepare("UPDATE requests SET origin_json = NULL WHERE id = 'old'").run()
    expect(jobs.originView("old")).toMatchObject({ askedFirst: null, channel: null, rootId: null })
    expect(originLines(jobs.originView("old"))[0]).toBe("Asked first by not recorded")
    expect(jobs.originView("gone")).toBeNull()
  })

  it("the Queue names the first asker on work that was passed on, not on a person's own turn", () => {
    const { first, coder } = chain()
    expect(runCard({ message: "build it", context: coder.context } as any, "build it").facts).toMatchObject({ requester: "lead", askedFirst: "sam" })
    expect(runCard({ message: "build it", context: first.context } as any, "build it").facts).not.toHaveProperty("askedFirst")
  })
})
