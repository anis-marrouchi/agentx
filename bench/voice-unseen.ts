/**
 * Unseen commands (#3597): how much of the short path is general, and how
 * much is a list of phrases. The cases in voice-unseen.json were written by
 * an author who had not seen the code. Do not add their wording to the
 * matcher: a set that was tuned for is a seen set, and a release is judged on
 * a new one.
 *
 *   right    the short path does what was asked (its `what` equals `accept`,
 *            and its `text`, how far to scroll, when the case gives one)
 *   wrong    it does something else; a match nobody reviewed counts here
 *   slow     no match: the words wait for an agent turn
 *   false    a sentence that must do nothing caused an action
 *
 *   npx tsx bench/voice-unseen.ts [--file <cases.json>] [--list] [--apple]
 *
 * --apple: words the rules do not read get the second try of
 * voice.live.appleModel (#3802), on this Mac's own model.
 * voice-unseen-2.json was written for #3802 and opened once, after its code
 * was committed; it is a seen set now.
 * voice-unseen-3.json: 100 orders, each for an action the model can pick, by
 * an author who had not seen the code or the first two sets. Scored once its
 * wording was committed (78 right with --apple); it is a seen set now.
 */
import { readFileSync } from "fs"
import { fileURLToPath } from "url"
import { AppleModel } from "../src/voice/apple-model"
import { instantCommand } from "../src/voice/instant"

interface Case { say: string; lang: string; kind: string; expect: string; accept?: string; text?: string }
/** The apps on every Mac, not the ones on this disk: same result everywhere. */
const APPS = new Set(["safari", "notes", "mail", "music", "calculator", "calendar", "finder", "terminal", "photos", "messages", "maps", "reminders", "preview", "system settings"])
type Mark = "right" | "wrong" | "slow" | "false" | "quiet"

const app = (name: string) => APPS.has(name.toLowerCase()) ? name : null

export function mark(c: Case, words = c.say): Mark {
  const got = instantCommand(words, app)
  if (c.kind === "none") return got ? "false" : "quiet"
  if (!got) return "slow"
  return c.accept !== undefined && "what" in got && got.what === c.accept && (c.text === undefined || ("text" in got && got.text === c.text)) ? "right" : "wrong"
}

const args = process.argv.slice(2)
const at = args.indexOf("--file")
const file = at >= 0 ? args[at + 1] : fileURLToPath(new URL("./voice-unseen.json", import.meta.url))
const cases = JSON.parse(readFileSync(file, "utf8")) as Case[]
const table: Record<string, Partial<Record<Mark, number>>> = {}
const total: Partial<Record<Mark, number>> = {}
const waits: number[] = []
let apple: AppleModel | null = null
if (args.includes("--apple")) apple = await new Promise((ok, no) => {
  const a: AppleModel = new AppleModel({ app, log: (l) => { if (/ready in/.test(l)) ok(a); else if (/not used|did not start|ended early/.test(l)) no(new Error(l)) } })
})
for (const c of cases) {
  let picked: string | null = null
  if (apple && !instantCommand(c.say, app)) {
    const t0 = performance.now()
    picked = await apple.pick(c.say)
    if (performance.now() - t0 > 20) waits.push(performance.now() - t0)
  }
  const m = mark(c, picked ?? c.say)
  const row = (table[c.kind] ??= {})
  row[m] = (row[m] ?? 0) + 1
  total[m] = (total[m] ?? 0) + 1
  if (args.includes("--list")) console.log(`${m.padEnd(6)} ${c.kind.padEnd(9)} ${c.say}  (${c.expect})${picked ? `  -> ${picked}` : ""}`)
}
console.table({ ...table, all: total })
if (apple) {
  apple.close()
  waits.sort((a, b) => a - b)
  const at = (q: number) => Math.round(waits[Math.min(waits.length - 1, Math.floor(waits.length * q))] ?? 0)
  console.log(`model asked ${waits.length} times: median ${at(0.5)} ms, 95% ${at(0.95)} ms, slowest ${at(1)} ms`)
}
