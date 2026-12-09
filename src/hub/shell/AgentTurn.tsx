// The agent turn (Hub review batch 7, S6): what an agent did for one
// answer, drawn the same way wherever a turn shows. It reads the run two
// ways, as the old panel does (wall-chat-fold.ts):
//
//   - while the run goes: its live output, read by cfParseLive (tool calls,
//     thoughts, whether it is thinking now);
//   - once it is done: the thread reply's `runs` (assistant-runs.ts), the
//     run's time and tool steps, kept 90 days.
//
// One header line says how long it worked and how many steps; it folds
// open to one ToolCall row per step (A11). Thinking folds on its own
// (A10). Before any step, the header is the pending line (A15).
import { useEffect, useState } from "react"
import { cfDuration, cfStepLine, type CfStep } from "@/daemon/ui/pages/wall-chat-fold"
import {
  Collapsible, CollapsibleContent, CollapsibleTrigger, Icon, Reasoning, StateIcon, ToolCall, cn, type ToolCallPart,
} from "../ui"

/** What one turn did. `since` (epoch ms): when a live turn started, for its clock. */
export interface TurnWork {
  steps: CfStep[]
  thoughts?: string[]
  thinking?: boolean
  live?: boolean
  ms?: number | null
  since?: number
}

/** The shimmering words of a running turn; plain under reduced motion. */
export const SHIMMER =
  "bg-[linear-gradient(90deg,var(--color-muted-foreground)_40%,var(--color-foreground)_50%,var(--color-muted-foreground)_60%)] bg-[length:200%_100%] bg-clip-text text-transparent motion-safe:animate-ax-shimmer reduce-effects:bg-none reduce-effects:text-muted-foreground"

/** A run's steps as ToolCall rows: each named as a written line ("Read
 *  wall.ts"), the last one running while the turn goes. */
export function turnCalls(steps: CfStep[], live = false): ToolCallPart[] {
  return steps.map((s, i) => ({
    id: String(i),
    name: cfStepLine(s.tool, s.input),
    state: s.error ? "failed" : live && i === steps.length - 1 ? "running" : "done",
    ...(s.input ? { input: s.input } : {}),
    ...(s.error ? { error: s.result || "The step failed." } : s.result ? { output: s.result } : {}),
  }))
}

/** The header: "Working…" before any step, then "Working for 42s · 3 steps";
 *  "Worked for 1m 12s · 5 steps" once done. */
export function workHead(steps: number, ms: number | null, live: boolean): string {
  if (live && !steps) return "Working…"
  const time = ms != null ? " for " + cfDuration(ms) : ""
  return (live ? "Working" : "Worked") + time + (steps ? " · " + steps + (steps === 1 ? " step" : " steps") : "")
}

/** Now, once a second while `on`: a live turn's clock. */
function useTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [on])
  return now
}

/** The turn's work: thinking, then the steps fold. Nothing for a done turn
 *  with no steps and no thoughts. */
export function AgentTurn({ work }: { work: TurnWork }) {
  const live = !!work.live
  const now = useTick(live && !!work.since)
  const [open, setOpen] = useState(false)
  const ms = live ? (work.since ? Math.max(0, now - work.since) : null) : work.ms ?? null
  const calls = turnCalls(work.steps, live)
  const failed = calls.filter((c) => c.state === "failed").length
  const thoughts = (work.thoughts ?? []).join("\n").trim()
  if (!live && !calls.length && !thoughts) return null
  const current = live && !open && calls.length ? calls[calls.length - 1].name : ""
  return (
    <div data-shell="agent-turn" className="flex min-w-0 flex-col gap-1.5">
      {thoughts ? <Reasoning reasoning={{ text: thoughts, streaming: live && !!work.thinking }} /> : null}
      {live || calls.length ? (
        <Collapsible open={open && !!calls.length} onOpenChange={setOpen} data-slot="agent-work" className="flex min-w-0 flex-col gap-1.5">
          <CollapsibleTrigger
            disabled={!calls.length}
            className="-ml-1 inline-flex h-7 w-fit max-w-full cursor-pointer items-center gap-1.5 rounded-md px-1 text-xs text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-default can-hover:hover:text-foreground"
            data-shell="work-head"
          >
            {calls.length ? <Icon name="chevron-down" className={cn("size-3.5 shrink-0", !open && "-rotate-90")} /> : null}
            {live ? null : <StateIcon state="done" className="[&_svg]:size-3.5" />}
            <span role={live ? "status" : undefined} className={cn("shrink-0 tabular-nums", live && SHIMMER)}>{workHead(calls.length, ms, live)}</span>
            {failed ? <span className="shrink-0 text-err-ink" data-shell="work-failed">· {failed} failed</span> : null}
            {current ? <span className="min-w-0 truncate" data-shell="work-now">· {current}</span> : null}
          </CollapsibleTrigger>
          <CollapsibleContent className="flex flex-col gap-1" aria-busy={live || undefined} data-shell="work-steps">
            {calls.map((c) => <ToolCall key={c.id} call={c} />)}
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  )
}
