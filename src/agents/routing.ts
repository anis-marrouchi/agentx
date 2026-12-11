import { askSeat } from "@/decisions/seat"
import { PRE_SPAWN_SEAT_TIMEOUT_MS } from "@/decisions/limits"
import { CACHE_TTL_MS } from "./prompt-cache"
import { jobKey, type JobType } from "@/improve/cost"
import {
  TASK_TIER_SEAT,
  taskTierQuestions,
  taskTierState,
  needsFlagship,
  type TaskTierAnswers,
  type TaskTierInput,
} from "@/decisions/seats/task-tier"

// Picking a cheaper model for work that does not need an expensive one.
//
// The policy, in one line: keep the flagship unless the seat is ACTIVE and
// confidently says the task is mechanical.
//
// Every branch that is not that leads to the flagship — seat off, seat in
// shadow, backend unreachable, answer above the threshold, no cheap model
// configured, a follow-up turn. That is not defensiveness for its own
// sake. Downgrading is invisible in the output: the reply still arrives,
// still reads fluently, and is simply worse in ways nobody checks. An
// outage that silently made the whole fleet dumber would cost far more
// than the tokens it saved, so the failure has to land on the expensive
// side.
//
// Follow-ups are where this gets interesting, and the answer is
// arithmetic rather than caution.
//
// Switching models mid-session is mechanically trivial — the session is a
// transcript and the model is a per-invocation flag, which is exactly what
// Claude Code's /model does. The cost is that the PROMPT CACHE IS PER
// MODEL. Resuming on a different model means that model has no cache for
// the transcript and reads all of it at full price.
//
// Published rates, opus-5 against haiku-4.5:
//
//   opus cached read   $0.50/M        haiku uncached read  $1.00/M
//   opus output       $25.00/M        haiku output          $5.00/M
//
// So the swap costs 2x more on input and saves $20/M on output, and it is
// cheaper only when
//
//   session_tokens < 40 x reply_tokens
//
// A task worth downgrading is by definition one whose answer is short —
// an acknowledgement, a status echo. Ten tokens of reply puts the
// break-even at a 400-token session. On any real conversation the swap
// LOSES, and it loses precisely on the traffic this seat exists to catch.
//
// That reverses once the cache is COLD. After the cache TTL there is no
// cached read to give up: opus pays $5.00/M and haiku $1.00/M, and the
// cheap model wins outright. So a follow-up is routable exactly when the
// session has been idle long enough that nothing is cached any more.

/** Below this P(needs the strongest model), a cheaper one will do.
 *
 *  Low on purpose. This is not the point at which a small model becomes
 *  adequate — it is the point past which being wrong is cheap, and the
 *  asymmetry between "saved a fraction of a cent" and "gave a subtly wrong
 *  answer nobody caught" is not close. */
export const DOWNGRADE_BELOW = 0.2

/** Channels where the person picked the model themselves — in the desktop
 *  app, or as agentx/<agent> in OpenCode's model menu. Downgrading there is
 *  overriding them, so routing never applies. Exported so an offline
 *  replay (scripts/backtest-jev.ts) applies the same rule as this path. */
export function channelKeepsConfiguredModel(channel: string | null | undefined): boolean {
  return channel === "voice" || channel === "desktop" || channel === "opencode"
}

/** How long a cached prefix is assumed to live. One value for routing, the
 *  cost signals and the resume gate's default: see ./prompt-cache. An hour
 *  is assumed because it is the assumption whose error is cheap — see the
 *  note above. Re-exported here so existing importers keep working. */
export { CACHE_TTL_MS }

/** Resolve only models compatible with the agent's CLI engine. An omitted
 *  model leaves the agent on its configured default. */
export function cheapModelForEngine(
  tier: string,
  routing?: { cheapModel?: string; cheapModels?: { "claude-code"?: string; "codex-cli"?: string } },
): string | undefined {
  if (tier === "claude-code") {
    const model = routing?.cheapModels?.[tier] ?? routing?.cheapModel
    return model && /^(claude-|haiku$|sonnet$|opus$)/.test(model) ? model : undefined
  }
  if (tier === "codex-cli") {
    const model = routing?.cheapModels?.[tier]
    return model && /^(gpt-|o\d)/.test(model) ? model : undefined
  }
  return undefined
}

export interface RouteResult {
  /** The model to use, or undefined to leave the agent's own default. */
  model?: string
  /** True when this call moved the task off the flagship. */
  downgraded: boolean
  /** P(needs the strongest model), or null when nothing was asked. */
  needsFlagship: number | null
  /** "answered": an active seat gave an answer. "failed": the seat was
   *  asked and threw or timed out. Unset: not asked, or in shadow. A cold
   *  resume moves a session's model only on answers, never on a failure
   *  (#2001). */
  seat?: "answered" | "failed"
  reason: string
}

export interface RouteOptions extends TaskTierInput {
  /** The model to drop to. Usually from config; no downgrade without it. */
  cheapModel?: string | null
  threshold?: number
  /** Idle time on the session being resumed, or null when starting fresh.
   *  Only consulted for follow-ups. */
  sessionIdleMs?: number | null
  /** How long a cached prefix is assumed to survive. */
  cacheTtlMs?: number
}

/**
 * Decide whether this task can run on a cheaper model.
 *
 * Never throws and never blocks: a routing decision must not be able to
 * stop a task from running.
 */
export async function routeTaskModel(opts: RouteOptions): Promise<RouteResult> {
  const keep = (reason: string, p: number | null = null, seat?: "answered" | "failed"): RouteResult => ({
    downgraded: false, needsFlagship: p, reason, ...(seat ? { seat } : {}),
  })

  if (channelKeepsConfiguredModel(opts.channel)) {
    return keep(`${opts.channel} requests retain the configured model`)
  }

  if (!opts.cheapModel) return keep("no cheaper model configured")

  // A follow-up onto a WARM cache is the losing case above. Idle longer
  // than the TTL and there is nothing left to lose, so it is routable.
  //
  // One hour, not the five-minute default, because the assumption has to
  // be the one that fails safely: over-estimating how long the cache lives
  // means occasionally keeping the flagship when a swap would have been
  // free, while under-estimating means routinely paying double on input.
  if (opts.isFollowUp) {
    const idle = opts.sessionIdleMs ?? 0
    const ttl = opts.cacheTtlMs ?? CACHE_TTL_MS
    if (idle < ttl) {
      return keep(`follow-up on a warm cache (idle ${Math.round(idle / 1000)}s) — swapping would cost more than it saves`)
    }
  }

  let result
  try {
    result = await askSeat(
      TASK_TIER_SEAT,
      taskTierState(opts),
      taskTierQuestions,
      {
        // The incumbent is "always flagship", which is what this has to beat.
        incumbent: { needsFlagship: 1 },
        features: { agent: opts.agent, channel: opts.channel ?? "unknown" },
        // Pre-spawn: without this the backend default (30s) bounded the
        // wait, and the step was seen taking minutes under load.
        timeoutMs: PRE_SPAWN_SEAT_TIMEOUT_MS,
      },
    )
  } catch {
    return keep("routing seat threw — keeping the flagship", null, "failed")
  }

  if (!result) return keep("routing seat unavailable — keeping the flagship", null, "failed")

  const p = needsFlagship(result.answers as TaskTierAnswers)

  // Shadow records the answer and changes nothing. This is the whole
  // point of a soak: the rows accumulate against real traffic while the
  // incumbent stays authoritative, so promotion is a decision made on
  // evidence rather than on how good the idea sounded.
  if (result.mode !== "active") {
    return keep(`shadow — would ${p < (opts.threshold ?? DOWNGRADE_BELOW) ? "downgrade" : "keep"} (${p.toFixed(2)})`, p)
  }

  const threshold = opts.threshold ?? DOWNGRADE_BELOW
  if (p >= threshold) return keep(`needs the flagship (${p.toFixed(2)})`, p, "answered")

  return {
    model: opts.cheapModel,
    downgraded: true,
    needsFlagship: p,
    seat: "answered",
    reason: `mechanical task (${p.toFixed(2)} below ${threshold}) → ${opts.cheapModel}`,
  }
}

// --- Job type → model table (#2012) ---
//
// A fixed rule like the triage model below: a row names one repeating job
// (a cron, a workflow, or a kind of daemon wake) and the model its runs
// use. Nothing is asked. The rows live in config and are read at each
// start, so a deleted row applies to the next run. No rows: no change.

export interface JobModelRow {
  agent?: string
  channel: string
  job: string
  model: string
  off?: string
}

export interface JobModelOptions {
  tier: string
  jobType: JobType
  rows?: JobModelRow[]
  isFollowUp: boolean
  sessionIdleMs?: number | null
  cacheTtlMs?: number
}

/** The job id a row matches: the workflow id, the cron id, or
 *  `wake:<kind>`. Null for a chat job type, which no row can name. */
export function jobIdOf(jt: JobType): string | null {
  return jt.workflowId ?? jt.cronId ?? (jt.wakeKind ? `wake:${jt.wakeKind}` : null)
}

/** A row job that matches every run on the row's channel (#2891). */
export const ANY_JOB = "*"

/** The table's model for this run, or a kept result. Pure: no seat, no I/O. */
export function tableModelFor(opts: JobModelOptions): RouteResult {
  const keep = (reason: string): RouteResult => ({ downgraded: false, needsFlagship: null, reason })
  const jt = opts.jobType
  if (!opts.rows?.length) return keep("no job model rows")
  if (channelKeepsConfiguredModel(jt.channel)) return keep(`${jt.channel} requests retain the configured model`)
  const job = jobIdOf(jt)
  // A row with job "*" covers every run on its channel that no row names,
  // chat runs included (#2891): it moves an agent's whole a2a or requests
  // traffic. Only the wake for owner's words that reopen a closed request
  // (wake:owner-words) skips it; an exact row still can take that run.
  const ownerWords = jt.wakeKind === "owner-words"
  if (!job && !opts.rows.some((r) => !r.off && r.job === ANY_JOB && r.channel === jt.channel)) {
    return keep("a chat job type has no row")
  }
  // A row naming this agent wins over a row for every agent, in any order;
  // a row naming the job wins over a "*" row.
  const onChannel = opts.rows.filter((r) => !r.off && r.channel === jt.channel)
  const exact = job ? onChannel.filter((r) => r.job === job) : []
  const any = ownerWords ? [] : onChannel.filter((r) => r.job === ANY_JOB)
  const row = exact.find((r) => r.agent === jt.agentId) ?? exact.find((r) => !r.agent)
    ?? any.find((r) => r.agent === jt.agentId) ?? any.find((r) => !r.agent)
  if (!row) return keep(`no row for ${jobKey(jt)}`)
  const model = cheapModelForEngine(opts.tier, { cheapModels: { [opts.tier]: row.model } })
  if (!model) return keep(`row model ${row.model} does not fit ${opts.tier}`)
  if (opts.isFollowUp) {
    const idle = opts.sessionIdleMs ?? 0
    const ttl = opts.cacheTtlMs ?? CACHE_TTL_MS
    if (idle < ttl) return keep(`follow-up on a warm cache (idle ${Math.round(idle / 1000)}s) — keeping the session's model`)
  }
  return { model, downgraded: true, needsFlagship: null, reason: `${jobKey(jt)} → ${model} (row)` }
}

// --- Triage model (#615) ---
//
// A fixed rule next to the seat above: a run started only by triage
// events (a label added or removed, an issue closed) goes to a cheaper
// model named in config. Nothing is asked; the event kind decides. Off
// until `session.triage.models` names a model for the agent's engine.
//
// The warm-cache arithmetic above holds here too: a label event on an
// issue whose session ran a few minutes ago keeps the session's model,
// because swapping would re-read the whole transcript uncached.

/** Event actions that count as triage when `session.triage.actions` is
 *  not set. */
export const DEFAULT_TRIAGE_ACTIONS: readonly string[] = ["labeled", "unlabeled", "closed"]

export interface TriageModelConfig {
  /** The model per CLI engine. Unset for an engine: no triage model. */
  models?: { "claude-code"?: string; "codex-cli"?: string }
  /** Event actions that count as triage. */
  actions?: string[]
}

export interface TriageModelOptions {
  tier: string
  channel: string
  /** Every event action this run collapsed (GitHub debounce, #612).
   *  Unset or empty: the run did not start from a platform event. */
  eventActions?: string[]
  triage?: TriageModelConfig
  isFollowUp: boolean
  sessionIdleMs?: number | null
  cacheTtlMs?: number
}

/**
 * The triage model for this run, or a kept result. Pure: no seat, no I/O.
 * A run counts as triage only when every action it collapsed is a triage
 * action, so "opened, labeled" stays on the agent's own model.
 */
export function triageModelFor(opts: TriageModelOptions): RouteResult {
  const keep = (reason: string): RouteResult => ({ downgraded: false, needsFlagship: null, reason })
  if (channelKeepsConfiguredModel(opts.channel)) return keep(`${opts.channel} requests retain the configured model`)
  const actions = opts.eventActions ?? []
  if (!actions.length) return keep("not started by a platform event")
  const triageActions = opts.triage?.actions ?? DEFAULT_TRIAGE_ACTIONS
  const other = actions.find((a) => !triageActions.includes(a))
  if (other) return keep(`"${other}" is not a triage action`)
  const model = cheapModelForEngine(opts.tier, { cheapModels: opts.triage?.models })
  if (!model) return keep(`no triage model set for ${opts.tier}`)
  if (opts.isFollowUp) {
    const idle = opts.sessionIdleMs ?? 0
    const ttl = opts.cacheTtlMs ?? CACHE_TTL_MS
    if (idle < ttl) return keep(`follow-up on a warm cache (idle ${Math.round(idle / 1000)}s) — keeping the session's model`)
  }
  return {
    model,
    downgraded: true,
    needsFlagship: null,
    reason: `triage event (${actions.join(", ")}) → ${model}`,
  }
}
