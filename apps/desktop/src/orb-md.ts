// The orb pill's Markdown (#2722): answers as rich-text spans, and the
// helpers the phrase split (orb-flow.ts phrasesOf) uses to keep marks whole.
//
// Answers are Markdown. The pill shows them as rich text: bold, italics,
// inline code, links (http and https only, shown, not followed) and lists
// (a "•" or the item's number). Here, in the app, each phrase becomes flat
// spans (mdSpans); the page only builds text nodes and fixed tags from them
// and never puts the answer in as HTML. The phrase split never cuts inside
// a code span or a link, and a bold or italic run that goes on past the end
// of a phrase is closed there and opened again in the next, so a phrase
// never shows half a mark.

/** One run of text on the pill and how it looks. */
export interface MdSpan {
  text: string
  b?: true
  i?: true
  code?: true
  /** The link's address (http or https), shown in its tooltip. */
  link?: string
}

/** Private-use characters stand in for code spans and links while the text is cut. */
const PUA = /[\uE000-\uF8FF]/g
const SHIELD = /\uE000([\uE100-\uEFFF])\uE001*/g
// A link's address may hold one pair of brackets: [x](https://e.com/a_(b)).
const SPAN_RE = /`([^`\n]+)`|\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g
/** Holds a list item's number to its first word, so "2." is never a sentence of its own. */
export const ITEM_GAP = "\uE002"
interface Shielded { src: string; text: string; code?: true; link?: string }

/** Code spans and links as one unbreakable stand-in each, as long as the text they show. */
export function shield(text: string): { s: string; parts: Shielded[] } {
  const parts: Shielded[] = []
  const s = text.replace(SPAN_RE, (src: string, code: string | undefined, label: string, url: string) => {
    if (parts.length >= 0xe00) return src
    const part: Shielded = code !== undefined ? { src, text: code, code: true } : { src, text: label, ...(/^https?:\/\//i.test(url) ? { link: url } : {}) }
    parts.push(part)
    return "\uE000" + String.fromCharCode(0xe100 + parts.length - 1) + "\uE001".repeat(Math.max(0, part.text.length - 2))
  })
  return { s, parts }
}

export function unshield(s: string, parts: readonly Shielded[]): string {
  return s.replace(SHIELD, (_m, k: string) => parts[k.charCodeAt(0) - 0xe100]?.src ?? "")
}

/** The emphasis marks that open or close a run, in order; `open`: still open at the end. */
function scanMarks(s: string): { kept: Map<number, string>; open: string[] } {
  const stack: { at: number; mark: string }[] = []
  const kept = new Map<number, string>()
  for (const m of s.matchAll(/\*\*\*|\*\*|__|\*|_/g)) {
    const at = m.index ?? 0
    const mark = m[0]
    const prev = s[at - 1]
    const next = s[at + mark.length]
    const top = stack[stack.length - 1]
    const closes = prev !== undefined && !/\s/.test(prev) && (next === undefined || !/\w/.test(next))
    const opens = next !== undefined && !/\s/.test(next) && (prev === undefined || !/\w/.test(prev))
    // Bold and italics at once: "***" opens both, and closes both, inner first.
    if (mark === "***") {
      const two = stack.slice(-2).map((h) => h.mark).sort().join(" ")
      if (closes && two === "* **") {
        const inner = stack.pop()!
        const outer = stack.pop()!
        kept.set(inner.at, inner.mark).set(outer.at, outer.mark)
        kept.set(at, inner.mark).set(at + inner.mark.length, outer.mark)
      } else if (opens) stack.push({ at, mark: "**" }, { at: at + 2, mark: "*" })
      continue
    }
    if (top?.mark === mark && closes) {
      stack.pop()
      kept.set(top.at, mark)
      kept.set(at, mark)
    } else if (opens) {
      stack.push({ at, mark })
    }
  }
  return { kept, open: stack.map((h) => h.mark) }
}

/** Each run still open at a phrase's end closes there and opens again in the next phrase. */
export function balance(phrases: readonly string[]): string[] {
  let carry: string[] = []
  return phrases.map((p) => {
    const s = carry.join("") + p
    carry = scanMarks(s).open
    return s + [...carry].reverse().join("")
  })
}

/** Paragraphs and list items, one per line, their block marks gone. */
export function mdBlocks(text: string): string[] {
  const out: string[] = []
  let cur = ""
  const end = () => {
    if (cur.trim()) out.push(cur.trim())
    cur = ""
  }
  for (const raw of String(text || "").replace(PUA, "").split(/\r?\n/)) {
    const line = raw.trim()
    if (/^(```|~~~)/.test(line) || !line || /^([-*_])(\s*\1){2,}$/.test(line)) {
      end()
      continue
    }
    const heading = /^#{1,6}\s+/.test(line)
    const item = /^([-*+]|\d+[.)])\s+\S/.test(line)
    const body = line.replace(/^#{1,6}\s+/, "").replace(/^>\s?/, "").replace(/^[-*+]\s+/, "• ").replace(/^(\d+[.)])\s+/, "$1" + ITEM_GAP)
    if (heading || item || /^>/.test(line)) end()
    cur = cur ? `${cur} ${body}` : body
    if (heading) end()
  }
  end()
  return out
}

/** A phrase as spans: what the pill shows and how. Unpaired marks stay as they are. */
export function mdSpans(text: string): MdSpan[] {
  const { s, parts } = shield(String(text || "").replace(PUA, ""))
  const { kept } = scanMarks(s)
  const out: MdSpan[] = []
  let b = false
  let i = false
  let buf = ""
  const look = (): Omit<MdSpan, "text"> => ({ ...(b ? { b: true as const } : {}), ...(i ? { i: true as const } : {}) })
  const flush = () => {
    if (buf) out.push({ text: buf, ...look() })
    buf = ""
  }
  for (let k = 0; k < s.length; ) {
    const mark = kept.get(k)
    if (mark) {
      flush()
      if (mark.length === 2) b = !b
      else i = !i
      k += mark.length
      continue
    }
    if (s[k] === "\uE000") {
      flush()
      const part = parts[s.charCodeAt(k + 1) - 0xe100]
      if (part) out.push({ text: part.text, ...look(), ...(part.code ? { code: true as const } : {}), ...(part.link ? { link: part.link } : {}) })
      k += 2
      while (s[k] === "\uE001") k++
      continue
    }
    buf += s[k]
    k++
  }
  flush()
  return out
}

/** The words a phrase shows, without its marks. */
export function mdPlain(text: string): string {
  return mdSpans(text).map((x) => x.text).join("")
}

/** A view for the orb page with its text and phrases as spans (#2722). */
export function withSpans<V extends { text?: string; phrases?: { text: string; ms: number }[] }>(view: V): V & { spans?: MdSpan[] } {
  return {
    ...view,
    ...(view.text ? { spans: mdSpans(view.text) } : {}),
    ...(view.phrases ? { phrases: view.phrases.map((p) => ({ ...p, spans: mdSpans(p.text) })) } : {}),
  }
}
