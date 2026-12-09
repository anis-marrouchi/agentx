// --- An agent row's engine logo and its popover (#2374, #2615, R28 f/h) ---
//
// The side menu's agent rows carry the engine logo the old Hub's Machines
// fold drew (#2374). Hovering or clicking it opens a popover with the
// engine, model and computer, then the status bar's quick actions (R28f,
// hub-status-usage.ts hubAgentsPopHtml), all existing Hub actions:
//   Chat          opens the agent's chat in the centre
//   Open run      its running task's Task page (latest.ts runHref)
//   Pause/Resume  the Agents page hold: no new run until resumed (owner)
//   Stop run      stops the run going now and keeps a resume plan; asks
//                 first ("Stop it?"), as the status bar and Live page do
import { Fragment, useEffect, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiFetch, apiGet, apiPost } from "../api"
import { Button, Popover, PopoverContent, PopoverTrigger, Tooltip, TooltipContent, TooltipTrigger, cn } from "../ui"
import { ltModel, ltProvider } from "../../daemon/ui/pages/wall-tree"
import { haStateWord, type HaRow } from "../../daemon/ui/pages/hub-agents"
import { shortAgo } from "../tasks"
import { engineName, orgNode, type OrgReply } from "../settings/data"
import { EngineLogo } from "../settings/parts"
import { runHref } from "./latest"
import { pauseUrl } from "../task/runs"

const ring = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
/** The shell's phone width (ShellPage.tsx PHONE_Q). */
const PHONE_Q = "(max-width: 640px)"

export type EngineActionId = "chat" | "run" | "hold" | "stop"
export interface EngineAction { id: EngineActionId; label: string; tip: string; href?: string }

/** The popover's quick actions for a row (R28f): Chat always, Open run and
 *  Stop run while it runs a task, Pause or Resume for the owner. */
export function engineActions(r: Pick<HaRow, "id" | "state" | "taskId" | "nodeUrl">, owner: boolean, paused: boolean): EngineAction[] {
  const out: EngineAction[] = [{ id: "chat", label: "Chat", tip: "Open its chat", href: "#page=chat&agent=" + encodeURIComponent(r.id) }]
  const running = r.state === "working" && !!r.taskId
  if (running) out.push({ id: "run", label: "Open run", tip: "Open the run it is on", href: runHref(r) })
  if (owner) {
    out.push(paused
      ? { id: "hold", label: "Resume", tip: "Let it start new runs again" }
      : { id: "hold", label: "Pause", tip: "Start no new run until you resume it; a run going now goes on" })
  }
  if (running) out.push({ id: "stop", label: "Stop run", tip: "Stop this run and keep a resume plan, so it can be resumed later" })
  return out
}

/** One line of the card: `wrap` lets a request run to two lines, `at` is
 *  a start time shown in a `<time>`. */
export interface EngineFact { label: string; value: string; mono?: boolean; wrap?: boolean; title?: string; at?: number }

/** What the card says about the agent (#2641): its state, what it is on
 *  (or asks, or last answered), how long its run has gone, model and
 *  computer. Lines with nothing to say are left out. */
export function engineFacts(r: HaRow, now = Date.now()): EngineFact[] {
  const out: EngineFact[] = [{ label: "State", value: haStateWord(r.state) }]
  if (r.line) out.push({ label: r.state === "working" ? "Working on" : r.state === "needs" ? "Asks" : "Last answer", value: r.line, wrap: true, title: r.line })
  if (r.state === "working" && r.startedAt) out.push({ label: "Running for", value: shortAgo(r.startedAt, now), at: r.startedAt })
  out.push({ label: "Model", value: r.model ? ltModel(r.model) : "The engine's default", mono: !!r.model, title: r.model || undefined })
  // On another engine than the one set (a moved chat, Anis 2026-12-07): say what is set and why it differs.
  if (r.setTier) {
    const set = engineName(r.setTier) + (r.setModel ? " · " + ltModel(r.setModel) : "")
    out.push({ label: "Set to", value: set, title: r.moved ? "Moved: " + r.moved : undefined })
    if (r.moved) out.push({ label: "Why", value: r.moved, wrap: true, title: r.moved })
  }
  if (r.node) out.push({ label: "Computer", value: r.node })
  return out
}

/** Where Stop run goes: the machine that holds the run (wall-live lvAct). */
export function stopRunUrl(nodeUrl: string): string {
  return pauseUrl(nodeUrl, "pause")
}

/** An agent's engine logo (#2374 Machines rows, #2615: the engine when it
 *  runs on another CLI than Claude Code, else its model's family). Hover or
 *  click opens its details and actions. Nothing when the snapshot has
 *  neither engine nor model. */
export function EngineMark({ r, owner = false, onChat }: { r: HaRow; owner?: boolean; onChat?: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  if (!r.tier && !r.model) return null
  const engine = engineName(r.tier)
  // On a phone the menu Sheet is full width: the card opens under the logo,
  // inside the screen, not beside it (#2641).
  const narrow = typeof window !== "undefined" && !!window.matchMedia?.(PHONE_Q).matches
  const hover = (v: boolean) => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setOpen(v), v ? 150 : 200)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button type="button" data-slot="menu-engine" aria-label={r.name + "'s engine: " + engine} onMouseEnter={() => hover(true)} onMouseLeave={() => hover(false)} className={cn("mr-1 grid size-6 shrink-0 cursor-pointer place-items-center rounded-sm hover:bg-(--ax-surface-2)", ring)}>
              <EngineLogo tier={ltProvider(r.model, r.tier)} />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{engine}</TooltipContent>
      </Tooltip>
      <PopoverContent side={narrow ? "bottom" : "right"} align={narrow ? "end" : "center"} collisionPadding={8} className="w-64 p-3 text-xs" data-slot="menu-engine-details" onMouseEnter={() => hover(true)} onMouseLeave={() => hover(false)}>
        <p className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-foreground"><EngineLogo tier={r.tier} />{engine}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-muted-foreground" data-slot="menu-engine-facts">
          {engineFacts(r).map((f) => (
            <Fragment key={f.label}>
              <dt>{f.label}</dt>
              <dd className={cn("min-w-0 text-foreground", f.wrap ? "line-clamp-2 break-words" : "truncate", f.mono && "font-mono")} title={f.title}>
                {f.at ? <time dateTime={new Date(f.at).toISOString()} title={"Started " + new Date(f.at).toLocaleString()}>{f.value}</time> : f.value}
              </dd>
            </Fragment>
          ))}
        </dl>
        <EngineActions r={r} owner={owner} onChat={(id) => { setOpen(false); onChat?.(id) }} />
      </PopoverContent>
    </Popover>
  )
}

/** The actions row; mounted only while the popover is open, so the org
 *  read happens on demand. */
export function EngineActions({ r, owner, onChat }: { r: HaRow; owner: boolean; onChat: (id: string) => void }) {
  const client = useQueryClient()
  const org = useQuery({ queryKey: ["settings", "org"], queryFn: () => apiGet<OrgReply>("/api/admin/org"), enabled: owner })
  const paused = orgNode(org.data, r.id)?.status === "paused"
  const [note, setNote] = useState("")
  const [armed, setArmed] = useState(false)
  useEffect(() => { if (!armed) return; const t = setTimeout(() => setArmed(false), 6000); return () => clearTimeout(t) }, [armed])
  const hold = useMutation({
    mutationFn: (p: boolean) => apiFetch<{ summary?: string }>("/api/admin/wall/settings/org/hold", { method: "POST", body: JSON.stringify({ agent: r.id, paused: p }), headers: { "Content-Type": "application/json" } }),
    onSuccess: (b, p) => { setNote(b?.summary || (p ? "Paused." : "Resumed.")); return client.invalidateQueries({ queryKey: ["settings", "org"] }) },
    onError: (e) => setNote("Not changed: " + (e as Error).message),
  })
  const stop = useMutation({
    mutationFn: () => apiPost<unknown>(stopRunUrl(r.nodeUrl), { taskId: r.taskId }),
    onSuccess: () => { setNote("Pausing: the agent writes its resume plan, then it shows under Paused in Sessions."); return client.invalidateQueries({ queryKey: ["hub-agents"] }) },
    onError: (e) => setNote("Not stopped: " + (e as Error).message),
  })
  const acts = engineActions(r, owner, paused)
  return (
    <>
      <div className="mt-3 flex flex-wrap gap-1.5" data-slot="menu-engine-actions">
        {acts.map((a) => {
          if (a.id === "chat") {
            return <Button key={a.id} size="xs" variant="outline" title={a.tip} data-engine-act="chat" onClick={() => onChat(r.id)}>{a.label}</Button>
          }
          if (a.href) return <Button key={a.id} size="xs" variant="outline" asChild><a href={a.href} title={a.tip} data-engine-act={a.id}>{a.label}</a></Button>
          if (a.id === "hold") {
            return <Button key={a.id} size="xs" variant="outline" title={a.tip} data-engine-act="hold" disabled={hold.isPending || org.isLoading} onClick={() => hold.mutate(!paused)}>{hold.isPending ? (paused ? "Resuming…" : "Pausing…") : a.label}</Button>
          }
          return (
            <Button key={a.id} size="xs" variant={armed ? "destructive" : "outline"} title={a.tip} data-engine-act="stop" disabled={stop.isPending}
              onClick={() => { if (!armed) { setArmed(true); return } setArmed(false); stop.mutate() }}>
              {stop.isPending ? "Stopping…" : armed ? "Stop it?" : a.label}
            </Button>
          )
        })}
      </div>
      {note ? <p role="status" aria-live="polite" className="mt-2 text-muted-foreground">{note}</p> : null}
    </>
  )
}
