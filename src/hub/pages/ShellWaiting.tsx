// --- Waiting on you in the simple shell (#2226 S5) ---
//
// The centre's Waiting on you pane: the owner's one list (waiting.ts), the
// longest waiting first. Opening an item shows what is asked, what is
// known, what yes and no do and when it must be answered, in the same pane,
// and answers it there (NeedsWizard.tsx AnswerBar). "Go through them" opens
// the wizard: one at a time, most urgent first (#2499 part 2).
import { skipToken, useQuery } from "@tanstack/react-query"
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { apiGet } from "../api"
import { AgentName } from "../feed/parts"
import { stamp } from "../feed/model"
import { LIVE_KEY } from "../live"
import { shortAgo } from "../tasks"
import { allAgents, type LiveSnapshot } from "../task/task-data"
import {
  WAITING_URL, answerBadge, answerByWord, waitingHref, waitingKind, waitingList, waitingSoon,
  type WaitingItem, type WaitingList, type WaitingReply,
} from "../waiting"
import { navigate } from "../router"
import { AnswerBar, NeedsWizard } from "./NeedsWizard"
import { AskPanel } from "./AskPanel"
import { Badge, Button, EmptyState, Icon, Skeleton, Tooltip, TooltipContent, TooltipTrigger, buttonVariants, cn } from "../ui"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible"
import { helperRows, type HelperRow } from "../helper-plans"

/** An agent's display name by its id, from the live snapshot the shell
 *  already keeps (read from the cache, so it opens no stream of its own and
 *  works where no LiveProvider is, such as the chat's questions block);
 *  the id itself when the agent is not known (#2557 W5). */
export function useAgentNameOf(): (id: string) => string {
  const live = useQuery<LiveSnapshot>({ queryKey: LIVE_KEY, queryFn: skipToken, staleTime: Infinity })
  const names = useMemo(() => Object.fromEntries(allAgents(live.data).map((a) => [a.id, a.name || a.id])), [live.data])
  return (id: string) => names[id] || id
}

/** A relative time with its full local stamp in the tooltip (C17). */
function Stamped({ at, children, className }: { at: number; children: ReactNode; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild><time dateTime={new Date(at).toISOString()} className={className}>{children}</time></TooltipTrigger>
      <TooltipContent>{stamp(at)}</TooltipContent>
    </Tooltip>
  )
}

function When({ item, now }: { item: WaitingItem; now: number }) {
  const asked = item.askedAt ? Date.parse(item.askedAt) : NaN
  const badge = answerBadge(item, now)
  return (
    <span className="flex shrink-0 items-center gap-2 text-xs tabular-nums text-muted-foreground">
      {badge ? <Stamped at={Date.parse(item.expires!)}><Badge variant="warn" className="text-[11px]">{badge}</Badge></Stamped> : null}
      {Number.isFinite(asked) ? <Stamped at={asked}>{shortAgo(asked, now)}</Stamped> : null}
    </span>
  )
}

/** One row per item: its kind, its title and question, who asked, how long ago. */
export function WaitingRows({ items, now = Date.now() }: { items: WaitingItem[]; now?: number }) {
  const nameOf = useAgentNameOf()
  return (
    <ul data-waiting="list" className="divide-y divide-border rounded-md border border-border">
      {items.map((i) => (
        <li key={i.key}>
          <a href={waitingHref(i.key)} data-waiting-item={i.key} className="flex items-start gap-3 px-3 py-2.5 can-hover:hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            <Badge variant="outline" className="mt-px w-[72px] shrink-0 justify-center text-[11px] font-normal text-muted-foreground">{waitingKind(i.kind)}</Badge>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate text-[13px]">{i.title}</span>
              {i.ask || i.need ? <span className="truncate text-xs text-muted-foreground">{i.ask || "Needed from you: " + i.need}</span> : null}
            </span>
            <span className="hidden max-w-[120px] truncate pt-px text-xs text-muted-foreground sm:block">{i.agent ? nameOf(i.agent) : ""}</span>
            <When item={i} now={now} />
          </a>
        </li>
      ))}
    </ul>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="whitespace-pre-wrap break-words">{children}</dd>
    </>
  )
}

/** An opened item: the question first in plain words, then who asked, the
 *  recommendation, what is known and what each answer does, then the
 *  answers (AnswerBar, back to the list once sent). Times are relative,
 *  the full stamp in the tooltip (#2557 W6, W8). */
export function WaitingDetail({ item, now = Date.now(), actions, onAsk }: {
  item: WaitingItem; now?: number; actions?: ReactNode
  /** Ask the agent that raised it (#2499 part 1). */
  onAsk?: (item: WaitingItem) => void
}) {
  const soon = waitingSoon(item, now)
  const nameOf = useAgentNameOf()
  const asked = item.askedAt ? Date.parse(item.askedAt) : NaN
  const expires = item.expires ? Date.parse(item.expires) : NaN
  return (
    <article data-waiting="open" data-waiting-item={item.key} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <h2 className="text-base font-medium">{item.title}</h2>
        {item.ask ? <p className="text-sm whitespace-pre-wrap">{item.ask}</p>
          : item.need ? <p className="text-sm">Needed from you: {item.need}</p> : null}
        <p data-waiting="meta" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge variant="outline" className="text-[11px] font-normal">{waitingKind(item.kind)}</Badge>
          {item.agent ? <AgentName id={item.agent} name={nameOf(item.agent)} className="font-normal text-muted-foreground" /> : null}
          {item.nodeName ? <span>{item.nodeName}</span> : null}
          {Number.isFinite(asked) ? <span>asked <Stamped at={asked}>{shortAgo(asked, now) === "now" ? "now" : shortAgo(asked, now) + " ago"}</Stamped></span> : null}
        </p>
      </div>
      {item.choices?.length && !actions ? (
        <ol className="flex flex-col gap-1 text-sm" data-waiting="choices">
          {item.choices.map((c, n) => <li key={n} className="rounded-md border border-border px-3 py-1.5">{c}</li>)}
        </ol>
      ) : null}
      <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-2 border-y border-border py-3 text-[13px]">
        {item.recommend ? <Field label="Suggested">{item.recommend}</Field> : null}
        {item.said ? <Field label="You said">{item.said}</Field> : null}
        {item.facts ? <Field label="What is known">{item.facts}</Field> : null}
        {item.yes ? <Field label="Yes">{item.yes}</Field> : null}
        {item.no ? <Field label="No">{item.no}</Field> : null}
        {Number.isFinite(expires) ? (
          <Field label="Answer by">
            <Stamped at={expires} className={soon ? "text-warn-ink" : ""}>{answerByWord(item, now)}</Stamped>
            {item.ifSilent ? <span className="text-muted-foreground">. If you say nothing: {item.ifSilent}</span> : null}
          </Field>
        ) : null}
        {!item.said && !item.facts && !item.recommend && !item.yes && !item.no && !item.expires ? <Field label="Details">Nothing more on record.</Field> : null}
      </dl>
      {actions ?? <AnswerBar item={item} onAsk={onAsk} onSent={() => navigate({ page: "home", pane: "waiting" })} />}
    </article>
  )
}

export interface WaitingBodyProps {
  list?: WaitingList
  error?: string | null
  onRetry?: () => void
  now?: number
}

/** Loading, error, empty, or the items, with what could not be read said above. */
export function WaitingBody({ list, error, onRetry, now }: WaitingBodyProps) {
  if (error) {
    return (
      <EmptyState title="Could not read what waits on you" action={<Button size="sm" variant="outline" onClick={onRetry}>Try again</Button>}>
        <span role="alert">{error}</span>
      </EmptyState>
    )
  }
  if (!list) return <div className="flex flex-col gap-2"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-2/3" /></div>
  return (
    <div className="flex flex-col gap-3">
      {list.errors.map((e, n) => <p key={n} role="alert" className="rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn-ink">{e}</p>)}
      {list.items.length === 0 ? (
        <EmptyState title="Nothing waits for you" action={<a className={buttonVariants({ variant: "outline", size: "sm" })} href="#page=home&pane=tasks">See the tasks</a>}>
          When an agent asks you to decide or approve something, it shows here.
        </EmptyState>
      ) : <WaitingRows items={list.items} now={now} />}
      {list.later ? (
        <p className="px-1 text-xs text-muted-foreground">
          {list.later} put off for later. They come back here when their time is up.
        </p>
      ) : null}
    </div>
  )
}

/** What the decision helper would do today, folded under the list (#2499
 *  part 4, M5). Shadow only: it says so, and nothing here acts. */
export function WouldDecide({ rows, defaultOpen = false }: { rows: HelperRow[]; defaultOpen?: boolean }) {
  const nameOf = useAgentNameOf()
  if (!rows.length) return null
  return (
    <Collapsible defaultOpen={defaultOpen} data-waiting="would-decide" className="flex flex-col gap-2">
      <CollapsibleTrigger className="group flex items-center gap-2 rounded-md px-1 py-1 text-left text-[13px] font-medium can-hover:hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <Icon name="chevron-right" className="size-4 text-muted-foreground transition-none group-data-[state=open]:rotate-90" />
        <span>Would decide</span>
        <span className="text-xs font-normal tabular-nums text-muted-foreground">{rows.length}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-2">
        <p className="px-1 text-xs text-muted-foreground">The decision helper is trying this out. Nothing was answered or changed: this is what it would do.</p>
        <ul className="divide-y divide-border rounded-md border border-border">
          {rows.map((r) => (
            <li key={r.key}>
              <a href={waitingHref(r.key)} data-would-item={r.key} className="flex items-start gap-3 px-3 py-2.5 can-hover:hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate text-[13px]">{r.title}</span>
                  <span className="text-xs text-foreground">{r.would}</span>
                  {r.why ? <span className="text-xs text-muted-foreground">{r.why}</span> : null}
                </span>
                <span className="hidden max-w-[120px] truncate pt-px text-xs text-muted-foreground sm:block">{r.agent ? nameOf(r.agent) : ""}</span>
              </a>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

const errText = (e: unknown) => (e instanceof Error ? e.message : "the computer did not answer")

/** The pane: reads the owner's list every 15 s, as the phone's Desk does. */
export function WaitingPane({ open, phoneBar }: { open: string | null; phoneBar?: ReactNode }) {
  const q = useQuery({ queryKey: ["shell-waiting"], queryFn: () => apiGet<WaitingReply>(WAITING_URL), refetchInterval: 15_000 })
  const list = q.data ? waitingList(q.data) : undefined
  const item = open ? list?.items.find((i) => i.key === open) : undefined
  // The wizard keeps the list it opened with; `live` is what still waits.
  const [walk, setWalk] = useState<WaitingItem[] | null>(null)
  const live = useMemo(() => (list ? new Set(list.items.map((i) => i.key)) : null), [list])
  const close = () => { setWalk(null); setAsking(null); void q.refetch() }
  // Ask the agent (#2499 part 1): one panel beside the item, for the item
  // it was opened on; it closes when the item in view changes.
  const [asking, setAsking] = useState<WaitingItem | null>(null)
  const stopAsking = useCallback(() => setAsking(null), [])
  useEffect(() => { setAsking(null) }, [open])
  return (
    <div className="flex h-full min-h-0">
    <section aria-label="Waiting on you" data-shell="waiting" className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        {phoneBar}
        {open || walk ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <a href={waitingHref()} onClick={walk ? (e) => { e.preventDefault(); close() } : undefined} aria-label="Back to Waiting on you" className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground can-hover:hover:bg-accent can-hover:hover:text-foreground">
                <Icon name="arrow-left" />
              </a>
            </TooltipTrigger>
            <TooltipContent>Back to Waiting on you</TooltipContent>
          </Tooltip>
        ) : null}
        <h1 className="truncate text-sm font-medium">Waiting on you</h1>
        {!open && !walk && list ? <span className="text-xs tabular-nums text-muted-foreground">{list.items.length}</span> : null}
        {!open && !walk && list?.items.length ? (
          <Button size="sm" className="ml-auto" onClick={() => setWalk(list.items)} data-waiting="walk">Go through them</Button>
        ) : null}
      </header>
      <div className={cn("mx-auto min-h-0 w-full max-w-[784px] flex-1 overflow-y-auto px-4 py-4")}>
        {walk ? <NeedsWizard items={walk} live={live} onClose={close} onAsk={setAsking} asking={!!asking} />
          : open ? (
          q.isError ? <WaitingBody error={errText(q.error)} onRetry={() => void q.refetch()} />
            : !list ? <Skeleton className="h-16 w-full" />
            : !item ? <EmptyState title="No longer waiting" action={<a className="text-sm text-link hover:underline" href={waitingHref()}>Waiting on you</a>}>It was answered, put off for later, or it expired.</EmptyState>
            : <WaitingDetail item={item} onAsk={setAsking} />
        ) : (
          <div className="flex flex-col gap-4">
            <WaitingBody list={list} error={q.isError ? errText(q.error) : null} onRetry={() => void q.refetch()} />
            {list && !q.isError ? <WouldDecide rows={helperRows(q.data?.helper, live)} /> : null}
          </div>
        )}
      </div>
    </section>
    {asking ? <AskPanel key={asking.key} item={asking} onClose={stopAsking} /> : null}
    </div>
  )
}
