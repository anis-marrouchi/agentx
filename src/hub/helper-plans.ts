// --- "Would decide" on Waiting on you (#2499 part 4, M5) ---
//
// The decision helper runs in shadow on the check-in pass
// (src/approvals/helper.ts): it writes what it would do to helper.jsonl and
// changes no card. `GET /api/admin/approvals` returns today's plans for
// cards still pending as `helper`; this turns them into the rows the pane
// folds under the list. Only what the helper would do on its own is shown
// (answer, park, drop); "leave" is the list itself.
//
// Plain data and pure functions, so the tests check them without a browser.

/** One plan as the server sends it (HelperPlan in src/approvals/helper.ts). */
export interface HelperPlanView {
  at: string
  card: string
  title: string
  raised_by: string
  action: "decide" | "park" | "discard" | "leave"
  why: string
  verdict?: "yes" | "no"
  choice?: string
  based_on?: { card: string; at: string }[]
  hold_until?: string
  mode?: string
}

export interface HelperRow {
  /** The item's key on Waiting on you (`card:<id>`). */
  key: string
  title: string
  agent: string
  /** What it would do, in a few words: "Would answer yes: Ship it". */
  would: string
  why: string
  at: string
}

const ACTS = new Set(["decide", "park", "discard"])

/** What the helper would do, in plain words. */
export function wouldWord(p: Pick<HelperPlanView, "action" | "verdict" | "choice">): string {
  if (p.action === "decide") return p.verdict === "no" ? "Would answer no" : `Would answer yes${p.choice ? `: ${p.choice}` : ""}`
  if (p.action === "park") return "Would put off for later"
  if (p.action === "discard") return "Would drop"
  return "Left for you"
}

/** The rows to show, newest plan first: only plans that act, only on
 *  items still on the list (when the list is known). */
export function helperRows(plans: unknown, liveKeys?: ReadonlySet<string> | null): HelperRow[] {
  if (!Array.isArray(plans)) return []
  const rows: HelperRow[] = []
  for (const p of plans as HelperPlanView[]) {
    if (!p || typeof p.card !== "string" || !ACTS.has(p.action)) continue
    const key = `card:${p.card}`
    if (liveKeys && !liveKeys.has(key)) continue
    rows.push({ key, title: p.title || "Untitled card", agent: p.raised_by || "", would: wouldWord(p), why: p.why || "", at: p.at || "" })
  }
  return rows.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0))
}
