// #3805: scoring and the report. No screen here, so it is unit tested.

import { APPS, APP_NAMES, type AppId, type AppState, type Command } from "./commands"

export type Outcome = "right" | "wrong" | "not found"
export type Source = "tree" | "text" | "pixels"
export const PARTS = ["reading", "finding", "acting", "checking"] as const
export type Part = (typeof PARTS)[number]

/** What `/computer` answered. */
export interface ToolReply {
  ok?: boolean
  error?: string
  effect?: string
}

export interface Result {
  id: string
  app: AppId
  kind: Command["kind"]
  target: string
  outcome: Outcome
  /** How the target was found; null when nothing was pressed. */
  source: Source | null
  totalMs: number
  parts: Record<Part, number | null>
  /** acting holds the check too: the app cannot say when it was pressed. */
  joined: boolean
  after: AppState
  said: string
}

const same = (a: AppState, b: AppState) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...keys].every((k) => (a[k] ?? "") === (b[k] ?? ""))
}

/** Judged by the app's own state, never by the tool's "changed". Pressing
 *  and moving nothing is a wrong press; refusing is "not found". */
export function judge(cmd: Command, before: AppState, after: AppState, reply: ToolReply): Outcome {
  const pressed = reply.ok === true || reply.effect !== undefined
  if (!cmd.expect) return same(before, after) && !pressed ? "right" : "wrong"
  if (same(after, { ...before, ...cmd.expect })) return "right"
  return same(before, after) && !pressed ? "not found" : "wrong"
}

/** Moments of one command, one clock. `appGotIt` is when the app itself
 *  received the press; what is left after it is the tool's own check. */
export interface Marks { start: number; read: number | null; press: number | null; appGotIt: number | null; end: number }

export function split(m: Marks): { parts: Result["parts"]; joined: boolean } {
  if (m.read === null) return { parts: { reading: m.end - m.start, finding: null, acting: null, checking: null }, joined: false }
  const reading = m.read - m.start
  const finding = (m.press ?? m.end) - m.read
  if (m.press === null) return { parts: { reading, finding, acting: null, checking: null }, joined: false }
  if (m.appGotIt === null) return { parts: { reading, finding, acting: m.end - m.press, checking: null }, joined: true }
  const got = Math.min(m.end, Math.max(m.press, m.appGotIt))
  return { parts: { reading, finding, acting: got - m.press, checking: m.end - got }, joined: false }
}

export const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}
export const p90 = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.9) - 1]

const secs = (ms: number) => `${(ms / 1000).toFixed(2)} s`
const row = (cells: (string | number)[]) => `| ${cells.join(" | ")} |`

function summary(label: string, rs: Result[]): string {
  const n = (o: Outcome) => rs.filter((r) => r.outcome === o).length
  const by = (s: Source) => rs.filter((r) => r.source === s).length
  const times = rs.map((r) => r.totalMs)
  return row([label, `${n("right")} of ${rs.length}`, n("wrong"), n("not found"), secs(median(times)), secs(p90(times)), by("tree"), by("text"), by("pixels")])
}

function timing(label: string, rs: Result[]): string {
  const med = PARTS.map((p) => {
    const xs = rs.map((r) => r.parts[p]).filter((x): x is number => x !== null)
    return { p, ms: xs.length ? median(xs) : null }
  })
  const slow = med.filter((m) => m.ms !== null).sort((a, b) => b.ms! - a.ms!)[0]
  const joined = rs.some((r) => r.joined)
  const cell = (m: (typeof med)[number]) =>
    m.p === "checking" && joined ? "in acting" : m.ms === null ? "-" : secs(m.ms)
  const name = slow ? (joined && slow.p === "acting" ? "acting and checking" : slow.p) : "-"
  return row([label, ...med.map(cell), name])
}

export interface RunInfo { version: number; commit: string; at: string; rounds: number; mac: string; skipped: Partial<Record<AppId, string>> }

export function report(rs: Result[], info: RunInfo): string {
  const apps = APPS.filter((a) => rs.some((r) => r.app === a))
  const of = (a: AppId) => rs.filter((r) => r.app === a)
  const missed = rs.filter((r) => r.outcome !== "right")
  const out = [
    `Computer-use accuracy, list v${info.version}, ${info.commit}, ${info.at}, ${info.mac}, ${info.rounds} round(s). No voice and no model in the loop.`,
    "",
    "| App | Right first try | Wrong control | Not found | Median | p90 | Tree | Text | Pixels |",
    "|---|---|---|---|---|---|---|---|---|",
    ...apps.map((a) => summary(APP_NAMES[a], of(a))),
    ...(rs.length ? [summary("**Total**", rs)] : []),
    "",
    "| App | Reading | Finding | Acting | Checking | Slowest part |",
    "|---|---|---|---|---|---|",
    ...apps.map((a) => timing(APP_NAMES[a], of(a))),
    "",
    "| Bar from #3597 (median, mic to action) | Limit | This run, no voice |",
    "|---|---|---|",
    row(["Click", "1.50 s", rs.length ? `${secs(median(rs.map((r) => r.totalMs)))}, not a pass` : "-"]),
    row(["Key, scroll, window, open app", "1.00 s", "not in this list"]),
  ]
  const skipped = Object.entries(info.skipped)
  if (skipped.length) out.push("", ...skipped.map(([a, why]) => `Not run: ${APP_NAMES[a as AppId]}. ${why}`))
  if (missed.length) {
    out.push("", "| Not right | Asked for | Result | The app then said | The tool said |", "|---|---|---|---|---|",
      ...missed.map((r) => row([r.id, r.target, r.outcome, JSON.stringify(r.after), r.said.replace(/\|/g, "/").replace(/\s+/g, " ").slice(0, 160)])))
  }
  return out.join("\n")
}
