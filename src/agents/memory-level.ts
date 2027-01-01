import { ruleLevel } from "@/wiki/event-levels"
import { IMPORTANCE_LEVELS, type Importance, type ImportanceRule } from "@/wiki/ontology/types"

// --- How much a stored fact matters (#3728) ---
//
// The wiki's event levels (minor, normal, major), set on a fact when it is
// saved. Rules decide, free of any model call, and the level keeps its
// reason and who set it. A level set by hand (the owner or an agent) is
// never changed by a later run. Facts saved before levels existed get theirs
// from the same rules when they are read.

export { IMPORTANCE_LEVELS, type Importance }

export interface FactLevel {
  value: Importance
  /** Why, in a few words. */
  reason: string
  source: "rule" | "owner" | "agent"
  /** Who set it by hand. */
  by?: string
  at: string
}

interface LevelFields { category: string; content: string; level?: FactLevel }

const MEMO = /^\[Rotation memo\b/

/** A short-lived note about work in progress: task state, or the summary of
 *  a restarted conversation (older ones were saved as plain facts). */
export function isTaskNote(f: Pick<LevelFields, "category" | "content">): boolean {
  return f.category === "task-state" || MEMO.test(f.content)
}

type Rule = ImportanceRule & { reason: string }

const rule = (level: Importance, reason: string, title: string, unless?: string): Rule =>
  ({ level, reason, title, ...(unless ? { unless } : {}) })

/** First match decides. Majors come first: a decision told in a status line
 *  is still a decision. */
const RULES: readonly Rule[] = [
  rule("major", "an owner decision or approval",
    String.raw`\b(decided|decision|approved|ruled (?:that|on|out)|said (?:yes|no) to|chose|standing (?:rule|approval)|approval (?:given|granted)|signed off|agreed (?:to|that|on)|(?:owner|client|customer)(?:'s)? (?:rule|wants|chose|asked|requires|said (?:yes|no)))\b`,
    String.raw`\b(not (?:yet )?(?:decided|approved)|un(?:decided|approved)|(?:awaiting|waiting for|needs|pending|no) (?:\w+ ){0,3}(?:decision|approval)|to be (?:decided|approved))\b`),
  rule("major", "a promise to a client",
    String.raw`\b(?:promised|committed to|guaranteed|assured)\b.*\b(?:client|customer)|\b(?:client|customer)\b.*\b(?:was promised|were promised|promised|deadline)\b`),
  rule("major", "money",
    String.raw`[$€£]\s?\d|\b\d[\d.,]*\s?(?:k\s?)?(?:usd|eur|gbp|tnd|sar|aed|dollars?|euros?|dinars?)\b|\b(?:invoice|refund|quote|contract|budget|salary|discount|payment)s?\b.*\d`),
  rule("major", "a correction",
    String.raw`\b(correction|corrected|was wrong|were wrong|is wrong|mistaken(?:ly)?|contrary to|no longer (?:true|valid|used|applies)|replaces the (?:earlier|old|previous))\b`),
  rule("major", "a surprise",
    String.raw`\b(unexpected(?:ly)?|surpris\w+|turned out|data loss|security breach|root cause)\b`),
  rule("minor", "a routine status",
    String.raw`\b(in progress|status (?:is|update)|(?:is|was|were|are|been|now) (?:open|closed|merged|running|green|deployed|released|pushed|ready|pending)|tests? pass(?:ed|es|ing)?|ci (?:is )?(?:green|passed)|awaiting (?:review|merge)|ready for (?:review|merge))\b`),
]

/** The level the rules give a fact. */
export function levelByRule(f: Pick<LevelFields, "category" | "content">, at = new Date().toISOString()): FactLevel {
  // A task note often quotes a decision. The nightly pass saves that
  // decision as a fact of its own; the note itself fades.
  if (isTaskNote(f)) return { value: "minor", reason: "a task note", source: "rule", at }
  for (const r of RULES) {
    const value = ruleLevel([r], f.content, [f.category])
    if (value) return { value, reason: r.reason, source: "rule", at }
  }
  return { value: "normal", reason: "no rule matched", source: "rule", at }
}

/** A fact's level: the stored one, else what the rules say. */
export function levelOf(f: LevelFields & { createdAt?: string }): FactLevel {
  return f.level && IMPORTANCE_LEVELS.includes(f.level.value) ? f.level : levelByRule(f, f.createdAt)
}

export const levelRank = (v: Importance): number => IMPORTANCE_LEVELS.indexOf(v)

export const isMajor = (f: LevelFields): boolean => levelOf(f).value === "major"

/** Set by a person or an agent: no run changes it, or merges it away. */
export const isHandSet = (f: LevelFields): boolean => f.level !== undefined && f.level.source !== "rule"

/** "major: money (rule)" */
export function levelText(f: LevelFields): string {
  const l = levelOf(f)
  return `${l.value}: ${l.reason} (${l.source === "rule" ? "rule" : `set by ${l.by ?? l.source}`})`
}
