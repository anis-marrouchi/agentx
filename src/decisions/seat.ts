import { statSync } from "node:fs"
import { resolve } from "node:path"
import { getDecisionBackend, listDecisionBackends } from "./backend"
import { DecisionStore, type DecisionAction, type SeatMode } from "./store"
import { NO_SECOND } from "./catalogue"
import type { AnswersFor, Questions, StateValue } from "./types"

// askSeat — the only entry point a call site should use.
//
// Three properties it must have, in priority order:
//
//   1. It never throws. A seat is an addition to a call site that already
//      works; a decision backend having a bad day must not take down the
//      dispatch path it was bolted onto. Every failure returns null and the
//      caller keeps its existing behaviour.
//
//   2. Every failure is still a row. A seat that records only its successes
//      flatters itself exactly where it matters — a backend that times out
//      on the hard half of the traffic would otherwise show beautiful
//      calibration on the easy half.
//
//   3. Default off. A seat does nothing until an operator names it in
//      config or the environment, and `shadow` never changes behaviour —
//      it only records, so the incumbent stays authoritative through the
//      whole soak.

export interface SeatSettings {
  mode: SeatMode
  backend?: string
  /** Asked when `backend` fails or has no key, in what is left of the same
   *  time. "none": nobody. Unset: the seat's built-in choice (catalogue.ts). */
  second?: string
  /** A model of the first service. */
  model?: string
  timeoutMs?: number
  /** Post-hoc temperature from a fit on this seat's own labeled rows.
   *  1 means "not calibrated yet", which is where every seat starts. */
  temperature?: number
  /** Stop persisting state once this many rows exist for the seat. */
  keepStateRows?: number
  redactState?: boolean
  /** Fraction of would-be-skips to run anyway, keeping an unbiased sample
   *  of the skip region. See DEFAULT_EXPLORE_RATE — this is a correctness
   *  requirement, not a tuning knob. */
  explore?: number
  /** Fraction of turns that skip the seat entirely — no call, incumbent
   *  behaviour — as a randomized control group. Unlike `explore`, which
   *  keeps the seat's own grading honest, this measures what the seat is
   *  worth end to end. Only seats that implement it read it. */
  holdout?: number
}

export interface DecisionsRuntime {
  enabled: boolean
  defaultBackend: string
  seats: Record<string, SeatSettings>
  store: DecisionStore | null
  /** decisions.redactState, for every seat: one switched on by the
   *  environment alone has no per-seat settings to carry it. */
  redactState?: boolean
}

/** A configured seat's timeout when neither the call nor the config sets
 *  one. It was the schema default; it lives here so a seat can tell a
 *  configured value from this fallback (see configuredSeatTimeout). */
export const DEFAULT_SEAT_TIMEOUT_MS = 10_000

/** The timeout the operator wrote for this seat, or undefined. */
export function configuredSeatTimeout(seat: string): number | undefined {
  ensureConfigured()
  return runtime.seats[seat]?.timeoutMs
}

const DEFAULT_RUNTIME: DecisionsRuntime = {
  enabled: false,
  defaultBackend: "local",
  seats: {},
  store: null,
}

let runtime: DecisionsRuntime = { ...DEFAULT_RUNTIME }
let configured = false
/** Set when this process configured itself from agentx.json: the file and the
 *  times, looked at again at most every 2 s, so a long-lived process (the
 *  dashboard, a tool server) follows a switch changed in Settings (#3962). */
let fromFile: { path: string; stamp: string; lookedAt: number } | null = null
const LOOK_AGAIN_MS = 2_000

/** When agentx.json and .env were last written: a key saved in Settings
 *  changes only .env (loadDaemonConfig reads the one in this folder). */
const stampOf = (path: string): string =>
  [path, resolve(process.cwd(), ".env")].map((p) => statSync(p, { throwIfNoEntry: false })?.mtimeMs ?? 0).join(" ")

function fileChanged(): boolean {
  if (!fromFile || Date.now() - fromFile.lookedAt < LOOK_AGAIN_MS) return false
  fromFile.lookedAt = Date.now()
  try {
    return stampOf(fromFile.path) !== fromFile.stamp
  } catch {
    return false
  }
}

/** Called by the daemon after config load, and by the lazy path below for
 *  every other process. */
export function configureDecisions(next: Partial<DecisionsRuntime>): void {
  runtime = { ...DEFAULT_RUNTIME, ...runtime, ...next }
  configured = true
  fromFile = null
}

export function resetDecisionsRuntime(): void {
  runtime = { ...DEFAULT_RUNTIME, seats: {} }
  configured = false
  fromFile = null
}

/**
 * Configure from agentx.json on first use, for processes that are not the
 * daemon.
 *
 * Seats are not a daemon feature, but only the daemon was calling
 * configureDecisions — so `agentx wiki search` and the wiki server ran
 * every seat as "off" and silently fell back, with no error and no
 * recorded row. The failure was invisible precisely because the seat is
 * designed to fail quietly.
 *
 * Best-effort and cached until the file changes, including on failure: a
 * CLI run outside a project has no config, and that must cost one failed
 * read rather than one per call.
 */
function ensureConfigured(): void {
  if (configured && !fileChanged()) return
  configured = true
  try {
    // Required lazily: importing the daemon config from module scope would
    // pull the config graph into every process that touches a seat.
    const { loadDaemonConfig } = require("@/daemon/config") as {
      loadDaemonConfig: () => { decisions?: any }
    }
    const { findConfigPath } = require("@/daemon/config-mutator") as { findConfigPath: () => string }
    const path = findConfigPath()
    fromFile = { path, stamp: stampOf(path), lookedAt: Date.now() }
    const cfg = loadDaemonConfig()?.decisions
    if (!cfg?.enabled) {
      runtime = { ...DEFAULT_RUNTIME, store: runtime.store, redactState: cfg?.redactState === true }
      return
    }

    const { registerBuiltinDecisionBackends } = require("./index") as {
      registerBuiltinDecisionBackends: (...a: any[]) => void
    }
    const b = cfg.backends ?? {}
    registerBuiltinDecisionBackends(b.local, b.simpleJev, b.jev, b.typesafe)

    let store = runtime.store
    try {
      store ??= new DecisionStore({ path: cfg.dbPath })
    } catch {
      /* answer without recording rather than not answer */
    }
    runtime = {
      enabled: true,
      defaultBackend: cfg.defaultBackend,
      redactState: cfg.redactState === true,
      store,
      seats: Object.fromEntries(
        Object.entries(cfg.seats ?? {}).map(([name, seat]: [string, any]) => [
          name,
          { ...seat, redactState: cfg.redactState, keepStateRows: cfg.keepStateRows },
        ]),
      ),
    }
  } catch {
    /* no config, no seats — exactly today's behaviour */
  }
}

/** No decisions config: seats stay off, but one switched on by its env var
 *  (a bench, a one-off run) must still find a backend to answer with
 *  (#3382). A registry that already has backends, a test's mock or the
 *  configured ones, is left as it is. Imported on use: `require` does not
 *  exist under ESM, and ./index imports this module. */
async function registerDefaultBackends(): Promise<void> {
  if (listDecisionBackends().length) return
  const { registerBuiltinDecisionBackends } = await import("./index")
  registerBuiltinDecisionBackends()
}

/** Those of `names` that are registered and have the key they need. */
export async function usableBackends(names: readonly string[]): Promise<string[]> {
  ensureConfigured()
  await registerDefaultBackends()
  const known = listDecisionBackends()
  return names.filter((name) => known.includes(name) && getDecisionBackend(name).hasKey?.() !== false)
}

export function decisionsRuntime(): DecisionsRuntime {
  return runtime
}

const VALID_MODES: readonly SeatMode[] = ["off", "shadow", "active"]

export function parseSeatMode(value: unknown): SeatMode | null {
  if (typeof value !== "string") return null
  const normalized = value.trim().toLowerCase()
  return (VALID_MODES as readonly string[]).includes(normalized)
    ? (normalized as SeatMode)
    : null
}

/** `monitor-prefilter` -> AGENTX_DECISION_SEAT_MONITOR_PREFILTER */
export function seatEnvVar(seat: string): string {
  return `AGENTX_DECISION_SEAT_${seat.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`
}

/**
 * Resolve a seat's mode. Order: per-seat env var, then config, then "off".
 *
 * An invalid value at any level falls through to the next rather than
 * failing loudly — same trade as src/intent/mode.ts. The cost is silence on
 * a typo; the cost of the alternative is a seat accidentally promoted to
 * `active` because someone wrote "Active " with a trailing space.
 *
 * Read every call, never cached, so an operator can flip a seat off without
 * restarting the daemon.
 */
export function getSeatMode(seat: string, env: NodeJS.ProcessEnv = process.env): SeatMode {
  // Configure FIRST, even when the env var will decide the answer.
  //
  // This used to return on the env override before touching the config,
  // which meant the one documented way to switch a seat on for a single
  // process — AGENTX_DECISION_SEAT_<SEAT>=active — also skipped the lazy
  // setup that REGISTERS THE BACKENDS. The seat then reported `active` and
  // every call failed with `unknown decision backend "local"`, so turning
  // a seat on by hand quietly guaranteed it could never answer.
  //
  // It went unnoticed because the commands built around seats
  // (`agentx decide`, `agentx decisions`) call registerBuiltinDecisionBackends
  // themselves, so the path that was broken was the one an operator or a
  // new seat would take.
  ensureConfigured()
  const fromEnv = parseSeatMode(env[seatEnvVar(seat)])
  if (fromEnv) return fromEnv
  if (!runtime.enabled) return "off"
  return parseSeatMode(runtime.seats[seat]?.mode) ?? "off"
}

export interface AskSeatOptions<Q extends Questions> {
  /** What the code would do without the seat. Recorded alongside, which is
   *  what makes agreement and the eventual promotion decision measurable. */
  incumbent?: Partial<Record<keyof Q & string, string | number>>
  links?: Array<{ kind: string; id: string }>
  /** Covariates for recalibration — agent, channel, anything categorical
   *  that plausibly shifts how well calibrated this seat is. */
  features?: Record<string, string | number | boolean | null>
  signal?: AbortSignal
  timeoutMs?: number
  backend?: string
  /** The backend when neither the caller nor the config names one: a seat
   *  with a short budget cannot wait for the default "local" model. It is a
   *  default, not a second try: that is the seat's `second` setting. */
  fallbackBackend?: string
  model?: string
  /** This call's state is never written down, whatever the config says: a
   *  seat that reads a talk sets it. */
  redactState?: boolean
}

export interface SeatResult<Q extends Questions> {
  answers: AnswersFor<Q>
  callId: string | null
  mode: SeatMode
}

/** Record what the caller did with an answer.
 *
 *  Separate from askSeat because the seat owns the answer and the CALLER
 *  owns the policy: askSeat cannot know whether its caller acted. Silent
 *  no-op when there is no store or no call id, like every other recording
 *  path here — observability never breaks the thing it observes. */
/** Attach a ground-truth label to a recorded call. Same contract as
 *  recordSeatOutcome: never throws, a no-op without a store or a call id. */
export function labelSeatCall(
  callId: string | null,
  question: string,
  value: string | number,
  opts: { kind?: "human" | "outcome" | "replay"; labeledBy?: string; note?: string } = {},
): void {
  if (!callId || !runtime.store) return
  try {
    runtime.store.label(callId, question, value, opts)
  } catch {
    /* observability never breaks the caller */
  }
}

export function recordSeatOutcome(
  callId: string | null,
  action: DecisionAction,
  explored = false,
): void {
  if (!callId || !runtime.store) return
  try {
    runtime.store.recordOutcome(callId, action, explored)
  } catch {
    /* observability never breaks the caller */
  }
}

let lastWarnAt = 0

export async function askSeat<Q extends Questions>(
  seat: string,
  state: StateValue,
  questions: Q,
  opts: AskSeatOptions<Q> = {},
): Promise<SeatResult<Q> | null> {
  const mode = getSeatMode(seat)
  if (mode === "off") return null

  const settings = runtime.seats[seat] ?? { mode }
  const named = opts.backend ?? settings.backend ?? opts.fallbackBackend ?? runtime.defaultBackend
  const names = await whoToAsk(named, opts.backend ? undefined : settings.second)
  // One time limit for all of them together: each gets an even share of what
  // is left, so a slow first one cannot use up the second one's turn.
  const limit = opts.timeoutMs ?? settings.timeoutMs ?? (runtime.seats[seat] ? DEFAULT_SEAT_TIMEOUT_MS : undefined)
  const end = limit === undefined ? undefined : performance.now() + limit

  for (const [i, backendName] of names.entries()) {
    if (i > 0 && opts.signal?.aborted) break
    const timeoutMs = end === undefined ? undefined : names.length === 1 ? limit : Math.max(1, Math.floor((end - performance.now()) / (names.length - i)))
    const started = Date.now()
    // The model belongs to the service it was chosen for.
    const model = opts.model ?? (backendName === named ? settings.model : undefined)
    try {
      const backend = getDecisionBackend(backendName)
      const response = await backend.decide({ state, questions, model, abortSignal: opts.signal, timeoutMs })
      const callId = record(seat, mode, state, questions, response, opts, settings)
      return { answers: response.answers, callId, mode }
    } catch (err: any) {
      recordFailure(seat, mode, state, questions, backendName, model, opts, settings, started, err)
      warnThrottled(seat, backendName, err)
    }
  }
  return null
}

/** The service asked first, then the second one. One without its key is left
 *  out when the other has one; with no usable one the first is still asked,
 *  so the missing key is recorded as a failure. */
async function whoToAsk(first: string, second: string | undefined): Promise<string[]> {
  try {
    if (!second || second === NO_SECOND || second === first) {
      await registerDefaultBackends()
      return [first]
    }
    const usable = await usableBackends([first, second])
    return usable.length ? usable : [first]
  } catch {
    return [first]
  }
}

function record<Q extends Questions>(
  seat: string,
  mode: SeatMode,
  state: StateValue,
  questions: Q,
  response: Awaited<ReturnType<ReturnType<typeof getDecisionBackend>["decide"]>>,
  opts: AskSeatOptions<Q>,
  settings: SeatSettings,
): string | null {
  if (!runtime.store) return null
  try {
    return runtime.store.recordCall({
      seat,
      mode,
      backend: response.meta.backend,
      model: response.model,
      meta: response.meta,
      state,
      questions,
      answers: response.answers as Record<string, any>,
      usage: response.usage,
      incumbent: toIncumbent(opts.incumbent),
      links: opts.links,
      features: opts.features,
      keepState: !(opts.redactState || redacted(settings)),
    })
  } catch {
    // Recording is observability. It never breaks the call it observes.
    return null
  }
}

function recordFailure<Q extends Questions>(
  seat: string,
  mode: SeatMode,
  state: StateValue,
  questions: Q,
  backend: string,
  model: string | undefined,
  opts: AskSeatOptions<Q>,
  settings: SeatSettings,
  started: number,
  err: any,
): void {
  if (!runtime.store) return
  try {
    runtime.store.recordCall({
      seat,
      mode,
      backend,
      model: model ?? "unknown",
      meta: {
        structureMode: "text",
        answerMode: "probabilities",
        retries: 0,
        stateTruncated: false,
        latencyMs: Date.now() - started,
      },
      state,
      questions,
      answers: {},
      incumbent: toIncumbent(opts.incumbent),
      links: opts.links,
      features: opts.features,
      error: String(err?.message ?? err).slice(0, 500),
      keepState: !(opts.redactState || redacted(settings)),
    })
  } catch {
    /* observability never breaks the caller */
  }
}

/** The seat's own redaction, else the global one. */
function redacted(settings: SeatSettings): boolean {
  return settings.redactState ?? runtime.redactState ?? false
}

function toIncumbent(
  incumbent: Record<string, string | number | undefined> | undefined,
): Record<string, { value: string | number }> | undefined {
  if (!incumbent) return undefined
  const out: Record<string, { value: string | number }> = {}
  for (const [question, value] of Object.entries(incumbent)) {
    if (value !== undefined) out[question] = { value }
  }
  return out
}

/** At most one line a minute. A backend that is down fails on every call,
 *  and a log line per call would bury the thing that actually broke. */
function warnThrottled(seat: string, backend: string, err: any): void {
  const now = Date.now()
  if (now - lastWarnAt < 60_000) return
  lastWarnAt = now
  console.warn(
    `[decisions] seat "${seat}" on backend "${backend}" failed: ${err?.message ?? err}`,
  )
}
