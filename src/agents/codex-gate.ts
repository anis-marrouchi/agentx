/**
 * Codex trial gate (#2891, the owner 2026-12-10): which runs may go to the
 * codex-cli engine, and whether a Codex diff touched UI files.
 *
 * Pure functions; the registry wires them in (turnEngineFor), the PR
 * labeller and the `agentx/codex-gate` status check read the results.
 *
 * Rules, from the plan on agentx#2891 (c7592332855):
 *  (a) a run goes to Codex only if the agent is in the trial, the message
 *      and its labels carry no UI word, and the "is it UI work" check (a
 *      Haiku call, passed in as `isUi`) says no. Unknown = stay on Claude.
 *  (b) after the run, a diff touching a UI path blocks the PR
 *      (`codex-ui-blocked`) and the work is redone on Claude.
 */

export type CodexTrialMode = "off" | "shadow" | "active"

export interface CodexTrialSettings {
  mode: CodexTrialMode
  agents: string[]
  uiWords: string[]
  uiPaths: string[]
}

export interface CodexPickInput {
  agentId: string
  text: string
  labels?: string[]
}

export interface CodexPick {
  /** True: this run goes to codex-cli (mode active) or would (shadow). */
  codex: boolean
  /** True only in mode active with codex true: the caller moves the run. */
  move: boolean
  why: string
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** A UI word as a whole word (so "ui" does not match "build"), any case. */
export function uiWordIn(text: string, words: readonly string[]): string | null {
  for (const w of words) {
    if (!w) continue
    if (new RegExp(`(^|[^a-z0-9])${escape(w.toLowerCase())}([^a-z0-9]|$)`, "i").test(text)) return w
  }
  return null
}

export async function codexPick(
  s: CodexTrialSettings | undefined,
  input: CodexPickInput,
  isUi: (text: string) => Promise<boolean | null>,
): Promise<CodexPick> {
  const stay = (why: string): CodexPick => ({ codex: false, move: false, why })
  if (!s || s.mode === "off") return stay("codex trial off")
  if (!s.agents.includes(input.agentId)) return stay(`${input.agentId} is not in the codex trial`)
  const label = (input.labels ?? []).find((l) => uiWordIn(l, s.uiWords))
  if (label) return stay(`label "${label}" is UI work`)
  const word = uiWordIn(input.text, s.uiWords)
  if (word) return stay(`the message names "${word}"`)
  let ui: boolean | null
  try { ui = await isUi(input.text) } catch { ui = null }
  if (ui === null) return stay("the UI check gave no answer")
  if (ui) return stay("the UI check says it is UI work")
  return { codex: true, move: s.mode === "active", why: "not UI work" }
}

/** Glob → RegExp: `**` any depth, `*` within one path part. */
export function globRe(glob: string): RegExp {
  let re = ""
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === "*" && glob[i + 1] === "*") {
      i++
      if (glob[i + 1] === "/") { i++; re += "(?:.*/)?" } else re += ".*"
    } else if (c === "*") re += "[^/]*"
    else re += escape(c)
  }
  return new RegExp(`^${re}$`)
}

/** The changed paths a Codex PR may not touch. Empty: the diff is clean. */
export function codexUiTouched(paths: readonly string[], uiPaths: readonly string[]): string[] {
  const res = uiPaths.map(globRe)
  return paths.filter((p) => res.some((r) => r.test(p.replace(/^\.?\//, ""))))
}

/** The `codex_trial_prs` outcome a PR is counted under (plan item c). */
export type CodexTrialOutcome = "merged-clean" | "fixed" | "reverted" | "blocked"
