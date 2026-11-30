// Reasoning (#2755 wave 1), adapted from the Reasoning part of shadcn/ui AI
// Elements (MIT, see ../NOTICE.md): the agent's thinking, folded (A10).
// "Thinking…" while it streams, "Thought for N s" when done.
import { useState } from "react"
import { cn } from "../cn"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../collapsible"
import { Icon } from "../icons"
import { took } from "./state"
import type { ReasoningPart } from "./types"

export const reasoningLabel = (r: ReasoningPart) =>
  r.streaming ? "Thinking…" : r.durationMs != null ? "Thought for " + took(r.durationMs) : "Thought"

export function Reasoning({ reasoning, defaultOpen = false, className }: { reasoning: ReasoningPart; defaultOpen?: boolean; className?: string }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <Collapsible open={open} onOpenChange={setOpen} data-slot="reasoning" data-state={open ? "open" : "closed"} className={cn("flex flex-col gap-1.5", className)}>
      <CollapsibleTrigger className="-ml-1 inline-flex h-7 w-fit cursor-pointer items-center gap-1.5 rounded-md px-1 text-xs text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 can-hover:hover:text-foreground">
        <Icon name="chevron-down" className={cn("size-3.5", !open && "-rotate-90")} />
        <span role="status" aria-live="polite" className={cn(reasoning.streaming && "animate-pulse motion-reduce:animate-none")}>{reasoningLabel(reasoning)}</span>
      </CollapsibleTrigger>
      <CollapsibleContent aria-busy={reasoning.streaming || undefined} className="whitespace-pre-wrap break-words border-l border-border pl-3 text-[13px] leading-5 text-muted-foreground">
        {reasoning.text}
      </CollapsibleContent>
    </Collapsible>
  )
}
