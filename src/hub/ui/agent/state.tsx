// The one state set the agent parts draw (orca-design recipes §9): the
// same icon, word and colour for a state on every part.
import { cn } from "../cn"
import { Icon } from "../icons"
import type { PartState } from "./types"

export interface StateLook { icon: string; word: string; tone: string; spin?: boolean }

const LOOK: Record<PartState, StateLook> = {
  pending: { icon: "circle-dashed", word: "Not started", tone: "text-muted-foreground" },
  running: { icon: "loader-circle", word: "Working", tone: "text-primary", spin: true },
  waiting: { icon: "clock", word: "Waiting", tone: "text-warn-ink" },
  done: { icon: "circle-check", word: "Done", tone: "text-ok-ink" },
  skipped: { icon: "ban", word: "Skipped", tone: "text-muted-foreground" },
  failed: { icon: "circle-alert", word: "Failed", tone: "text-err-ink" },
  cancelled: { icon: "circle-x", word: "Cancelled", tone: "text-muted-foreground" },
}

export const stateLook = (s: PartState): StateLook => LOOK[s] ?? LOOK.pending

/** "2 of 5": skipped steps count as done. */
export function stepsDone(steps: { state: PartState }[]): { done: number; total: number } {
  return { done: steps.filter((s) => s.state === "done" || s.state === "skipped").length, total: steps.length }
}

/** "4 s", "1 m 20 s": how long a part took. */
export function took(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000))
  return s < 60 ? s + " s" : Math.floor(s / 60) + " m" + (s % 60 ? " " + (s % 60) + " s" : "")
}

/** The state's icon, with its word for screen readers. */
export function StateIcon({ state, className }: { state: PartState; className?: string }) {
  const l = stateLook(state)
  return (
    <span data-slot="agent-state" data-state={state} className={cn("inline-flex shrink-0", l.tone, className)}>
      <Icon name={l.icon} className={cn("size-4", l.spin && "animate-spin [animation-duration:2s] motion-reduce:animate-none")} />
      <span className="sr-only">{l.word}</span>
    </span>
  )
}
