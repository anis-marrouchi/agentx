import { referenceOnlyTitle } from "@/approvals/screen-gate"
import type { RequestRecord, RequestStore } from "./store"
import { askOf } from "@/jobs/headline"

// --- What a request is, in a few words (#1126) ---
//
// A request's card used to be titled with the start of the owner's own
// words, most often a voice transcript. Read back on a phone, that says
// neither what the request is nor what it wants. Each request now carries
// a headline (a few words saying what it is) and a need (the one thing
// wanted from the owner, or nothing). The owner's words stay on the card,
// under "You said".
//
// The agent writes them with agentx_request. When it did not, the daemon
// writes the headline once with one small model call, through the
// provider the operator already set up. The need is not the model's to
// guess: it follows from where the request stands (cardWords in
// card-view.ts) unless the agent said it.

export const HEADLINE_MAX = 80
export const NEED_MAX = 160

const flat = (s: unknown) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "")

/** What an agent passed, checked: the fields it gave, or why they are refused. */
export function parseDescription(input: { headline?: unknown; need?: unknown }): { headline?: string; need?: string } | string {
  const out: { headline?: string; need?: string } = {}
  if (input.headline !== undefined && input.headline !== null && input.headline !== "") {
    const h = flat(input.headline)
    if (!h) return "headline must be text"
    if (h.length > HEADLINE_MAX) return `headline is longer than ${HEADLINE_MAX} characters: say what it is in a few words`
    const bare = referenceOnlyTitle(h)
    if (bare) return bare.replace(/^title/, "headline")
    out.headline = h
  }
  if (input.need !== undefined && input.need !== null && input.need !== "") {
    const n = flat(input.need)
    if (!n) return "need must be text"
    if (n.length > NEED_MAX) return `need is longer than ${NEED_MAX} characters: one thing, in one line`
    out.need = n
  }
  return out
}

/** The model's prompt. The request's words are data, fenced. */
export function headlinePrompt(r: Pick<RequestRecord, "text" | "agentId" | "state">): string {
  return [
    "Write a headline for a request a person gave an AI agent. It is the title of the card they see on their phone.",
    `- At most ${HEADLINE_MAX} characters, about 3 to 8 words. Say what the request is about, as a noun phrase or a short imperative.`,
    "- Use the request's own language. Plain words: no ids, links, issue numbers or quotes on their own.",
    "- Do not answer the request or add anything that is not in it. Never say it is done, live or fixed.",
    "",
    "REQUEST:",
    "```",
    // The ask, without the daemon's own lines around it (#2555).
    (askOf(r.text) || r.text).slice(0, 2000),
    "```",
    "",
    'Return ONE JSON object on one line, no prose, no fences: {"headline": string}',
  ].join("\n")
}

/** The headline in the model's answer, cut to fit, or null when it has none
 *  that may go on a screen. */
export function readHeadline(text: string): string | null {
  const m = text.match(/\{[\s\S]*\}/)
  if (!m) return null
  let parsed: any
  try { parsed = JSON.parse(m[0]) } catch { return null }
  let h = flat(parsed?.headline).replace(/^["'“]+|["'”]+$/g, "")
  if (!h) return null
  if (h.length > HEADLINE_MAX) {
    const cut = h.slice(0, HEADLINE_MAX - 1)
    const space = cut.lastIndexOf(" ")
    h = `${(space > HEADLINE_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
  }
  return referenceOnlyTitle(h) ? null : h
}

export interface HeadlineSettings {
  enabled: boolean
  timeoutSeconds: number
  /** Also write one for jobs from other doors (hand-offs, mentions,
   *  schedules) opened in the last `jobsWithinHours` (#2555; 7 days since
   *  #3017, a few per pass, so an older open backlog is named too). 0: owner's
   *  requests only. */
  jobsWithinHours?: number
}

export const DEFAULT_HEADLINE_SETTINGS: HeadlineSettings = { enabled: true, timeoutSeconds: 30, jobsWithinHours: 168 }

/** A call that failed or wrote nothing usable is tried again (#3017): a
 *  single CLI timeout used to leave a job untitled for good. At most this
 *  many calls per request, this far apart. */
export const HEADLINE_TRIES = 3
export const HEADLINE_RETRY_MS = 3_600_000

export interface HeadlineWriterDeps {
  store: Pick<RequestStore, "get" | "setHeadline" | "withoutHeadline" | "markHeadlineTried">
  /** One model call: the prompt in, the model's text out. */
  generate: (prompt: string, signal: AbortSignal) => Promise<string>
  settings: () => HeadlineSettings
  log: (msg: string) => void
  now?: () => number
}

/** Writes the missing headlines, each request at most HEADLINE_TRIES
 *  times, HEADLINE_RETRY_MS apart: the attempts are kept on the request,
 *  so a model that cannot write one is not asked again every minute, nor
 *  after a restart. */
export class HeadlineWriter {
  private filling = false

  constructor(private deps: HeadlineWriterDeps) {}

  /** The request with a headline when one could be written; as it was otherwise. */
  async ensure(r: RequestRecord): Promise<RequestRecord> {
    const settings = this.deps.settings()
    const now = (this.deps.now ?? Date.now)()
    if (r.headline || !settings.enabled) return r
    if (r.headlineTriedAt != null && (r.headlineTries >= HEADLINE_TRIES || now - r.headlineTriedAt < HEADLINE_RETRY_MS)) return r
    // Claimed first: a call that hangs or crashes the process is not
    // repeated at once, and a copy of the request read earlier cannot call twice.
    if (!this.deps.store.markHeadlineTried(r.id, now, r.headlineTriedAt)) return this.deps.store.get(r.id) ?? r
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), settings.timeoutSeconds * 1000)
    timer.unref?.()
    try {
      const headline = readHeadline(await this.deps.generate(headlinePrompt(r), ac.signal))
      if (!headline) {
        this.deps.log(`[requests] ${r.id}: the model wrote no usable headline`)
        return r
      }
      this.deps.store.setHeadline(r.id, { headline }, "model")
      // get() does not read jobs: a job's headline is counted all the same.
      return this.deps.store.get(r.id) ?? { ...r, headline, headlineBy: "model" }
    } catch (e: any) {
      this.deps.log(`[requests] ${r.id}: headline not written: ${e?.message ?? e}`)
      return r
    } finally {
      clearTimeout(timer)
    }
  }

  /** Write up to `limit` missing headlines, newest request first. One
   *  pass at a time; returns how many were written. */
  async fill(limit = 5): Promise<number> {
    if (this.filling || !this.deps.settings().enabled) return 0
    this.filling = true
    let written = 0
    try {
      const now = (this.deps.now ?? Date.now)()
      const hours = this.deps.settings().jobsWithinHours ?? 0
      const since = hours > 0 ? now - hours * 3_600_000 : undefined
      const retry = { before: now - HEADLINE_RETRY_MS, maxTries: HEADLINE_TRIES }
      for (const r of this.deps.store.withoutHeadline(limit, since, retry)) {
        if ((await this.ensure(r)).headline) written++
      }
    } finally {
      this.filling = false
    }
    return written
  }
}
