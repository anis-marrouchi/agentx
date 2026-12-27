// --- Waiting on you in the simple shell (#2226 S5) ---
//
// The centre's Waiting on you pane: the owner's one list (waiting.ts), the
// longest waiting first. Opening an item shows what is asked, what is
// known, what yes and no do and when it must be answered, in the same pane,
// and answers it there (NeedsWizard.tsx AnswerBar). "Go through them" opens
// the wizard: one at a time, most urgent first (#2499 part 2).
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { apiGet } from "../api"
import { AgentName } from "../feed/parts"
import { stamp } from "../feed/model"
import { LIVE_KEY, LIVE_QUICK_URL } from "../live"
import { countsBy, itemsBy, shortAgo } from "../tasks"
import { AgentFilter } from "./AgentFilter"
import { allAgents, type LiveSnapshot } from "../task/task-data"
import {
  SUPERSEDED, WAITING_URL, answerBadge, answerByWord, collapseSame, notFinished, requestsSummary, startHere, topicCount, NEED_YOU_WORDS, waitingChipOf, waitingChips,
  waitingFilter, waitingFind, waitingHref, waitingKind, waitingList, waitingSoon, waitingTopics, waitingWhy,
  type SentAnswer, type WaitingEntry, type WaitingItem, type WaitingList, type WaitingReply,
} from "../waiting"
import { ownWordsOf } from "../boot"
import { navigate } from "../router"
import { AnswerBar, NeedsWizard, send } from "./NeedsWizard"
import { AskPanel } from "./AskPanel"
import {
  Badge, Button, Collapsible, CollapsibleContent, CollapsibleTrigger, EmptyState, Icon, Skeleton, Tooltip, TooltipContent, TooltipTrigger,
  buttonVariants, cn,
} from "../ui"
import { helperRows, type HelperRow } from "../helper-plans"

/** An agent's display name by its id, from the live snapshot the shell
 *  keeps under LIVE_KEY. It opens no stream of its own, so it works where
 *  no LiveProvider is (the chat's questions block); when no page has filled
 *  the cache yet (Tasks opened directly), it reads the snapshot once
 *  (#3290). The id itself when the agent is not known (#2557 W5). */
export function useAgentNameOf(): (id: string) => string {
  const live = useQuery<LiveSnapshot>({ queryKey: LIVE_KEY, queryFn: () => apiGet<LiveSnapshot>(LIVE_QUICK_URL), staleTime: Infinity })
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

/** One row per item: its kind, its title and question, who asked, how
 *  long ago. An item asked more than once is one row that says so (#3275). */
export function WaitingRows({ items, entries, now = Date.now() }: { items?: WaitingItem[]; entries?: WaitingEntry[]; now?: number }) {
  const nameOf = useAgentNameOf()
  const rows = entries ?? (items ?? []).map((item) => ({ item, copies: [] }))
  return (
    <ul data-waiting="list" className="divide-y divide-border rounded-md border border-border">
      {rows.map(({ item: i, copies }) => (
        <li key={i.key}>
          <a href={waitingHref(i.key)} data-waiting-item={i.key} className="flex items-start gap-3 px-3 py-2.5 can-hover:hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            <Badge variant="outline" className="mt-px w-[72px] shrink-0 justify-center text-[11px] font-normal text-muted-foreground">{waitingKind(i.kind)}</Badge>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate text-[13px]">{i.title}</span>
              {i.ask || i.need ? <span className="truncate text-xs text-muted-foreground">{i.ask || "Needed from you: " + i.need}</span> : null}
              {copies.length ? <span data-waiting="copies" className="text-xs text-muted-foreground">Asked {copies.length + 1} times: one answer goes to all</span> : null}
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
export function WaitingDetail({ item, now = Date.now(), actions, onAsk, copies = [], topic }: {
  item: WaitingItem; now?: number; actions?: ReactNode
  /** The same item asked again: one answer goes to each (#3275). */
  copies?: WaitingItem[]
  /** The topic it is part of, when it shares one (#3275). */
  topic?: string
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
        {topic ? <p data-waiting="topic" className="text-xs text-muted-foreground">{topic}</p> : null}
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
        <Field label="Why you">{waitingWhy({ kind: item.kind, ask: item.ask, agent: item.agent ? nameOf(item.agent) : undefined })}</Field>
        {copies.length ? <Field label="Asked">{copies.length + 1} times. Your answer goes to each.</Field> : null}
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
      </dl>
      {actions ?? <AnswerBar item={item} copies={copies} onAsk={onAsk} onSent={() => navigate({ page: "home", pane: "waiting" })} />}
    </article>
  )
}

/** The top of Waiting on you for a stranger (#999): what "need you" means
 *  in one line, then the three most urgent items, the first with "Start
 *  here" (one click to a first decision). */
export function StartHere({ items, now = Date.now() }: { items: WaitingItem[]; now?: number }) {
  const top = startHere(items)
  const nameOf = useAgentNameOf()
  return (
    <div data-waiting="start" className="flex flex-col gap-2 rounded-md border border-border px-3 py-2.5">
      <p data-waiting="need-you-words" className="text-[13px] text-muted-foreground">{NEED_YOU_WORDS}</p>
      {top.length ? (
        <ol className="flex flex-col gap-1">
          {top.map(({ item: i }, n) => (
            <li key={i.key} className="flex items-center gap-3">
              <a href={waitingHref(i.key)} data-waiting-start={n === 0 ? "first" : "next"} className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-[13px] can-hover:hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className="truncate">{i.title}</span>
                {i.agent ? <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{nameOf(i.agent)}</span> : null}
              </a>
              <When item={i} now={now} />
              {n === 0 ? <a href={waitingHref(i.key)} className={buttonVariants({ size: "sm" })} data-waiting="start-here">Start here</a> : null}
            </li>
          ))}
        </ol>
      ) : <p className="text-xs text-muted-foreground">Nothing here needs a first decision. The rest is below.</p>}
    </div>
  )
}

/** Search, then the chips by kind with their counts (#3092). */
function WaitingTools({ items, chip, onChip, search, onSearch }: {
  items: WaitingItem[]; chip: string; onChip: (c: string) => void; search: string; onSearch: (s: string) => void
}) {
  return (
    <div className="flex flex-col gap-2" data-waiting="tools">
      <label className="flex h-9 items-center gap-2 rounded-md border border-input bg-background px-3 shadow-xs focus-within:ring-2 focus-within:ring-ring">
        <Icon name="search" className="text-muted-foreground" />
        <input
          type="search" value={search} onChange={(e) => onSearch(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && search) { e.preventDefault(); onSearch("") } }}
          placeholder="Search what waits" aria-label="Search what waits" autoComplete="off" data-waiting="search"
          className="min-w-0 flex-1 border-0 bg-transparent p-0 text-base outline-none placeholder:text-muted-foreground md:text-sm"
        />
      </label>
      <div role="group" aria-label="Kind" className="flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] max-sm:pr-6 max-sm:[mask-image:linear-gradient(to_right,#000_calc(100%-24px),transparent)]" data-waiting="chips">
        {waitingChips(items).map((c) => (
          <button
            key={c.id} type="button" aria-pressed={chip === c.id} data-chip={c.id || "all"} onClick={() => onChip(c.id)}
            className={cn("flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              chip === c.id ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground can-hover:hover:text-foreground")}
          >
            {c.label}<span className="tabular-nums opacity-70">{c.n}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

/** Agree with every request shown that was closed as superseded, after one
 *  confirm that says how many are closed (#3092). */
export function BulkAgree({ items, onDone }: { items: WaitingItem[]; onDone?: () => void }) {
  const [confirm, setConfirm] = useState(false)
  const [done, setDone] = useState<number | null>(null)
  const [failed, setFailed] = useState<SentAnswer[]>([])
  const qc = useQueryClient()
  if (!items.length) return null
  const run = async () => {
    const out: SentAnswer[] = []
    setDone(0)
    for (const i of items) { out.push(await send(i, "no", null)); setDone(out.length) }
    setFailed(out.filter((a) => a.error))
    setDone(null); setConfirm(false)
    void qc.invalidateQueries({ queryKey: ["shell-waiting"] })
    onDone?.()
  }
  const n = items.length, word = n === 1 ? "request" : "requests"
  return (
    <div data-waiting="bulk" className="flex flex-col gap-2 rounded-md border border-border px-3 py-2 text-[13px]">
      {confirm ? (
        <div role="group" aria-label="Confirm" className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="min-w-0 flex-1"><b className="font-medium">Close {n} {word} as superseded.</b> {n === 1 ? "Its agent is" : "Their agents are"} not asked again. It cannot be taken back.</p>
          <span className="inline-flex gap-2">
            <Button variant="ghost" size="sm" disabled={done !== null} onClick={() => setConfirm(false)}>Back</Button>
            <Button size="sm" disabled={done !== null} onClick={() => void run()} data-waiting="bulk-go">{done !== null ? `Closing ${done} of ${n}…` : `Close ${n}`}</Button>
          </span>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="min-w-0 flex-1">{n} {word} shown {n === 1 ? "was" : "were"} closed by {n === 1 ? "its agent" : "their agents"} as superseded.</p>
          <Button variant="outline" size="sm" onClick={() => setConfirm(true)} data-waiting="bulk-agree">{n === 1 ? "Agree" : `Agree with all ${n}`}</Button>
        </div>
      )}
      {failed.length ? <p role="alert" className="text-xs text-err-ink">Not closed: {failed.map((a) => `${a.title} (${a.error})`).join("; ")}</p> : null}
    </div>
  )
}

export interface WaitingBodyProps {
  list?: WaitingList
  error?: string | null
  onRetry?: () => void
  now?: number
  /** The agent picked in the filter (#3189): an empty list says so. */
  by?: string | null
  /** The chip and search it opens with (tests). */
  chip?: string
  search?: string
}

/** Loading, error, empty, or the items, with what could not be read said above. */
export function WaitingBody({ list, error, onRetry, now, by = null, chip: chip0 = "", search: search0 = "" }: WaitingBodyProps) {
  const [chip, setChip] = useState(chip0)
  const [search, setSearch] = useState(search0)
  const nameOf = useAgentNameOf()
  if (error) {
    return (
      <EmptyState title="Could not read what waits on you" action={<Button size="sm" variant="outline" onClick={onRetry}>Try again</Button>}>
        <span role="alert">{error}</span>
      </EmptyState>
    )
  }
  if (!list) return <div className="flex flex-col gap-2"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-2/3" /></div>
  const shown = waitingFilter(list.items, chip, search, nameOf)
  return (
    <div className="flex flex-col gap-3">
      {list.errors.map((e, n) => <p key={n} role="alert" className="rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn-ink">{e}</p>)}
      {list.items.length === 0 && by ? (
        <EmptyState title="Nothing waits on you from this agent" action={<a className={buttonVariants({ variant: "outline", size: "sm" })} href={waitingHref()}>Everyone</a>}>
          Pick another agent, or everyone.
        </EmptyState>
      ) : list.items.length === 0 ? (
        <EmptyState title="Nothing waits for you" action={<a className={buttonVariants({ variant: "outline", size: "sm" })} href="#page=home&pane=tasks">See the tasks</a>}>
          When an agent asks you to decide or approve something, it shows here.
        </EmptyState>
      ) : (
        <>
          {chip || search.trim() ? null : <StartHere items={list.items} now={now} />}
          <WaitingTools items={list.items} chip={chip} onChip={setChip} search={search} onSearch={setSearch} />
          <BulkAgree items={shown.filter((i) => waitingChipOf(i) === SUPERSEDED)} />
          {shown.length ? <WaitingTopicsView items={shown} now={now} found={!!(chip || search.trim())} /> : (
            <EmptyState title="Nothing matches" action={<Button size="sm" variant="outline" onClick={() => { setChip(""); setSearch("") }}>Show all</Button>}>
              Nothing waiting matches this search or kind.
            </EmptyState>
          )}
        </>
      )}
      {list.toAgents ? (
        <p data-waiting="to-agents" className="px-1 text-xs text-muted-foreground">
          {list.toAgents} one-time {list.toAgents === 1 ? "job" : "jobs"} whose time passed went back to the agents that asked.
        </p>
      ) : null}
      {list.later ? (
        <p className="px-1 text-xs text-muted-foreground">
          {list.later} put off for later. They come back here when their time is up.
        </p>
      ) : null}
    </div>
  )
}

/** A topic's name above its rows; the items alone under Other (#3275). */
function TopicHeading({ label, count }: { label: string; count: number }) {
  return <h2 className="px-1 pb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label} <span className="tabular-nums">· {count}</span></h2>
}

/** Waiting on you by topic (#3275): items on one topic under one header,
 *  each asked once, then the items alone, then the "Not finished" requests
 *  as one block that says what they are. `found`: a search or a chip picked
 *  these, so that block opens and hides none of them (#3092). */
export function WaitingTopicsView({ items, now = Date.now(), found = false }: { items: WaitingItem[]; now?: number; found?: boolean }) {
  const requests = items.filter(notFinished)
  const topics = waitingTopics(collapseSame(items.filter((i) => !notFinished(i))), ownWordsOf())
  const shared = topics.filter((t) => t.entries.length > 1)
  const alone = topics.filter((t) => t.entries.length === 1).flatMap((t) => t.entries)
  return (
    <div className="flex flex-col gap-4" data-waiting="topics">
      <p data-waiting="count" className="px-1 text-xs tabular-nums text-muted-foreground">{topicCount(topics, requests.length)}</p>
      {shared.map((t) => (
        <section key={t.key} data-waiting-topic={t.label}>
          <TopicHeading label={t.label} count={t.entries.length} />
          <WaitingRows entries={t.entries} now={now} />
        </section>
      ))}
      {alone.length ? (
        <section data-waiting-topic="">
          {shared.length ? <TopicHeading label="Other" count={alone.length} /> : null}
          <WaitingRows entries={alone} now={now} />
        </section>
      ) : null}
      {requests.length ? <RequestsBlock key={found ? "found" : "all"} items={requests} now={now} open={found} /> : null}
    </div>
  )
}

/** One agent's requests, folded: 3 rows, then Show all (orca-design C22). */
function AgentRequests({ agent, entries, count, now }: { agent: string; entries: WaitingEntry[]; count: number; now: number }) {
  const nameOf = useAgentNameOf()
  const [all, setAll] = useState(false)
  return (
    <section data-waiting-agent={agent} className="flex flex-col gap-1.5">
      <h3 className="px-1 text-xs text-muted-foreground">{agent ? nameOf(agent) : "No agent named"} <span className="tabular-nums">· {count}</span></h3>
      <WaitingRows entries={all ? entries : entries.slice(0, 3)} now={now} />
      {entries.length > 3 ? (
        <button type="button" onClick={() => setAll(!all)} className="self-start px-1 text-xs text-muted-foreground can-hover:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {all ? "Show fewer" : `Show all (${entries.length})`}
        </button>
      ) : null}
    </section>
  )
}

/** The "Not finished" requests (#3275): how many, why they stopped, how
 *  old, per agent; opens into the list by agent, copies once. Nothing in
 *  it closes by itself. */
export function RequestsBlock({ items, now = Date.now(), open = false }: { items: WaitingItem[]; now?: number; open?: boolean }) {
  const sum = useMemo(() => requestsSummary(items, now), [items, now])
  const nameOf = useAgentNameOf()
  const why = sum.byReason.slice(0, 3).map((r) => `${r.reason.toLowerCase()} ${r.count}`).join(", ")
  const who = sum.byAgent.slice(0, 3).map((a) => `${a.agent ? nameOf(a.agent) : "no agent"} ${a.count}`).join(", ")
  return (
    <Collapsible data-waiting="requests" defaultOpen={open}>
      <TopicHeading label="Not finished" count={sum.count} />
      <div className="rounded-md border border-border">
        <CollapsibleTrigger className="group flex w-full items-start gap-3 px-3 py-2.5 text-left can-hover:hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          <Icon name="chevron-right" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-data-[state=open]:rotate-90 reduce-effects:transition-none" />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-[13px]">{sum.count} {sum.count === 1 ? "request" : "requests"} your agents stopped before they were done</span>
            <span className="text-xs text-muted-foreground">Why: {why}. By agent: {who}{sum.byAgent.length > 3 ? `, ${sum.byAgent.length - 3} more` : ""}.</span>
            <span className="text-xs text-muted-foreground">
              {sum.overWeek ? `${sum.overWeek} older than a week, the oldest ${sum.oldestDays} days. ` : ""}Each waits for you to pick it up again or close it. Nothing closes by itself.
            </span>
          </span>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent className="flex flex-col gap-3 pt-3">
        {sum.byAgent.map((a) => <AgentRequests key={a.agent} agent={a.agent} entries={a.entries} count={a.count} now={now} />)}
      </CollapsibleContent>
    </Collapsible>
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
        <Icon name="chevron-right" className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-data-[state=open]:rotate-90 reduce-effects:transition-none" />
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

/** A waiting item's agent, the filter's key. */
const agentOf = (i: WaitingItem) => i.agent

const errText = (e: unknown) => (e instanceof Error ? e.message : "the computer did not answer")

/** The pane: reads the owner's list every 15 s, as the phone's Desk does. */
export function WaitingPane({ open, by = null, phoneBar }: { open: string | null; by?: string | null; phoneBar?: ReactNode }) {
  const q = useQuery({ queryKey: ["shell-waiting"], queryFn: () => apiGet<WaitingReply>(WAITING_URL), refetchInterval: 15_000 })
  const all = q.data ? waitingList(q.data) : undefined
  const nameOf = useAgentNameOf()
  // An opened item is found in the whole list, by its key or by the
  // request's own id from /hub#page=requests&id= (#3092); the rows and the
  // walk are the picked agent's only (#3189).
  const item = all ? waitingFind(all.items, open) : undefined
  // The same item asked again: answered with it (#3275).
  const copies = useMemo(() => {
    if (!item || !all) return []
    const e = collapseSame(all.items.filter((i) => i.kind === item.kind)).find((x) => x.item.key === item.key || x.copies.some((c) => c.key === item.key))
    return e ? [e.item, ...e.copies].filter((c) => c.key !== item.key) : []
  }, [item, all])
  const list = useMemo(() => (all ? { ...all, items: itemsBy(all.items, by, agentOf) } : undefined), [all, by])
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
        {!open && !walk && all?.items.length ? (
          <AgentFilter counts={countsBy(all.items, agentOf)} by={by} nameOf={nameOf} onPick={(v) => navigate({ page: "home", pane: "waiting", by: v })} className="ml-auto" />
        ) : null}
        {!open && !walk && list?.items.length ? (
          <Button size="sm" onClick={() => setWalk(list.items)} data-waiting="walk">Go through them</Button>
        ) : null}
      </header>
      <div className={cn("mx-auto min-h-0 w-full max-w-[784px] flex-1 overflow-y-auto px-4 py-4")}>
        {walk ? <NeedsWizard items={walk} live={live} onClose={close} onAsk={setAsking} asking={!!asking} />
          : open ? (
          q.isError ? <WaitingBody error={errText(q.error)} onRetry={() => void q.refetch()} />
            : !list ? <Skeleton className="h-16 w-full" />
            : !item ? <EmptyState title="No longer waiting" action={<a className="text-sm text-link hover:underline" href={waitingHref()}>Waiting on you</a>}>It was answered, put off for later, or it expired.</EmptyState>
            : <WaitingDetail item={item} copies={copies} onAsk={setAsking} />
        ) : (
          <div className="flex flex-col gap-4">
            <WaitingBody list={list} by={by} error={q.isError ? errText(q.error) : null} onRetry={() => void q.refetch()} />
            {list && !q.isError ? <WouldDecide rows={helperRows(q.data?.helper, live)} /> : null}
          </div>
        )}
      </div>
    </section>
    {asking ? <AskPanel key={asking.key} item={asking} onClose={stopAsking} /> : null}
    </div>
  )
}
