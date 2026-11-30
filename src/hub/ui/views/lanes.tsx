// RequestLanes (#2755): a request's plan with one lane per owner and time
// across, so a handoff and the time a step waited for its next owner are
// visible. Ideas from handoff swimlanes and Gantt views (orca-design
// advanced-components.md, example 1); our own code.
import { cn } from "../cn"
import { stateLook, stepsDone } from "../agent/state"
import { Icon } from "../icons"
import { DataView } from "./frame"
import { clock, span, stamp } from "./format"
import type { LaneStepPart } from "./types"

const ROW = 40
const BLOCK: Record<string, string> = {
  done: "border-border bg-muted text-foreground",
  skipped: "border-border border-dashed text-muted-foreground line-through",
  running: "border-primary/50 bg-primary/10 text-foreground",
  waiting: "border-warn bg-warn/15 text-warn-ink",
  failed: "border-err-ink/50 bg-err-ink/10 text-err-ink",
  cancelled: "border-border border-dashed text-muted-foreground",
  pending: "border-border border-dashed text-muted-foreground",
}

/** Where the request is, in one line: who holds it and for how long, what waits, or that it is done. */
export function lanesSummary(steps: LaneStepPart[], now: number): { text: string; tone?: "warn" | "err" } {
  const c = stepsDone(steps)
  const failed = steps.find((s) => s.state === "failed")
  if (failed) return { text: "Step " + (steps.indexOf(failed) + 1) + " failed: " + failed.title + ", " + failed.owner, tone: "err" }
  const waiting = steps.find((s) => s.state === "waiting")
  if (waiting) return { text: "Step " + (steps.indexOf(waiting) + 1) + " waits on " + waiting.owner + ": " + waiting.title, tone: "warn" }
  const open = steps.find((s) => s.state === "running") ?? steps.find((s) => s.state === "pending")
  if (!open) {
    const starts = steps.map((s) => s.startAt).filter((t): t is number => t !== null)
    const ends = steps.map((s) => s.endAt).filter((t): t is number => t !== null)
    return { text: "All " + c.total + " steps done" + (starts.length && ends.length ? " in " + span(Math.max(...ends) - Math.min(...starts)) : "") }
  }
  const i = steps.indexOf(open) + 1
  const held = open.startAt !== null ? " for " + span(now - open.startAt) : ", not started"
  return { text: "Step " + i + " of " + c.total + ", held by " + open.owner + held }
}

/** Narrowest block, in % of the time axis: wide enough for its number at 390 px. */
export const MIN_BLOCK = 9

/** Each step's block, in % of the time axis. A block is at least MIN_BLOCK
 *  wide; one that would cover the block before it in the same lane starts
 *  where that block is drawn to end, so short steps one after the other all
 *  show (#2775 B1). */
export function laneBlocks(steps: LaneStepPart[], now: number) {
  const owners = [...new Set(steps.map((s) => s.owner))]
  const starts = steps.map((s) => s.startAt).filter((t): t is number => t !== null)
  const t0 = starts.length ? Math.min(...starts) : now
  const ends = steps.map((s) => s.endAt ?? (s.startAt !== null ? now : 0))
  const hasNext = steps.some((s) => s.startAt === null)
  const lastAt = Math.max(now, ...ends)
  const tail = hasNext ? (lastAt - t0) * 0.18 : 0
  const t1 = Math.max(lastAt + tail, t0 + 1)
  const x = (t: number) => ((t - t0) / (t1 - t0)) * 100
  // Steps not started yet sit after now, one after the other, dashed.
  const slot = tail / Math.max(1, steps.length - starts.length)
  let queued = 0
  const laneEnd = new Map<number, number>()
  const blocks = steps.map((s) => {
    const from = s.startAt ?? lastAt + slot * queued++
    const to = s.startAt !== null ? (s.endAt ?? now) : from + slot
    const lane = owners.indexOf(s.owner)
    const left = Math.max(x(from), laneEnd.get(lane) ?? -Infinity)
    const width = Math.max(MIN_BLOCK, x(to) - left)
    laneEnd.set(lane, left + width)
    return { s, lane, left, width }
  })
  return { owners, t0, x, blocks }
}

export function RequestLanes({ steps, now, title = "Who holds the work", className }: { steps: LaneStepPart[]; now: number; title?: string; className?: string }) {
  const { owners, t0, x, blocks: placed } = laneBlocks(steps, now)
  const sum = lanesSummary(steps, now)
  const table = {
    columns: ["Step", "Who", "State", "Started", "Took"],
    rows: steps.map((s, i) => ({ key: s.id, cells: [(i + 1) + ". " + s.title, s.owner, stateLook(s.state).word, s.startAt !== null ? clock(s.startAt) : "-", s.startAt !== null ? span((s.endAt ?? now) - s.startAt) : "-"] })),
  }
  return (
    <DataView name="request-lanes" title={title} summary={sum.text} tone={sum.tone} table={table} className={className}>
      <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 sm:grid-cols-[8rem_minmax(0,1fr)]">
        <ul className="flex flex-col">
          {owners.map((o) => <li key={o} className="flex items-center truncate text-xs text-muted-foreground" style={{ height: ROW }}>{o}</li>)}
        </ul>
        <div className="relative [background-image:linear-gradient(var(--color-border)_1px,transparent_1px)]" style={{ height: owners.length * ROW, backgroundSize: "100% " + ROW + "px" }}>
          {placed.slice(1).map((p, i) => {
            const prev = placed[i]
            if (prev.lane === p.lane) return null
            const top = Math.min(prev.lane, p.lane) * ROW + ROW / 2
            return <span key={"h" + p.s.id} aria-hidden data-slot="request-lanes-handoff" className="absolute w-px bg-muted-foreground/40" style={{ left: p.left + "%", top, height: Math.abs(p.lane - prev.lane) * ROW }} />
          })}
          {placed.map(({ s, lane, left, width }) => {
            const l = stateLook(s.state)
            const took = s.startAt !== null ? span((s.endAt ?? now) - s.startAt) : ""
            const label = [s.title, s.owner, l.word.toLowerCase() + (took ? (s.endAt !== null ? " in " : " for ") + took : "")].join(", ")
            // A block too short for its words shows its number; the key below gives the title.
            const short = width < 20
            return (
              <div key={s.id} role="img" aria-label={label} title={label + (s.startAt !== null ? " (from " + stamp(s.startAt) + ")" : "")}
                data-slot="request-lanes-step" data-state={s.state}
                className={cn("absolute flex items-center gap-1 overflow-hidden rounded-md border text-[11px] leading-none tabular-nums", short ? "justify-center px-0.5" : "px-1.5", BLOCK[s.state] ?? BLOCK.pending)}
                style={{ left: left + "%", width: width + "%", top: lane * ROW + 7, height: ROW - 14 }}>
                {!short && s.state === "waiting" && <Icon name="clock" className="size-3 shrink-0" />}
                <span className="truncate">{short ? steps.indexOf(s) + 1 : steps.indexOf(s) + 1 + ". " + s.title}</span>
                {s.state === "running" && <span aria-hidden className="absolute inset-y-0 right-0 w-0.5 animate-pulse bg-primary motion-reduce:animate-none" />}
              </div>
            )
          })}
          <span aria-hidden data-slot="request-lanes-now" className="absolute inset-y-0 w-px bg-primary/70" style={{ left: x(now) + "%" }} />
        </div>
        <span />
        <div className="relative mt-1 h-4 text-[11px] text-muted-foreground tabular-nums">
          <time dateTime={new Date(t0).toISOString()} title={stamp(t0)} className="absolute left-0">{clock(t0)}</time>
          <span className="absolute -translate-x-1/2 text-primary" style={{ left: x(now) + "%" }}>now</span>
        </div>
      </div>
      <ol aria-hidden data-slot="request-lanes-key" className="mt-2 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
        {steps.map((s, i) => <li key={s.id}><span className="tabular-nums text-foreground">{i + 1}</span> {s.title}</li>)}
      </ol>
    </DataView>
  )
}
