// DailyTokens (#2755): a bar per day split into what the model read new,
// what it read from the cache and what it wrote, with the busiest day marked
// and each agent's share of all tokens below. "Without cache" scales the bars
// to what was read new and written, which cache reads otherwise hide (#2775 S1). Ideas from metering charts and compact
// breakdowns (orca-design advanced-components.md, example 4); our own code.
import { useId, useState } from "react"
import { cn } from "../cn"
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip"
import { DataView } from "./frame"
import { dayLabel, pct } from "./format"
import { tokens } from "./adapt"
import type { AgentSharePart, DayTokensPart } from "./types"

const total = (d: DayTokensPart) => d.fresh + d.cacheRead + d.output
const noCache = (d: DayTokensPart) => d.fresh + d.output
const KINDS = [
  { key: "output", label: "Written", tone: "bg-primary" },
  { key: "fresh", label: "Read new", tone: "bg-foreground/55" },
  { key: "cacheRead", label: "Read from cache", tone: "bg-muted-foreground/25" },
] as const

export function daySentence(d: DayTokensPart): string {
  const t = total(d)
  return dayLabel(d.day) + ": " + d.tasks + " tasks, " + tokens(t) + " tokens, " + pct(t ? d.cacheRead / t : 0) + " from cache, " + tokens(d.output) + " written"
}

export function DailyTokens({ days, agents = [], agentsTotal, today, title = "What the work used, by day", className }: {
  days: DayTokensPart[]
  /** The largest agents; their shares are of all tokens, not of this list. */
  agents?: AgentSharePart[]
  /** All tokens of the period, for the agents' shares. Default: the days' total. */
  agentsTotal?: number
  /** YYYY-MM-DD: that day's bar is still filling. */
  today?: string
  title?: string
  className?: string
}) {
  const [withCache, setWithCache] = useState(true)
  const titleId = useId()
  const size = withCache ? total : noCache
  const kinds = withCache ? KINDS : KINDS.filter((k) => k.key !== "cacheRead")
  const max = Math.max(1, ...days.map(size))
  const all = days.reduce((n, d) => n + total(d), 0)
  const cached = days.reduce((n, d) => n + d.cacheRead, 0)
  const busiest = days.reduce<DayTokensPart | null>((m, d) => (!m || total(d) > total(m) ? d : m), null)
  const agentAll = Math.max(1, agentsTotal ?? all, agents.reduce((n, a) => n + a.tokens, 0))
  const summary = days.length
    ? tokens(all) + " tokens in " + days.length + " days, " + pct(all ? cached / all : 0) + " read from cache" + (busiest ? ". Busiest: " + dayLabel(busiest.day) : "")
    : "Nothing used yet"
  const table = {
    columns: ["Day", "Tasks", "Read new", "From cache", "Written", "Total"],
    rows: days.map((d) => ({ key: d.day, cells: [dayLabel(d.day) + (d.day === today ? " (today)" : ""), d.tasks, tokens(d.fresh), tokens(d.cacheRead), tokens(d.output), tokens(total(d))] })),
  }
  return (
    <DataView name="daily-tokens" title={title} summary={summary} table={table} className={className}>
      <div className="flex flex-col gap-4">
        <div className="flex h-40 items-end gap-1.5 sm:gap-3">
          {days.map((d) => {
            const t = size(d)
            const live = d.day === today
            return (
              <Tooltip key={d.day}>
                <TooltipTrigger asChild>
                  <button type="button" data-slot="daily-tokens-day" data-today={live || undefined} aria-label={daySentence(d)}
                    className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1 rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
                    {busiest === d && days.length > 1 && <span className="rounded-sm bg-muted px-1 text-[10px] text-foreground">Most</span>}
                    <span className="flex w-full max-w-10 flex-col-reverse overflow-hidden rounded-sm" style={{ height: (t / max) * 100 + "%" }}>
                      {kinds.slice().reverse().map((k) => {
                        const v = d[k.key]
                        return v ? <span key={k.key} className={cn("w-full shrink-0", k.tone)} style={{ height: (v / t) * 100 + "%", minHeight: 2 }} /> : null
                      })}
                    </span>
                    {live && <span aria-hidden className="h-0.5 w-full max-w-10 animate-pulse rounded-full bg-primary motion-reduce:animate-none" />}
                  </button>
                </TooltipTrigger>
                <TooltipContent>{daySentence(d)}</TooltipContent>
              </Tooltip>
            )
          })}
        </div>
        <div className="-mt-2 flex gap-1.5 sm:gap-3">
          {days.map((d) => <span key={d.day} className={cn("min-w-0 flex-1 truncate text-center text-[11px] text-muted-foreground", d.day === today && "text-foreground")}>{d.day === today ? "Today" : dayLabel(d.day)}</span>)}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <ul className="flex flex-1 flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground" aria-label="Key">
            {kinds.map((k) => <li key={k.key} className="inline-flex items-center gap-1.5"><span className={cn("size-2 rounded-sm", k.tone)} />{k.label}</li>)}
          </ul>
          <button type="button" data-slot="daily-tokens-cache" aria-pressed={!withCache} onClick={() => setWithCache(!withCache)}
            className={cn("rounded-sm px-1.5 py-0.5 text-[11px] text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 can-hover:hover:text-foreground", !withCache && "bg-muted text-foreground")}>
            Without cache
          </button>
        </div>
        {agents.length > 0 && (
          <div className="flex flex-col border-t border-border pt-3">
          <p id={titleId} className="pb-1 text-[11px] text-muted-foreground">Top {agents.length} agents, share of all tokens</p>
          <ul data-slot="daily-tokens-agents" aria-labelledby={titleId} className="flex flex-col">
            {agents.map((a) => (
              <li key={a.name} className="grid grid-cols-[6.5rem_minmax(0,1fr)_3.5rem_2.5rem] items-center gap-2 py-1 text-xs sm:grid-cols-[8rem_minmax(0,1fr)_4rem_3rem]">
                <span className="truncate">{a.name}</span>
                <span className="h-1.5 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full bg-foreground/50" style={{ width: (a.tokens / agentAll) * 100 + "%" }} /></span>
                <span className="text-right tabular-nums text-muted-foreground">{tokens(a.tokens)}</span>
                <span className="text-right tabular-nums text-muted-foreground">{pct(a.tokens / agentAll)}</span>
              </li>
            ))}
          </ul>
          </div>
        )}
      </div>
    </DataView>
  )
}
