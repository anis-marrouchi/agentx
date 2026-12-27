// --- Tasks in the simple shell (#2226 S4) ---
//
// The centre's Tasks pane: the forges' open issues and PRs and the requests
// the old Hub's feed lists, as a List or a Kanban (columns in tasks.ts).
// A request opens on its Task page, the #2632 chat (R18: every way into a
// task, old in-pane addresses too); an issue or PR opens on its forge. The
// project picker that moves a request (#2587) is drawn on the Task page's
// head. A failed read keeps what was shown, with the reason in a line above it.
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState, type ReactNode } from "react"
import { apiGet, apiPost } from "../api"
import { buildHash, navigate } from "../router"
import { taskHash } from "../task/old-links"
import {
  FORGE_TASKS_URL, NO_PROJECT, NO_PROJECT_LABEL, REQUEST_PROJECT_URL, TASKS_URL, countsBy, forgePosts, forgeUnread, itemsBy, mergeTasks, projectLabel, shortAgo,
  stepStage, taskLane, taskOwner, taskProjectCounts, taskProjects, taskTone, taskPosts, taskStateLabel, tasksByLane, tasksOfProject, typedProjectKey,
  type TaskLane, type TaskPost, type TasksReply, type TasksView,
} from "../tasks"
import type { ForgeTasksReply } from "../../daemon/hub-forge-tasks"
import { AgentFilter } from "./AgentFilter"
import { useAgentNameOf } from "./ShellWaiting"
import {
  Badge, Button, Collapsible, CollapsibleContent, CollapsibleTrigger, Command, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator,
  EmptyState, Icon, Popover, PopoverContent, PopoverTrigger, Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue,
  Skeleton, StatusDot, Tooltip, TooltipContent, TooltipTrigger, buttonVariants, cn, toast,
} from "../ui"

/** The Tasks pane's address, with the project and agent filters. */
export const tasksHref = (project?: string | null, by?: string | null) => buildHash({ page: "home", pane: "tasks", project, by })

/** Where a request opens: its Task page, the #2632 chat (R18), on the node
 *  that keeps it. No id: the Tasks pane, with the project filter. */
export const taskHref = (id?: string | null, project?: string | null, peer?: string | null) =>
  id ? taskHash({ id, peer }) : tasksHref(project)

const LANE_TOP: Record<TaskLane["tone"], string> = {
  work: "border-t-primary", warn: "border-t-warn", idle: "border-t-border", err: "border-t-destructive", ok: "border-t-ok",
}


/** List or Kanban: two pressed-state buttons, the choice kept by the caller. */
export function TasksViewSwitch({ view, onView, className, compact }: { view: TasksView; onView: (v: TasksView) => void; className?: string; compact?: boolean }) {
  const item = (v: TasksView, label: string, icon: string) => {
    const b = (
    <button
      type="button" aria-pressed={view === v} data-tasks-view={v} onClick={() => onView(v)}
      aria-label={compact ? label : undefined}
      className={cn(
        "flex h-7 flex-1 items-center justify-center gap-1.5 rounded-sm text-xs cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        view === v ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
      )}
    >
      <Icon name={icon} className="size-3.5" />{compact ? null : label}
    </button>
    )
    return compact ? <Tip key={v} label={label}>{b}</Tip> : b
  }
  return (
    <div role="group" aria-label="Tasks view" data-shell="tasks-switch" className={cn("flex gap-0.5 rounded-md bg-muted p-0.5", className)}>
      {item("list", "List", "list")}
      {item("kanban", "Kanban", "kanban")}
    </div>
  )
}

/** Radix Select has no empty value: "all projects" is this one. */
const ALL = "__all__"

/** An icon or a link that names itself in a Tooltip (orca-design C14). */
function Tip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/** A count at the end of a menu row. */
const Count = ({ n }: { n?: number }) => <span data-count className="ml-auto pl-3 text-xs tabular-nums text-muted-foreground">{n ?? 0}</span>

/** The project filter: all projects, No project (#2587), or one the tasks
 *  name, each with how many tasks it has. The pick is in the address
 *  (`project=`, `none` for No project), so Back and a shared link keep it. */
export function TasksProjectFilter({ projects, project, counts, by = null, className }: {
  projects: string[]; project: string | null; counts?: { counts: Map<string, number>; none: number }; by?: string | null; className?: string
}) {
  // A project picked from a link that no task names now still shows, so the filter says what is applied.
  const list = project && project !== NO_PROJECT && !projects.includes(project) ? [project, ...projects] : projects
  const total = counts ? counts.none + [...counts.counts.values()].reduce((a, b) => a + b, 0) : undefined
  return (
    <Select value={project ?? ALL} onValueChange={(v) => navigate({ page: "home", pane: "tasks", project: v === ALL ? null : v, by })}>
      <SelectTrigger aria-label="Project" data-shell="tasks-project" className={cn("max-w-[128px] text-xs sm:max-w-[200px]", className)}>
        <Icon name="folder" className="size-3.5 text-muted-foreground" />
        <SelectValue placeholder="All projects">{project ? projectLabel(project) : "All projects"}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}><span className="flex w-full items-center">All projects{counts ? <Count n={total} /> : null}</span></SelectItem>
        {counts?.none || project === NO_PROJECT ? (
          <SelectItem value={NO_PROJECT} data-project="none"><span className="flex w-full items-center">{NO_PROJECT_LABEL}{counts ? <Count n={counts.none} /> : null}</span></SelectItem>
        ) : null}
        {list.length ? <SelectSeparator /> : null}
        {list.map((p) => <SelectItem key={p} value={p}><span className="flex w-full items-center"><span className="truncate">{p}</span>{counts ? <Count n={counts.counts.get(p)} /> : null}</span></SelectItem>)}
      </SelectContent>
    </Select>
  )
}

/** The parts of a request the picker reads: the tasks list's post or the
 *  Task page's. */
export interface ProjectPickerPost { id: string; project?: string | null; node?: { peer?: string | null } | null }

/** Where an opened request belongs, and the way to move it (#2587): a
 *  searchable list of the projects the tasks name and No project, or a
 *  key typed in. The move is saved at once; the label changes in place. */
export function RequestProjectPicker({ post, projects }: { post: ProjectPickerPost; projects: string[] }) {
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [busy, setBusy] = useState(false)
  const typed = typedProjectKey(query)
  const current = post.project ?? null
  const list = current && !projects.includes(current) ? [current, ...projects] : projects
  const move = async (to: string | null) => {
    setOpen(false); setQuery("")
    if (to === current) return
    setBusy(true)
    try {
      await apiPost(REQUEST_PROJECT_URL, { id: post.id, project: to }, post.node?.peer)
      await Promise.all([qc.invalidateQueries({ queryKey: ["shell-tasks"] }), qc.invalidateQueries({ queryKey: ["task-thread"] })])
    } catch (e) {
      toast.error(`Could not move it: ${e instanceof Error ? e.message : "the computer did not answer"}`)
    } finally { setBusy(false) }
  }
  const check = (on: boolean) => <Icon name="check" className={cn("ml-auto size-3.5", !on && "invisible")} />
  return (
    <Popover open={open} onOpenChange={(v) => { setOpen(v); if (!v) setQuery("") }}>
      <Tip label="Move to a project">
        <PopoverTrigger asChild>
          <Button
            variant="ghost" size="xs" role="combobox" aria-expanded={open} aria-label={`Project: ${projectLabel(current)}. Move to a project`}
            data-shell="task-project" disabled={busy} className="max-w-[240px] gap-1 px-1.5 font-normal text-muted-foreground"
          >
            <Icon name="folder" className="size-3.5" />
            <span className={cn("truncate", current ? "font-mono text-[11px]" : "text-xs")}>{projectLabel(current)}</span>
            <Icon name="chevrons-up-down" className="size-3" />
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent align="start" className="w-[260px] p-0">
        <Command>
          <CommandInput placeholder="Search or type a project" value={query} onValueChange={setQuery} />
          <CommandList>
            {typed && !list.includes(typed) && (
              <CommandGroup forceMount>
                <CommandItem forceMount value={"move " + typed} onSelect={() => void move(typed)} className="font-mono text-xs">
                  <Icon name="plus" className="size-3.5" />Move to {typed}
                </CommandItem>
              </CommandGroup>
            )}
            {list.length ? (
              <CommandGroup>
                {list.map((p) => (
                  <CommandItem key={p} value={p} onSelect={() => void move(p)} className="font-mono text-xs">
                    <span className="truncate">{p}</span>{check(p === current)}
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
            {!query.trim() && (
              <>
                {list.length ? <CommandSeparator /> : null}
                <CommandGroup>
                  <CommandItem value={NO_PROJECT_LABEL} onSelect={() => void move(null)}>{NO_PROJECT_LABEL}{check(!current)}</CommandItem>
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

/** Where a task opens: an issue or PR on its forge, a request on its Task page. */
const taskLink = (p: TaskPost) =>
  p.forge ? { href: p.forge.url, target: "_blank", rel: "noreferrer" } : { href: taskHref(p.id, null, p.node?.peer) }

const KIND: Record<string, { icon: string; label: string }> = {
  issue: { icon: "circle-dot", label: "Issue" }, pr: { icon: "git-pull-request", label: "Pull request" }, request: { icon: "bot", label: "Request" },
}

/** What the task is: an issue, a pull request, or a request to an agent. */
function TaskKind({ post }: { post: TaskPost }) {
  const k = KIND[post.forge?.kind ?? "request"]
  return <Tip label={k.label}><span data-task-kind={post.forge?.kind ?? "request"} className="inline-flex text-muted-foreground"><Icon name={k.icon} className="size-3.5" /><span className="sr-only">{k.label}</span></span></Tip>
}

/** Who has it: an agent's display name ("Lina", #3189), else the id or
 *  forge login as it is. */
function TaskOwner({ id }: { id: string }) {
  const name = useAgentNameOf()(id)
  return name === id ? <span className="truncate">@{id}</span>
    : <Tip label={"@" + id}><span data-task-owner={id} className="truncate">{name}</span></Tip>
}

/** The stage an open request is in (#3466): its current plan step, red
 *  when blocked. Always shown, as the owner asked ("If there's an intermediate
 *  stage, that should be also visible on the page"); nothing without a plan. */
function TaskStage({ post }: { post: TaskPost }) {
  const words = isOpenState(post.state) ? stepStage(post.step) : ""
  if (!words) return null
  return (
    <span data-task-stage={post.step!.state} title={words} className={cn("truncate text-xs text-muted-foreground", post.step!.state === "blocked" && "text-err-ink")}>
      {words}
    </span>
  )
}

/** Open: any state but the closed ones (taskLane). */
const isOpenState = (state: string) => taskLane(state) !== "closed"

function TaskMeta({ post }: { post: TaskPost }) {
  return (
    <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      {post.owner ? <TaskOwner id={post.owner} /> : null}
      {post.project ? <span className="truncate font-mono text-[11px]">{post.project}{post.forge?.ref ?? ""}</span> : null}
      {post.updatedAt ? <span className="ml-auto shrink-0 tabular-nums">{shortAgo(post.updatedAt)}</span> : null}
    </span>
  )
}

/** One row per task, under its column's heading; empty columns left out.
 *  Each heading folds its rows (orca-design C22); Closed starts folded. */
export function TaskList({ posts }: { posts: TaskPost[] }) {
  return (
    <div data-tasks="list" className="flex flex-col gap-4">
      {tasksByLane(posts).filter((g) => g.posts.length).map(({ lane, posts: rows }) => (
        <Collapsible key={lane.id} defaultOpen={lane.id !== "closed"} asChild>
          <section aria-label={lane.label} data-lane={lane.id} className="group/lane">
          <h2 className="pb-1">
            <CollapsibleTrigger className="flex cursor-pointer items-center gap-2 rounded-sm px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground can-hover:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Icon name="chevron-right" className="size-3.5 group-data-[state=open]/lane:rotate-90" />
              {lane.label}<span className="rounded-full bg-muted px-1.5 text-[10px] tabular-nums">{rows.length}</span>
            </CollapsibleTrigger>
          </h2>
          <CollapsibleContent>
          <ul className="divide-y divide-border rounded-md border border-border">
            {rows.map((p) => (
              <li key={p.id}>
                <a {...taskLink(p)} data-task={p.id} className="flex items-center gap-3 px-3 py-2 can-hover:hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                  <StatusDot state={taskTone(p.state)} label={taskStateLabel(p.state)} />
                  <TaskKind post={p} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[13px]">{p.headline || p.id}</span>
                    <TaskStage post={p} />
                  </span>
                  <span className="hidden w-[40%] max-w-[280px] sm:flex"><TaskMeta post={p} /></span>
                </a>
              </li>
            ))}
          </ul>
          </CollapsibleContent>
          </section>
        </Collapsible>
      ))}
    </div>
  )
}

/** One column per state, every column shown; a card per task. */
export function TaskBoard({ posts }: { posts: TaskPost[] }) {
  return (
    <div data-tasks="kanban" className="flex min-h-0 gap-3 overflow-x-auto pb-2">
      {tasksByLane(posts).map(({ lane, posts: cards }) => (
        <section key={lane.id} aria-label={lane.label} data-lane={lane.id} className={cn("flex w-[260px] shrink-0 flex-col rounded-md border border-t-2 border-border", LANE_TOP[lane.tone])}>
          <h2 className="flex h-9 shrink-0 items-center gap-2 border-b border-border/70 pl-3 pr-2 text-[12px] font-semibold">
            {lane.label}<span className="rounded-full bg-muted px-1.5 py-0.5 text-[9px] font-normal tabular-nums text-muted-foreground">{cards.length}</span>
          </h2>
          <div className="flex flex-col gap-1.5 px-1.5 py-2">
            {cards.length === 0 ? (
              <p className="flex h-20 items-center justify-center rounded-md border border-dashed border-border/70 text-[11px] text-muted-foreground">Empty</p>
            ) : cards.map((p) => (
              <a key={p.id} {...taskLink(p)} data-task={p.id} className="flex flex-col gap-1.5 rounded-md border border-border bg-background px-2.5 py-2 shadow-xs can-hover:hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className="flex items-start gap-1.5"><span className="mt-0.5"><TaskKind post={p} /></span><span className="line-clamp-2 text-[13px]">{p.headline || p.id}</span></span>
                <TaskStage post={p} />
                {lane.id === "closed" && p.state !== "done" ? <Badge variant="outline" className="self-start text-[11px]">{taskStateLabel(p.state)}</Badge> : null}
                <TaskMeta post={p} />
              </a>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

export interface TasksBodyProps {
  view: TasksView
  posts?: TaskPost[]
  /** Why the last read failed. With no tasks yet it fills the pane; with
   *  tasks already shown it is one line above them, and they stay. */
  error?: string | null
  /** Projects the forges could not be read for, said above the tasks. */
  notice?: string | null
  onRetry?: () => void
  /** The project picked in the filter; its tasks only are shown. */
  project?: string | null
  /** The agent picked in the filter (#3189); its tasks only are shown. */
  by?: string | null
}

/** One quiet line above the tasks: a failed read (with Try again), or the
 *  projects not read. The tasks below are the last ones read. */
function TasksNotice({ error, notice, onRetry }: Pick<TasksBodyProps, "error" | "notice" | "onRetry">) {
  if (!error && !notice) return null
  return (
    <div data-tasks="notice" className="mb-3 flex flex-col gap-1 text-xs">
      {error ? (
        <p role="alert" className="flex items-center gap-2 text-err-ink">
          <Icon name="circle-alert" className="size-3.5" />
          <span className="min-w-0 flex-1 truncate">Could not refresh: {error}. Showing the last tasks read.</span>
          <Button size="xs" variant="ghost" onClick={onRetry}>Try again</Button>
        </p>
      ) : null}
      {notice ? <p role="status" className="truncate text-muted-foreground" title={notice}>{notice}</p> : null}
    </div>
  )
}

/** Loading, error, empty, or the tasks in the chosen view. */
export function TasksBody({ view, posts, error, notice, onRetry, project = null, by = null }: TasksBodyProps) {
  if (error && !posts) {
    return (
      <EmptyState title="Could not read the tasks" action={<Button size="sm" variant="outline" onClick={onRetry}>Try again</Button>}>
        <span role="alert">{error}</span>
      </EmptyState>
    )
  }
  if (!posts) return <div className="flex flex-col gap-2"><Skeleton className="h-8 w-full" /><Skeleton className="h-8 w-full" /><Skeleton className="h-8 w-2/3" /></div>
  const shown = itemsBy(tasksOfProject(posts, project), by, taskOwner)
  const body = by && shown.length === 0 ? (
    <EmptyState title="No tasks for this agent" action={<a className={buttonVariants({ variant: "outline", size: "sm" })} href={tasksHref(project)}>Everyone</a>}>
      No open issue or PR{project ? " in this project" : ""}, and no request in the last 7 days. Pick another agent, or everyone.
    </EmptyState>
  ) : project && shown.length === 0 ? (
    <EmptyState title={project === NO_PROJECT ? "Every task has a project" : `No tasks in ${project}`} action={<a className={buttonVariants({ variant: "outline", size: "sm" })} href={taskHref()}>All projects</a>}>
      No open issue or PR, and no request in the last 7 days. Pick another project, or all of them.
    </EmptyState>
  ) : posts.length === 0 ? (
    <EmptyState title="No tasks" action={<a className={buttonVariants({ variant: "outline", size: "sm" })} href={buildHash({ page: "home" })}>Ask an agent</a>}>
      Open issues and PRs of your repositories, and requests you give an agent, show here.
    </EmptyState>
  ) : view === "kanban" ? <TaskBoard posts={shown} /> : <TaskList posts={shown} />
  return <><TasksNotice error={error} notice={notice} onRetry={onRetry} />{body}</>
}

const errText = (e: unknown) => (e instanceof Error ? e.message : "the computer did not answer")

/** An old in-pane address of a request (`#page=home&pane=tasks&open=<id>`)
 *  goes to its Task page (R18), on the node the requests read names; it
 *  takes the old address's place in the history, so Back skips it. */
export function openedTaskHash(open: string, posts?: TaskPost[]): string {
  return taskHref(open, null, posts?.find((p) => p.id === open)?.node?.peer)
}

/** The pane: reads the tasks (again while a node is still checking) and
 *  draws the list or the board. A request opens on its Task page. */
export function TasksPane({ view, onView, open, project = null, by = null, phoneBar }: {
  view: TasksView; onView: (v: TasksView) => void; open: string | null; project?: string | null; by?: string | null; phoneBar?: ReactNode
}) {
  const nameOf = useAgentNameOf()
  const list = useQuery({
    queryKey: ["shell-tasks"],
    queryFn: () => apiGet<TasksReply>(TASKS_URL),
    refetchInterval: (q) => ((q.state.data as TasksReply | undefined)?.pending ? 2000 : 30_000),
  })
  const forge = useQuery({
    queryKey: ["shell-tasks-forge"],
    queryFn: () => apiGet<ForgeTasksReply>(FORGE_TASKS_URL),
    refetchInterval: (q) => ((q.state.data as ForgeTasksReply | undefined)?.pending ? 2000 : 30_000),
  })
  // An old address waits for the requests read only (it names the node).
  const requestsRead = !list.isPending
  useEffect(() => {
    if (open && requestsRead) location.replace(openedTaskHash(open, taskPosts(list.data)))
  }, [open, requestsRead]) // eslint-disable-line react-hooks/exhaustive-deps
  // Drawn once both reads have settled, and while either has data; a
  // refetch that fails keeps the data (react-query) and says why above it.
  const settled = !list.isPending && !forge.isPending
  const posts = settled && (list.data || forge.data) ? mergeTasks(taskPosts(list.data), forgePosts(forge.data)) : undefined
  const errors = [list.isError ? "requests: " + errText(list.error) : null, forge.isError ? "issues and PRs: " + errText(forge.error) : null].filter(Boolean)
  const error = errors.length ? errors.join("; ") : null
  const retry = () => { if (list.isError) void list.refetch(); if (forge.isError) void forge.refetch() }
  // Each filter counts within the other's pick (orca-design: counts follow
  // the active filters).
  const inProject = posts ? tasksOfProject(posts, project) : undefined
  return (
    <section aria-label="Tasks" data-shell="tasks" className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        {phoneBar}
        <h1 className="truncate text-sm font-medium">Tasks</h1>
        {!open && inProject ? <span className="text-xs tabular-nums text-muted-foreground">{itemsBy(inProject, by, taskOwner).length}</span> : null}
        {!open && posts && inProject ? <>
          <AgentFilter counts={countsBy(inProject, taskOwner)} by={by} nameOf={nameOf} onPick={(v) => navigate({ page: "home", pane: "tasks", project, by: v })} className="ml-auto" />
          <TasksProjectFilter projects={taskProjects(posts)} project={project} counts={taskProjectCounts(itemsBy(posts, by, taskOwner))} by={by} />
        </> : null}
        {!open ? <TasksViewSwitch view={view} onView={onView} compact className={cn("w-[64px] md:hidden", posts ? "" : "ml-auto")} /> : null}
      </header>
      <div className={cn("min-h-0 flex-1 overflow-y-auto px-4 py-4", view === "kanban" && !open ? "" : "mx-auto w-full max-w-[784px]")}>
        {open ? <Skeleton aria-label="Opening the task" className="h-16 w-full" />
          : <TasksBody view={view} posts={posts} project={project} by={by} error={error} notice={forgeUnread(forge.data)} onRetry={retry} />}
      </div>
    </section>
  )
}
