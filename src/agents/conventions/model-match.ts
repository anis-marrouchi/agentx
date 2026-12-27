// --- The same or closest model on another CLI (#2351) ---
//
// When an agent moves to another CLI because its own is near a limit, it
// keeps its model where that CLI offers it, and otherwise takes the model of
// the same class there. Classes come from each CLI's own model descriptions:
// `codex debug models` (codex-cli 0.171.0) and `agy models` (agy 1.5.19).
// Neither the CLI nor its docs rank the Gemini 4 models; the owner set their ranks.
//
// It sits next to seed-models.ts so the #2349 live model list can replace the
// ids without touching the rule. It imports only seed-models.ts, which has
// no imports beyond types, so the Hub bundle may read it.
import type { ConventionTier } from "./types"
import { SEED_MODELS } from "./seed-models"

export type ModelClass = "top" | "everyday" | "fast"

export const MODEL_CLASSES: Partial<Record<ConventionTier, Record<ModelClass, readonly string[]>>> = {
  "claude-code": { top: ["claude-opus-5-5", "claude-fable-5-2"], everyday: ["claude-sonnet-5-5"], fast: ["claude-haiku-5-5"] },
  // "most capable … complex coding", "go-to … coding and everyday work", "fast and affordable … easier tasks"
  "codex-cli": { top: ["gpt-6.2-astra"], everyday: ["gpt-6.2-sol"], fast: ["gpt-6-luna"] },
  // Antigravity offers Claude Opus 5.5 and Sonnet 5.5 itself, on Google's limit.
  // Gemini 4 ranks set by the owner (voice, 5 Dec 2026, #3071): Neon top, Carbon
  // everyday, Hydrogen fast. Argon is not ranked, so it is never guessed.
  "antigravity-cli": {
    // Every effort `agy models` (1.5.25) lists for each ranked family.
    top: ["claude-opus-5-5-high", "gemini-4-neon-high", "gemini-4-neon-medium", "gemini-4-neon-xhigh", "gemini-4-neon-low"],
    everyday: ["claude-sonnet-5-5-medium", "gemini-4-carbon-high", "gemini-4-carbon-medium", "gemini-4-carbon-low"],
    fast: ["gemini-3.8-flash-medium", "gemini-4-hydrogen-medium", "gemini-4-hydrogen-high", "gemini-4-hydrogen-xhigh", "gemini-4-hydrogen-low"],
  },
}

/** The model id without a context suffix ("[1m]"), with a Hub short name
 *  ("opus") turned into the id it stands for on that engine. */
export function normalModel(tier: string | undefined, model: string | undefined): string | null {
  const m = String(model ?? "").trim().replace(/\[[^\]]*\]$/, "")
  if (!m) return null
  const seed = (SEED_MODELS as Record<string, readonly { id: string; choice?: string }[]>)[tier ?? "claude-code"] ?? []
  return seed.find((s) => s.choice === m && s.id !== m)?.id ?? m
}

/** The class of `model` on `tier`, or null when the table does not rank it. */
export function modelClass(tier: string | undefined, model: string | undefined): ModelClass | null {
  const m = normalModel(tier, model)
  const table = MODEL_CLASSES[(tier ?? "claude-code") as ConventionTier]
  if (!m || !table) return null
  return (Object.keys(table) as ModelClass[]).find((c) => table[c].some((id) => id === m || id.startsWith(`${m}-`))) ?? null
}

/**
 * The model a run on `fromTier` with `model` would use on `toTier`: the same
 * model when that CLI offers it (exact), else the first of the same class.
 * Null when neither is known: the move is not made on a guess.
 */
export function matchModel(model: string | undefined, fromTier: string | undefined, toTier: string): { model: string; exact: boolean } | null {
  const m = normalModel(fromTier, model)
  const target = MODEL_CLASSES[toTier as ConventionTier]
  if (!m || !target) return null
  const ids = Object.values(target).flat()
  const same = ids.find((id) => id === m || id.startsWith(`${m}-`))
  if (same) return { model: same, exact: true }
  const c = modelClass(fromTier, m)
  return c ? { model: target[c][0], exact: false } : null
}
