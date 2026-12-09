// --- Queue in the simple shell (#3177 PR B) ---
//
// The work this computer holds (GET /api/queue), so nothing waits unseen.
// Reading order (orca-design 16): what holds all new work, then each
// waiting run (its agent, how long it has waited, why it is held), then
// what runs now. Read-only; refreshed every 15 s in place.
import { useQuery } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { apiGet } from "../api"
import { stamp } from "../feed/model"
import {
  INCIDENTS_URL, QUEUE_URL, heldWords, incidentOwnerWords, incidentsInOrder, queueHolds, runTitle, waitedWords,
  type IncidentsReply, type QueueIncident, type QueueReply, type QueueRunning, type QueueWaiting,
} from "../queue"
import { useAgentNameOf } from "./ShellWaiting"
import { Badge, Button, EmptyState, Icon, Skeleton, Tooltip, TooltipContent, TooltipTrigger } from "../ui"

function Section({ title, count, name, children }: { title: string; count?: number; name: string; children: ReactNode }) {
  return (
    <section data-queue={name} className="flex flex-col gap-2">
      <h2 className="flex items-center gap-2 px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        {title}{count !== undefined ? <span className="tabular-nums">{count}</span> : null}
      </h2>
      {children}
    </section>
  )
}

/** What holds every new run on this computer: the one thing that needs the reader. */
function Holds({ holds }: { holds: string[] }) {
  if (!holds.length) return null
  return (
    <ul data-queue="holds" role="alert" className="flex flex-col gap-1.5">
      {holds.map((h) => (
        <li key={h} className="flex items-center gap-2 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-warn-ink">
          <Icon name="triangle-alert" className="size-4 shrink-0" />
          <span className="min-w-0 flex-1">{h}. New work waits until this clears.</span>
        </li>
      ))}
    </ul>
  )
}

const INCIDENT_LOOK: Record<QueueIncident["status"], { icon: string; tone: string; word: string }> = {
  unhandled: { icon: "triangle-alert", tone: "text-warn-ink", word: "Unhandled" },
  "with-owner": { icon: "user-round", tone: "text-muted-foreground", word: "Being handled" },
  handled: { icon: "circle-check", tone: "text-muted-foreground", word: "Fixed, checking" },
  closed: { icon: "circle-check", tone: "text-muted-foreground", word: "Closed" },
}

function IncidentRow({ i, nameOf, now }: { i: QueueIncident; nameOf: (id: string) => string; now: number }) {
  const look = INCIDENT_LOOK[i.status]
  const opened = Date.parse(i.openedAt)
  return (
    <li data-queue-incident={i.id} data-state={i.status} className="flex items-start gap-3 px-3 py-2.5">
      <Icon name={look.icon} className={`mt-0.5 size-3.5 shrink-0 ${look.tone}`} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[13px]"><span className="sr-only">{look.word}: </span>{i.summary || i.name}</span>
        <span className="truncate text-xs text-muted-foreground">{incidentOwnerWords(i, nameOf)}</span>
      </span>
      {Number.isFinite(opened) ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <time dateTime={i.openedAt} className="w-[92px] shrink-0 pt-px text-right text-xs tabular-nums text-muted-foreground">{waitedWords((now - opened) / 1000)}</time>
          </TooltipTrigger>
          <TooltipContent>{look.word}, opened {stamp(opened)}</TooltipContent>
        </Tooltip>
      ) : null}
    </li>
  )
}

/** Open incidents from the sensors, unhandled first; none open, no section. */
function Incidents({ incidents, error, onRetry, nameOf, now }: { incidents?: IncidentsReply; error?: string | null; onRetry?: () => void; nameOf: (id: string) => string; now: number }) {
  if (error) {
    return (
      <Section title="Incidents" name="incidents">
        <p className="flex items-center gap-2 px-1 text-sm text-muted-foreground">
          <span role="alert">Could not read incidents: {error}</span>
          <Button size="xs" variant="ghost" onClick={onRetry}>Try again</Button>
        </p>
      </Section>
    )
  }
  const open = incidentsInOrder(incidents?.open ?? [])
  if (!open.length) return null
  return (
    <Section title="Incidents" count={open.length} name="incidents">
      <ul className="divide-y divide-border rounded-md border border-border">
        {open.map((i) => <IncidentRow key={i.id} i={i} nameOf={nameOf} now={now} />)}
      </ul>
    </Section>
  )
}

function WaitingRow({ w, nameOf }: { w: QueueWaiting; nameOf: (id: string) => string }) {
  const why = w.blockedBy.length ? w.blockedBy.map(heldWords).join("; ") : "Waiting its turn"
  return (
    <li data-queue-item={w.id} className="flex items-start gap-3 px-3 py-2.5">
      <span className="mt-px w-6 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{w.position}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[13px]">{runTitle(w)}</span>
        <span className="truncate text-xs text-muted-foreground">{why}</span>
      </span>
      {w.priority !== "normal" ? <Badge variant="outline" className="shrink-0 text-[11px] font-normal">{w.priority}</Badge> : null}
      <span className="hidden max-w-[120px] shrink-0 truncate pt-px text-xs text-muted-foreground sm:block">{nameOf(w.agentId)}</span>
      <span className="w-[92px] shrink-0 pt-px text-right text-xs tabular-nums text-muted-foreground">{waitedWords(w.waitingSeconds)}</span>
    </li>
  )
}

function RunningRow({ r, nameOf, now }: { r: QueueRunning; nameOf: (id: string) => string; now: number }) {
  const started = Date.parse(r.startedAt)
  return (
    <li data-queue-running={r.id} className="flex items-center gap-3 px-3 py-2">
      <span className="min-w-0 flex-1 truncate text-[13px]">{runTitle(r)}</span>
      <span className="hidden max-w-[120px] shrink-0 truncate text-xs text-muted-foreground sm:block">{nameOf(r.agentId)}</span>
      {Number.isFinite(started) ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <time dateTime={r.startedAt} className="w-[92px] shrink-0 text-right text-xs tabular-nums text-muted-foreground">{waitedWords((now - started) / 1000)}</time>
          </TooltipTrigger>
          <TooltipContent>Started {stamp(started)}</TooltipContent>
        </Tooltip>
      ) : null}
    </li>
  )
}

/** Loading, error, or the queue, in reading order. */
export function QueueBody({ q, error, onRetry, incidents, incidentsError, onRetryIncidents, now = Date.now() }: {
  q?: QueueReply; error?: string | null; onRetry?: () => void
  incidents?: IncidentsReply; incidentsError?: string | null; onRetryIncidents?: () => void; now?: number
}) {
  const nameOf = useAgentNameOf()
  if (error) {
    return (
      <EmptyState title="Could not read the queue" action={<Button size="sm" variant="outline" onClick={onRetry}>Try again</Button>}>
        <span role="alert">{error}</span>
      </EmptyState>
    )
  }
  if (!q) return <div className="flex flex-col gap-2"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-2/3" /></div>
  const checked = q.checkedAt ? Date.parse(q.checkedAt) : NaN
  return (
    <div className="flex flex-col gap-5">
      <Holds holds={queueHolds(q)} />
      <Incidents incidents={incidents} error={incidentsError} onRetry={onRetryIncidents} nameOf={nameOf} now={now} />
      <Section title="Waiting" count={q.waiting.length} name="waiting">
        {q.waiting.length ? (
          <ul className="divide-y divide-border rounded-md border border-border">
            {q.waiting.map((w) => <WaitingRow key={w.id} w={w} nameOf={nameOf} />)}
          </ul>
        ) : (
          <p className="px-1 text-sm text-muted-foreground">Nothing waits. New work starts as soon as it arrives.</p>
        )}
      </Section>
      <Section title="Running now" count={q.running.length} name="running">
        {q.running.length ? (
          <ul className="divide-y divide-border rounded-md border border-border">
            {q.running.map((r) => <RunningRow key={r.id} r={r} nameOf={nameOf} now={now} />)}
          </ul>
        ) : <p className="px-1 text-sm text-muted-foreground">Nothing runs right now.</p>}
      </Section>
      {Number.isFinite(checked) ? (
        <p data-queue="checked" className="px-1 text-xs text-muted-foreground">
          Memory and disk read <Tooltip><TooltipTrigger asChild><time dateTime={q.checkedAt!}>{waitedWords((now - checked) / 1000)} ago</time></TooltipTrigger><TooltipContent>{stamp(checked)}</TooltipContent></Tooltip>
        </p>
      ) : null}
    </div>
  )
}

const errText = (e: unknown) => (e instanceof Error ? e.message : "the computer did not answer")

/** The pane: reads the queue every 15 s, as Waiting on you does. */
export function QueuePane({ phoneBar }: { phoneBar?: ReactNode }) {
  const q = useQuery({ queryKey: ["shell-queue"], queryFn: () => apiGet<QueueReply>(QUEUE_URL), refetchInterval: 15_000 })
  // The same key as the incident toasts (IncidentToasts.tsx), so both read one copy.
  const inc = useQuery({ queryKey: ["incidents"], queryFn: () => apiGet<IncidentsReply>(INCIDENTS_URL), refetchInterval: 15_000 })
  return (
    <section aria-label="Queue" data-shell="queue" className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        {phoneBar}
        <h1 className="truncate text-sm font-medium">Queue</h1>
        {q.data ? <span className="text-xs tabular-nums text-muted-foreground">{q.data.waiting.length}</span> : null}
      </header>
      <div className="mx-auto min-h-0 w-full max-w-[784px] flex-1 overflow-y-auto px-4 py-4">
        <QueueBody
          q={q.data} error={q.isError ? errText(q.error) : null} onRetry={() => void q.refetch()}
          incidents={inc.data} incidentsError={inc.isError ? errText(inc.error) : null} onRetryIncidents={() => void inc.refetch()}
        />
      </div>
    </section>
  )
}
