// --- Ask the agent about a waiting item (#2499 part 1, mock M3) ---
//
// "Ask <agent>" on an opened item in Waiting on you, and in Go through
// them (key A), opens one panel beside the item: the item's title pinned at
// the top, then the Hub chat with that agent about it (ShellChat with
// `about`, so asking again opens the same conversation). The panel can be
// resized (its width is remembered), Esc closes it, and on a phone it is a
// Sheet (orca-design principle 4).
//
// Only the owner answers, by a click (#741). When the agent's reply names
// one of the item's answers on its last line (src/hub/ask.ts), "Yes, record
// it" sends that answer through the same route as every other surface.
import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { apiPost } from "../api"
import { ASK_WIDTH, ASK_WIDTH_KEY, askWidth, markerAnswer } from "../ask"
import { DECIDE_URL, decideBody, sendsOutside, type WaitingItem } from "../waiting"
import { PanelGrip, useViewport } from "../shell/PanelGrip"
import { ShellChat } from "./ShellPage"
import { useAgentNameOf } from "./ShellWaiting"
import { Button, Icon, Sheet, SheetContent, SheetTitle, Tooltip, TooltipContent, TooltipTrigger } from "../ui"

const errText = (e: unknown) => (e instanceof Error ? e.message : "the computer did not answer")

/** The answer the agent's reply names, offered to the owner (review C1:
 *  drawn only when it matches what the item offers). */
export function SuggestedAnswer({ item, answer, agentName }: { item: WaitingItem; answer: string; agentName: string }) {
  const qc = useQueryClient()
  const [state, setState] = useState<"ask" | "busy" | "done" | "off">("ask")
  const [error, setError] = useState("")
  const m = markerAnswer(item, answer)
  if (!m || state === "off") return null
  const outside = m.action === "yes" && sendsOutside(item.kind)
  const record = async () => {
    setError("")
    setState("busy")
    try {
      await apiPost(DECIDE_URL, decideBody(item.key, m.action, m.choice, item.textHash))
      setState("done")
      void qc.invalidateQueries({ queryKey: ["shell-waiting"] })
    } catch (e) {
      setState("ask")
      setError("Not recorded: " + errText(e))
    }
  }
  return (
    <div data-ask="suggested" className="mt-2 flex flex-col gap-2 rounded-md border border-border px-3 py-2 text-[13px]">
      {state === "done" ? (
        <p className="flex items-center gap-2"><Icon name="circle-check" className="size-4 text-muted-foreground" />Recorded: {m.words}. {agentName} is told.</p>
      ) : (
        <>
          <p>{agentName} suggests <b className="font-medium">{m.words}</b>.{outside && item.yes ? <span className="text-muted-foreground"> This sends outside: {item.yes}</span> : null}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={state === "busy"} onClick={() => void record()} data-ask-act="record">{outside ? "Yes, send it" : "Yes, record it"}</Button>
            <Button size="sm" variant="ghost" disabled={state === "busy"} onClick={() => setState("off")} data-ask-act="not-yet">Not yet</Button>
            {state === "busy" ? <span role="status" className="text-xs text-muted-foreground">Sending…</span> : null}
          </div>
          {error ? <p role="alert" className="text-xs text-err-ink">{error}</p> : null}
        </>
      )}
    </div>
  )
}

function readWidth(): number {
  try { return askWidth(localStorage.getItem(ASK_WIDTH_KEY)) } catch { return ASK_WIDTH.initial }
}

/** The chat about one item, with its title pinned; a close button unless
 *  the Sheet draws its own. */
function AskChat({ item, onClose }: { item: WaitingItem; onClose?: () => void }) {
  const nameOf = useAgentNameOf()
  const id = item.agent!
  const name = nameOf(id)
  const close = onClose ? (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose} data-ask-act="close"><Icon name="x" /></Button>
      </TooltipTrigger>
      <TooltipContent>Close (Esc)</TooltipContent>
    </Tooltip>
  ) : null
  const pinned = (
    <div data-ask="pinned" className="shrink-0 border-b border-border px-4 py-2.5">
      <p className="truncate text-[13px] font-medium">{item.title}</p>
      {item.ask ? <p className="line-clamp-2 text-xs text-muted-foreground">{item.ask}</p> : null}
    </div>
  )
  return (
    <ShellChat
      key={item.key} agent={{ id, name }} about={item.key} pinned={pinned} headerEnd={close}
      marker={(answer) => <SuggestedAnswer item={item} answer={answer} agentName={name} />}
    />
  )
}

/** The panel: beside the item over 1180 px, a Sheet below. */
export function AskPanel({ item, onClose }: { item: WaitingItem; onClose: () => void }) {
  const viewport = useViewport()
  const [width, setWidth] = useState(readWidth)
  const wide = viewport > 1180
  useEffect(() => {
    if (!wide) return
    // Esc closes the panel, unless the owner is typing in it.
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      const typing = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
      if (e.key === "Escape" && !typing) onClose()
    }
    window.addEventListener("keydown", on)
    return () => window.removeEventListener("keydown", on)
  }, [wide, onClose])
  const keep = (w: number, done: boolean) => {
    const next = askWidth(String(w))
    setWidth(next)
    if (done) try { localStorage.setItem(ASK_WIDTH_KEY, String(next)) } catch { /* private mode: this page only */ }
  }
  if (!wide) {
    return (
      <Sheet open onOpenChange={(o) => { if (!o) onClose() }}>
        <SheetContent side="right" className="w-full p-0 sm:w-[420px]" aria-describedby={undefined}>
          <SheetTitle className="sr-only">Ask about {item.title}</SheetTitle>
          <AskChat item={item} />
        </SheetContent>
      </Sheet>
    )
  }
  return (
    <aside aria-label="Ask the agent" data-ask="panel" className="relative flex h-full min-h-0 shrink-0 flex-col border-l border-border" style={{ width }}>
      <PanelGrip
        id="cx" label="Resize the Ask panel" width={width} min={ASK_WIDTH.min} max={ASK_WIDTH.max}
        onWidth={keep} onReset={() => keep(ASK_WIDTH.initial, true)} onFold={onClose}
      />
      <AskChat item={item} onClose={onClose} />
    </aside>
  )
}
