/**
 * The early rule on heard words (#3597): a scroll is done while the person is
 * still speaking, once two passes in a row read as the same scroll. Which
 * sentences of voice-hearing.ts would it act on, and was that what they said?
 *
 *   npx tsx bench/voice-early.ts <result.json>...
 */
import { readFileSync } from "fs"
import { basename } from "path"
import { instantCommand } from "../src/voice/instant"

const scroll = (words: string): string | null => { const c = instantCommand(words); return c?.kind === "scroll" ? c.what : null }

for (const file of process.argv.slice(2)) {
  const rows = JSON.parse(readFileSync(file, "utf8")) as { say: string; partials: [number, string][] }[]
  console.log(basename(file))
  for (const r of rows) {
    // Times are from the end of speech: below 0 the person is still speaking.
    const i = r.partials.findIndex(([at, words], k) => k > 0 && at <= 0 && !!scroll(words) && scroll(words) === scroll(r.partials[k - 1][1]))
    if (i < 0) continue
    const [at, words] = r.partials[i]
    console.log(`  ${scroll(r.say) === scroll(words) ? "same " : "other"} ${at} ms  "${words}" of "${r.say}"`)
  }
}
