// --- What differs between two versions of a page (#3727) ---
//
// For the note that helps the owner answer when another version than the
// approved one is to be published. Reads the source of HTML, Markdown or a
// component by plain patterns: a guide to what to look at, not a proof that
// two pages match.

interface Page {
  headings: string[]
  words: number
  images: number
  animations: number
  prices: string[]
  links: string[]
}

const HIDDEN = /<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1>/gi
const HEADING = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>|^#{1,6}[ \t]+(.+)$/gim
const IMAGE = /<(?:img|picture|Image)\b|!\[[^\]]*\]\(|\bbackground-image\s*:\s*url\(/g
const ANIMATION = /<(?:video|canvas|lottie[\w-]*|animate\w*)\b|@keyframes\b|\.gif\b/gi
const MONEY = "(?:€|\\$|£|\\b(?:EUR|USD|GBP|TND|DT)\\b)"
const AMOUNT = "\\d+(?:[., \\u00a0]\\d+)*"
const PRICE = new RegExp(`${MONEY}\\s?${AMOUNT}|\\b${AMOUNT}\\s?(?:€|\\$|£|(?:EUR|USD|GBP|TND|DT)\\b)`, "g")
const LINK = /\b(?:href|to)=["'{`]+([^"'`}]+)|(?<!!)\[[^\]]*\]\(([^)\s]+)/g

const words = (s: string) => s.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim()
const unique = (list: string[]) => [...new Set(list.filter(Boolean))]
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length

function readPage(source: string): Page {
  const visible = source.replace(HIDDEN, " ")
  const text = words(visible)
  return {
    headings: unique([...visible.matchAll(HEADING)].map((m) => words(m[2] ?? m[3]))),
    words: text ? text.split(" ").length : 0,
    images: count(visible, IMAGE),
    // Styles and scripts are where an animation often is.
    animations: count(source, ANIMATION),
    prices: unique((text.match(PRICE) ?? []).map((p) => p.replace(/\s+/g, " "))),
    links: unique([...visible.matchAll(LINK)].map((m) => m[1] ?? m[2])),
  }
}

/** One line per thing that differs; empty when nothing does. */
export function compareVersions(approved: string, other: string): string[] {
  const [a, b] = [readPage(approved), readPage(other)]
  const number = (label: string, x: number, y: number) => (x === y ? [] : [`${label}: ${x} in the approved version, ${y} in this one`])
  const list = (label: string, x: string[], y: string[]) => {
    const [gone, added] = [x.filter((i) => !y.includes(i)), y.filter((i) => !x.includes(i))]
    return [
      ...(gone.length ? [`${label} only in the approved version: ${gone.join("; ")}`] : []),
      ...(added.length ? [`${label} only in this one: ${added.join("; ")}`] : []),
    ]
  }
  return [
    ...list("Headings", a.headings, b.headings),
    ...number("Words", a.words, b.words),
    ...number("Images", a.images, b.images),
    ...number("Animations", a.animations, b.animations),
    ...list("Prices", a.prices, b.prices),
    ...list("Links", a.links, b.links),
  ]
}
