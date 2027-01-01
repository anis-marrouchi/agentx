/**
 * Retract out loud (#2467 item 12).
 *
 * An agent told the owner one thing in chat, then said the opposite on a
 * call, and never said which of the two was wrong. So when the owner
 * corrects an agent, its reply first names its earlier wrong statement,
 * then gives the corrected one.
 *
 * The prompt line asks for it on every surface. The check only counts: a
 * reply to a turn of the owner that reads as a correction writes one
 * `gate_events` row, "allow" when it starts with the retraction and
 * "reported" when it does not. Nothing is blocked or rewritten.
 * `agentx guard retractions` shows the count.
 */
import type Database from "better-sqlite3"
import { existsSync } from "fs"
import { createRequire } from "module"
import { recordGateEvent } from "./events"

export const RETRACTION_GATE = "retraction"
export const RETRACTION_RULE = "retract-out-loud"

/** The line every agent prompt, live voice and talk carries. */
export const RETRACTION_PROMPT =
  "Retract out loud: when the owner corrects you, or you find that something you told them was wrong, start your reply by naming " +
  "your earlier wrong statement, then give the corrected one (\"I said the button was fixed. That was wrong: it still opens the old page.\"). " +
  "Never just switch to the new version. If you do not know who is right, check first; if you were right, say so and what shows it."

/** An owner's correction is short speech or typing; longer text is pasted
 *  or a brief, and "wrong" in it is about something else. */
const CORRECTION_MAX = 500

// Aimed at what the agent said before. A bare "wrong" or "doesn't work" is
// mostly a new bug report, so it does not count.
const CORRECTION: RegExp[] = [
  /\b(?:that's|that is|that was|it's|it is|this is)\s+(?:just |simply |still |actually )?(?:wrong|not (?:true|right|correct|accurate|what (?:i|you) (?:said|told))|incorrect|false)\b/i,
  /\byou(?:'re| are| were)\s+(?:just |simply |still )?(?:wrong|mistaken|not right)\b/i,
  /\byou (?:got|had) (?:it|that|this) wrong\b/i,
  /\byour (?:answer|statement|report|last message) (?:is|was) (?:wrong|not true|not right|not correct|incorrect)\b/i,
  /\b(?:you (?:just )?(?:said|told me|claimed|confirmed|reported)|not what you (?:said|told))\b[^.?!]{0,120}\b(?:but|yet|however|it's (?:still )?not|it is (?:still )?not|isn't|doesn't|didn't|wasn't)\b/i,
  /\bnot what you (?:said|told me)\b/i,
  /\bi (?:can )?still (?:see|have|get|hear) the (?:old|same|wrong)\b/i,
]

/** "If that's wrong, tell me" and "is that wrong?" correct nothing. */
const CONDITION = /\b(?:if|whether|in case|unless|check that)\s+[^.?!,]{0,30}$/i

/** The owner's own words: a voice turn carries notes for the agent too. */
function spoken(text: string): string {
  // Progress of work handed over in a live talk: no words of the owner's.
  if (/^\s*\[Work you handed over/.test(text)) return ""
  return text
    .replace(/^\s*(?:\[[^\]]*\]\s*)+/, "")
    .split(/What you said just before these words:|\[(?:On screen when|News of the owner|Note from the)/)[0]
    .replace(/’/g, "'").replace(/\s+/g, " ").trim()
}

/** Does this turn of the owner correct what the agent told them? A guess
 *  from the words, for the count only. */
export function looksLikeCorrection(ownerText: string): boolean {
  const text = spoken(ownerText)
  if (!text || text.length > CORRECTION_MAX) return false
  return CORRECTION.some((re) => {
    const m = re.exec(text)
    return !!m && !CONDITION.test(text.slice(0, m.index))
  })
}

/** The reply's start: a subject label or a status may come before it. */
const START_MAX = 300
const OWN_STATEMENT = /\b(?:i (?:had |just |also |wrongly )?(?:said|told you|wrote|reported|claimed|confirmed|assumed|promised)|my (?:\w+ )?(?:answer|message|statement|report|reply)|what i (?:said|told you|wrote)|i was (?:wrong|mistaken)|i got (?:it|that|this) wrong)\b/i
const WAS_WRONG = /\b(?:wrong(?:ly)?|mistaken?|mistake|incorrect|not (?:true|right|correct|accurate)|untrue|wasn't (?:true|right|correct)|isn't (?:true|right|correct))\b/i

/** Does the reply begin by naming the agent's own earlier wrong statement? */
export function startsWithRetraction(reply: string): boolean {
  const start = reply.replace(/’/g, "'").replace(/[*_#>`]/g, "").replace(/\s+/g, " ").trim().slice(0, START_MAX)
  return OWN_STATEMENT.test(start) && WAS_WRONG.test(start)
}

export interface RetractionTurn { agentId: string; taskId?: string | null; channel?: string; ownerText: string; reply: string }

/** Count one turn. Null: the owner corrected nothing. Never throws. */
export function recordRetraction(t: RetractionTurn, db?: Database.Database | null): "retracted" | "silent" | null {
  if (!looksLikeCorrection(t.ownerText)) return null
  const retracted = startsWithRetraction(t.reply)
  recordGateEvent({
    gate: RETRACTION_GATE, ruleId: RETRACTION_RULE, agent: t.agentId, ref: t.taskId ?? undefined,
    outcome: retracted ? "allow" : "reported",
    reason: `${t.channel ?? "-"}: the reply ${retracted ? "starts" : "does not start"} with the retraction`,
  }, db)
  return retracted ? "retracted" : "silent"
}

export interface RetractionCount { day: string; agentId: string; corrections: number; retracted: number }

/** Corrections and retractions per agent per UTC day, newest day first. */
export function retractionCounts(db: Database.Database, since: number): RetractionCount[] {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'gate_events'").get()
  if (!table) return []
  return db.prepare(
    `SELECT date(at / 1000, 'unixepoch') AS day, COALESCE(agent, '?') AS agentId, COUNT(*) AS corrections,
       SUM(outcome = 'allow') AS retracted
     FROM gate_events WHERE gate = ? AND at >= ?
     GROUP BY day, agentId ORDER BY day DESC, corrections DESC, agentId`,
  ).all(RETRACTION_GATE, since) as RetractionCount[]
}

/** The counts from one database file, opened read-only: openDb() keeps the
 *  first database of the process, which may not be this one. Null when the
 *  file is missing. */
export function readRetractionCounts(path: string, since: number): RetractionCount[] | null {
  if (!existsSync(path)) return null
  const Ctor = createRequire(import.meta.url)("better-sqlite3")
  const db = new Ctor(path, { readonly: true, fileMustExist: true }) as Database.Database
  try { return retractionCounts(db, since) } finally { db.close() }
}
