import type { Drawing } from "@/agents/visual-answers"
import type { TappedDraw } from "./draw-tap"
import { forgeGet, forgeHeaders, parseRef, type ForgeConnectors } from "@/requests/checkers/issue"

// --- The facts on a card in Lumen (#3982) ---
//
// An agent names an issue by its web address and nothing else. AgentX reads
// what stands on the card itself, here, in one shape for GitHub and GitLab:
// no agent writes a title, a state or a figure on a card. A card that cannot
// be read is left out, with the reason in the log.

export interface ForgeCard {
  what: "issue"
  forge: "github" | "gitlab"
  project: string
  number: number
  title: string
  url: string
  state: "open" | "closed"
  owners: string[]
  /** Ticked and all boxes of the checklist in its text; 0 of 0 without one. */
  done: number
  total: number
  /** The last thing that happened: a comment and who wrote it, or any other change. Epoch ms. */
  moved: { at: number; by?: string }
  /** When AgentX read it, epoch ms. */
  read: number
}

export type CardReader = (ref: string) => Promise<ForgeCard | { error: string }>

const TITLE_MAX = 120
const SITE_MAX = 40
/** The card comes with spoken words: later than this it is no use. */
const READ_MS = 5_000
/** A comment also moves the issue's own time, a moment later. */
const SAME_MOVE_MS = 60_000

/** Ticked and all boxes: "- [x] done", "* [ ] not yet", "1. [ ] also". Not those in a block of code. */
export function checklistOf(text: unknown): { done: number; total: number } {
  const plain = String(text ?? "").replace(/^ *(```|~~~)[\s\S]*?^ *\1/gm, "")
  const boxes = [...plain.matchAll(/^[ \t>]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\][ \t]/gm)]
  return { done: boxes.filter((b) => b[1] !== " ").length, total: boxes.length }
}

/** Which forge a web address is on: only github.com and this node's own GitLab. */
function forgeOf(ref: string, connectors: ForgeConnectors): "github" | "gitlab" | null {
  let u: URL
  try { u = new URL(ref) } catch { return null }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null
  if (u.hostname === "github.com") return "github"
  try { return connectors.gitlab && new URL(connectors.gitlab.url).host === u.host ? "gitlab" : null } catch { return null }
}

/** Reads one issue for its card: the issue, and its newest comment. */
export function forgeCardReader(connectors: ForgeConnectors, doFetch: typeof fetch = fetch, now: () => number = Date.now): CardReader {
  return async (ref) => {
    const forge = forgeOf(ref, connectors)
    const at = forge && parseRef(forge, ref)
    if (!forge || !at) return { error: "not the web address of an issue on GitHub or on this computer's GitLab" }
    if (at.mr) return { error: "a pull or merge request, not an issue" }
    const hub = forge === "github"
    const headers = forgeHeaders(forge, connectors)
    const base = hub
      ? `${(connectors.github?.apiUrl ?? "https://api.github.com").replace(/\/$/, "")}/repos/${at.project}/issues/${at.number}`
      : `${connectors.gitlab!.url.replace(/\/$/, "")}/api/v4/projects/${encodeURIComponent(at.project)}/issues/${at.number}`
    const got = await forgeGet(doFetch, base, headers)
    if (!got.ok) return { error: got.error }
    const b = got.body
    if (b?.pull_request) return { error: "a pull request, not an issue" }
    const title = String(b?.title ?? "").replace(/\s+/g, " ").trim()
    const updated = Date.parse(b?.updated_at)
    if (!title || !Number.isFinite(updated)) return { error: "an answer without its title or time" }

    const people: any[] = Array.isArray(b.assignees) ? b.assignees : []
    const nameOf = (p: any): string => String((hub ? p?.login : p?.name ?? p?.username) ?? "").trim()
    const written = Number(hub ? b.comments : b.user_notes_count) || 0
    // GitHub gives comments oldest first, so the newest is alone on the last page.
    const newest = written
      ? await forgeGet(doFetch, hub ? `${base}/comments?per_page=1&page=${written}` : `${base}/notes?per_page=20&sort=desc&order_by=created_at`, headers)
      : null
    const note = newest?.ok && Array.isArray(newest.body) ? newest.body.find((n: any) => !n?.system) : null
    const noted = Date.parse(note?.created_at)
    const by = nameOf(hub ? note?.user : note?.author)
    return {
      what: "issue", forge, project: at.project, number: at.number,
      title: title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1).trimEnd()}…` : title,
      url: String((hub ? b.html_url : b.web_url) ?? ref),
      state: b.state === "closed" ? "closed" : "open",
      owners: people.map(nameOf).filter(Boolean),
      ...checklistOf(hub ? b.body : b.description),
      moved: by && noted >= updated - SAME_MOVE_MS ? { at: noted, by } : { at: updated },
      read: now(),
    }
  }
}

/** The site and the time under a card, on one line: "github.com · 10:24". The card's top line names the project and the number. */
function sourceOf(ref: string, read: number): string {
  const time = new Date(read).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
  return `${new URL(ref).host.slice(0, SITE_MAX)} · ${time}`
}

/** The drawings with every card filled in. One that cannot be read is left out; the others stay. */
export async function fillCards(draw: Drawing[], read: CardReader, waitMs = READ_MS): Promise<TappedDraw> {
  const refused: string[] = []
  const filled = await Promise.all(draw.map(async (d): Promise<Drawing | null> => {
    if (d.kind !== "card") return d
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<{ error: string }>((r) => { timer = setTimeout(() => r({ error: "not read in time" }), waitMs) })
    const card = await Promise.race([read(String(d.ref)).catch((e) => ({ error: String(e?.message ?? e).slice(0, 200) })), late])
    clearTimeout(timer)
    if ("error" in card) { refused.push(`card: ${card.error}`); return null }
    return { ...d, card, source: sourceOf(String(d.ref), card.read) }
  }))
  return { draw: filled.filter((d): d is Drawing => !!d), refused }
}
