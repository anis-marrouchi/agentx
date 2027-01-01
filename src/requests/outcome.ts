// --- Prove what the owner sees (#2467 item 11) ---
//
// A release can be up while the thing the owner asked for is not: a plan
// whose only proof was "/health shows 0.297.0" closed a request about new
// settings pages, and its headline ("Mac on 0.297.0 with the new
// Settings") was later read to the owner as if someone had looked.
//
// Two cheap text rules, no model call. Both only refuse what is plain:
// - a plan where every step is finished by a stand-in (a version or health
//   answer, a merge, a green build) and none names what can be seen;
// - a headline an agent writes that says the work is live, fixed or done,
//   when no step of its plan checks that.
// The owner-words check (owner-check.ts) judges the evidence itself.

const HEALTH = /\/(?:health|version|status)\b|\bhealth ?(?:check|page|endpoint)\b|\bhealthy\b/i
const STAND_IN = /\bmerged?\b|\b(?:build|ci|tests?|pipeline|checks|typecheck)\b.*\b(?:pass|passes|passed|green|ok|clean)\b|\bgreen\b|\bcommit [0-9a-f]{7,40}\b|\b(?:deployed|restarted|released|published|release live|daemon (?:is )?(?:up|running))\b/i
const SEEN = /\b(?:screenshots?|recording|photo|video|opens?|plays?|button|screen|told|sees?|hears?|heard|answers?|replies|reply|shows? up|toggle|app)\b/i

/** The text names only stand-ins: no part of it is a visible outcome. */
export function standInOnly(text: string): boolean {
  const parts = text.split(/[.;,\n](?=\s|$)|\band\b/i).filter((p) => p.trim())
  return parts.length > 0 && parts.every((p) => (HEALTH.test(p) || STAND_IN.test(p)) && !SEEN.test(p))
}

/** A step as a plan gives it. A message step proves only that it was sent. */
export interface OutcomeStep { kind: string; doneWhen: string }

/** Why this plan cannot show its outcome, or null. A plan of merges and
 *  green builds alone is fine (the work may be just that): refused is one
 *  that leans on a health or version answer and names nothing else. */
export function planWithoutOutcome(steps: readonly OutcomeStep[]): string | null {
  const work = steps.filter((s) => s.kind !== "message")
  if (!work.some((s) => HEALTH.test(s.doneWhen)) || !work.every((s) => standInOnly(s.doneWhen))) return null
  return "no step checks what the owner will see. A version or health answer, a merge or a green build shows only that the code is there. " +
    "Give one step a done that names the visible result, for example \"the Settings button opens the new page, with a screenshot\""
}

const STATE = "(?:live|fixed|deployed|released|merged|shipped|working|done|finished|complete|online)"
const CLAIM = new RegExp(
  `\\b(?:is|are)\\s+(?:now\\s+|all\\s+)?${STATE}\\b|\\bnow\\s+${STATE}\\b|\\b${STATE}\\s+(?:on|in|at|for|everywhere)\\b|\\b${STATE}\\s*(?:\\([^)]*\\))?[.!]?$|\\bon\\s+v?\\d+\\.\\d+\\.\\d+\\b`, "i")
/** Words that make it a task, a question or a condition, not a claim. */
const NOT_CLAIM = /\?|\b(?:when|once|after|until|till|before|whether|if|that|whose|which|why|how|what|where|not|to be|being|proof|without|while)\b/i
const TASK_VERB = /^(?:add|ask|audit|bring|build|call|change|check|clean|close|confirm|deploy|edit|explain|find|finish|fix|get|give|install|keep|look|make|merge|move|post|prepare|publish|put|read|release|remove|replace|report|restart|review|run|see|send|set|show|switch|take|tell|test|turn|update|upgrade|verify|watch|write)\b/i

/** The headline says the work is already live, fixed or done. */
export function claimsOutcome(headline: string): boolean {
  // "Team: fix the page" is a task too: read what follows the label.
  const h = headline.replace(/^[^:]{1,30}:\s+/, "").trim()
  return CLAIM.test(h) && !NOT_CLAIM.test(h) && !TASK_VERB.test(h)
}

const COMMON = /^(?:live|fixed|deployed|released|merged|shipped|working|done|finished|complete|online|with|from|this|have|into|news?|version|release)$/
const words = (s: string) => new Set((s.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((w) => !COMMON.test(w)))

/** Why an agent may not give this headline, or null. It may say an outcome
 *  only when a step of the plan checks that: a done that is not a stand-in
 *  and names the same thing. */
export function unprovenHeadline(headline: string, steps: readonly OutcomeStep[]): string | null {
  if (!claimsOutcome(headline)) return null
  const about = words(headline)
  const checked = steps.some((s) => s.kind !== "message" && !standInOnly(s.doneWhen) && [...words(s.doneWhen)].some((w) => about.has(w)))
  return checked ? null
    : `headline "${headline}" says the work is already live or done, and no plan step checks that. Say what the request is (for example "Put the new Settings live"), or give the plan a step whose done names that result`
}
