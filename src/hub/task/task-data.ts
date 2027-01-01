// --- One Task page per request, as data (#2101 T1) ---
//
// The merged Task page replaces the old post page (`#post=<id>`) and, with
// T2's run section, the old run page (`#page=task&task=…`). It reads what the
// old post page read: one request and its timeline from
// `GET /api/admin/wall/thread?id=<req>` (src/daemon/wall-api.ts), sent to
// the mesh node that keeps it (`X-Agentx-Peer`). Its writes are the old
// post page's: comment, call, Space, hand off, done, drop, run on.
//
// Plain data and pure functions, so the tests check them without a browser
// (test/hub-task-data.test.ts).
import { fdState, fdStates } from "../../daemon/ui/pages/wall-feed-model"
import { HubApiError, apiFetch } from "../api"
import { TASK_PAGE, taskHash } from "./old-links"
import { currentStep, stepStage } from "../tasks"
import { guessWords, NO_ESTIMATE } from "../../requests/due-words"

/** The page's `#page=` id (#2101 T3: the old run page's), in old-links.ts,
 *  which the daemon reads too. */
export { TASK_PAGE }

/** What the address names: a request (`id=`), or a run whose request is
 *  looked up (`task=`, with its `agent`), the node that keeps it, and the
 *  run opened in place. */
export interface TaskAddress { id: string | null; task: string | null; agent: string | null; peer: string | null; run: string | null }

/** The old run page's address reads the same (#2101 T3): its `node` is the
 *  peer, and the run it names opens. */
export function taskAddress(params: URLSearchParams): TaskAddress {
  const get = (k: string) => params.get(k) || null
  const task = get("task")
  return { id: get("id"), task, agent: get("agent"), peer: get("peer") || get("node"), run: get("run") || task }
}

/** The Task page of a request; `peer` when a mesh node keeps it. */
export function taskPageHref(id: string, opts: { peer?: string | null; run?: string | null } = {}): string {
  return taskHash({ id, peer: opts.peer, run: opts.run })
}

/** Why the request did not load: the node has no such request ("missing",
 *  the page's not-found state), or the read failed (Retry). */
export function taskLoadError(err: unknown): "missing" | "failed" {
  return err instanceof HubApiError && err.status === 404 && !/^unknown peer/.test(err.message) ? "missing" : "failed"
}

/** Where the request is read: by its id, or by a run of it, with the
 *  run's agent so the node finds it from its run id too (#2777). */
export function taskThreadPath(a: Pick<TaskAddress, "id" | "task"> & { agent?: string | null }): string | null {
  if (a.id) return "/api/admin/wall/thread?id=" + encodeURIComponent(a.id)
  if (a.task) return "/api/admin/wall/thread?task=" + encodeURIComponent(a.task) + (a.agent ? "&agent=" + encodeURIComponent(a.agent) : "")
  return null
}

/** The page's read of its request, as one react-query entry: the page's
 *  useQuery and the read the /hub document started (early.ts, main.tsx)
 *  share its key. */
export function taskThreadQuery(path: string | null, peer: string | null) {
  return {
    queryKey: ["task-thread", path, peer] as const,
    queryFn: () => apiFetch<TaskThreadReply>(path!, { headers: peer ? { "X-Agentx-Peer": peer } : {} }),
  }
}

// --- The reply (the parts of WallPost, WallPlanStep and WallEvent drawn) ---

export interface TaskNode { name?: string; peer?: string | null; daemonUrl?: string | null }

export interface TaskOwnerCard {
  id: string; title: string; ask: string; recommend: string; silence: string
  expiresAt: number; raisedBy: string; createdAt: number; source: string | null; choices: string[]; draft: string | null
}

export interface TaskPost {
  id: string
  state: string
  headline: string
  need?: string
  owner: string
  askedBy?: string | null
  group?: { channel: string; chatId: string } | null
  project?: string | null
  goal?: { id: string; title: string } | null
  home?: { kind: string; link: string } | null
  mergeRef?: string | null
  runOn?: string | null
  createdAt: number
  lastMoveAt?: number
  updatedAt?: number
  closedAt?: number | null
  evidence?: string | null
  /** Why it was declined or dropped. */
  closeReason?: string | null
  /** The last ended run, when it failed. */
  lastFailure?: { taskId: string; agentId: string | null; error: string; at: number } | null
  blocked?: { who: string; why: string; since: number } | null
  estimateMinutes?: number | null
  runMs?: number
  runs?: number
  failedRuns?: number
  timeFlag?: string | null
  forgeState?: { provider: string; state: string; closedBy?: string | null; mismatch?: string | null } | null
  comments?: { url: string; at: number; agentId?: string | null }[]
  lastRun?: { taskId: string; agentId: string } | null
  result?: { text: string; at: number; from: "reply" | "close"; taskId: string | null; agentId: string | null } | null
  ownerCards?: TaskOwnerCard[]
  qa?: { verdict: string; by: string; at: number; note?: string } | null
  awaitingQa?: boolean
  loop?: { promise?: boolean; owedTo?: string | null; dueAt?: number | null; dueBy?: string | null; guess?: boolean; history?: DueEntry[]; check?: string | null; verifyState?: string | null; verifyDetail?: string | null } | null
  standing?: string | null
  /** The last version the owner approved, or was shown (#3727). */
  resumedFrom?: { text: string; versions: { text: string; link: string }[] } | null
  node?: TaskNode | null
}

export interface TaskPlanStep {
  idx: number; name: string; agentId: string; state: string; doneWhen: string
  evidence: string | null; note: string | null; updatedAt: number
}

export interface TaskEvent {
  at: number
  kind: string
  who: string | null
  text: string
  status?: string | null
  ref?: string
  mentions?: string[]
  ids?: string[]
  durationMs?: number | null
  route?: { from: string; to: string }
}

export interface TaskThreadReply { node?: string; post?: TaskPost | null; events?: TaskEvent[]; plan?: TaskPlanStep[] }

/** The read, with the node it came from. */
export interface TaskRead { post: TaskPost; events: TaskEvent[]; plan: TaskPlanStep[] }

/** The reply as the page draws it: the node named on the post, empty lists
 *  for an older node that sends none. Null: no request (a run nobody tracks). */
export function taskRead(reply: TaskThreadReply | null | undefined, peer: string | null): TaskRead | null {
  const post = reply?.post
  if (!post || !post.id) return null
  const node: TaskNode = { ...(post.node ?? {}), name: post.node?.name ?? reply?.node, peer: post.node?.peer ?? peer }
  return { post: { ...post, node }, events: Array.isArray(reply?.events) ? reply!.events : [], plan: Array.isArray(reply?.plan) ? reply!.plan : [] }
}

// --- Where it stands ---

const OPEN = ["in_progress", "waiting_owner", "waiting_other", "needs_attention"]
export const isOpen = (state: string) => OPEN.includes(state)

const waitsOnOwner = (p: TaskPost) => p.state === "waiting_owner" || (p.ownerCards ?? []).length > 0
const waitsOnSomeone = (p: TaskPost) => isOpen(p.state) && (waitsOnOwner(p) || p.state === "waiting_other" || !!p.blocked)

/** "1 h 20 min", "45 min". */
export function hm(minutes: number): string {
  const h = Math.floor(minutes / 60), m = minutes % 60
  return h ? h + " h" + (m ? " " + m + " min" : "") : m + " min"
}
const mins = (ms?: number) => Math.round((ms || 0) / 60000)

/** "5m", "3h", "2d": how long ago, short (orca-design C17). A time ahead is "in 2d". */
export function shortAgo(at: number, now = Date.now()): string {
  if (at - now >= 60_000) return "in " + shortAgo(now - (at - now), now)
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return "now"
  if (s < 3600) return Math.floor(s / 60) + "m"
  if (s < 86400) return Math.floor(s / 3600) + "h"
  return Math.floor(s / 86400) + "d"
}

/** Who an open request waits on: the blocker, you, or the agent of the
 *  plan's current step. */
export function waitsOn(p: TaskPost, plan: TaskPlanStep[]): string {
  if (p.blocked) return p.blocked.who
  if (waitsOnOwner(p)) return "you"
  const step = plan.find((s) => s.state === "active" || s.state === "blocked")
  return step ? "@" + step.agentId : "another agent"
}

export type StageName = "Asked" | "Working" | "Waits" | "Done" | string
export type StageMark = "done" | "now" | "wait" | "end" | "todo"
export interface Stage { name: StageName; detail: string; mark: StageMark }

/** Asked → Working → Waits (only while it waits) → Done, each with when or
 *  how long: the old post page's strip (wall.client.ts progressHtml). */
export function taskStages(p: TaskPost, plan: TaskPlanStep[], now = Date.now()): Stage[] {
  const open = isOpen(p.state), waits = waitsOnSomeone(p), runs = p.runs || 0
  // Open and never run: it still stands at Asked.
  const asked = open && !waits && !runs
  const ago = (at: number) => { const a = shortAgo(at, now); return a === "now" ? "now" : a + " ago" }
  const stages: Stage[] = [
    { name: "Asked", detail: ago(p.createdAt), mark: asked ? "now" : "done" },
    {
      name: "Working",
      detail: runs ? runs + (runs === 1 ? " run" : " runs") + (p.runMs ? ", " + mins(p.runMs) + " min" : "") : "not picked up yet",
      mark: !open || waits ? (runs ? "done" : "todo") : asked ? "todo" : "now",
    },
  ]
  if (waits) stages.push({ name: "Waits", detail: "on " + waitsOn(p, plan) + (p.blocked ? " for " + shortAgo(p.blocked.since, now) : ""), mark: "wait" })
  stages.push({
    name: open ? "Done" : closedWord(p),
    detail: [p.closedAt ? ago(p.closedAt) : p.estimateMinutes ? "estimate " + hm(p.estimateMinutes) : "", cancelReason(p)].filter(Boolean).join(" · "),
    mark: open ? "todo" : p.state === "done" ? "done" : "end",
  })
  return stages
}

/** How a closed request ended, in the feed's words: "Done" or "Cancelled"
 *  (declined and dropped alike, #2557). */
const closedWord = (p: TaskPost) => fdStates()[fdState(p, false)].word

/** Why a declined or dropped request was cancelled, on one line; "" when it
 *  was not, or nobody said. */
export function cancelReason(p: TaskPost): string {
  return isOpen(p.state) || p.state === "done" ? "" : (p.closeReason || "").replace(/\s+/g, " ").trim()
}

/** One amber line under the strip: why it waits. Empty: it does not. */
export function waitReason(p: TaskPost): string {
  if (!isOpen(p.state)) return ""
  if (p.blocked) return "Waits on " + p.blocked.who + ": " + p.blocked.why
  const c = (p.ownerCards ?? [])[0]
  if (c) return "Waits on you: " + c.title
  if (p.state === "waiting_owner") return "Waits on you"
  if (p.forgeState?.mismatch === "forge-closed") return forgeName(p.forgeState.provider) + " says " + p.forgeState.state + ". Do not pick it up."
  return ""
}

const forgeName = (provider: string) => (provider === "github" ? "GitHub" : "GitLab")

/** One due time written for a request, as the daemon keeps it (due-record.ts). */
export interface DueEntry { setAt: number | null; dueAt: number | null; by: string | null; guess: boolean; applied: boolean }

/** When it is due, short: "due in 3h", "due now", "2h late". A time its doer
 *  did not write is a guess, named with its author; a promise with no time
 *  says so (#3340). Closed, or no promise and no time: "". */
export function dueWord(p: TaskPost, now = Date.now(), nameOf: (id: string) => string = (id) => id): string {
  const at = p.loop?.dueAt
  if (!isOpen(p.state)) return ""
  if (!at) return p.loop?.promise ? NO_ESTIMATE : ""
  if (p.loop?.guess) {
    const by = p.loop.dueBy
    return guessWords(Math.abs(at - now) < 60_000 ? "now" : at > now ? "in " + shortAgo(now, at) : shortAgo(at, now) + " ago", by ? nameOf(by) : null)
  }
  if (Math.abs(at - now) < 60_000) return "due now"
  return at > now ? "due in " + shortAgo(now, at) : shortAgo(at, now) + " late"
}

/** What follows the state on the status line under the title (#2101 R18):
 *  why it was cancelled · due · owner, the owner by display name only
 *  (#2557 W5). The state itself is the feed's StateLabel. */
export function statusLine(p: TaskPost, ownerName: string, now = Date.now(), nameOf?: (id: string) => string): { text: string; late?: boolean }[] {
  const due = dueWord(p, now, nameOf)
  return [{ text: cancelReason(p) }, { text: due, late: due.endsWith("late") }, { text: ownerName }].filter((x) => x.text)
}

/** The title: the written headline, else "Untitled request from <owner>",
 *  never the id (#2557 W2, W6). `untitled` tells the page to mute it. */
export function taskTitle(p: Pick<TaskPost, "headline">, ownerName: string): { text: string; untitled: boolean } {
  const h = (p.headline || "").trim()
  return h ? { text: h, untitled: false } : { text: "Untitled request from " + ownerName, untitled: true }
}

/** The second line: the stage it is in and who holds it (#2557 W3, #3466).
 *  With a plan, its current step in the Tasks list's words (stepStage),
 *  shown while it waits too, so the page and the list agree; without one,
 *  the owner at work. "" when closed, or when it has no plan and the wait
 *  line (waitReason) already says who holds it. */
export function nextStepLine(p: TaskPost, plan: TaskPlanStep[], nameOf: (id: string) => string): string {
  if (!isOpen(p.state)) return ""
  const s = currentStep(plan)
  if (s) return stepStage(s) + (s.n <= s.of ? " · " + nameOf(s.agentId || p.owner) : "")
  if (waitReason(p)) return ""
  return p.state === "in_progress" ? "Next: " + nameOf(p.owner) + " works on it" : ""
}

// --- The side panel's tabs (#2101 R18: R17's right column, a sheet on the phone) ---

export type TaskTab = "run" | "flow" | "plan" | "result" | "facts" | "links"

/** The tabs that have something, in order, and the one open first. Run
 *  (the run's artifacts, then the request's other runs) comes first and
 *  opens first once the request has a run: The owner 2026-11-30, the side panel
 *  of a job shows its run's artifacts and its earlier runs, as it used to.
 *  Without a run: the result, else the plan, else the facts. Facts is
 *  always there. `runs` counts every run of the request, the live one too. */
export function taskTabs(read: Pick<TaskRead, "post" | "plan">, runs: number, links: number): { tabs: TaskTab[]; first: TaskTab } {
  const tabs: TaskTab[] = []
  // Flow: how the run in view spent its tokens, time and cost (#3138).
  if (runs) tabs.push("run", "flow")
  if (read.plan.length) tabs.push("plan")
  if (read.post.result) tabs.push("result")
  tabs.push("facts")
  if (links) tabs.push("links")
  const first = runs ? "run" : tabs.includes("result") ? "result" : tabs[0]
  return { tabs, first }
}

// --- The facts ---

const LOOP_CHECK: Record<string, string> = {
  verified: "check met", unverified: "check could not say", failed: "check not met",
  held: "check met, held after a mismatch", proof_missing: "check met, waits for proof links",
}

/** `note`: words after the time. `more`: rows that open on a click.
 *  `copy`: an id, drawn in mono with a Copy button (#2557 W6).
 *  `agent`: the agent id behind a display name in `value`, for its tooltip (W5). */
export interface Fact { label: string; value: string; at?: number; mono?: boolean; copy?: boolean; agent?: string; note?: string; more?: { summary: string; rows: { at: number | null; text: string }[] } }

/** The times written for it, newest first, closed until asked for. Left out
 *  when the current time is the only one. */
function dueHistoryFact(history: DueEntry[] | undefined, nameOf: (id: string) => string): Fact | null {
  if (!history || history.length < 2) return null
  const rows = [...history].reverse().map((h) => ({
    at: h.dueAt,
    text: (h.dueAt === null ? "taken away by " : h.guess ? "a guess by " : "set by ") + (h.by ? nameOf(h.by) : "an author not recorded"),
  }))
  return { label: "Due time history", value: "", more: { summary: rows.length + " times written", rows } }
}

/** Who asked, where, the times and the estimate, as label and value pairs;
 *  rows with nothing to say are left out. `at` marks a time to draw.
 *  Agents show by `nameOf`, their id kept for the tooltip; a value that is
 *  not a known agent (a person, `owner`) shows as it is (#2557 W5). */
export function taskFacts(p: TaskPost, nameOf: (id: string) => string = (id) => id): Fact[] {
  const loop = p.loop
  const who = (id: string) => ({ value: nameOf(id), ...(nameOf(id) !== id ? { agent: id } : {}) })
  const qaBy = p.qa ? who(p.qa.by) : null
  const rows: (Fact | null)[] = [
    p.askedBy ? { label: "Asked by", ...who(p.askedBy) } : null,
    p.group ? { label: "Chat", value: p.group.channel + " · " + p.group.chatId, mono: true, copy: true } : null,
    p.project ? { label: "Project", value: p.project, mono: true } : null,
    p.goal ? { label: "Goal", value: p.goal.title } : null,
    loop?.promise && loop.owedTo ? { label: "Promised to", ...(loop.owedTo === "owner" ? { value: "you" } : who(loop.owedTo)) } : null,
    loop?.dueAt && loop.guess ? { label: "Due", value: "", at: loop.dueAt, note: "a guess by " + (loop.dueBy ? nameOf(loop.dueBy) : "an author not recorded") + "; " + NO_ESTIMATE }
      : loop?.dueAt ? { label: "Due", value: "", at: loop.dueAt }
      : loop?.promise ? { label: "Due", value: NO_ESTIMATE } : null,
    dueHistoryFact(loop?.history, nameOf),
    loop?.check ? { label: "Closes when", value: loop.check + (loop.verifyState ? " (" + (LOOP_CHECK[loop.verifyState] ?? loop.verifyState) + (loop.verifyDetail ? ": " + loop.verifyDetail : "") + ")" : "") } : null,
    p.standing ? { label: "Standing order", value: p.standing } : null,
    { label: "Opened", value: "", at: p.createdAt },
    p.lastMoveAt ? { label: "Last move", value: "", at: p.lastMoveAt } : null,
    p.closedAt ? { label: "Closed", value: "", at: p.closedAt } : null,
    { label: "Time", value: (p.runMs ? mins(p.runMs) + " min of runs" : "No runs yet") + (p.estimateMinutes ? " against " + hm(p.estimateMinutes) : "") },
    p.qa || p.awaitingQa ? { label: "QA", value: p.qa ? p.qa.verdict.toUpperCase() + " by " + qaBy!.value + (p.qa.note ? ": " + p.qa.note : "") + (p.awaitingQa ? " (new verdict asked)" : "") : "Awaiting sign-off", ...(qaBy?.agent ? { agent: qaBy.agent } : {}) } : null,
    p.node?.name ? { label: "Machine", value: p.node.name, mono: true } : null,
    { label: "Request", value: p.id, mono: true, copy: true },
  ]
  return rows.filter((r): r is Fact => !!r)
}

/** Warnings worth a line of their own: time, and the forge disagreeing. */
export function taskFlags(p: TaskPost): string[] {
  const out: string[] = []
  if (p.timeFlag) out.push("Time: " + p.timeFlag)
  const f = p.forgeState
  if (f?.mismatch === "forge-closed") out.push(forgeName(f.provider) + " says " + f.state + (f.closedBy ? " by " + f.closedBy : "") + ", but this request is still open. Do not pick it up.")
  if (f?.mismatch === "forge-open") out.push(forgeName(f.provider) + " says open, but this request is " + closedWord(p).toLowerCase() + ". Close it there or reopen it here.")
  return out
}

// --- Links out ---

export interface TaskLink { kind: "home" | "proof" | "comment" | "run"; label: string; href: string | null; title?: string }

const web = (s: string) => /^https?:\/\//.test(s)

/** Its home (issue or PR), its proof and the comments agents posted there. */
export function taskLinks(p: TaskPost): TaskLink[] {
  const out: TaskLink[] = []
  if (p.home) out.push({ kind: "home", label: p.home.link.replace(/^https?:\/\//, ""), href: web(p.home.link) ? p.home.link : null, title: "Home: " + p.home.link })
  if (p.evidence) out.push({ kind: "proof", label: web(p.evidence) ? "Proof" : "Proof: " + p.evidence, href: web(p.evidence) ? p.evidence : null })
  for (const c of (p.comments ?? []).slice(0, 3)) {
    if (web(c.url)) out.push({ kind: "comment", label: "Comment" + (c.agentId ? " by " + c.agentId : ""), href: c.url, title: new Date(c.at).toISOString() })
  }
  return out
}

// --- The thread ---

/** Repeats in a row (same kind, author, status and words) fold into one
 *  line with a count, as on the old page. */
export function foldEvents(events: TaskEvent[]): { event: TaskEvent; count: number; items: TaskEvent[] }[] {
  const out: { sig: string; event: TaskEvent; count: number; items: TaskEvent[] }[] = []
  for (const e of events) {
    const sig = e.kind + "|" + (e.who ?? "") + "|" + (e.status ?? "") + "|" + e.text
    const last = out[out.length - 1]
    if (last && last.sig === sig) { last.items.push(e); last.count++ } else out.push({ sig, event: e, count: 1, items: [e] })
  }
  return out.map(({ event, count, items }) => ({ event, count, items }))
}

export const EVENT_WORD: Record<string, string> = {
  asked: "Asked", run: "Run", handoff: "Hand-off", home: "Home", link: "Link", comment: "Comment",
  plan: "Plan", waiting: "Waiting", attention: "Attention", closed: "Closed",
}

export const eventFailed = (e: TaskEvent) => e.status === "error" || e.status === "timeout" || e.status === "failed"

// --- Actions ---

export type CloseKind = "handoff" | "done" | "drop"

/** The confirm line for Hand off, Done and Drop (wall-close.client.ts). */
export function closeConfirmText(kind: CloseKind, title: string, agentName: string, said: boolean): string {
  const t = "“" + title + "”"
  const lead = kind === "handoff" ? "Hand " + t + " to " + agentName + "." : kind === "done" ? "Close " + t + " as done." : "Drop " + t + "."
  return lead + (said ? " Your note goes with it." : "") + " It cannot be taken back."
}

/** The note field's label in the confirm: what the note becomes on the
 *  request (handoff note, done evidence, drop reason; closeCall). */
export function closeNoteLabel(kind: CloseKind): string {
  return kind === "handoff" ? "Note for the new owner (optional)" : kind === "done" ? "Proof or note (optional)" : "Why drop it (optional)"
}

/** The call each one makes, sent to the node that keeps the request. */
export function closeCall(kind: CloseKind, id: string, agentId: string, text: string): { path: string; body: Record<string, string> } {
  if (kind === "handoff") return { path: "/api/admin/wall/request/handoff", body: { id, agentId, note: text } }
  return { path: "/api/admin/wall/request/close", body: kind === "done" ? { id, action: "done", evidence: text } : { id, action: "drop", reason: text } }
}

export interface LiveAgent { id: string; name?: string; runningTasks?: { id: string; traceId?: string; channel?: string }[] }
/** A run a Pause (stop signal) stopped, with its resume plan (board-dashboard.ts stoppedTasks). */
export interface LiveStopped { id: string; agentId?: string; state: string; resumable: boolean }
export interface LiveNode { name: string; url?: string; agents?: LiveAgent[]; stoppedTasks?: LiveStopped[] }
export interface LiveSnapshot { nodes?: LiveNode[] }

/** The agents a request can be handed to: those on the node that keeps it
 *  (the first node, this one, for a local request). */
export function nodeAgents(live: LiveSnapshot | undefined, node: TaskNode | null | undefined): LiveAgent[] {
  const nodes = live?.nodes ?? []
  const hit = node?.peer ? nodes.find((n) => n.name === node.name) : nodes[0]
  return hit?.agents ?? []
}

/** Every agent on every node once, for the Space picker and @mentions; the
 *  peer is set for an agent off this node. */
export function allAgents(live: LiveSnapshot | undefined): (LiveAgent & { peer: string | null })[] {
  const seen = new Set<string>()
  const out: (LiveAgent & { peer: string | null })[] = []
  ;(live?.nodes ?? []).forEach((n, i) => (n.agents ?? []).forEach((a) => {
    if (seen.has(a.id)) return
    seen.add(a.id)
    out.push({ ...a, peer: i === 0 ? null : n.url ?? null })
  }))
  return out
}

/** The agents a comment names with @ (id or name, a name of several words
 *  too), in the order they appear, the owner left out (wall-live.client.ts). */
export function mentionedAgents<A extends { id: string; name?: string }>(text: string, agents: A[], except: string): A[] {
  const low = text.toLowerCase()
  // It must end at a word boundary: @far does not name "farm", "a@far" is no mention.
  const at = (s?: string) => {
    if (!s) return -1
    const tag = "@" + s.toLowerCase()
    for (let i = low.indexOf(tag); i !== -1; i = low.indexOf(tag, i + 1)) {
      const after = low.slice(i + tag.length)
      if ((i === 0 || !/[a-z0-9_]/.test(low.charAt(i - 1))) && !/^([a-z0-9_-]|[.:][a-z0-9_])/.test(after)) return i
    }
    return -1
  }
  return agents
    .filter((a) => a.id !== except)
    .map((a) => ({ a, pos: Math.min(...[at(a.id), at(a.name)].map((x) => (x < 0 ? Infinity : x))) }))
    .filter((x) => x.pos !== Infinity)
    .sort((x, y) => x.pos - y.pos)
    .map((x) => x.a)
}

/** The post a mentioned agent gets (same words as the old page). */
export function mentionText(hubName: string, p: Pick<TaskPost, "id" | "owner" | "headline">, comment: string): string {
  return "The owner mentioned you in a comment on " + hubName + " post " + p.id + " by @" + p.owner + ": \"" + (p.headline || p.id) + "\".\n\nTheir comment:\n" + comment
}
