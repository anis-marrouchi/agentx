// --- Move off Antigravity before a Gemini limit runs out (the owner, 2026-12-05) ---
//
// "I don't want to put the coder on Gemini without the coder having a
// mechanism that gets him switch before hitting any limit, whether it's the
// five-hour or the weekly."
//
// An agent whose own CLI is Antigravity counts as held when the group its
// model draws on (Gemini, or Claude and GPT) is near either limit, from
// `agy /usage` (antigravity-plan-usage.ts). The CLI switch then moves the
// chat to the next allowed CLI (limit-switch-turn.ts), on cold and resumed
// turns alike: agy has no plan gate that would hold the run itself.
//
//   - five-hour window: held at AGY_FIVE_HOUR_LEFT or less left;
//   - weekly window:    held at AGY_WEEKLY_LEFT or less left;
//   - no reading, or one older than AGY_READING_MAX_AGE_MS: held (no room
//     is assumed when nothing says there is);
//   - a moved chat comes back only with AGY_BACK_MARGIN more left on both.

import type { AgyPlanUsage } from "./antigravity-plan-usage"

/** The model group a window belongs to: "gemini" or "other" (Claude and GPT). */
export type AgyGroup = "gemini" | "other"

/** The group an Antigravity model id draws on. */
export function agyGroupOf(model: string | undefined | null): AgyGroup {
  return /^gemini-/.test(String(model ?? "").trim()) ? "gemini" : "other"
}

// The owner 2026-12-07: "it shall be using anti-gravity till we deplete... finish
// the limits there, and then we just get back to Claude Code". So the weekly
// limit is used down to AGY_WEEKLY_LEFT: about three of the largest Coder
// runs on 12-06/07 (each moved the five-hour window 3-5 points; a weekly
// point is a larger share), so a run that starts just above it ends before
// the week is out. A run that still hits the limit mid-turn is rerun once on
// the next CLI (#3077), so no work is lost. The five-hour guard stays at 20%.
export const AGY_FIVE_HOUR_LEFT = 0.2
export const AGY_WEEKLY_LEFT = 0.03
export const AGY_BACK_MARGIN = 0.02
export const AGY_READING_MAX_AGE_MS = 10 * 60_000

export interface AgyHold {
  /** The window that holds, e.g. "gemini_five_hour"; none when the reading is missing or old. */
  window?: string
  why: string
}

const pct = (f: number) => `${Math.round(f * 100)}%`

/**
 * Why an agent on Antigravity with `model` must not start this turn there,
 * or null when both of its group's limits have room. `back`: the stricter
 * check for a moved chat coming back.
 */
export function agyHold(usage: AgyPlanUsage | null, model: string | undefined, now: number, back = false): AgyHold | null {
  const group = agyGroupOf(model)
  if (!usage) return { why: "no Antigravity usage reading" }
  const age = now - usage.readAt
  if (age > AGY_READING_MAX_AGE_MS) return { why: `the Antigravity usage reading is ${Math.round(age / 60_000)} min old` }
  const mine = usage.windows.filter((w) => w.window.startsWith(`${group}_`))
  if (!mine.some((w) => w.window.endsWith("_seven_day"))) return { why: `no weekly reading for the ${group} group` }
  for (const w of mine) {
    const left = w.resetsAt !== undefined && w.resetsAt <= now ? 1 : 1 - w.utilization
    const at = (w.window.endsWith("_five_hour") ? AGY_FIVE_HOUR_LEFT : AGY_WEEKLY_LEFT) + (back ? AGY_BACK_MARGIN : 0)
    if (left <= at) return { window: w.window, why: `${w.window} has ${pct(left)} left (moves at ${pct(at)} or less)` }
  }
  return null
}

/**
 * Why an Antigravity run may not use `model`, or null when it may. Only a
 * named Gemini model: with none, agy picks its own default, which the guard
 * cannot place in a limit group ahead of the run.
 */
export function agyModelProblem(model: string | undefined | null): string | null {
  const m = String(model ?? "").trim()
  if (agyGroupOf(m) === "gemini") return null
  return m
    ? `Antigravity runs only Gemini models here: "${m}" is not a gemini-* model`
    : "Antigravity needs a gemini-* model set: without one agy picks its own default"
}
