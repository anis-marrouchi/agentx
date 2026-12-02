// --- Sessions in the simple shell (#2457) ---
//
// The old Hub's Live page (#page=live, wall-live.client.ts) as a centre
// pane, `#page=home&pane=sessions`. Reading order (orca-design W1): what
// is going now (Spaces and lessons, then the runs and jobs at work, each
// opening its Task page), then what a stop paused (Resume, Drop), then the
// machines (Restart when idle, attached Claude Code sessions, Connect a
// CLI session), then what comes up next. Data and writes: ../sessions.ts.
// Joining or starting a Space stays on the old Live page, which plays it
// with its transcript; this pane links there.
import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { apiFetch, apiGet } from "../api"
import { LIVE_KEY } from "../live"
import { useLiveSnapshot } from "../live-react"
import {
  ATTACH_MODE, LIVE_ACTS, activityText, cliItems, comingUp, dur, liveActUrl, machineState, pausedItems, runPageHref, stageItems, stopperName, workItems,
  type CliItem, type LiveAct, type LiveMachine, type LivePaused, type SessionsSnapshot, type StageItem, type WorkItem,
} from "../sessions"
import { until } from "../feed/model"
import { shortAgo } from "../tasks"
import { AfSkeletonRows, Badge, Button, EmptyState, Icon, cn, toast } from "../ui"

const hhmm = (ms: number) => (ms ? new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "")
const errText = (e: unknown) => (e instanceof Error ? e.message : "the computer did not answer")
const card = "rounded-md border border-border px-3 py-2.5"
const meta = "text-xs text-muted-foreground"

function Section({ id, title, count, children }: { id: string; title: string; count?: number; children: ReactNode }) {
  return (
    <section aria-labelledby={"ss-" + id} data-sessions={id} className="flex flex-col gap-2">
      <h2 id={"ss-" + id} className="px-1 text-sm font-medium">
        {title}{count ? <span className="ml-1.5 font-normal tabular-nums text-muted-foreground">{count}</span> : null}
      </h2>
      {children}
    </section>
  )
}

/** A write. Drop and Restart ask once more on the button itself. */
interface Acts { busy: string; armed: string; run: (kind: LiveAct, node: string, id?: string, confirm?: boolean) => void }
function useActs(): Acts {
  const qc = useQueryClient()
  const [busy, setBusy] = useState("")
  const [armed, setArmed] = useState("")
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const run = async (kind: LiveAct, node: string, id = "", confirm = false) => {
    const key = kind + "|" + node + "|" + id
    if (confirm && armed !== key) {
      setArmed(key)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setArmed((k) => (k === key ? "" : k)), 6000)
      return
    }
    setArmed("")
    setBusy(key)
    const a = LIVE_ACTS[kind]
    try {
      await apiFetch(liveActUrl(a.path, node), { method: "POST", body: JSON.stringify(a.body(id)), headers: { "Content-Type": "application/json" } })
      toast.success(a.done)
      void qc.invalidateQueries({ queryKey: LIVE_KEY })
    } catch (e) {
      toast.error("Not done: " + errText(e))
    } finally {
      setBusy("")
    }
  }
  return { busy, armed, run: (k, n, i, c) => void run(k, n, i, c) }
}

function ActButton({ acts, kind, node, id = "", label, confirm, title, variant = "outline" }: {
  acts: Acts; kind: LiveAct; node: string; id?: string; label: string; confirm?: string; title?: string; variant?: "outline" | "ghost"
}) {
  const key = kind + "|" + node + "|" + id
  const armed = !!confirm && acts.armed === key
  return (
    <Button size="xs" variant={armed ? "destructive" : variant} data-ss-act={kind} title={title} disabled={!!acts.busy && acts.busy === key}
      onClick={() => acts.run(kind, node, id, !!confirm)}>
      {acts.busy === key ? "…" : armed ? confirm : label}
    </Button>
  )
}

function Stage({ s, acts, names }: { s: StageItem; acts: Acts; names: (id: string) => string }) {
  return (
    <li data-ss-stage={s.kind} className={cn(card, "flex flex-wrap items-center gap-x-3 gap-y-1")}>
      <Badge variant="outline"><Icon name="radio" className="mr-1 size-3" />{s.kind === "space" ? "Space" : "Lesson"}</Badge>
      <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{s.title}</span>
      <span className={meta}>{s.agents.map(names).join(" and ")} · {s.node.name}{s.at ? " · since " + hhmm(s.at) : ""}</span>
      {s.kind === "space"
        ? (s.here ? <Button size="xs" variant="outline" asChild><a href="#page=live">Join</a></Button> : <span className={meta}>Plays on {s.node.name}</span>)
        : <ActButton acts={acts} kind="lesson" node={s.node.url} label="Stop" title="End the lesson and give the screen back" variant="ghost" />}
    </li>
  )
}

function Work({ w, names }: { w: WorkItem; names: (id: string) => string }) {
  const wf = w.run.workflow
  return (
    <li>
      <a href={runPageHref(w.run, w.agent, w.node.url)} data-ss-run={w.run.id} title="Open this run: its conversation and a box to steer it"
        className={cn(card, "flex flex-col gap-1 font-normal hover:bg-(--ax-surface-2) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}>
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-[13px] font-medium text-foreground">{names(w.agent)}</span>
          {w.job ? <Badge variant="outline">Job {w.job}</Badge> : null}
          <span className={cn(meta, "ml-auto shrink-0 tabular-nums")}>{w.node.name}{w.run.channel && !w.job ? " · " + w.run.channel : ""} · for {dur(Date.now() - w.at)}</span>
        </span>
        <span className="line-clamp-2 text-[13px] text-(--ax-text-2)">{w.title}</span>
        {wf && (wf.runId || wf.title) ? <span className={meta}>Workflow {wf.workflowId === "task" ? "" : (wf.title || wf.workflowId) + " · "}step {wf.step || "…"}</span> : null}
        <span className="truncate font-mono text-[11.5px] text-muted-foreground">{activityText(w.run)}</span>
      </a>
    </li>
  )
}

function Paused({ t, n, acts, names }: { t: LivePaused; n: LiveMachine; acts: Acts; names: (id: string) => string }) {
  const at = Date.parse(t.stoppedAt ?? "") || 0
  const winding = t.state === "winding-down"
  return (
    <li data-ss-paused={t.id} className={cn(card, "flex flex-col gap-1.5")}>
      <span className="flex min-w-0 flex-wrap items-baseline gap-2">
        <Badge variant="warn">{winding ? "Pausing…" : "Paused"}</Badge>
        <span className="truncate text-[13px] font-medium">{names(t.agentId)}</span>
        <span className={cn(meta, "ml-auto")}>{n.name}{t.channel ? " · " + t.channel : ""} · stopped by {stopperName(t.stoppedBy)}{at ? " " + shortAgo(at) + " ago" : ""}</span>
      </span>
      <span className="line-clamp-2 text-[13px] text-(--ax-text-2)">{t.request || "A task"}</span>
      {t.workflow ? <span className={meta}>A workflow step: its run waits here until this resumes.</span> : null}
      {t.reason ? <span className={meta}>Why: {t.reason}</span> : null}
      {t.plan ? (
        <details className="text-xs">
          <summary className="cursor-pointer text-(--ax-text-2)">Resume plan, by {t.plan.author === "agent" ? names(t.agentId) : "AgentX" + (t.plan.note ? " (" + t.plan.note + ")" : "")}</summary>
          <pre className="mt-1.5 max-h-[40vh] overflow-auto whitespace-pre-wrap rounded-sm border border-border p-2 font-mono text-[11.5px]">{t.plan.text}</pre>
        </details>
      ) : <span className={meta}>{winding ? names(t.agentId) + " is writing its resume plan…" : "No resume plan was saved."}</span>}
      <span className="flex flex-wrap items-center gap-2">
        <a className={cn(meta, "underline underline-offset-2")} href={runPageHref({ id: t.id, channel: t.channel, messagePreview: t.request }, t.agentId, n.url, true)}>Open the run</a>
        <span className="ml-auto flex gap-1.5">
          {t.state === "stopped" && t.resumable ? <ActButton acts={acts} kind="resume" node={n.url} id={t.id} label="Resume" title={t.workflow ? "Resume this step from its plan: the workflow run goes on from it" : "Resume this task from its plan, in the same chat"} /> : null}
          {!winding ? <ActButton acts={acts} kind="drop" node={n.url} id={t.id} label="Drop" confirm="Drop it for good?" variant="ghost" title="Forget this paused task and its plan: it can no longer be resumed" /> : null}
        </span>
      </span>
    </li>
  )
}

function Restart({ n, acts }: { n: LiveMachine; acts: Acts }) {
  const r = n.restart
  const running = typeof n.inflight === "number" ? (n.inflight ? n.inflight + " running now" : "Nothing running now") : ""
  if (!r) return <span className={meta}>This machine does not say whether it can restart, so it cannot restart from here.</span>
  if (r.state === "restarting") return <Badge variant="warn" role="status">Restarting…</Badge>
  if (r.state === "pending") {
    const dl = Date.parse(r.deadline ?? "") || 0
    return (
      <>
        <Badge variant="warn" role="status">Restart waiting{typeof n.inflight === "number" ? " · " + n.inflight + " running" : ""}{dl ? " · until " + hhmm(dl) : ""}</Badge>
        <ActButton acts={acts} kind="cancel" node={n.url} label="Cancel restart" variant="ghost" title="Keep it running: forget the restart" />
      </>
    )
  }
  return (
    <>
      <ActButton acts={acts} kind="restart" node={n.url} label="Restart when idle" confirm="Restart once idle?" variant="ghost"
        title="Restart this machine as soon as no task runs. It waits up to 30 minutes, then restarts anyway." />
      {running ? <span className={meta}>{running}</span> : null}
    </>
  )
}

/** Connect a CLI session: look for CLIs on this machine, then connect one. */
function Connect({ n }: { n: LiveMachine }) {
  const [found, setFound] = useState<{ items?: CliItem[]; error?: string } | null>(null)
  const [busy, setBusy] = useState("")
  const [done, setDone] = useState<Record<number, boolean>>({})
  const q = "?" + new URLSearchParams({ node: n.url }).toString()
  const look = async () => {
    setBusy("find")
    try { setFound({ items: cliItems(await apiGet(("/api/admin/wall/live/discover" + q))) }); setDone({}) } catch (e) { setFound({ error: errText(e) }) }
    setBusy("")
  }
  const connect = async (x: CliItem, j: number) => {
    setBusy(String(j))
    try {
      await apiFetch("/api/admin/wall/live/cli" + q, { method: "POST", body: JSON.stringify(x.body), headers: { "Content-Type": "application/json" } })
      setDone((d) => ({ ...d, [j]: true }))
      toast.success("Connected " + x.name + ". AgentX reviews its next turns.")
    } catch (e) { toast.error("Not connected: " + errText(e)) }
    setBusy("")
  }
  return (
    <div className="flex flex-col gap-1.5 border-t border-border pt-2">
      <span className="flex items-center gap-2">
        <span className="text-xs font-medium">Connect a CLI session</span>
        <Button size="xs" variant="ghost" className="ml-auto" disabled={busy === "find"} onClick={() => void look()}
          title="Look for Claude Code and other CLIs running on this machine. AgentX reviews each turn of a connected one and tells you what needs you.">
          {busy === "find" ? "Looking…" : found?.items ? "Look again" : "Find CLI sessions"}
        </Button>
      </span>
      {found?.error ? <span className={meta} role="alert">Could not look: {found.error}</span> : null}
      {found?.items && !found.items.length ? <span className={meta}>No CLI found. Only the processes this machine's AgentX account runs show here.</span> : null}
      {found?.items?.length ? (
        <ul className="flex flex-col gap-1">
          {found.items.map((x, j) => (
            <li key={j} data-ss-cli={j} className="flex items-center gap-2 text-xs">
              <span className="min-w-0 flex-1 truncate"><span className="font-medium">{x.name}</span> <span className="text-muted-foreground">· {x.meta}</span></span>
              {done[j] ? <Badge variant="ok">Connected</Badge> : <Button size="xs" variant="outline" title={x.title} disabled={busy === String(j)} onClick={() => void connect(x, j)}>{busy === String(j) ? "Connecting…" : "Connect"}</Button>}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function Machine({ n, acts, names }: { n: LiveMachine; acts: Acts; names: (id: string) => string }) {
  const st = machineState(n)
  const rows = n.attachSessions
  return (
    <li data-ss-machine={n.name} className={cn(card, "flex min-w-0 flex-col gap-2", st.down && "opacity-80")}>
      <span className="flex items-center gap-2">
        <Icon name="server" className="size-4 text-muted-foreground" />
        <span className="truncate text-[13px] font-medium">{n.name}</span>
        <Badge variant={st.down ? "err" : "outline"} className="ml-auto">{st.text}</Badge>
      </span>
      {st.down ? (
        <span className={meta}>{n.error ? n.error.replace(/[.!?]?$/, ".") : "It does not answer."}{n.stale && n.staleSince ? " Shown from its last answer, " + shortAgo(Date.parse(n.staleSince)) + " ago." : ""} Its controls come back when it answers.</span>
      ) : (
        <>
          <span className="flex flex-wrap items-center gap-2"><Restart n={n} acts={acts} /></span>
          {rows ? (
            <div className="flex flex-col gap-1 border-t border-border pt-2">
              <span className="flex items-center gap-1.5 text-xs font-medium"><Icon name="square-terminal" className="size-3.5" />Claude Code sessions{rows.length ? <span className="font-normal tabular-nums text-muted-foreground">{rows.length}</span> : null}</span>
              {rows.length ? (
                <ul className="flex flex-col gap-1">
                  {rows.map((r) => (
                    <li key={r.session} data-ss-attached={r.session} className="text-xs text-(--ax-text-2)">
                      <span className="font-medium text-foreground">{r.project || "A session"}</span>
                      {" · "}{r.agentIds.length ? r.agentIds.map(names).join(", ") : "answers for no agent"}
                      {" · "}{r.waiting ? "waiting for the session to report again" : [r.startedAt ? "started " + hhmm(r.startedAt) : "", r.lastSeenAt ? "seen " + shortAgo(r.lastSeenAt) + " ago" : ""].filter(Boolean).join(" · ")}
                      {ATTACH_MODE[r.mode] ? " · " + ATTACH_MODE[r.mode] : ""}{r.pending ? " · " + r.pending + " waiting for it" : ""}
                    </li>
                  ))}
                </ul>
              ) : <span className={meta}>No Claude Code session attached.</span>}
            </div>
          ) : null}
          <Connect n={n} />
        </>
      )}
    </li>
  )
}

export function SessionsBody({ live, error, onRetry }: { live?: SessionsSnapshot; error: string | null; onRetry: () => void }) {
  const acts = useActs()
  if (error) {
    return (
      <EmptyState title="Could not read the live sessions" action={<Button size="sm" variant="outline" onClick={onRetry}>Try again</Button>}>
        <span role="alert">{error}</span>
      </EmptyState>
    )
  }
  if (!live) return <div className="p-4" aria-busy="true"><AfSkeletonRows rows={4} /></div>
  const names: Record<string, string> = {}
  for (const n of live.nodes ?? []) for (const a of n.agents ?? []) names[a.id] = a.name || a.id
  const nameOf = (id: string) => names[id] || id
  const stage = stageItems(live), work = workItems(live), paused = pausedItems(live), next = comingUp(live), machines = live.nodes ?? []
  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-5 p-4">
      {stage.length ? <Section id="stage" title="Spaces and lessons" count={stage.length}><ul className="flex flex-col gap-1.5">{stage.map((s) => <Stage key={s.key} s={s} acts={acts} names={nameOf} />)}</ul></Section> : null}
      <Section id="running" title="Running now" count={work.length}>
        {work.length ? <ul className="flex flex-col gap-1.5">{work.map((w) => <Work key={w.key} w={w} names={nameOf} />)}</ul> : (
          <EmptyState icon="activity" title="No session or job is running" action={<Button size="sm" variant="outline" asChild><a href="#page=home&pane=automations">Open Automations</a></Button>}>
            A job runs here when its time comes.
          </EmptyState>
        )}
      </Section>
      {paused.length ? (
        <Section id="paused" title="Paused" count={paused.length}>
          <p className={cn(meta, "px-1")}>Tasks a stop paused. Each kept a plan to go on from.</p>
          <ul className="flex flex-col gap-1.5">{paused.map((x) => <Paused key={x.n.url + "|" + x.t.id} t={x.t} n={x.n} acts={acts} names={nameOf} />)}</ul>
        </Section>
      ) : null}
      {machines.length ? (
        <Section id="machines" title="Machines" count={machines.length}>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,320px),1fr))] gap-2">{machines.map((n) => <Machine key={n.url || n.name} n={n} acts={acts} names={nameOf} />)}</ul>
        </Section>
      ) : null}
      <Section id="next" title="Coming up" count={next.length}>
        {next.length ? (
          <ul className="rounded-md border border-border">
            {next.map((x) => (
              <li key={x.machine + "|" + x.id} data-ss-next={x.id} className="flex min-h-9 items-center gap-3 border-b border-border px-3 py-1.5 text-[13px] last:border-b-0">
                <Icon name="calendar-clock" className="size-3.5 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{x.id}</span>
                <span className={meta}>{nameOf(x.agent)} on {x.machine}</span>
                <span className="w-20 text-right text-xs tabular-nums text-muted-foreground">{until(x.at)}</span>
              </li>
            ))}
          </ul>
        ) : <p className={cn(meta, "px-1")}>No scheduled job is due. Jobs with a next run show here.</p>}
      </Section>
      <p className={cn(meta, "px-1")}>To start a Space, where two agents talk out loud on this computer, use <a className="underline underline-offset-2" href="#page=live">the Live page</a>.</p>
    </div>
  )
}

/** The pane: the live snapshot, streamed while it is open. */
export function SessionsPane({ phoneBar }: { phoneBar?: ReactNode }) {
  const q = useLiveSnapshot<SessionsSnapshot>()
  return (
    <section aria-label="Sessions" data-shell="sessions" className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        {phoneBar}
        <h1 className="truncate text-sm font-medium">Sessions</h1>
        <div className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="icon" className="size-8" aria-label="Refresh" title="Refresh" disabled={q.isFetching} onClick={() => void q.refetch()}>
            <Icon name="refresh-cw" className={cn("size-4", q.isFetching && "animate-spin")} />
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <SessionsBody live={q.data} error={q.isError ? errText(q.error) : null} onRetry={() => void q.refetch()} />
      </div>
    </section>
  )
}
