/**
 * Unseen commands (#3597): how much of the short path is general, and how
 * much is a list of phrases. The cases in voice-unseen.json were written by
 * an author who had not seen the code. Do not add their wording to the
 * matcher: a set that was tuned for is a seen set, and a release is judged on
 * a new one.
 *
 *   right    the short path does what was asked (its `what` equals `accept`)
 *   wrong    it does something else; a match nobody reviewed counts here
 *   slow     no match: the words wait for an agent turn
 *   false    a sentence that must do nothing caused an action
 *
 *   npx tsx bench/voice-unseen.ts [--file <cases.json>] [--list]
 */
import { readFileSync } from "fs"
import { fileURLToPath } from "url"
import { instantCommand } from "../src/voice/instant"

interface Case { say: string; lang: string; kind: string; expect: string; accept?: string }
/** The apps on every Mac, not the ones on this disk: same result everywhere. */
const APPS = new Set(["safari", "notes", "mail", "music", "calculator", "calendar", "finder", "terminal", "photos", "messages", "maps", "reminders", "preview", "system settings"])
type Mark ="right" | "wrong" | "slow" | "false" | "quiet"

export function mark(c: Case): Mark {
  const got = instantCommand(c.say, (name) => APPS.has(name.toLowerCase()) ? name : null)
  if (c.kind === "none") return got ? "false" : "quiet"
  if (!got) return "slow"
  return c.accept !== undefined && "what" in got && got.what === c.accept ? "right" : "wrong"
}

const args = process.argv.slice(2)
const at = args.indexOf("--file")
const file = at >= 0 ? args[at + 1] : fileURLToPath(new URL("./voice-unseen.json", import.meta.url))
const cases = JSON.parse(readFileSync(file, "utf8")) as Case[]
const table: Record<string, Partial<Record<Mark, number>>> = {}
const total: Partial<Record<Mark, number>> = {}
for (const c of cases) {
  const m = mark(c)
  const row = (table[c.kind] ??= {})
  row[m] = (row[m] ?? 0) + 1
  total[m] = (total[m] ?? 0) + 1
  if (args.includes("--list")) console.log(`${m.padEnd(6)} ${c.kind.padEnd(9)} ${c.say}  (${c.expect})`)
}
console.table({ ...table, all: total })
