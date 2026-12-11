// RunWaterfall (#2755): a run's steps as bars on one time axis, so where the
// run spent its time is seen at once; waits are dashed rows of their own and
// the slowest work step is marked in words (V6). Ideas from trace waterfalls
// (orca-design advanced-components.md, example 2); our own code.
import { cn } from "../cn"
import { StateIcon, stateLook } from "../agent/state"
import { Button } from "../button"
import { Icon } from "../icons"
import { DataView } from "./frame"
import { span } from "./format"
import type { WaterfallStepPart } from "./types"

const BAR: Record<string, string> = {
  done: "bg-muted-foreground/45",
  running: "bg-primary/70",
  waiting: "border border-dashed border-warn bg-warn/10",
  failed: "bg-err-ink/70",
  skipped: "bg-muted",
  cancelled: "bg-muted",
  pending: "border border-dashed border-border",
}

export function waterfallSummary(steps: WaterfallStepPart[]): { text: string; tone?: "err" } {
  if (!steps.length) return { text: "No step has run yet" }
  const t0 = Math.min(...steps.map((s) => s.startAt))
  const total = Math.max(...steps.map((s) => s.startAt + s.durationMs)) - t0
  const work = steps.filter((s) => !s.wait)
  const waited = steps.filter((s) => s.wait).reduce((n, s) => n + s.durationMs, 0)
  const failed = work.find((s) => s.state === "failed")
  if (failed) return { text: "Failed at " + failed.title + (failed.note ? ": " + failed.note : ""), tone: "err" }
  return { text: work.length + " steps in " + span(total) + (waited ? ", " + span(waited) + " of it waiting" : "") }
}

export function RunWaterfall({ steps, title = "Where the run spent its time", summary, marker, onRetry, className }: {
  steps: WaterfallStepPart[]
  title?: string
  /** Replaces the default summary line (steps and time). */
  summary?: string
  /** The one step to mark and its word (V6); default the slowest work step. */
  marker?: { id: string; word: string }
  /** Shown on a failed step. */
  onRetry?: (id: string) => void
  className?: string
}) {
  const t0 = steps.length ? Math.min(...steps.map((s) => s.startAt)) : 0
  const total = Math.max(1, ...steps.map((s) => s.startAt + s.durationMs - t0))
  // The slowest work step: the summary already gives the time spent waiting,
  // and a work step is the one someone can make faster.
  const work = steps.filter((s) => !s.wait)
  const slowest = work.reduce<WaterfallStepPart | null>((m, s) => (!m || s.durationMs > m.durationMs ? s : m), null)
  const mark = marker ?? (slowest && work.length > 1 ? { id: slowest.id, word: "Slowest" } : null)
  const sum = summary ? { text: summary, tone: undefined } : waterfallSummary(steps)
  const figures = steps.some((s) => s.figures)
  const sources = steps.some((s) => s.source)
  const table = {
    columns: ["Step", "State", "Starts at", "Took", ...(figures ? ["Tokens and cost"] : []), ...(sources ? ["Source"] : [])],
    rows: steps.map((s) => ({ key: s.id, cells: [s.title, stateLook(s.state).word, "+" + span(s.startAt - t0), span(s.durationMs), ...(figures ? [s.figures ?? ""] : []), ...(sources ? [s.source ?? ""] : [])] })),
  }
  return (
    <DataView name="run-waterfall" title={title} summary={sum.text} tone={sum.tone} table={table} className={className}>
      <ol className="flex flex-col">
        {steps.map((s) => {
          const left = ((s.startAt - t0) / total) * 100
          const width = (s.durationMs / total) * 100
          const marked = mark?.id === s.id
          const label = s.title + ", " + stateLook(s.state).word.toLowerCase() + ", " + span(s.durationMs) + (s.figures ? ", " + s.figures : "") + (marked ? ", the " + mark!.word.toLowerCase() : "")
          return (
            <li key={s.id} data-slot="run-waterfall-step" data-state={s.state} data-wait={s.wait || undefined}
              className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] items-center gap-x-3 py-1 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
              <span className={cn("flex min-w-0 items-center gap-1.5 text-xs", s.wait && "text-muted-foreground", s.depth && "pl-4 text-muted-foreground")}>
                {s.wait ? <Icon name="hourglass" className="size-3.5 shrink-0 text-warn-ink" /> : <StateIcon state={s.state} className="[&_svg]:size-3.5" />}
                <span className="flex min-w-0 flex-col">
                  <span className="truncate" title={s.source ? s.title + "\nSource: " + s.source : s.title}>{s.title}</span>
                  {s.figures && <span className="truncate text-[11px] text-muted-foreground tabular-nums" title={s.source ? s.figures + "\nSource: " + s.source : s.figures}>{s.figures}</span>}
                </span>
              </span>
              <span className="relative flex h-5 items-center" role="img" aria-label={label}>
                <span className={cn("absolute h-3 rounded-sm", s.wait ? (s.state === "waiting" ? BAR.waiting : "border border-dashed border-muted-foreground/50 bg-muted/50") : BAR[s.state] ?? BAR.pending)} style={{ left: left + "%", width: "max(3px, " + width + "%)" }} />
                <span className={cn("absolute whitespace-nowrap pl-1.5 text-[11px] text-muted-foreground tabular-nums", left + width > 70 && "-translate-x-full pr-1.5 pl-0")}
                  style={{ left: (left + width > 70 ? left : left + width) + "%" }}>
                  {span(s.durationMs)}{marked && <span className="ml-1.5 rounded-sm bg-muted px-1 py-px text-foreground">{mark!.word}</span>}
                </span>
              </span>
              {s.state === "failed" && (
                <span className="col-span-2 flex items-center gap-2 pt-1 pl-5 text-xs text-err-ink">
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{s.note ?? "This step failed."}</span>
                  {onRetry && <Button size="xs" variant="outline" onClick={() => onRetry(s.id)}><Icon name="rotate-ccw" />Retry</Button>}
                </span>
              )}
            </li>
          )
        })}
      </ol>
      <div className="mt-1 grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-3 text-[11px] text-muted-foreground tabular-nums sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
        <span />
        <span className="flex justify-between"><span>0 s</span><span>{span(total)}</span></span>
      </div>
    </DataView>
  )
}
