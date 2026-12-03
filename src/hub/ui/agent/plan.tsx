// AgentPlan (#2755 wave 1, AgentX's own): a request's plan as a checklist,
// each step with its state, who holds it, what proves it done and its proof.
import { cn } from "../cn"
import { Icon } from "../icons"
import { StateIcon, stateLook, stepsDone } from "./state"
import type { LineCounts, PlanStepPart } from "./types"

/** "2 of 5" for a plan's header (A13). */
export const planProgress = (steps: PlanStepPart[]) => { const c = stepsDone(steps); return c.done + " of " + c.total }

/** "48 lines added, 112 removed" for a step's "+48 −112". */
export const linesWord = (c: LineCounts) => c.adds + (c.adds === 1 ? " line" : " lines") + " added, " + c.dels + " removed"

export function AgentPlan({ steps, className }: { steps: PlanStepPart[]; className?: string }) {
  return (
    <ol data-slot="agent-plan" aria-label={"Plan, " + planProgress(steps) + " done"} className={cn("overflow-hidden rounded-xl border border-border bg-card/50 shadow-xs [&>*+*]:border-t [&>*+*]:border-border", className)}>
      {steps.map((s) => {
        const l = stateLook(s.state)
        const line = [s.owner, l.word, s.doneWhen ? "done when " + s.doneWhen : ""].filter(Boolean).join(" · ")
        return (
          <li key={s.id} data-slot="agent-plan-step" data-state={s.state} className="flex items-start gap-3 px-4 py-2.5">
            <StateIcon state={s.state} className="mt-0.5" />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className={cn("text-[13px] [overflow-wrap:anywhere]", s.state === "skipped" && "text-muted-foreground line-through")}>{s.title}</span>
              <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{line}</span>
              {s.note && <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{s.note}</span>}
            </div>
            {s.counts && (
              // The PR's size, in the Changes tab's add and remove colours.
              <span data-slot="agent-plan-counts" className="wdf__ct shrink-0 tabular-nums" title={linesWord(s.counts)} aria-label={linesWord(s.counts)}>
                <b className="is-add">+{s.counts.adds}</b> <b className="is-del">−{s.counts.dels}</b>
              </span>
            )}
            {s.proof && (s.proof.href
              ? <a href={s.proof.href} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 text-xs text-link underline-offset-4 can-hover:hover:underline">{s.proof.text}<Icon name="external-link" className="size-3" /></a>
              : <span className="max-w-40 shrink-0 truncate text-xs text-muted-foreground" title={s.proof.text}>{s.proof.text}</span>)}
          </li>
        )
      })}
    </ol>
  )
}
