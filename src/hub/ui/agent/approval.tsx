// ApprovalCard (#2755 wave 1), from the Confirmation part of shadcn/ui AI
// Elements (MIT, see ../NOTICE.md) and AgentX's own owner card: a question
// that waits on a person (A12). The quiet choice is a ghost button, the
// primary one is filled, both h-8. With `confirm`, a choice asks once more
// before it is sent; with `answer`, the card shrinks to one result line.
import { useState, type ReactNode } from "react"
import { Button } from "../button"
import { cn } from "../cn"
import { Icon } from "../icons"
import type { ApprovalPart } from "./types"

export interface ApprovalChoice { id: string; label: string; primary?: boolean }

export function ApprovalCard({ approval, due, choices = [], onAnswer, confirm, answer, busy, className }: {
  approval: ApprovalPart
  /** When it expires, drawn by the page (a <time> with its stamp). */
  due?: ReactNode
  /** None: the reader cannot answer (a guest). */
  choices?: ApprovalChoice[]
  onAnswer?: (choiceId: string) => void
  /** What a choice will do, shown before it is sent. */
  confirm?: (choiceId: string) => ReactNode
  /** The answer once given. */
  answer?: string
  busy?: boolean
  className?: string
}) {
  const [picked, setPicked] = useState<string | null>(null)
  if (answer) {
    return (
      <p data-slot="approval-card" data-state="answered" className={cn("inline-flex items-center gap-1.5 text-[13px] text-muted-foreground", className)}>
        <Icon name="circle-check" className="size-3.5 text-ok-ink" />
        <span className="[overflow-wrap:anywhere]">{approval.title}: {answer}</span>
      </p>
    )
  }
  const send = (id: string) => (confirm ? setPicked(id) : onAnswer?.(id))
  return (
    <section data-slot="approval-card" data-state="open" aria-label={"Waiting on you: " + approval.title} className={cn("rounded-md border border-border bg-background p-3 text-[13px]", className)}>
      <p className="mb-2 font-medium text-foreground [overflow-wrap:anywhere]">{approval.title}</p>
      {approval.facts.length > 0 && (
        <dl className="mb-2 grid grid-cols-[100px_1fr] gap-x-3 gap-y-1 max-sm:grid-cols-[80px_1fr]">
          {approval.facts.map(([k, v]) => (
            <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="text-foreground [overflow-wrap:anywhere]">{v}</dd></div>
          ))}
        </dl>
      )}
      <div className="flex items-center gap-2">
        {due}
        {choices.length > 0 && (
          <span className="ml-auto inline-flex gap-2">
            {choices.map((c) => (
              <Button key={c.id} variant={c.primary ? "default" : "ghost"} size="sm" aria-pressed={picked === c.id} disabled={busy} onClick={() => send(c.id)} className="h-8 px-3 text-[13px]">{c.label}</Button>
            ))}
          </span>
        )}
      </div>
      {picked && confirm && (
        <div role="group" aria-label="Confirm your answer" className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-2">
          <p className="min-w-0 flex-1 text-foreground-2">{confirm(picked)}</p>
          <span className="inline-flex gap-2">
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setPicked(null)} className="h-8 px-3 text-[13px]">Back</Button>
            <Button size="sm" disabled={busy} onClick={() => { onAnswer?.(picked); setPicked(null) }} className="h-8 px-3 text-[13px]">Confirm</Button>
          </span>
        </div>
      )}
    </section>
  )
}
