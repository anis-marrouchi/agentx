import type { GraphNode } from "./types"

// Which work types the classifier prompt shows.
//
// The full node list (seven categories, four hundred verbs) pretty-printed
// into every labelling call was ~22k tokens a call (noqta/noqta#981 note
// 173607). Most verbs share no word with the message, so a cheap local word
// match picks the likely ones and the prompt carries only those, plus every
// category so the tree still reads. An empty shortlist means "no clue", and
// the caller sends the full list as before.

/** Verbs kept in the shortlist. Tuned on recorded classifications (#3145). */
export const SHORTLIST_VERBS = 60
/** Of those, the verbs used most in recent classifications, word match or
 *  not. On the last 300 recorded labels, 60/40 kept the recorded verb in the
 *  list 84% of the time at about a sixth of the full list's size. */
export const COMMON_VERBS = 40

const STOP = new Set([
  "the", "and", "for", "you", "your", "this", "that", "with", "from", "are", "was", "were",
  "have", "has", "had", "not", "but", "can", "will", "please", "about", "into", "on", "our",
  "its", "all", "any", "out", "who", "what", "when", "how", "why", "there", "their", "them",
  "then", "than", "also", "just", "here", "only", "more", "some", "one", "two", "via", "per",
])

/** Lowercase word stems: 3+ letters, not a stop word, cut to 5 characters so
 *  "review", "reviews" and "reviewing" meet. */
export function stems(text: string): Set<string> {
  const out = new Set<string>()
  for (const w of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (w.length < 3 || STOP.has(w) || /^\d+$/.test(w)) continue
    out.add(w.slice(0, 5))
  }
  return out
}

/** The likely verbs for `text` plus every category. `common` (verb ids, most
 *  used first) fills up to `commonLimit` places; word matches fill the rest,
 *  best first, where a word in the verb's id counts three times a word in its
 *  description. Empty when no verb shares a word with the message. */
export function shortlistNodes(
  text: string,
  nodes: GraphNode[],
  opts: { limit?: number; common?: string[]; commonLimit?: number } = {},
): GraphNode[] {
  const limit = opts.limit ?? SHORTLIST_VERBS
  const words = stems(text)
  const scored: { node: GraphNode; score: number }[] = []
  for (const n of nodes) {
    if (n.level === "category") continue
    let score = 0
    const idStems = stems(n.id)
    for (const s of idStems) if (words.has(s)) score += 3
    for (const s of stems(n.axes?.description ?? "")) if (!idStems.has(s) && words.has(s)) score += 1
    if (score > 0) scored.push({ node: n, score })
  }
  if (scored.length === 0) return []
  scored.sort((a, b) => b.score - a.score)
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const picked = new Map<string, GraphNode>()
  for (const id of (opts.common ?? []).slice(0, opts.commonLimit ?? COMMON_VERBS)) {
    const n = byId.get(id)
    if (n && n.level !== "category") picked.set(id, n)
  }
  for (const s of scored) {
    if (picked.size >= limit) break
    picked.set(s.node.id, s.node)
  }
  return [...nodes.filter((n) => n.level === "category"), ...picked.values()]
}
