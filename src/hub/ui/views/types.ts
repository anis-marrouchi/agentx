// The data views' input (#2755, orca-design advanced-components.md). These
// shapes and adapt.ts are the only files that know the daemon's records;
// the views only read what is written here (V8).
import type { PartState } from "../agent/types"

/** One step of a request's plan, placed in time, in its owner's lane. */
export interface LaneStepPart {
  id: string
  title: string
  /** Who holds the step, as a display name: one lane per owner. */
  owner: string
  state: PartState
  /** When its owner was given the step (ms); null: not yet. */
  startAt: number | null
  /** When it finished (ms); null while it is open. */
  endAt: number | null
}

/** One step of a run, on the run's time axis. A wait is the gap a run spent
 *  paused for another run or a person, shown as its own dashed row. */
export interface WaterfallStepPart {
  id: string
  title: string
  state: PartState
  startAt: number
  durationMs: number
  note?: string
  wait?: boolean
  /** Its numbers in one short line ("in 13.5k · out 307 · $0.08"). */
  figures?: string
  /** 1: nested under the step above it (a tool under its model call). */
  depth?: number
  /** Where its numbers come from ("Claude Code log usage, …"): shown on
   *  hover and as a table column. */
  source?: string
}

/** One usage window of one account: how much is used, and when it resets. */
export interface UsageWindowPart {
  id: string
  /** "Claude, this week": the account or engine and the window, in words. */
  label: string
  /** 0..1. */
  used: number
  startAt: number
  resetsAt: number
  /** New runs use this account. */
  active: boolean
  signedOut?: boolean
  /** Points per hour measured from the readings of the last hours (#3137); else the pace since the window began. */
  burnPerHour?: number
}

/** One day's tokens, split by kind. */
export interface DayTokensPart {
  /** YYYY-MM-DD. */
  day: string
  tasks: number
  /** New input, cache writes included: what the model read for the first time. */
  fresh: number
  cacheRead: number
  output: number
}

/** One agent's share of the period. */
export interface AgentSharePart { name: string; tokens: number }
