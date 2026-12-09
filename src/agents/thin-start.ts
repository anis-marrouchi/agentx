// Thin start prompt, one agent at a time (noqta#981).
//
// The replay of 50 real runs (noqta#981 note 173693) cut start tokens by
// about a quarter with no worse answers than two runs of the same prompt
// (Anis's gate, 2026-12-09). A thin start differs from the full one in four
// places, all on a fresh claude-code start of an agent with
// `startPrompt: "thin"`:
//   1. Instruction files: a section is sent once. A later section with the
//      same heading or the same text is left out, and so are agent lists
//      and tool inventories, which the agent can look up when it needs them.
//   2. MEMORY.md: only the index lines that share three or more words with
//      the message, at most six; else one line naming the file to Read.
//   3. Wiki: one line instead of the catalog block.
//   4. Bootstrap: SOUL.md stays; IDENTITY.md and USER.md, which repeat the
//      agent's system prompt and the user CLAUDE.md, are left out.
// The files on disk are not changed. Every other agent keeps the full start.

/** Sections left out of a thin start: lists the agent can fetch on demand. */
const ON_DEMAND_HEADING = /tools available|agent roster|human team|github repos|^key repos/

/** How many words a memory line must share with the message to be sent. */
export const THIN_MEMORY_MIN_SHARED = 3
/** At most this many memory lines go in a thin start. */
export const THIN_MEMORY_MAX_LINES = 6

export const THIN_WIKI_LINE = "[Wiki] The fleet wiki is the source of truth for people, systems, past events and decisions; ask `agentx_wiki_query` before answering from memory. Facts about outside systems must be re-checked at the source past their check date."

const STOP = new Set(("this that with from have will your what when then they them there their about would could should into only also been were just like need make sure please next done after before over more each than some which while where shall must here dont does").split(" "))

/** The words of a text that can link it to a memory line: four or more
 *  characters, lower case, common words left out. */
export function thinWords(text: string): Set<string> {
  const out = new Set<string>()
  for (const w of text.toLowerCase().match(/[a-z0-9#!][a-z0-9_#!.-]{3,}/g) ?? []) {
    if (!STOP.has(w)) out.add(w)
  }
  return out
}

function shared(a: Set<string>, b: Set<string>): number {
  let n = 0
  for (const w of a) if (b.has(w)) n++
  return n
}

const norm = (s: string) => s.toLowerCase().replace(/\W+/g, " ").trim()

/** Split a markdown file at `#` and `##` headings. The text before the
 *  first heading is its own section, with no heading. */
function sections(content: string): Array<{ heading: string | null; body: string }> {
  const out: Array<{ heading: string | null; lines: string[] }> = [{ heading: null, lines: [] }]
  let inFence = false
  for (const line of content.split("\n")) {
    if (line.trimStart().startsWith("```")) inFence = !inFence
    if (!inFence && /^#{1,2} /.test(line)) out.push({ heading: line.replace(/^#+/, "").trim(), lines: [] })
    out[out.length - 1].lines.push(line)
  }
  return out.map((s) => ({ heading: s.heading, body: s.lines.join("\n").trim() })).filter((s) => s.body)
}

/** The instruction files with each section once, in load order. A file
 *  left with nothing is dropped. */
export function thinInstructionFiles(files: Array<[string, string]>): Array<[string, string]> {
  const seenHeadings = new Set<string>()
  const seenBodies = new Set<string>()
  const out: Array<[string, string]> = []
  for (const [path, content] of files) {
    const kept: string[] = []
    for (const { heading, body } of sections(content)) {
      const h = heading === null ? null : norm(heading)
      const b = body.replace(/\s+/g, " ")
      if ((h !== null && seenHeadings.has(h)) || seenBodies.has(b)) continue
      if (h !== null && ON_DEMAND_HEADING.test(h)) continue
      if (h !== null) seenHeadings.add(h)
      seenBodies.add(b)
      kept.push(body)
    }
    if (kept.length) out.push([path, kept.join("\n\n") + "\n"])
  }
  return out
}

/** The MEMORY.md index lines that match the message, best match first, or
 *  one line naming the file when none does. */
export function thinMemoryText(content: string, message: string, path: string): string {
  const mw = thinWords(message)
  const picked = content.split("\n")
    .filter((l) => l.trim().startsWith("- ["))
    .map((line, i) => ({ line, i, n: shared(thinWords(line), mw) }))
    .filter((x) => x.n >= THIN_MEMORY_MIN_SHARED)
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .slice(0, THIN_MEMORY_MAX_LINES)
  if (picked.length === 0) return `Memory index: ${path} (read it when the job needs past context).`
  return `Memory lines that match this message (full index: ${path}):\n${picked.map((x) => x.line).join("\n")}`
}
