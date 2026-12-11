import type { AutonomyLevel } from "@/guard/autonomy"
import type { GuestGrant } from "@/guests/store"
import { GUEST_SCOPE_PREFIX, NO_GRANT, PAUSED, WAITING_HOST } from "@/guests/grants"
import { leaseHomeOfText } from "@/agents/work-lane"

// --- Why an agent or a guest may or may not act on a home (#2150 PR C) ---
//
// `explain` answers one question: may <who> <read|post|claim|complete> on
// <home>, and which rule says so. The rule checks below are the ones the
// coordination verbs run (PR D), so there is one copy of the rules and
// explain cannot drift from what the verbs do.

export const COORD_ACTIONS = ["read", "post", "claim", "complete"] as const
export type CoordAction = (typeof COORD_ACTIONS)[number]

/** The least grant level each verb needs (design v3). */
export const VERB_LEVEL: Record<CoordAction, AutonomyLevel> = {
  read: "report",
  post: "propose",
  claim: "act",
  complete: "act",
}

const LEVEL_RANK: Record<AutonomyLevel, number> = { report: 0, propose: 1, act: 2 }

/** One rule and what it found. `ok: null` means the rule is not checked
 *  here (it neither allows nor refuses). */
export interface RuleResult {
  rule: string
  ok: boolean | null
  detail?: string
}

export interface HomeHolderView {
  lane: string
  kind: "local" | "guest"
  holderId: string
  taskId?: string
  /** The guest grant that holds the row. */
  grantId?: string
  since: string
  /** When a guest row ends unless renewed; null for a local run (#2150 PR D). */
  expiresAt: string | null
}

export interface Explanation {
  allowed: boolean
  action: CoordAction
  who: string
  home: string
  because: RuleResult[]
  holder: HomeHolderView | null
}

export interface ExplainDeps {
  hasAgent: (agentId: string) => boolean
  /** The grant as it stands now (settled: expired ends, a decided card counts). */
  getGrant: (grantId: string) => GuestGrant | null
  /** Who holds the home lease of `agentId` on `home`, if anyone. */
  holder: (agentId: string, home: string) => {
    holderId: string; taskId?: string; startedAt: number; kind?: "local" | "guest"; expiresAt?: number | null; grantId?: string
  } | null
}

export type ExplainResult =
  | { ok: true; explanation: Explanation }
  | { ok: false; status: 400; error: string }

export const BAD_HOME = "home must name its project: group/project#12"

export function isCoordAction(v: unknown): v is CoordAction {
  return typeof v === "string" && (COORD_ACTIONS as readonly string[]).includes(v)
}

/** grant.active: the grant is open now. */
export function checkGrantState(grant: GuestGrant): RuleResult {
  if (grant.state === "active") return { rule: "grant.active", ok: true }
  const detail = grant.state === "pending" ? WAITING_HOST : grant.state === "paused" ? PAUSED : NO_GRANT
  return { rule: "grant.active", ok: false, detail }
}

/** grant.homes: the host listed this home on the grant (B5). A grant with
 *  no homes has no coordination access. */
export function checkGrantHome(grant: GuestGrant, home: string): RuleResult {
  const homes = (grant.homes ?? []).map((h) => leaseHomeOfText(h)).filter((h): h is string => !!h)
  if (homes.length === 0) return { rule: "grant.homes", ok: false, detail: "no request homes on this grant; the host adds them" }
  return homes.includes(home)
    ? { rule: "grant.homes", ok: true, detail: `${home} listed` }
    : { rule: "grant.homes", ok: false, detail: `${home} not listed` }
}

/** grant.level: the grant's level is at least the verb's. */
export function checkGrantLevel(level: AutonomyLevel, action: CoordAction): RuleResult {
  const need = VERB_LEVEL[action]
  return LEVEL_RANK[level] >= LEVEL_RANK[need]
    ? { rule: "grant.level", ok: true, detail: `${level} may ${action}` }
    : { rule: "grant.level", ok: false, detail: `${level} cannot ${action}; needs ${need}` }
}

/** home.lease: another run or a guest holds the home now. */
export function checkHomeLease(holder: HomeHolderView | null): RuleResult {
  return holder
    ? {
      rule: "home.lease", ok: false,
      detail: holder.kind === "guest"
        ? `held by guest grant ${holder.grantId ?? "?"} (${holder.holderId}) until ${holder.expiresAt}; a claim waits or is refused until it ends`
        : `held by ${holder.holderId}${holder.taskId ? ` (run ${holder.taskId})` : ""} since ${holder.since}; a local run waits in line, a guest claim gets home_busy`,
    }
    : { rule: "home.lease", ok: true, detail: "free" }
}

/** ask (#2116) is not built yet: shown, never counted. */
export const ASK_RULE: RuleResult = { rule: "ask", ok: null, detail: "not checked until #2116" }

const COMPLETE_RULE: RuleResult = { rule: "step.owner", ok: null, detail: "checked per step when reported (the step's agent or the plan's writer)" }

function holderView(deps: ExplainDeps, agentId: string, home: string): HomeHolderView | null {
  const h = deps.holder(agentId, home)
  if (!h) return null
  return {
    lane: agentId, kind: h.kind ?? "local", holderId: h.holderId,
    ...(h.taskId ? { taskId: h.taskId } : {}), ...(h.grantId ? { grantId: h.grantId } : {}),
    since: new Date(h.startedAt).toISOString(),
    expiresAt: typeof h.expiresAt === "number" ? new Date(h.expiresAt).toISOString() : null,
  }
}

/** May `who` (an agent id, or `guest:<grantId>`) do `action` on `home`? */
export function explainAccess(input: { who: unknown; home: unknown; action?: unknown }, deps: ExplainDeps): ExplainResult {
  const who = String(input.who ?? "").trim()
  if (!who) return { ok: false, status: 400, error: "who is required: an agent id, or guest:<grantId>" }
  const action = input.action === undefined || input.action === "" ? "read" : input.action
  if (!isCoordAction(action)) return { ok: false, status: 400, error: `action must be one of ${COORD_ACTIONS.join(", ")}` }
  const home = leaseHomeOfText(input.home)
  if (!home) return { ok: false, status: 400, error: BAD_HOME }

  const because: RuleResult[] = []
  let holder: HomeHolderView | null = null
  let lane: string | null = null

  if (who.startsWith(GUEST_SCOPE_PREFIX)) {
    const grant = deps.getGrant(who.slice(GUEST_SCOPE_PREFIX.length))
    if (!grant) {
      because.push({ rule: "grant.known", ok: false, detail: NO_GRANT })
    } else {
      because.push({ rule: "grant.known", ok: true, detail: `acts as ${grant.agentId}` })
      because.push(checkGrantState(grant), checkGrantHome(grant, home), checkGrantLevel(grant.level, action))
      lane = grant.agentId
    }
  } else if (!deps.hasAgent(who)) {
    because.push({ rule: "agent.known", ok: false, detail: `no agent "${who}" on this node` })
  } else {
    because.push({ rule: "agent.known", ok: true })
    lane = who
  }

  if (lane) {
    holder = holderView(deps, lane, home)
    if (action === "claim") because.push(checkHomeLease(holder))
    if (action === "complete") because.push(COMPLETE_RULE)
  }
  because.push(ASK_RULE)

  const allowed = because.every((r) => r.ok !== false)
  return { ok: true, explanation: { allowed, action, who, home, because, holder } }
}
