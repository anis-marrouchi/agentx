// ToolCall (#2755 wave 1), adapted from the Tool part of shadcn/ui AI
// Elements (MIT, see ../NOTICE.md): one foldable row per call (A11) with
// its name, state and time; Input and Output, or the Error, in small mono.
import { useState } from "react"
import { cn } from "../cn"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../collapsible"
import { Icon } from "../icons"
import { StateIcon, stateLook, took } from "./state"
import type { ToolCallPart } from "./types"

/** What a call got or gave, as text: strings as they are, the rest as JSON. */
export function partText(v: unknown): string {
  if (v == null) return ""
  if (typeof v === "string") return v
  try { return JSON.stringify(v, null, 2) } catch { return String(v) }
}

function Block({ label, text, failed }: { label: string; text: string; failed?: boolean }) {
  return (
    <div data-slot="tool-call-block" className="flex flex-col gap-1">
      <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</span>
      <pre className={cn("max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/50 p-2 font-mono text-xs leading-5", failed && "border-err-edge bg-err-tint text-err-ink")}>{text}</pre>
    </div>
  )
}

export function ToolCall({ call, defaultOpen = false, className }: { call: ToolCallPart; defaultOpen?: boolean; className?: string }) {
  const [open, setOpen] = useState(defaultOpen)
  const l = stateLook(call.state)
  const input = partText(call.input)
  const output = partText(call.output)
  return (
    <Collapsible open={open} onOpenChange={setOpen} data-slot="tool-call" data-state={open ? "open" : "closed"} data-call-state={call.state} className={cn("rounded-md border border-border bg-card/50", className)}>
      <CollapsibleTrigger className="flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-md px-3 py-1.5 text-left text-[13px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <Icon name="square-terminal" className="size-3.5 text-muted-foreground" />
        <span className="min-w-0 truncate font-mono text-xs">{call.name}</span>
        <span className={cn("ml-auto inline-flex shrink-0 items-center gap-1.5 text-xs", l.tone)}>
          <StateIcon state={call.state} className="[&_svg]:size-3.5" />
          <span aria-hidden="true">{l.word}</span>
        </span>
        {call.durationMs != null && call.state !== "running" && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{took(call.durationMs)}</span>}
        <Icon name="chevron-down" className={cn("size-3.5 text-muted-foreground", !open && "-rotate-90")} />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-2 border-t border-border p-3" aria-busy={call.state === "running" || undefined}>
        {input && <Block label="Input" text={input} />}
        {call.error ? <Block label="Error" text={call.error} failed /> : output ? <Block label="Output" text={output} /> : null}
        {!input && !output && !call.error && <p className="text-xs text-muted-foreground">Nothing to show yet.</p>}
      </CollapsibleContent>
    </Collapsible>
  )
}
