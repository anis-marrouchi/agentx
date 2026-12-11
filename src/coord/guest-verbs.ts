/**
 * The coordination verbs a guest uses on a request (#2150 PR D, design v3
 * "Open API: the five verbs").
 *
 * All sit under `/mesh/guest/coord/v1/`, behind the guest's own key
 * (daemon-api.ts runs `guestAccess` first). Every call also checks the
 * grant's state, that the request's home is one the host listed on the
 * grant (B5), and the grant's level, with the same rule checks `explain`
 * shows (explain.ts), so the two cannot drift.
 *
 *   GET  requests?home=<ref>                      report   open requests on a home of the grant
 *   POST requests/:id/thread {kind:"message",body} propose  post on the request's thread
 *   GET  requests/:id/thread?after=&limit≤50       report   read after a row id
 *   GET  requests/:id/thread?after=&wait=s≤60      report   the same, waiting for a new row
 *   POST requests/:id/steps/:n/claim               act      take or renew the home's lease row
 *   POST requests/:id/steps/:n/complete {leaseId, proof, evidence?}  act  finish the step, free the row
 *
 * A guest acts as its grant's agent: it claims the row (home, agentId),
 * so a guest and that agent's local runs are one writer per home, and it
 * may finish only a step of that agent (never as the plan's writer).
 */

import { randomBytes } from "crypto"
import type { GuestGrant } from "@/guests/store"
import type { RequestRecord, RequestStore } from "@/requests/store"
import type { PlanStore } from "@/requests/plan-store"
import { THREAD_BODY_MAX, THREAD_PAGE_MAX, type ThreadStore } from "@/requests/thread-store"
import { reportStep } from "@/requests/plan-sweep"
import { leaseHomeOfText } from "@/agents/work-lane"
import { checkGrantHome, checkGrantLevel, checkGrantState, type CoordAction, type RuleResult } from "./explain"
import { GUEST_LEASE_TTL_MS, type CoordLease, type CoordLeaseStore } from "./leases"

export const COORD_PREFIX = "/mesh/guest/coord/v1"
export const WAIT_MAX_S = 60

export interface CoordVerbDeps {
  requests: RequestStore
  plans: PlanStore
  thread: ThreadStore
  leases: CoordLeaseStore
  /** This node's name, written on the rows it grants. */
  node: string
  /** A guest row's life; renewed by every claim. */
  ttlMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** The grant as it stands now, settled; null once it is gone. `wait`
   *  checks it again each time it wakes. */
  regrant: (grantId: string) => GuestGrant | null
  log?: (line: string) => void
}

export interface VerbReply { status: number; body: unknown }

const refuse = (status: number, error: string, extra: Record<string, unknown> = {}): VerbReply => ({ status, body: { error, ...extra } })

/** The rule that refused, as the guest reads it. */
function ruleRefusal(r: RuleResult): VerbReply {
  const status = r.rule === "grant.active" ? 403 : r.rule === "grant.homes" ? 404 : 403
  return refuse(status, r.detail ?? r.rule, { rule: r.rule })
}

/** The request's home as the lease keys it, or null. */
export function requestHomeKey(r: Pick<RequestRecord, "home">): string | null {
  return r.home ? leaseHomeOfText(r.home.link) : null
}

type Gate = { ok: true; request: RequestRecord; home: string } | { ok: false; reply: VerbReply }

/** The checks every verb on one request runs: grant open, request known
 *  and on a home of the grant, level enough. A request outside the grant
 *  reads as unknown, so a guest learns nothing about the host's other work. */
function gate(grant: GuestGrant, requestId: string, action: CoordAction, deps: CoordVerbDeps): Gate {
  const state = checkGrantState(grant)
  if (!state.ok) return { ok: false, reply: ruleRefusal(state) }
  const request = deps.requests.get(requestId)
  const home = request ? requestHomeKey(request) : null
  const unknown = refuse(404, `no request "${requestId}" on a home of this grant`, { rule: "grant.homes" })
  if (!request || !home) return { ok: false, reply: unknown }
  const listed = checkGrantHome(grant, home)
  if (!listed.ok) return { ok: false, reply: (grant.homes ?? []).length ? unknown : ruleRefusal(listed) }
  const level = checkGrantLevel(grant.level, action)
  if (!level.ok) return { ok: false, reply: ruleRefusal(level) }
  return { ok: true, request, home }
}

function holderBody(h: CoordLease): Record<string, unknown> {
  return {
    kind: h.holderKind, holderId: h.leaseId,
    ...(h.taskId ? { taskId: h.taskId } : {}),
    ...(h.holderKind === "guest" ? { grantId: h.grantId ?? null } : { node: h.holderNode }),
    expiresAt: h.expiresAt === null ? null : new Date(h.expiresAt).toISOString(),
  }
}

function newLeaseId(): string {
  return `glease-${randomBytes(9).toString("base64url")}`
}

/** One coordination call. Null: not a coordination path (the caller says 404). */
export async function handleCoordVerb(
  method: string,
  path: string,
  query: URLSearchParams,
  body: Record<string, unknown> | undefined,
  grant: GuestGrant,
  deps: CoordVerbDeps,
): Promise<VerbReply | null> {
  if (!path.startsWith(`${COORD_PREFIX}/`)) return null
  const rest = path.slice(COORD_PREFIX.length)
  const m = method.toUpperCase()
  const now = () => deps.now?.() ?? Date.now()

  if (rest === "/requests") {
    if (m !== "GET") return refuse(405, "Method not allowed")
    return listRequests(grant, query.get("home"), deps)
  }
  const thread = rest.match(/^\/requests\/([^/]+)\/thread$/)
  if (thread) {
    const requestId = decodeURIComponent(thread[1])
    if (m === "POST") return post(grant, requestId, body, deps, now())
    if (m === "GET") return read(grant, requestId, query, deps)
    return refuse(405, "Method not allowed")
  }
  const step = rest.match(/^\/requests\/([^/]+)\/steps\/(\d+)\/(claim|complete)$/)
  if (step) {
    if (m !== "POST") return refuse(405, "Method not allowed")
    const requestId = decodeURIComponent(step[1])
    const n = Number(step[2])
    return step[3] === "claim" ? claim(grant, requestId, n, deps, now()) : complete(grant, requestId, n, body, deps, now())
  }
  return null
}

function listRequests(grant: GuestGrant, rawHome: string | null, deps: CoordVerbDeps): VerbReply {
  const state = checkGrantState(grant)
  if (!state.ok) return ruleRefusal(state)
  const home = leaseHomeOfText(rawHome)
  if (!home) return refuse(400, "home must name its project: group/project#12")
  const listed = checkGrantHome(grant, home)
  if (!listed.ok) return ruleRefusal(listed)
  const level = checkGrantLevel(grant.level, "read")
  if (!level.ok) return ruleRefusal(level)
  const requests = deps.requests.openWithHome().filter((r) => requestHomeKey(r) === home).map((r) => ({
    id: r.id,
    state: r.state,
    headline: r.headline ?? null,
    steps: deps.plans.get(r.id)?.state === "active"
      ? deps.plans.steps(r.id).map((s) => ({ step: s.idx, name: s.name, agentId: s.agentId, state: s.state, doneWhen: s.doneWhen, yours: s.agentId === grant.agentId }))
      : [],
  }))
  return { status: 200, body: { home, requests } }
}

function post(grant: GuestGrant, requestId: string, body: Record<string, unknown> | undefined, deps: CoordVerbDeps, now: number): VerbReply {
  const g = gate(grant, requestId, "post", deps)
  if (!g.ok) return g.reply
  if (body?.kind !== undefined && body.kind !== "message") return refuse(400, `a guest posts kind "message" only`)
  const text = typeof body?.body === "string" ? body.body.trim() : ""
  if (!text) return refuse(400, "body is required")
  if (text.length > THREAD_BODY_MAX) return refuse(413, `body is longer than ${THREAD_BODY_MAX} characters`)
  const id = deps.thread.post(requestId, `guest:${grant.id}`, text, now)
  deps.requests.touch(requestId, now)
  deps.log?.(`[guests] ${grant.id}: posted on ${requestId}'s thread (row ${id})`)
  return { status: 200, body: { id, requestId } }
}

async function read(grant: GuestGrant, requestId: string, query: URLSearchParams, deps: CoordVerbDeps): Promise<VerbReply> {
  const g = gate(grant, requestId, "read", deps)
  if (!g.ok) return g.reply
  const after = Math.max(0, Math.floor(Number(query.get("after") ?? 0)) || 0)
  const limit = Math.max(1, Math.min(THREAD_PAGE_MAX, Math.floor(Number(query.get("limit") ?? THREAD_PAGE_MAX)) || THREAD_PAGE_MAX))
  const waitRaw = query.get("wait")
  const waitS = waitRaw === null ? 0 : Number(waitRaw)
  if (!Number.isFinite(waitS) || waitS < 0 || waitS > WAIT_MAX_S) return refuse(400, `wait must be 0 to ${WAIT_MAX_S} seconds`)
  const page = (rows: ReturnType<ThreadStore["after"]>) => ({
    status: 200,
    body: { requestId, after, rows, next: rows.length ? rows[rows.length - 1].id : after },
  })
  let rows = deps.thread.after(requestId, after, limit)
  if (rows.length || waitS === 0) return page(rows)
  const now = () => deps.now?.() ?? Date.now()
  const until = now() + waitS * 1000
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  while (now() < until) {
    await sleep(Math.min(1000, until - now()))
    // The grant may have been paused, ended or narrowed while waiting.
    const again = deps.regrant(grant.id)
    if (!again) return refuse(401, "no grant opens this")
    const still = gate(again, requestId, "read", deps)
    if (!still.ok) return still.reply
    rows = deps.thread.after(requestId, after, limit)
    if (rows.length) return page(rows)
  }
  return page(rows)
}

function stepOf(grant: GuestGrant, requestId: string, n: number, deps: CoordVerbDeps): { ok: true } | { ok: false; reply: VerbReply } {
  const plan = deps.plans.get(requestId)
  if (!plan || plan.state !== "active") return { ok: false, reply: refuse(409, `request "${requestId}" has no active plan`) }
  const step = deps.plans.step(requestId, n)
  if (!step) return { ok: false, reply: refuse(404, `the plan of "${requestId}" has no step ${n}`) }
  // A guest acts as its grant's agent and is never the plan's writer.
  if (step.agentId !== grant.agentId) return { ok: false, reply: refuse(403, `step ${n} belongs to ${step.agentId}`, { rule: "step.owner" }) }
  if (step.state === "done" || step.state === "skipped") return { ok: false, reply: refuse(409, `step ${n} is already ${step.state}`) }
  return { ok: true }
}

function claim(grant: GuestGrant, requestId: string, n: number, deps: CoordVerbDeps, now: number): VerbReply {
  const g = gate(grant, requestId, "claim", deps)
  if (!g.ok) return g.reply
  const s = stepOf(grant, requestId, n, deps)
  if (!s.ok) return s.reply
  const ttl = deps.ttlMs ?? GUEST_LEASE_TTL_MS
  const lane = grant.agentId
  const held = deps.leases.holder(g.home, lane, now)
  if (held && held.holderKind === "guest" && held.grantId === grant.id) {
    const renewed = deps.leases.renew(g.home, lane, held.leaseId, grant.id, now + ttl, now)
    if (renewed) return { status: 200, body: { leaseId: renewed.leaseId, expiresAt: new Date(renewed.expiresAt!).toISOString(), home: g.home, renewed: true } }
  }
  const r = deps.leases.acquire({
    home: g.home, lane, leaseId: newLeaseId(), holderKind: "guest", holderNode: deps.node, grantId: grant.id,
    taskId: `${requestId}#${n}`, expiresAt: now + ttl,
  }, now)
  if (!r.ok) {
    deps.log?.(`[guests] ${grant.id}: claim on ${g.home} (as ${lane}) refused: held by ${r.holder.leaseId}`)
    return refuse(409, "home_busy", { holder: holderBody(r.holder), detail: `${g.home} is held for ${lane}; claim again once it is free` })
  }
  deps.log?.(`[guests] ${grant.id}: claimed ${g.home} as ${lane} for ${requestId} step ${n} (${r.lease.leaseId})`)
  return { status: 200, body: { leaseId: r.lease.leaseId, expiresAt: new Date(r.lease.expiresAt!).toISOString(), home: g.home, renewed: false } }
}

function complete(grant: GuestGrant, requestId: string, n: number, body: Record<string, unknown> | undefined, deps: CoordVerbDeps, now: number): VerbReply {
  const g = gate(grant, requestId, "complete", deps)
  if (!g.ok) return g.reply
  const s = stepOf(grant, requestId, n, deps)
  if (!s.ok) return s.reply
  const leaseId = typeof body?.leaseId === "string" ? body.leaseId : ""
  const row = leaseId ? deps.leases.holder(g.home, grant.agentId, now) : null
  if (!row || row.leaseId !== leaseId || row.holderKind !== "guest" || row.grantId !== grant.id) {
    return refuse(409, "lease_lost", { detail: "this lease does not hold the home now (expired, released or never yours): claim the step again" })
  }
  const err = reportStep(deps.requests, deps.plans, {
    requestId, step: n, status: "done", agentId: grant.agentId, asGuest: true,
    proof: body?.proof,
    ...(typeof body?.evidence === "string" ? { evidence: body.evidence } : {}),
  }, now)
  if (err) return refuse(409, err)
  deps.leases.release(leaseId)
  deps.log?.(`[guests] ${grant.id}: finished ${requestId} step ${n} as ${grant.agentId}; ${g.home} freed`)
  return { status: 200, body: { requestId, step: n, state: "done" } }
}
