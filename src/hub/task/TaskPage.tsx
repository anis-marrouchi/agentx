// --- The Task page, one per request (#2101 T1), as a chat (R18) ---
//
// Anis 2026-11-26: one page per request in place of the old post page
// (`#post=<id>`) and the old run page (`#page=task`). R18 (pm-agent shape A,
// 2026-11-27) draws it as a chat:
//
//   Head     Back, the request as its title, then one status line
//            (state · due · owner) and the amber line when it waits.
//   Thread   the main view: the timeline (what was asked first), then the
//            live run as it streams (TaskRuns.tsx, T2).
//   Composer the Hub chat's own (shell/Composer.tsx): a comment, or while a
//            run goes, a steer, with Stop; Call, Hand to, Done, Drop below.
//   Panel    Run (the run's artifacts, then the past runs, each opening
//            in place: RunSide.tsx, open first once there is a run), Plan,
//            Result, Facts, Links as R17 tabs: a right column on a
//            computer, a sheet from "Details" below 1181 px.
//
// The thread is one 768 px column, as the feed. On `#page=task` (pages.ts, owner only):
// the old post page (`#post=<id>`), the old run page and `/tasks/<id>` open
// here, with the run they name open (old-links.ts, T3). A run no request
// tracks (a schedule's, a chat's) shows on its own: its head, then the run.
// Reads and writes are the old post page's (task-data.ts), sent to the node
// that keeps the request.
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query"
import { Suspense, lazy, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { HUB_NAME } from "../../daemon/ui/hub-name"
import { apiGet, apiPost } from "../api"
import { readBoot } from "../boot"
import { useLiveSnapshot } from "../live-react"
import type { HubPageProps } from "../registry"
import {
  Button, EmptyState, Icon, Kbd, Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
  Sheet, SheetContent, SheetTitle, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger, Tooltip, TooltipContent, TooltipTrigger, cn,
  AgentPlan, planParts, planProgress, planPrRefs,
} from "../ui"
import { prCounts, wallDiffQuery } from "../shell/ChangesTab"
import { Composer, type ComposerPause, type ComposerSend } from "../shell/Composer"
import { RequestProjectPicker } from "../pages/ShellTasks"
import { INPUT } from "../settings/parts"
import { TASKS_URL, taskPosts, taskProjects, type TasksReply } from "../tasks"
import { Ago, FactList, LinkRow, Prose, TaskSkeleton, Thread } from "./parts"
import {
  allAgents, closeCall, closeConfirmText, closeNoteLabel, isOpen, mentionText, mentionedAgents, nextStepLine, nodeAgents, statusLine, taskTitle,
  taskAddress, taskFacts, taskFlags, taskLinks, taskLoadError, taskRead, taskTabs, taskThreadPath, taskThreadQuery, waitReason,
  type CloseKind, type LiveSnapshot, type TaskAddress, type TaskLink, type TaskRead, type TaskTab,
} from "./task-data"
import {
  addressRun, followupNote, isRunning, liveRunHead, pauseState, pauseUrl, requestRuns, runActionUrl, runNodeUrl, runView, runningTaskIds, stopNote, stoppedOf,
  type RequestRun,
} from "./runs"

const TaskRuns = lazy(() => import("./TaskRuns"))
const RunSide = lazy(() => import("./RunSide"))
const RunFlow = lazy(() => import("./RunFlow"))

const STATE_ICON: Record<string, { icon: string; tone: string }> = {
  in_progress: { icon: "loader-circle", tone: "text-primary" },
  waiting_owner: { icon: "clock", tone: "text-warn-ink" },
  waiting_other: { icon: "clock", tone: "text-muted-foreground" },
  needs_attention: { icon: "circle-alert", tone: "text-err-ink" },
  done: { icon: "circle-check", tone: "text-ok-ink" },
}

function leave() {
  if (history.length > 1) { history.back(); return }
  location.hash = ""
}

/** A Radix layer (dialog, menu, select, popover) is open: Esc is its own. */
const layerOpen = () => !!document.querySelector("[role=dialog][data-state=open], [data-radix-popper-content-wrapper]")

export default function TaskPage({ params }: HubPageProps) {
  const addr = taskAddress(params)
  const path = taskThreadPath(addr)
  const thread = useQuery({
    ...taskThreadQuery(path, addr.peer),
    enabled: !!path,
    refetchInterval: 15_000,
  })
  const read = useMemo(() => taskRead(thread.data, addr.peer), [thread.data, addr.peer])
  const live = useLiveSnapshot<LiveSnapshot>()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(t) }, [])
  useEffect(() => { setNow(Date.now()) }, [thread.dataUpdatedAt])

  // Esc goes back, unless a field or a layer has it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || layerOpen()) return
      const t = e.target as HTMLElement | null
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(t?.tagName || "") || t?.isContentEditable) return
      e.preventDefault(); leave()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  useEffect(() => { if (read) document.title = (read.post.headline || "Task") + " · " + HUB_NAME }, [read?.post.headline]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div data-slot="task-page" className="mx-auto flex w-full max-w-[1140px] flex-col gap-6 px-6 pb-6 pt-6 max-sm:gap-5 max-sm:px-4 max-sm:pt-3">
      {!path ? <EmptyState title="No task in this address" action={<Button variant="outline" size="sm" onClick={leave}>Back</Button>}>The address names no request.</EmptyState>
        : thread.isPending ? <TaskSkeleton />
        : thread.isError && !thread.data && taskLoadError(thread.error) === "missing" ? (
          <EmptyState title="Task not found" action={<Button variant="outline" size="sm" onClick={leave}>Back</Button>}>
            No request has this id on {addr.peer ? "the machine that keeps it" : "this machine"}. The link may be wrong, or the request was removed.
          </EmptyState>
        ) : thread.isError && !thread.data ? (
          <EmptyState title="Could not load the task" action={<Button variant="outline" size="sm" onClick={() => void thread.refetch()}>Retry</Button>}>
            {(thread.error as Error | null)?.message || "No answer"}.
          </EmptyState>
        ) : !read && addressRun(addr) ? <RunAlone addr={addr} live={live.data} now={now} />
        : !read ? (
          <EmptyState title="No request for this run" action={<Button variant="outline" size="sm" onClick={leave}>Back</Button>}>Nobody tracks it as a request, so it has no Task page.</EmptyState>
        ) : <TaskBody read={read} live={live.data} now={now} run={addr.run} />}
    </div>
  )
}

/** Below this width the panel is a sheet, opened from the head (as the
 *  shell's right column, ShellPage.tsx RAIL_Q). */
const PANEL_Q = "(min-width: 1181px)"
const usePanelWide = () => useSyncExternalStore(
  (cb) => { const q = window.matchMedia?.(PANEL_Q); q?.addEventListener("change", cb); return () => q?.removeEventListener("change", cb) },
  () => !!window.matchMedia?.(PANEL_Q).matches,
  () => true,
)

const TAB_WORD: Record<TaskTab, string> = { run: "Run", flow: "Flow", plan: "Plan", result: "Result", facts: "Facts", links: "Links" }

function TaskBody({ read, live, now, run }: { read: TaskRead; live: LiveSnapshot | undefined; now: number; run: string | null }) {
  const { post: p, plan, events } = read
  const names = useMemo(() => Object.fromEntries(allAgents(live).map((a) => [a.id, a.name || a.id])), [live])
  const nameOf = (id: string) => names[id] || id
  const st = STATE_ICON[p.state] ?? { icon: "ban", tone: "text-muted-foreground" }
  const why = waitReason(p)
  const flags = taskFlags(p)
  const runs = useMemo(() => requestRuns(events), [events])
  const running = useMemo(() => runningTaskIds(live), [live])
  // The run this page streamed: it keeps the live place when it ends, in
  // the thread and in the Runs tab alike (runView).
  const [watched, setWatched] = useState<string | null>(null)
  const view = runView(runs, run, running, watched)
  const going = view.live && isRunning(view.live, running) ? view.live : null
  const links = taskLinks(p)
  const wide = usePanelWide()
  const [sheet, setSheet] = useState(false)
  const line = statusLine(p, nameOf(p.owner), now)
  const title = taskTitle(p, nameOf(p.owner))
  const next = nextStepLine(p, plan, nameOf)
  // The projects the Tasks pane names, for the picker that moves the
  // request (#2587); the pane's own read, shared by its key.
  const tasks = useQuery({ queryKey: ["shell-tasks"], queryFn: () => apiGet<TasksReply>(TASKS_URL), staleTime: 30_000 })
  const projects = useMemo(() => taskProjects(taskPosts(tasks.data)), [tasks.data])

  return (
    <div data-slot="task-chat" className={cn("grid w-full gap-6", wide && "grid-cols-[minmax(0,1fr)_320px]")}>
      <div className="mx-auto flex w-full min-w-0 max-w-[768px] flex-col gap-5 max-sm:gap-4">
        <header data-slot="task-head" className="flex flex-col gap-1.5">
          <div className="flex items-start gap-2">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="Back" onClick={leave} className="-ml-2 mt-0.5 size-7 shrink-0 text-muted-foreground"><Icon name="arrow-left" /></Button>
              </TooltipTrigger>
              <TooltipContent>Back <Kbd>Esc</Kbd></TooltipContent>
            </Tooltip>
            <h1 className={cn("min-w-0 flex-1 text-xl font-semibold leading-tight tracking-[-0.01em] max-sm:text-lg", title.untitled && "text-muted-foreground")}>{title.text}</h1>
            {!wide && (
              <Button variant="ghost" size="sm" aria-label="Details" onClick={() => setSheet(true)} className="shrink-0 text-[13px] text-muted-foreground">
                <Icon name="panel-right" /><span className="max-sm:sr-only">Details</span>
              </Button>
            )}
          </div>
          <p data-slot="task-status" role="status" className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            <Icon name={st.icon} className={cn("size-3.5", st.tone, p.state === "in_progress" && "animate-spin [animation-duration:2s] motion-reduce:animate-none")} />
            {line.map((w, i) => (
              <span key={w} className={cn(i === 0 && cn("font-medium", st.tone), /late$/.test(w) && "text-err-ink")} data-state={i === 0 ? p.state : undefined}>
                {i > 0 && <span aria-hidden="true" className="mr-1.5">·</span>}{w}
              </span>
            ))}
            <span aria-hidden="true" className="ml-0.5">·</span>
            <RequestProjectPicker post={p} projects={projects} />
          </p>
          {why && <p className="flex items-start gap-1.5 text-[13px] text-warn-ink"><Icon name="clock" className="mt-0.5 size-3.5 shrink-0" />{why}</p>}
          {next && <p data-slot="task-next" className="flex items-start gap-1.5 text-[13px] text-muted-foreground"><Icon name="arrow-right" className="mt-0.5 size-3.5 shrink-0" />{next}</p>}
          {flags.map((f) => <p key={f} className="flex items-start gap-1.5 text-[13px] text-warn-ink"><Icon name="triangle-alert" className="mt-0.5 size-3.5 shrink-0" />{f}</p>)}
        </header>

        <section data-slot="task-conversation" aria-label="Thread" className="flex flex-col gap-4">
          <Thread events={events} now={now} nameOf={nameOf} />
          {view.live && (
            <Suspense fallback={<Skeleton aria-label="Loading the run" className="h-40 w-full rounded-xl" />}>
              <TaskRuns runs={runs} taskNode={p.node} live={live} run={run} now={now} nameOf={nameOf} part="live" watched={watched} onWatch={setWatched} />
            </Suspense>
          )}
        </section>

        <div data-slot="task-composer" className="sticky bottom-0 -mx-4 bg-background pt-1">
          <TaskComposer read={read} live={live} nameOf={nameOf} going={going} last={view.live ?? runs[runs.length - 1] ?? null} node={runNodeUrl(p.node, live, going?.taskId)} onNewRun={setWatched} />
        </div>
      </div>

      {wide ? (
        <aside data-slot="task-panel" aria-label="Details" className="min-w-0 border-l border-border pl-4">
          <TaskPanel read={read} live={live} now={now} run={run} nameOf={nameOf} runs={runs} links={links} watched={watched} onWatch={setWatched} />
        </aside>
      ) : (
        <Sheet open={sheet} onOpenChange={setSheet}>
          <SheetContent side="right" closeLabel="Close details" aria-describedby={undefined}
            onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus() }}>
            <SheetTitle className="sr-only">Details</SheetTitle>
            <TaskPanel read={read} live={live} now={now} run={run} nameOf={nameOf} runs={runs} links={links} watched={watched} onWatch={setWatched} inSheet />
          </SheetContent>
        </Sheet>
      )}
    </div>
  )
}

/** Run, Plan, Result, Facts, Links as R17 panel tabs (FilesPanel.tsx's
 *  look); the same panel in the phone's sheet. Run opens first once the
 *  request has a run, so a past run the address names opens there too. */
function TaskPanel({ read, live, now, run, nameOf, runs, links, watched, onWatch, inSheet = false }: {
  read: TaskRead; live: LiveSnapshot | undefined; now: number; run: string | null; nameOf: (id: string) => string
  runs: RequestRun[]; links: TaskLink[]; watched: string | null; onWatch: (id: string) => void; inSheet?: boolean
}) {
  const { post: p, plan } = read
  const { tabs, first } = taskTabs(read, runs.length, links.length)
  const [tab, setTab] = useState<TaskTab>(first)
  const shown = tabs.includes(tab) ? tab : first
  // "+N −M" on a step whose proof is a PR (#2101 v4 PR 4): read only while
  // the Plan tab is open, once per PR, from the Changes tab's cache.
  const refs = useMemo(() => planPrRefs(plan), [plan])
  const diffs = useQueries({ queries: refs.map((ref) => ({ ...wallDiffQuery(p.id, p.node?.peer ?? null, ref), enabled: shown === "plan", retry: 0 })) })
  const counted = new Map(refs.map((ref, i) => [ref.toLowerCase(), prCounts(diffs[i]?.data)]))
  const steps = planParts(plan, nameOf, (ref) => counted.get(ref.toLowerCase()))
  return (
    <Tabs value={shown} onValueChange={(v) => setTab(v as TaskTab)} className={cn("flex h-full min-h-0 flex-col", inSheet && "px-3 pb-2 pt-1")} data-slot="task-tabs">
      <TabsList variant="line" aria-label="Details" className={cn("shrink-0", inSheet && "w-[calc(100%-2rem)]")}>
        {tabs.map((t) => (
          <TabsTrigger key={t} value={t} className="px-2 text-[13px]">
            {TAB_WORD[t]}
            {t === "plan" && <span className="ml-1 text-muted-foreground tabular-nums">{planProgress(steps)}</span>}
            {t === "run" && runs.length > 1 && <span className="ml-1 text-muted-foreground tabular-nums">{runs.length}</span>}
          </TabsTrigger>
        ))}
      </TabsList>
      <div className="min-h-0 flex-1 overflow-y-auto pt-3">
        <TabsContent value="run">
          <Suspense fallback={<Skeleton aria-label="Loading the run" className="h-24 w-full rounded-xl" />}>
            <RunSide runs={runs} taskNode={p.node} live={live} run={run} now={now} nameOf={nameOf} watched={watched} onWatch={onWatch} />
          </Suspense>
        </TabsContent>
        <TabsContent value="flow">
          <Suspense fallback={<Skeleton aria-label="Loading the flow" className="h-24 w-full rounded-xl" />}>
            <RunFlow runs={runs} taskNode={p.node} live={live} run={run} watched={watched} />
          </Suspense>
        </TabsContent>
        <TabsContent value="plan"><AgentPlan steps={steps} /></TabsContent>
        {p.result && (
          <TabsContent value="result" className="flex flex-col gap-2">
            <p className="px-1 text-xs text-muted-foreground">{nameOf(p.result.agentId || p.owner)} · <Ago at={p.result.at} now={now} /></p>
            <Prose text={p.result.text} className="px-1" />
          </TabsContent>
        )}
        <TabsContent value="facts"><FactList facts={taskFacts(p, nameOf)} now={now} /></TabsContent>
        <TabsContent value="links"><LinkRow links={links} /></TabsContent>
      </div>
    </Tabs>
  )
}

/** A run no request tracks (a schedule's, a chat's), by the old run page's
 *  address: the head, then the run, live with the composer to steer and
 *  Stop it while it goes, else open as its record. Its Run artifacts sit
 *  at the side as on a request's page (RunSide.tsx), in a sheet from
 *  "Details" below 1181 px (#2777). */
function RunAlone({ addr, live, now }: { addr: TaskAddress; live: LiveSnapshot | undefined; now: number }) {
  const run = useMemo(() => addressRun(addr)!, [addr.task, addr.agent]) // eslint-disable-line react-hooks/exhaustive-deps
  const runs = useMemo(() => [run], [run])
  const names = useMemo(() => Object.fromEntries(allAgents(live).map((a) => [a.id, a.name || a.id])), [live])
  const nameOf = (id: string) => names[id] || id
  const taskNode = addr.peer ? { peer: addr.peer, daemonUrl: addr.peer } : null
  const wide = usePanelWide()
  const [sheet, setSheet] = useState(false)
  const [watched, setWatched] = useState<string | null>(null)
  // Its title and who asked, from the live snapshot while it goes (#3118);
  // kept when it ends, so the head does not fall back mid-read.
  const [head, setHead] = useState<ReturnType<typeof liveRunHead>>(null)
  useEffect(() => { const h = liveRunHead(live, run.taskId); if (h) setHead(h) }, [live, run.taskId])
  useEffect(() => { document.title = (head?.title || "Run") + " · " + HUB_NAME }, [head?.title])
  const side = (
    <Suspense fallback={<Skeleton aria-label="Loading the run" className="h-24 w-full rounded-xl" />}>
      <RunSide runs={runs} taskNode={taskNode} live={live} run={run.taskId} now={now} nameOf={nameOf} watched={watched} onWatch={setWatched} past={false} />
    </Suspense>
  )
  return (
    <div data-slot="task-chat" className={cn("grid w-full gap-6", wide && "grid-cols-[minmax(0,1fr)_320px]")}>
      <div className="mx-auto flex w-full min-w-0 max-w-[768px] flex-col gap-6">
        <header data-slot="task-head" className="flex flex-col gap-2">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="Back" onClick={leave} className="-ml-2 size-7 text-muted-foreground"><Icon name="arrow-left" /></Button>
              </TooltipTrigger>
              <TooltipContent>Back <Kbd>Esc</Kbd></TooltipContent>
            </Tooltip>
            <span>Run</span>
            <span aria-hidden="true">·</span>
            <span className="min-w-0 flex-1 truncate">{nameOf(run.agentId)}</span>
            {!wide && (
              <Button variant="ghost" size="sm" aria-label="Details" onClick={() => setSheet(true)} className="shrink-0 text-[13px] text-muted-foreground">
                <Icon name="panel-right" /><span className="max-sm:sr-only">Details</span>
              </Button>
            )}
          </div>
          <h1 className="text-2xl font-semibold leading-tight tracking-[-0.01em] max-sm:text-xl">{head?.title || "A run of " + nameOf(run.agentId)}</h1>
          {head?.askedBy ? (
            <p data-slot="task-asked-by" className="text-sm leading-6 text-(--ax-text-2)">
              Asked by <span className="font-medium text-foreground">{nameOf(head.askedBy)}</span>
              {head.channel ? <span className="text-muted-foreground"> · {head.channel}</span> : null}
            </p>
          ) : null}
          <p className="text-sm leading-6 text-muted-foreground">No request tracks this run, so it shows on its own.</p>
        </header>
        <Suspense fallback={<Skeleton aria-label="Loading the run" className="h-40 w-full rounded-xl" />}>
          <TaskRuns runs={runs} taskNode={taskNode} live={live} run={run.taskId} now={now} nameOf={nameOf} />
        </Suspense>
        <RunComposer run={run} node={runNodeUrl(taskNode, live, run.taskId)} live={live} nameOf={nameOf} />
      </div>

      {wide ? (
        <aside data-slot="task-panel" aria-label="Details" className="min-w-0 border-l border-border pl-4">{side}</aside>
      ) : (
        <Sheet open={sheet} onOpenChange={setSheet}>
          <SheetContent side="right" closeLabel="Close details" aria-describedby={undefined}
            onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus() }}>
            <SheetTitle className="sr-only">Details</SheetTitle>
            <div className="px-3 pb-2 pt-1">{side}</div>
          </SheetContent>
        </Sheet>
      )}
    </div>
  )
}

// --- The composer: the Hub chat's own (shell/Composer.tsx), with the actions ---
//
// While a run goes, what you send steers it (its next turn) and Stop ends
// it: the old run page's follow-up and cancel (runs.ts). Otherwise it is a
// comment on the thread, as the old post page's comment box, and an @ brings
// another agent in. Call, Hand to, Done and Drop sit under the card.

const withFiles = (s: ComposerSend) => s.message + (s.attachments?.length ? "\nAttached: " + s.attachments.map((f) => f.path).join(", ") : "")

/** Steer the run going now, or stop it: the same calls as before (T2). */
function useSteer(run: RequestRun | null, node: string, onNewRun: (taskId: string) => void, say: (n: { text: string; err: boolean }) => void) {
  const client = useQueryClient()
  const steer = async (message: string): Promise<boolean> => {
    if (!run) return false
    say({ text: "Sending…", err: false })
    try {
      const r = await apiPost<{ error?: string; resumed?: boolean; taskId?: string; answeredBy?: string }>(runActionUrl(node, run.taskId, "followup"), { message, agent: run.agentId })
      const n = followupNote(r)
      say(n)
      if (r?.resumed && r.taskId) { onNewRun(r.taskId); void client.invalidateQueries({ queryKey: ["task-thread"] }) }
      return !n.err
    } catch (err) { say({ text: "Not sent: " + (err as Error).message, err: true }); return false }
  }
  // One Stop at a time: a second press while the first is on its way sends
  // nothing, and the button is disabled till it answers (#2478 C2).
  const inFlight = useRef(false)
  const [stopping, setStopping] = useState(false)
  const stop = async () => {
    if (!run || inFlight.current) return
    inFlight.current = true
    setStopping(true)
    say({ text: "Stopping…", err: false })
    try { say(stopNote(await apiPost<{ error?: string }>(runActionUrl(node, run.taskId, "cancel"), {}))) }
    catch (err) { say({ text: "Not stopped: " + (err as Error).message, err: true }) }
    finally { inFlight.current = false; setStopping(false) }
  }
  return { steer, stop, stopping }
}

/** Pause and Resume for the run on the page (#2365, wall-task-ctl.ts):
 *  Pause is the stop signal (the agent writes a resume plan, then the run
 *  ends); Resume sends the paused record's id and a new turn goes on from
 *  the plan. The live snapshot says where the run stands; until it shows
 *  a pause or a resume, what this page asked does. */
function usePause(going: RequestRun | null, last: RequestRun | null, node: string, live: LiveSnapshot | undefined, nameOf: (id: string) => string, say: (n: { text: string; err: boolean }) => void): ComposerPause | undefined {
  const client = useQueryClient()
  const [asked, setAsked] = useState<{ task: string; id: string; kind: "pausing" | "resumed" } | null>(null)
  const [busy, setBusy] = useState(false)
  const run = going ?? last
  const mine = asked && run && asked.task === run.taskId ? asked : null
  const record = run ? stoppedOf(live, mine?.id || run.taskId) : null
  const state = run && node ? pauseState({ running: !!going, record, asked: mine?.kind ?? "" }) : null
  if (!run || !state) return undefined
  const call = async (kind: "pause" | "resume") => {
    if (busy) return
    setBusy(true)
    say({ text: kind === "pause" ? "Pausing…" : "Resuming…", err: false })
    try {
      const r = await apiPost<{ id?: string }>(pauseUrl(node, kind), kind === "pause" ? { taskId: run.taskId } : { id: record?.id || mine?.id || run.taskId })
      if (kind === "pause") {
        setAsked({ task: run.taskId, id: r?.id || run.taskId, kind: "pausing" })
        say({ text: nameOf(run.agentId) + " stops at the next point and writes a plan to resume from. Resume shows here once the plan is saved.", err: false })
      } else {
        setAsked({ task: run.taskId, id: mine?.id || run.taskId, kind: "resumed" })
        say({ text: "Resumed: a new turn goes on from the plan. It shows here once it starts.", err: false })
        void client.invalidateQueries({ queryKey: ["task-thread"] })
      }
    } catch (err) { say({ text: (kind === "pause" ? "Not paused: " : "Not resumed: ") + (err as Error).message, err: true }) }
    setBusy(false)
  }
  return { state, onPause: () => void call("pause"), onResume: () => void call("resume") }
}

function TaskComposer({ read, live, nameOf, going, last, node, onNewRun }: {
  read: TaskRead; live: LiveSnapshot | undefined; nameOf: (id: string) => string; going: RequestRun | null
  /** The run on top (going, or the one last watched): a paused one shows Resume. */
  last: RequestRun | null
  node: string; onNewRun: (taskId: string) => void
}) {
  const p = read.post
  const peer = p.node?.peer ?? null
  const owner = readBoot().owner
  const client = useQueryClient()
  const [note, setNote] = useState<{ text: string; err: boolean }>({ text: "", err: false })
  const [busy, setBusy] = useState(false)
  const [closing, setClosingRaw] = useState<{ kind: CloseKind; agentId: string } | null>(null)
  const [closeNote, setCloseNote] = useState("")
  const setClosing = (c: { kind: CloseKind; agentId: string } | null) => { setClosingRaw(c); setCloseNote("") }
  const refresh = () => void client.invalidateQueries({ queryKey: ["task-thread"] })
  const handTo = nodeAgents(live, p.node)
  const open = isOpen(p.state)
  const { steer, stop, stopping } = useSteer(going, node, onNewRun, setNote)
  const pause = usePause(going, last, node, live, nameOf, setNote)
  const say = (text: string, err = false) => setNote({ text, err })

  const comment = async (body: string): Promise<boolean> => {
    setBusy(true); say("Sending…")
    try {
      const r = await apiPost<{ message?: string }>("/api/admin/wall/comment", { id: p.id, text: body }, peer)
      const sent = r?.message || "Sent."
      say(sent)
      const told: string[] = []
      for (const m of mentionedAgents(body, allAgents(live), p.owner)) {
        try { await apiPost("/api/admin/wall/post", { agent: m.id, text: mentionText(HUB_NAME, p, body) }, m.peer); told.push(m.name || m.id) } catch { /* the note lists who got it */ }
      }
      if (told.length) say(sent + " Also posted to " + told.join(", ") + ".")
      refresh()
      return true
    } catch (err) { say("Not sent: " + (err as Error).message, true); return false }
    finally { setBusy(false) }
  }
  const onSend = (s: ComposerSend) => (going ? steer(withFiles(s)) : comment(withFiles(s)))
  const call = async () => {
    setBusy(true); say("Calling…")
    try {
      const r = await apiPost<{ busy?: boolean }>("/api/admin/wall/call", { id: p.id }, peer)
      say(nameOf(p.owner) + " is calling you on AgentX Voice." + (r?.busy ? " You look busy: it waits for you." : ""))
    } catch (err) { say("No call: " + (err as Error).message, true) }
    setBusy(false)
  }
  const confirm = async () => {
    if (!closing) return
    const c = closeCall(closing.kind, p.id, closing.agentId, closeNote.trim())
    setBusy(true); say(closing.kind === "handoff" ? "Handing it over…" : "Closing…")
    try {
      const r = await apiPost<{ message?: string }>(c.path, c.body, peer)
      setClosing(null); say(r?.message || "Done.")
      refresh()
    } catch (err) { say("Not changed: " + (err as Error).message, true) }
    setBusy(false)
  }

  return (
    <Composer agent={{ id: p.owner, name: nameOf(p.owner) }} node={peer ?? undefined} busy={busy || stopping} onSend={onSend} onStop={going ? () => void stop() : undefined} pause={pause}>
      <div data-slot="task-actions" className="mt-1.5 flex flex-col gap-1.5">
        {owner && (
          <div className="flex min-h-8 flex-wrap items-center gap-1">
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void call()} className="text-[13px] text-muted-foreground"><Icon name="phone" />Call {nameOf(p.owner)}</Button>
            {open && (
              <>
                <Select value="" onValueChange={(v) => setClosing({ kind: "handoff", agentId: v })}>
                  <SelectTrigger aria-label="Hand to" disabled={busy || !handTo.length} className="h-8 w-auto gap-1.5 border-transparent bg-transparent px-3 text-[13px] font-medium text-muted-foreground shadow-none data-[placeholder]:text-muted-foreground can-hover:hover:bg-muted">
                    <Icon name="arrow-right" /><SelectValue placeholder="Hand to…" />
                  </SelectTrigger>
                  <SelectContent>
                    {handTo.map((a) => <SelectItem key={a.id} value={a.id}>{(a.name || a.id) + (a.id === p.owner ? " (has it: try again)" : "")}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setClosing({ kind: "done", agentId: "" })} className="text-[13px] text-muted-foreground"><Icon name="check" />Done</Button>
                <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setClosing({ kind: "drop", agentId: "" })} className="text-[13px] text-muted-foreground"><Icon name="ban" />Drop</Button>
              </>
            )}
            {going && <span className="ml-auto px-1 text-xs text-muted-foreground">Sending steers the live run</span>}
          </div>
        )}
        {closing && (
          <div role="alertdialog" aria-label="Confirm" className="flex flex-wrap items-center gap-2 rounded-xl border border-border px-4 py-2.5 text-[13px]">
            <span className="min-w-0 basis-full">{closeConfirmText(closing.kind, taskTitle(p, nameOf(p.owner)).text, nameOf(closing.agentId), !!closeNote.trim())}</span>
            <input data-slot="close-note" aria-label={closeNoteLabel(closing.kind)} placeholder={closeNoteLabel(closing.kind)} value={closeNote} disabled={busy} autoFocus autoComplete="off"
              onChange={(e) => setCloseNote(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void confirm() } else if (e.key === "Escape") { e.preventDefault(); setClosing(null) } }}
              className={cn(INPUT, "h-8 min-w-0 flex-1")} />
            <Button type="button" variant="ghost" size="sm" onClick={() => setClosing(null)}>Back</Button>
            <Button type="button" variant={closing.kind === "drop" ? "destructive" : "default"} size="sm" disabled={busy} onClick={() => void confirm()}>Confirm</Button>
          </div>
        )}
        <p role="status" aria-live="polite" className={cn("min-h-4 px-1 text-xs", note.err ? "text-err-ink" : "text-muted-foreground")}>{note.text}</p>
      </div>
    </Composer>
  )
}

/** A run alone: the composer steers and stops it while it goes. */
function RunComposer({ run, node, live, nameOf }: { run: RequestRun; node: string; live: LiveSnapshot | undefined; nameOf: (id: string) => string }) {
  const [note, setNote] = useState<{ text: string; err: boolean }>({ text: "", err: false })
  const going = isRunning(run, runningTaskIds(live)) ? run : null
  const { steer, stop, stopping } = useSteer(going, node, () => {}, setNote)
  const pause = usePause(going, run, node, live, nameOf, setNote)
  if (!going && !pause) return null
  return (
    <Composer agent={{ id: run.agentId, name: nameOf(run.agentId) }} busy={stopping} onSend={(s) => steer(withFiles(s))} onStop={going ? () => void stop() : undefined} pause={pause}>
      <p role="status" aria-live="polite" className={cn("mt-1 min-h-4 px-1 text-xs", note.err ? "text-err-ink" : "text-muted-foreground")}>{note.text}</p>
    </Composer>
  )
}
