// --- Queue in the simple shell (#3177 PR B) ---
//
// The work this computer holds (GET /api/queue), so nothing waits unseen.
// Reading order (orca-design 16): what holds all new work, then each
// waiting run (its agent, how long it has waited, why it is held), then
// what runs now, then what is planned next (#3342). Read-only; refreshed every 15 s in place.
import { useQuery } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { apiGet } from "../api"
import { stamp } from "../feed/model"
import {
  INCIDENTS_URL, QUEUE_URL, agentLines, heldMessagesWords, incidentOwnerWords, incidentsInOrder, planFacts, queueHolds, rowHref, runTitle, shortHome, sinceWords, slotWords, upNext, waitedWords, waitingWords,
  type IncidentsReply, type QueueIncident, type QueueReply, type QueueRunning, type QueueWaiting,
} from "../queue"
import type { CalendarLine as PlannedLine } from "../../requests/calendar"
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
  const look = i.waiting ? { ...INCIDENT_LOOK[i.status], word: "Waiting to start" } : INCIDENT_LOOK[i.status]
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

/** The headline as the row's link: it covers the whole row, so a click or
 *  a tap anywhere opens it, and Enter does from the keyboard. */
function RowLink({ r, when }: { r: QueueWaiting | QueueRunning; when: string }) {
  const at = Date.parse(when)
  return (
    <a href={rowHref(r)} data-slot="queue-open" title={Number.isFinite(at) ? `${runTitle(r)}\n${stamp(at)}` : runTitle(r)} className="truncate text-[13px] after:absolute after:inset-0 focus-visible:shadow-none focus-visible:outline-none focus-visible:after:ring-[3px] focus-visible:after:ring-inset focus-visible:after:ring-ring/50">
      {runTitle(r)}
    </a>
  )
}

/** Second line: whose it is, who asked, the issue or PR, the step. */
function RowFacts({ r, nameOf }: { r: QueueWaiting | QueueRunning; nameOf: (id: string) => string }) {
  return (
    <span data-slot="queue-facts" className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
      <span>{nameOf(r.agentId)}</span>
      {r.requester && r.requester !== r.agentId ? <span>· asked by {nameOf(r.requester)}</span> : null}
      {r.askedFirst ? <span data-slot="queue-asked-first">· asked first by {nameOf(r.askedFirst)}</span> : null}
      {r.home ? (
        <span>· {r.home.url ? (
          // Above the row's link, so it opens the issue and not the run.
          <a href={r.home.url} target="_blank" rel="noreferrer" title={r.home.ref} className="relative z-10 rounded-sm underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{shortHome(r.home.ref)}</a>
        ) : shortHome(r.home.ref)}</span>
      ) : null}
      {r.step ? <span className="min-w-0 truncate">· {r.step}</span> : null}
    </span>
  )
}

/** How long, and since when, both in plain view. */
function RowTime({ at, now }: { at: number; now: number }) {
  if (!Number.isFinite(at)) return null
  return (
    <time dateTime={new Date(at).toISOString()} className="flex shrink-0 flex-col items-end gap-0.5 pt-px text-xs tabular-nums text-muted-foreground">
      <span>{waitedWords((now - at) / 1000)}</span>
      <span>{sinceWords(at, now)}</span>
    </time>
  )
}

const ROW = "relative flex items-start gap-3 px-3 py-2.5 first:rounded-t-md last:rounded-b-md hover:bg-muted/50"

function WaitingRow({ w, nameOf, now }: { w: QueueWaiting; nameOf: (id: string) => string; now: number }) {
  const why = waitingWords(w, now)
  return (
    <li data-queue-item={w.id} className={ROW}>
      <span className="mt-px w-6 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{w.position}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <RowLink r={w} when={w.queuedAt} />
        <RowFacts r={w} nameOf={nameOf} />
        <span data-slot="queue-why" className="text-xs text-muted-foreground">{why}</span>
      </span>
      {w.priority !== "normal" ? <Badge variant="outline" className="shrink-0 text-[11px] font-normal">{w.priority}</Badge> : null}
      <RowTime at={Date.parse(w.queuedAt)} now={now} />
    </li>
  )
}

function RunningRow({ r, nameOf, now }: { r: QueueRunning; nameOf: (id: string) => string; now: number }) {
  return (
    <li data-queue-running={r.id} className={ROW}>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <RowLink r={r} when={r.startedAt} />
        <RowFacts r={r} nameOf={nameOf} />
      </span>
      <RowTime at={Date.parse(r.startedAt)} now={now} />
    </li>
  )
}

/** A planned job: its slot in plain view, where the times come from on demand. */
function PlannedRow({ l, nameOf, now }: { l: PlannedLine; nameOf: (id: string) => string; now: number }) {
  return (
    <li data-queue-planned={l.id}>
      <details className="group/plan">
        <summary className={`${ROW} cursor-pointer list-none focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden`}>
          <Icon name="chevron-right" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground group-open/plan:rotate-90" />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-[13px] group-open/plan:whitespace-normal">{l.words}</span>
            <span className="text-xs tabular-nums text-muted-foreground">{nameOf(l.agentId)} · {slotWords(l, now)}</span>
          </span>
        </summary>
        <dl className="flex flex-col gap-1 pb-2.5 pl-[38px] pr-3 text-xs">
          {planFacts(l, now).map(([name, value]) => (
            <div key={name} className="flex gap-2">
              <dt className="w-16 shrink-0 text-muted-foreground">{name}</dt>
              <dd className="min-w-0 flex-1 break-words">{value}</dd>
            </div>
          ))}
        </dl>
      </details>
    </li>
  )
}

const NEXT_SHOWN = 3

/** The agents' calendars (#3342): work that waits for its turn, in order. */
function UpNext({ q, nameOf, now }: { q: QueueReply; nameOf: (id: string) => string; now: number }) {
  const lines = upNext(q)
  if (!lines.length) return null
  const list = (some: PlannedLine[]) => (
    <ul className="divide-y divide-border rounded-md border border-border">{some.map((l) => <PlannedRow key={l.id} l={l} nameOf={nameOf} now={now} />)}</ul>
  )
  const rest = lines.slice(NEXT_SHOWN)
  const unlisted = q.calendar!.total - q.calendar!.lines.length
  return (
    <Section title="Up next" count={lines.length + unlisted} name="next">
      {list(lines.slice(0, NEXT_SHOWN))}
      {rest.length ? (
        <details>
          <summary className="cursor-pointer rounded-sm px-1 text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{rest.length} more</summary>
          <div className="mt-2">{list(rest)}</div>
          {unlisted > 0 ? <p className="mt-2 px-1 text-xs text-muted-foreground">And {unlisted} later ones, not listed.</p> : null}
        </details>
      ) : null}
    </Section>
  )
}

/** Chat messages that wait for the turn running in their chat; none, no section. */
function HeldMessages({ q, nameOf, now }: { q: QueueReply; nameOf: (id: string) => string; now: number }) {
  const held = q.messages ?? []
  if (!held.length) return null
  return (
    <Section title="Messages held" count={held.reduce((n, m) => n + m.pending, 0)} name="messages">
      <ul className="divide-y divide-border rounded-md border border-border">
        {held.map((m) => (
          <li key={`${m.agentId}:${m.channel}:${m.chatId}`} className={ROW}>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-[13px]">{heldMessagesWords(m.pending)}</span>
              <span className="truncate text-xs text-muted-foreground">{nameOf(m.agentId)} · {m.channel}</span>
            </span>
            <RowTime at={Date.parse(m.queuedAt)} now={now} />
          </li>
        ))}
      </ul>
    </Section>
  )
}

/** One status line per agent; the idle ones fold into one row. */
function Agents({ q, nameOf }: { q: QueueReply; nameOf: (id: string) => string }) {
  const { active, idle } = agentLines(q)
  if (!active.length && !idle.length) return null
  const line = (a: (typeof active)[number]) => (
    <li key={a.agentId} data-queue-agent={a.agentId} data-state={a.state} className="flex flex-col gap-0.5 px-3 py-2">
      <span className="truncate text-[13px]">{nameOf(a.agentId)}</span>
      <span className="text-xs text-muted-foreground">{a.line}</span>
    </li>
  )
  return (
    <Section title="Agents" count={active.length + idle.length} name="agents">
      {active.length ? <ul className="divide-y divide-border rounded-md border border-border">{active.map(line)}</ul> : null}
      {idle.length ? (
        <details>
          <summary className="cursor-pointer rounded-sm px-1 text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{idle.length} idle</summary>
          <ul className="mt-2 divide-y divide-border rounded-md border border-border">{idle.map(line)}</ul>
        </details>
      ) : null}
    </Section>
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
            {q.waiting.map((w) => <WaitingRow key={w.id} w={w} nameOf={nameOf} now={now} />)}
          </ul>
        ) : (
          <p className="px-1 text-sm text-muted-foreground">Nothing waits. New work starts as soon as it arrives.</p>
        )}
      </Section>
      <HeldMessages q={q} nameOf={nameOf} now={now} />
      <Section title="Running now" count={q.running.length} name="running">
        {q.running.length ? (
          <ul className="divide-y divide-border rounded-md border border-border">
            {q.running.map((r) => <RunningRow key={r.id} r={r} nameOf={nameOf} now={now} />)}
          </ul>
        ) : <p className="px-1 text-sm text-muted-foreground">Nothing runs right now.</p>}
      </Section>
      <UpNext q={q} nameOf={nameOf} now={now} />
      <Agents q={q} nameOf={nameOf} />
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
