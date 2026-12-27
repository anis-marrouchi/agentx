// --- The simple shell, #page=home (#2226 S3) ---
//
// Three columns, as #2226 lays them out: the side menu on the left
// (shell/SideMenu.tsx, the approved orca mock of #2101; its items from
// shell.ts, so it follows Settings › Layout), the chat with the agent in
// view in the centre, and the right column's tabs (Run artifacts, Project,
// Workspace for the chat in view, shell/FilesPanel.tsx, #2455; the issue
// leaves the other tabs for a follow-up). At 641-1180 px the menu is an
// icon rail and Files a Sheet; on a phone the chat takes the screen and
// the menu and the tabs open as Sheets from its bar. ⌘K puts the cursor
// in the menu's search, opening the menu first where it is folded away.
//
// The shell covers the old Hub's frame while it is open. Tasks (S4) opens
// in the centre, as List or Kanban (ShellTasks.tsx), with the switch at the
// foot of the side menu, as the issue places it. Automations and Waiting on
// you (S5) open in the centre too (ShellAutomations.tsx, ShellWaiting.tsx).
// Every other item is a link to today's page, which the old Hub draws.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from "react"
import { apiGet, apiPost } from "../api"
import { readBoot } from "../boot"
import type { HubPageProps } from "../registry"
import { navigate } from "../router"
import { SHELL_PAGE, currentLayout, hubFeedHref, opensOnChat } from "../shell"
import { SideMenu, SideRail, type SideMenuProps } from "../shell/SideMenu"
import { Composer, sayAnswer, type ComposerSend } from "../shell/Composer"
import { useCanRecord } from "../shell/Mic"
import { FilesPanel } from "../shell/FilesPanel"
import { AgentQuestions, rowsWithout, useAgentQuestions } from "../shell/AgentQuestions"
import { AnswerSendContext } from "../shell/answer-send"
import { liveAnswer, storedAnswer, useTaskStream } from "../shell/chat-stream"
import { AgentTurn, type TurnWork } from "../shell/AgentTurn"
import { cfParseLive, type CfLive, type CfStep } from "@/daemon/ui/pages/wall-chat-fold"
import { answerMarker } from "../ask"
import { hubAgentsUrl, idleModel, readMenuRail, saveMenuRail, shellShortcut, type HaAsk, type HaModel, type HaRow } from "../shell/menu"
import { LatestConversation } from "../shell/LatestConversation"
import { SpokenHead, SpokenTurn, useSpokenTurns } from "../shell/SpokenTurns"
import { mergeByTime } from "../shell/voice-thread"
import { AgentSwitch, answeringAgent, useAgentPictures } from "../shell/AgentSwitch"
import { PanelGrip, useHistoryNav, useShellPanels, useViewport } from "../shell/PanelGrip"
import { shellPanelRange, shellWidths, type HubPanelId } from "../shell/panels"
import { callNote } from "@/calls/call-note"
import { recapFallback } from "@/daemon/assistant-recap"
import { rowOpens, runHref } from "../shell/latest"
import { readTasksView, saveTasksView, shellPane, type TasksView } from "../tasks"
import { WAITING_URL, waitingCount, waitingList, type WaitingReply } from "../waiting"
import { MENU_API, MENU_QUERY_KEY, type MenuReply } from "../settings/menu-model"
import { TasksPane } from "./ShellTasks"
import { AutomationsPane } from "./ShellAutomations"
import { WaitingPane } from "./ShellWaiting"
import { ProjectsPane } from "./ShellProjects"
import { ActivityPane } from "./ShellActivity"
import { MobilePane } from "./ShellMobile"
import { WorkflowsPane } from "./ShellWorkflows"
import { OrgPane } from "./ShellOrg"
import { WikiPane } from "./ShellWiki"
import { SessionsPane } from "./ShellSessions"
import { UsagePane } from "./ShellUsage"
import { IdeasPane } from "./ShellIdeas"
import { QueuePane } from "./ShellQueue"
import { IDEAS_QUERY_KEY, IDEAS_URL, openIdeas, type IdeasReply } from "../ideas"
import { useOpenIncidents } from "../IncidentToasts"
import { LocalSessionPane } from "./ShellLocalSession"
import { TalksPane } from "./ShellTalks"
import { LocalSessionsGroup, useLocalSessions } from "../shell/LocalSessions"
import type { LocalRow } from "../local-sessions"
import {
  AfSkeletonRows, Button, EmptyState, Icon, Popover, PopoverContent, PopoverTrigger, Sheet, SheetContent, SheetTitle,
  Tooltip, TooltipContent, TooltipTrigger, cn,
} from "../ui"

export { SideMenu, type SideMenuProps } from "../shell/SideMenu"

export interface ShellAgent { id: string; name: string; model?: string; tier?: string }

interface AgentsReply { agents?: RawAgent[] }
interface RawAgent { id?: string; name?: string; model?: string; tier?: string }

/** /api/agents answers a list or { agents }; rows without an id are dropped. */
export function shellAgents(reply: RawAgent[] | AgentsReply | null | undefined): ShellAgent[] {
  const list = Array.isArray(reply) ? reply : reply?.agents ?? []
  return list
    .filter((a) => a && (a.id || a.name))
    .map((a) => ({ id: String(a.id || a.name), name: String(a.name || a.id), ...(a.model ? { model: a.model } : {}), ...(a.tier ? { tier: a.tier } : {}) }))
}

// --- Chat ---

/** `recap`: a question's one-line recap, made once by the daemon (#2724). */
interface ChatMessage { seq: number; role: "user" | "assistant"; content: string; status: "pending" | "done" | "error"; taskId?: string | null; recap?: string; createdAt?: number }
/** `node`: the daemon that holds the thread, added by the dashboard.
 *  `runs`: each answer's run time and tool steps, by task id (assistant-runs.ts). */
interface ChatThread { node?: string; thread?: { id: string; agentId: string; node: string | null }; messages?: ChatMessage[]; runs?: Record<string, { ms: number | null; steps: CfStep[] }> }

/** What a turn did: the live run while it goes, its stored run once done. */
export function turnWork(m: ChatMessage, live: CfLive | null, runs?: ChatThread["runs"]): TurnWork | undefined {
  if (m.role !== "assistant") return undefined
  if (m.status === "pending") return { steps: live?.steps ?? [], thoughts: live?.thoughts, thinking: live?.thinking, live: true, since: m.createdAt }
  const run = m.taskId ? runs?.[m.taskId] : undefined
  return run?.steps?.length ? { steps: run.steps, ms: run.ms } : undefined
}

const pending = (t?: ChatThread) => !!t?.messages?.some((m) => m.status === "pending")

// The answer renderer (Streamdown) loads on its own, the first time an answer shows.
const ChatMarkdown = lazy(() => import("../shell/ChatMarkdown"))

/** An answer, rendered as markdown; plain text until the renderer has loaded. */
export function ChatAnswer({ md, streaming }: { md: string; streaming: boolean }) {
  return (
    <Suspense fallback={<div className="whitespace-pre-wrap" data-shell="answer">{md}</div>}>
      <ChatMarkdown md={md} streaming={streaming} />
    </Suspense>
  )
}

/** A pending answer: the agent turn's live line (A15: "Working…", then its
 *  clock, steps and thinking), then the words so far from the run's live
 *  output, without any {"answer":"…"} wrapper. */
function PendingAnswer({ text, work }: { text: string; work: TurnWork }) {
  return (
    <div className="flex flex-col gap-2" data-shell="live" aria-busy="true">
      <AgentTurn work={work} />
      {text ? <ChatAnswer md={text} streaming /> : null}
    </div>
  )
}

/** Copy, under the last answer (A8): the icon turns into a check for a moment. */
function CopyAnswer({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const t = setTimeout(() => setDone(false), 1500)
    return () => clearTimeout(t)
  }, [done])
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost" size="icon-sm" aria-label={done ? "Copied" : "Copy"} className="size-7 text-muted-foreground"
          onClick={() => { void navigator.clipboard?.writeText(text).then(() => setDone(true), () => {}) }}
        >
          <Icon name={done ? "check" : "copy"} className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{done ? "Copied" : "Copy"}</TooltipContent>
    </Tooltip>
  )
}

/** The question an answer replies to: the user row before it. Null for a
 *  daemon call prompt (a system line, not the owner's words). */
export function askedBefore(messages: ChatMessage[], i: number): ChatMessage | null {
  for (let j = i - 1; j >= 0; j--) {
    const m = messages[j]
    if (m.role === "user") return callNote(m.content) ? null : m
  }
  return null
}

/** What the "What I asked" popover shows (#2724): the recap on top and the
 *  full words below. A turn with no recap yet shows its first line; a
 *  request that is its own recap shows once. */
export function askedView(asked: Pick<ChatMessage, "content" | "recap">): { recap: string; words: string | null } {
  const recap = asked.recap || recapFallback(asked.content)
  const words = asked.content.trim()
  return { recap, words: words && words !== recap ? words : null }
}

/** "What I asked", on every answer (#2724): an icon button that opens the
 *  recap of the question and its full words. Esc or a click outside closes it. */
function WhatIAsked({ asked }: { asked: Pick<ChatMessage, "content" | "recap"> }) {
  const view = askedView(asked)
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="size-7 text-muted-foreground" data-shell="what-i-asked">
              <Icon name="message-square-quote" className="size-3.5" />
              <span className="sr-only">What I asked</span>
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>What I asked</TooltipContent>
      </Tooltip>
      <PopoverContent className="flex w-80 flex-col gap-1.5 p-3" data-shell="asked">
        <p className="text-sm font-medium" data-shell="asked-recap">{view.recap}</p>
        {view.words ? (
          <p className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words text-sm text-muted-foreground" data-shell="asked-words">{view.words}</p>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

/** One turn of the chat. A failed answer shows its error with Try again,
 *  which sends the question before it again (P10). `who`: the answering
 *  agent's label, above every answer (#2721). */
export function ChatTurn({ m, live = "", work, last = false, onRetry, who, asked, marker }: {
  m: ChatMessage; live?: string; last?: boolean; onRetry?: () => void; who?: ReactNode
  /** What the turn did (Hub review batch 7): its steps and thinking. */
  work?: TurnWork
  /** The question this answer replies to, for "What I asked" (#2724). */
  asked?: Pick<ChatMessage, "content" | "recap"> | null
  /** Ask the agent (#2499 part 1): what to draw for the answer its last
   *  line `[[answer: …]]` names. The line itself is never shown. */
  marker?: (answer: string) => ReactNode
}) {
  const said = m.role === "assistant" && m.status === "done" ? answerMarker(storedAnswer(m.content)) : null
  // The daemon's own call prompt is not the owner's message (#2101): a system line.
  const note = m.role === "user" ? callNote(m.content) : ""
  if (note) return <div data-role="system" data-shell="call-note" className="self-center rounded-full bg-muted px-3 py-0.5 text-xs text-muted-foreground">{note}</div>
  return (
    <div data-role={m.role} className={cn("text-sm", m.role === "user" ? "self-end max-w-[85%] whitespace-pre-wrap rounded-lg bg-muted px-3 py-2" : "min-w-0")}>
      {who && m.role === "assistant" ? <div className="mb-1.5 flex min-w-0" data-shell="answered-by">{who}</div> : null}
      {m.status === "pending" ? <PendingAnswer text={answerMarker(live).text} work={work ?? { steps: [], live: true }} />
        : m.status === "error" ? (
          <div className="flex flex-col items-start gap-2" data-shell="turn-error">
            {work ? <AgentTurn work={work} /> : null}
            <span className="whitespace-pre-wrap text-err-ink">{m.content || "The run ended with an error."}</span>
            {onRetry ? <Button variant="outline" size="sm" onClick={onRetry}><Icon name="rotate-ccw" />Try again</Button> : null}
          </div>
        )
        : m.role === "assistant" ? (
          <>
            {work ? <div className="mb-2"><AgentTurn work={work} /></div> : null}
            <ChatAnswer md={said?.text ?? storedAnswer(m.content)} streaming={false} />
            {marker && said?.answer ? marker(said.answer) : null}
            {last || asked ? (
              <div className="mt-1 flex items-center gap-1" data-shell="actions">
                {last ? <CopyAnswer text={said?.text ?? storedAnswer(m.content)} /> : null}
                {asked ? <WhatIAsked asked={asked} /> : null}
              </div>
            ) : null}
          </>
        )
        : m.content}
    </div>
  )
}

/** Ideas for an empty chat (A14): a pill sends its words. */
const SUGGESTIONS = ["What are you working on?", "What did you get done today?", "Is anything waiting on me?"]
/** The same, when asking about a waiting item (#2499 part 1). */
const ABOUT_SUGGESTIONS = ["What do you suggest, and why?", "What happens if I say no?", "What happens if I wait?"]

/** What an empty chat says first: talk, when the browser can record, and how
 *  many agents there are. A chat about a waiting item keeps its own title. */
export function ChatGreeting({ name, count = 0, canTalk, about }: { name: string; count?: number; canTalk: boolean; about?: boolean }) {
  if (about) return <h2 className="text-base font-semibold">{`Ask ${name} about this`}</h2>
  return (
    <div className="flex flex-col gap-1">
      <h2 className="text-base font-semibold">{canTalk ? `Tap the mic and talk to ${name}` : `Ask ${name} anything`}</h2>
      <p className="text-sm text-muted-foreground">
        {count ? `You have ${count} ${count === 1 ? "agent" : "agents"}. ` : ""}Talk here, or on Telegram and WhatsApp once you connect them.
      </p>
    </div>
  )
}

/** The centre: the agent in view's newest conversation and the writing box.
 *  `agents` and `onSwitch`: the answer labels' agent picker (#2721). */
export function ShellChat({ agent, agents, onSwitch, asks, phoneBar, onThread, about, pinned, headerEnd, marker, sessions, agentCount }: {
  agent?: ShellAgent; agents?: ShellAgent[]; onSwitch?: (id: string) => void; asks?: HaAsk[]; phoneBar?: ReactNode; onThread?: (id: string | null) => void
  /** The coding sessions open on this Mac, in the title's switch list (#2109 S2). */
  sessions?: LocalRow[]
  /** How many agents the side menu lists, on every connected machine: `agents` has only this one's. */
  agentCount?: number
  /** Ask the agent about a waiting item (#2499 part 1): its key, sent as
   *  `about`; the conversation about it opens again. `pinned` shows above
   *  the turns, `headerEnd` at the end of the bar, `marker` under an answer. */
  about?: string; pinned?: ReactNode; headerEnd?: ReactNode; marker?: (answer: string) => ReactNode
}) {
  const client = useQueryClient()
  // An agent that waits on the owner opens on its questions (#2505); its
  // thread is about something else and opens with "Whole chat".
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set())
  const questions = useAgentQuestions(asks, gone)
  const [whole, setWhole] = useState(false)
  useEffect(() => { setWhole(false) }, [agent?.id])
  // An answer: the question leaves here and on the row at once; both lists
  // are read again to confirm it (#2505 C1).
  const onAnswered = useCallback((key: string) => {
    setGone((g) => new Set(g).add(key))
    if (agent) client.setQueryData<HaModel>(["hub-agents"], (m: HaModel | undefined) => rowsWithout(m, agent.id, key))
    void client.invalidateQueries({ queryKey: ["shell-waiting"] })
    void client.invalidateQueries({ queryKey: ["hub-agents"] })
  }, [agent, client])
  const asking = !!agent && (questions === undefined || questions.length > 0)
  const showThread = !asking || whole
  const [threadId, setThreadId] = useState<string | null>(null)
  const [error, setError] = useState("")
  // The list follows new words while it is scrolled to the end (A5); once
  // the reader scrolls up it stays put, and a button brings it back.
  const scroller = useRef<HTMLDivElement>(null)
  const [away, setAway] = useState(false)

  // A new agent in view: open its newest conversation, if any.
  const latest = useQuery({
    queryKey: ["assistant-threads", agent?.id, about ?? null],
    queryFn: () => apiGet<{ threads?: { id: string }[] }>("/api/assistant/threads?agent=" + encodeURIComponent(agent!.id) + (about ? "&about=" + encodeURIComponent(about) : "")),
    enabled: !!agent,
  })
  // A send before the list loads picks the thread itself: the list must not overwrite it.
  const sentHere = useRef(false)
  useEffect(() => { sentHere.current = false; setThreadId(null); setError(""); setAway(false) }, [agent?.id])
  useEffect(() => { if (!sentHere.current) setThreadId(latest.data?.threads?.[0]?.id ?? null) }, [latest.data])
  // The right column's Files follows the conversation in view.
  useEffect(() => { onThread?.(threadId) }, [threadId, onThread])

  const thread = useQuery({
    queryKey: ["assistant-thread", threadId],
    queryFn: () => apiGet<ChatThread>("/api/assistant/thread?id=" + encodeURIComponent(threadId!)),
    enabled: !!threadId,
    // The answer is written to the thread when the run ends: read again until
    // it is. The words come sooner, from the run's stream below.
    refetchInterval: (q) => (pending(q.state.data as ChatThread | undefined) ? 1500 : false),
  })

  // The pending answer, live (the owner, req-01M83KYQ: show whatever it has, do
  // not wait until everything is done). The stored answer replaces it once
  // the thread read has it; the stream's end asks for that read at once.
  const waiting = [...(thread.data?.messages ?? [])].reverse().find((m) => m.status === "pending")
  const settle = useCallback(() => { void client.invalidateQueries({ queryKey: ["assistant-thread", threadId] }) }, [client, threadId])
  const raw = useTaskStream({ node: thread.data?.node, agentId: thread.data?.thread?.agentId, taskId: waiting?.taskId }, settle)
  const live = liveAnswer(raw)
  const liveRun = useMemo(() => (raw ? cfParseLive(raw) : null), [raw])

  // A message sent by voice: its answer is said back in the agent's voice.
  const spoken = useRef<string | null>(null)
  const send = useMutation({
    mutationFn: (s: ComposerSend) =>
      apiPost<{ threadId: string }>("/api/assistant", {
        agentId: agent?.id, threadId: threadId ?? undefined, node: threadId ? thread.data?.node || undefined : undefined,
        message: s.message, attachments: s.attachments, model: s.model, spoken: s.spoken, ...(about ? { about } : {}),
      }),
    onSuccess: (d, s) => {
      sentHere.current = true
      spoken.current = s.spoken ? d.threadId : null
      setThreadId(d.threadId)
      void client.invalidateQueries({ queryKey: ["assistant-thread", d.threadId] })
    },
    onError: (e: unknown) => setError("Not sent: " + (e instanceof Error ? e.message : "the computer did not answer")),
  })
  // Kept stable so the answer cards under AnswerSendContext do not re-render
  // on every keystroke.
  const { isPending: sending, mutateAsync: sendAsync } = send
  const onSend = useCallback((s: ComposerSend) => {
    if (!agent || sending) return Promise.resolve(false)
    setError("")
    return sendAsync(s).then(() => true, () => false)
  }, [agent, sending, sendAsync])
  const answerSend = useMemo(() => agent ? (message: string) => onSend({ message }) : null, [agent, onSend])
  // Stop ends the running reply (POST /api/task/action kind=cancel, as the
  // old Hub chat and the feed do); the thread read then shows how it ended.
  const stop = useMutation({
    mutationFn: (taskId: string) =>
      apiPost(`/api/task/action?node=${encodeURIComponent(thread.data?.node || "")}&task=${encodeURIComponent(taskId)}&kind=cancel`, { reason: "Stopped from the Hub chat" }),
    onSuccess: settle,
    onError: (e: unknown) => setError("Not stopped: " + (e instanceof Error ? e.message : "the computer did not answer")),
  })
  const onStop = () => {
    setError("")
    if (waiting?.taskId) stop.mutate(waiting.taskId)
    else setError("Not stopped: the run has not started yet.")
  }
  useEffect(() => {
    const t = thread.data
    const last = t?.messages?.[t.messages.length - 1]
    if (!threadId || spoken.current !== threadId || !last || last.role !== "assistant" || last.status !== "done" || !last.content) return
    spoken.current = null
    sayAnswer(threadId, t?.node, storedAnswer(last.content)).catch((e: unknown) => setError("Not said aloud: " + (e instanceof Error ? e.message : "the node did not answer")))
  }, [thread.data, threadId])

  const messages = thread.data?.messages ?? []
  // The agent's spoken turns and "talk to" switches, between the typed ones by time (#2108 part 2).
  const said = useSpokenTurns(about ? undefined : agent?.id)
  const rows = useMemo(() => mergeByTime(messages, said.items), [messages, said.items])
  // Hold Space in the empty box to talk (#2108 PR B); a turn shows in the spoken turns above.
  const spaceTalk = useMemo(() => (about ? undefined : { onTurn: () => { void client.invalidateQueries({ queryKey: ["hub-voice-thread"] }) } }), [about, client])
  const canTalk = useCanRecord()
  const micLit = !!agent && !about && showThread && latest.isSuccess && !thread.isLoading && rows.length === 0
  const nameOf = useCallback((id: string) => agents?.find((a) => a.id === id)?.name ?? id, [agents])
  // Who answers: the thread's own agent, so the label never names another
  // one (#2721); the agent in view until the thread is read.
  const pictures = useAgentPictures()
  const answering = answeringAgent(thread.data?.thread?.agentId, agent, agents)
  const who = answering ? <AgentSwitch agent={answering} agents={agents} pictures={pictures} onSwitch={onSwitch} /> : null
  const machine = thread.data?.thread?.node || "This computer"
  const lastSeq = messages[messages.length - 1]?.seq
  // Try again sends the question before the failed answer once more.
  const retry = (i: number) => {
    const asked = messages.slice(0, i).reverse().find((x) => x.role === "user")
    return asked && !waiting ? () => { void onSend({ message: asked.content }) } : undefined
  }

  const onScroll = () => {
    const el = scroller.current
    if (el) setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 80)
  }
  const toEnd = () => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight }
  useEffect(() => { if (!away) toEnd() }, [thread.data, said.items, live, away])
  return (
    <section aria-label="Chat" data-shell="chat" className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        {phoneBar}
        <h1 className="flex min-w-0 flex-1 items-center text-sm font-medium">
          {agent ? <AgentSwitch agent={agent} agents={agents} pictures={pictures} onSwitch={onSwitch} size="title" sessions={sessions} /> : "Chat"}
        </h1>
        {headerEnd}
      </header>
      {pinned}
      <div className="relative min-h-0 flex-1">
        <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto">
          <div className="mx-auto flex max-w-[760px] flex-col gap-4 px-4 py-6" aria-live="polite" data-shell="messages">
            {/* A form in an answer sends the next message here (#3081 PR 3). */}
            <AnswerSendContext.Provider value={answerSend}>
              {agent && asking ? <AgentQuestions agentId={agent.id} list={questions} whole={whole} onWhole={setWhole} onAnswered={onAnswered} /> : null}
              {!agent ? (
                <EmptyState title="Pick an agent to chat with">Your agents are in the side menu.</EmptyState>
              ) : !showThread ? null : thread.isLoading ? (
                <AfSkeletonRows />
              ) : rows.length === 0 ? (
                <div className="flex flex-col items-center gap-4 pt-16 text-center" data-shell="greeting">
                  <ChatGreeting name={agent.name} count={agentCount ?? agents?.length} canTalk={canTalk} about={!!about} />
                  <div className="flex flex-wrap justify-center gap-2">
                    {(about ? ABOUT_SUGGESTIONS : SUGGESTIONS).map((q) => (
                      <Button key={q} variant="outline" size="sm" className="rounded-full" data-shell="suggestion" disabled={send.isPending} onClick={() => { void onSend({ message: q }) }}>{q}</Button>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  <SpokenHead
                    agentName={agent.name} unreachable={said.unreachable} older={said.older} loadingOlder={said.loadingOlder}
                    onOlder={() => { void said.loadOlder() }} onRetry={() => { void said.retry() }}
                  />
                  {rows.map((r) => r.kind === "spoken" ? (
                    <SpokenTurn key={r.item.id} item={r.item} agentId={agent.id} name={nameOf} onSwitch={onSwitch} />
                  ) : (
                    <ChatTurn
                      key={r.m.seq} m={r.m} live={r.m === waiting ? live : ""} last={r.m.seq === lastSeq && r.m.role === "assistant"}
                      work={turnWork(r.m, r.m === waiting ? liveRun : null, thread.data?.runs)}
                      onRetry={r.m.status === "error" ? retry(r.i) : undefined} who={who}
                      asked={r.m.role === "assistant" ? askedBefore(messages, r.i) : null}
                      marker={r.m.seq === lastSeq ? marker : undefined}
                    />
                  ))}
                </>
              )}
            </AnswerSendContext.Provider>
          </div>
        </div>
        {away ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="outline" size="icon-sm" aria-label="Scroll to the end" className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-xs" onClick={toEnd} data-shell="to-end">
                <Icon name="arrow-down" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Scroll to the end</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
      {/* The approved composer card (#2182), as on every other way into a chat (#2453). */}
      <Composer agent={agent} node={thread.data?.node} busy={send.isPending || stop.isPending} onSend={onSend} onStop={waiting ? onStop : undefined} spaceTalk={spaceTalk} micLit={micLit}>
        <p className="mt-1.5 flex items-center gap-1.5 px-1 text-xs text-muted-foreground" data-shell="machine">
          <Icon name="monitor" className="size-3.5" /> {machine}
        </p>
        {error ? <p role="alert" className="mt-1 px-1 text-xs text-err-ink">{error}</p> : null}
      </Composer>
    </section>
  )
}

// --- Right column ---

/** The right column: Run artifacts, Project and Workspace tabs for the
 *  chat in view (shell/FilesPanel.tsx, #2455). */
export function RightTabs({ threadId = null, inSheet = false }: { threadId?: string | null; inSheet?: boolean }) {
  return <FilesPanel threadId={threadId} inSheet={inSheet} />
}

// --- The shell ---

export interface SimpleShellProps extends SideMenuProps {
  /** The Hub was opened on this chat (opensOnChat): it shows, not the agent's latest conversation. */
  landed?: boolean
  /** The coding sessions open on this Mac (#2109), for the chat's switch list. */
  localRows?: LocalRow[]
  /** The agents of this Hub, for the chat (/api/agents). Without `model`,
   *  the menu lists them as off today. */
  agents?: ShellAgent[]
  /** The task opened in the Tasks pane, or the item in Waiting on you (`open=` in the hash). */
  openTask?: string | null
  /** The project picked in Tasks (`project=` in the hash). */
  project?: string | null
  /** The agent picked in Tasks or Waiting (`by=` in the hash, #3189). */
  by?: string | null
  /** Switch the chat to this agent from an answer's label (#2721): always
   *  the chat with it, on the same page, never its live run. */
  onSwitch?: (id: string) => void
}

/** The centre for this pane. An agent of another machine is in the menu
 *  but not in /api/agents: the chat still opens for it. */
function Centre({ props, bar, onThread, switched, landed }: { props: SimpleShellProps; bar: ReactNode; onThread: (id: string | null) => void; switched: string | null; landed: boolean }) {
  const row = props.model?.rows.find((r) => r.id === props.agent)
  const current = props.agents?.find((a) => a.id === props.agent) ?? (row ? { id: row.id, name: row.name } : undefined)
  switch (props.pane) {
    case "tasks": return <TasksPane view={props.tasksView ?? "list"} onView={(v) => props.onTasksView?.(v)} open={props.openTask ?? null} project={props.project ?? null} by={props.by ?? null} phoneBar={bar} />
    case "automations": return <AutomationsPane phoneBar={bar} />
    case "waiting": return <WaitingPane open={props.openTask ?? null} by={props.by ?? null} phoneBar={bar} />
    case "projects": return <ProjectsPane owner={props.owner} phoneBar={bar} />
    case "activity": return <ActivityPane phoneBar={bar} />
    case "mobile": return <MobilePane phoneBar={bar} />
    case "workflows": return <WorkflowsPane owner={props.owner} open={props.openTask ?? null} phoneBar={bar} />
    case "org": return <OrgPane phoneBar={bar} />
    case "wiki": return <WikiPane open={props.openTask ?? null} phoneBar={bar} />
    case "sessions": return <SessionsPane phoneBar={bar} />
    case "usage": return <UsagePane agents={props.agents} phoneBar={bar} />
    case "ideas": return <IdeasPane open={props.openTask ?? null} phoneBar={bar} />
    case "queue": return <QueuePane phoneBar={bar} />
    case "talks": return <TalksPane open={props.openTask ?? null} phoneBar={bar} />
    case "mac": return <LocalSessionPane key={props.openTask ?? ""} id={props.openTask ?? null} phoneBar={bar} />
    default: return (
      <AgentPane
        // A pick of the agent the Hub opened on draws its pane anew, by the menu's rule.
        key={(landed ? "landed:" : "") + (current?.id ?? "")} agent={current} row={row} phoneBar={bar} onThread={onThread}
        agents={props.agents} onSwitch={props.onSwitch} chatFirst={landed || (!!current && switched === current.id)} sessions={props.localRows} agentCount={props.model?.rows.length}
      />
    )
  }
}

/** The agent in view (#2101 R26): an agent that is not working and has no
 *  questions opens on its latest conversation, read only, until New Hub
 *  chat; the others open the Hub chat. A working agent never gets here: its
 *  row opens its live run (ShellPage onAgent). */
function AgentPane({ agent, row, phoneBar, onThread, agents, onSwitch, chatFirst = false, sessions, agentCount }: {
  agent?: ShellAgent; row?: HaRow; phoneBar: ReactNode; onThread: (id: string | null) => void
  agents?: ShellAgent[]; onSwitch?: (id: string) => void; sessions?: LocalRow[]; agentCount?: number
  /** Picked from an answer's label: the next message goes to it, so the chat
   *  opens (#2721). The page the Hub opened on is the chat too. */
  chatFirst?: boolean
}) {
  const [hub, setHub] = useState(chatFirst)
  // Decided when the agent is picked: a refresh of the rows does not swap the pane.
  const [opens] = useState(() => rowOpens(row))
  const chat = <ShellChat agent={agent} agents={agents} onSwitch={onSwitch} asks={row?.state === "needs" ? row.asks : undefined} phoneBar={phoneBar} onThread={onThread} sessions={sessions} agentCount={agentCount} />
  if (!agent || !row || hub || opens !== "latest") return chat
  return (
    <LatestConversation
      agent={agent} nodeUrl={row.nodeUrl} node={row.node} phoneBar={phoneBar} hub={chat} onNewChat={() => setHub(true)}
      turn={(m, last) => <ChatTurn m={m} last={last} who={<AgentSwitch agent={agent} />} />}
    />
  )
}

/** The shell's width class (orca-design responsive §1): phone up to 640 px,
 *  the icon rail to 1180 px, the full menu beyond. Wide when there is no
 *  window (the tests' server render). */
export type ShellWidth = "phone" | "rail" | "wide"
const PHONE_Q = "(max-width: 640px)", RAIL_Q = "(max-width: 1180px)"
function widthNow(): ShellWidth {
  if (typeof window === "undefined" || !window.matchMedia) return "wide"
  return window.matchMedia(PHONE_Q).matches ? "phone" : window.matchMedia(RAIL_Q).matches ? "rail" : "wide"
}
function onWidth(cb: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {}
  const qs = [window.matchMedia(PHONE_Q), window.matchMedia(RAIL_Q)]
  qs.forEach((q) => q.addEventListener("change", cb))
  return () => qs.forEach((q) => q.removeEventListener("change", cb))
}

/** The three columns, laid out for a computer, the icon rail and a phone.
 *  `width` is for the tests; the page follows the window. */
export function SimpleShell(props: SimpleShellProps & { width?: ShellWidth }) {
  const live = useSyncExternalStore(onWidth, widthNow, () => "wide" as ShellWidth)
  const width = props.width ?? live
  // "search" is the menu Sheet opened by ⌘K, with the cursor in its search.
  const [sheet, setSheet] = useState<"menu" | "search" | "tabs" | null>(null)
  const [folded, setFolded] = useState(() => readMenuRail())
  // Each ⌘K bumps it; the open menu puts the cursor in its search box.
  const [kTick, setKTick] = useState(0)
  const fold = (v: boolean) => { setFolded(v); saveMenuRail(v); if (v) setKTick(0) }
  const openSearch = () => {
    if (width === "wide") { if (folded) fold(false) } else setSheet("search")
    setKTick((t) => t + 1)
  }
  const [threadId, setThreadId] = useState<string | null>(null)
  const chatThread = props.pane === undefined || props.pane === "chat" ? threadId : null
  const model = props.model ?? (props.agents ? idleModel(props.agents) : undefined)
  // The agent last picked from an answer's label opens on its chat (#2721);
  // a pick in the side menu goes back to the menu's own rule.
  const [switched, setSwitched] = useState<string | null>(null)
  // The first page is the default agent's chat, voice ready (the owner 12-21),
  // whatever the agent did last: R26's latest conversation is for a pick.
  const [landed, setLanded] = useState(!!props.landed)
  const onSwitch = props.onSwitch ?? props.onAgent
  const menu = {
    ...props, model,
    onAgent: props.onAgent && ((id: string) => { setSwitched(null); setLanded(false); props.onAgent!(id) }),
    onSwitch: onSwitch && ((id: string) => { setSwitched(id); onSwitch(id) }),
  }
  const rail = width === "rail" || (width === "wide" && folded)
  // On a computer the right column shows once the chat in view has a thread:
  // until then it would only hold an empty state (E3). It can be folded
  // away and shown again (#2339, shell/panels.ts).
  const hasRight = width === "wide" && chatThread !== null
  const viewport = useViewport()
  const panels = useShellPanels(viewport)
  const right = hasRight && !panels.p.cx.folded
  const w = shellWidths(panels.p, { rail, right: hasRight, viewport })
  const filesBtn = useRef<HTMLButtonElement>(null)
  // A fold from the keyboard hides what had the focus: Files brings it back.
  const foldCx = (v: boolean, focus = false) => {
    panels.foldCx(v)
    if (focus && v) requestAnimationFrame(() => filesBtn.current?.focus())
  }
  const hist = useHistoryNav()
  // ⌘B / Ctrl B folds the menu on a computer and opens it as a Sheet on
  // the rail, as in the old Hub (hub-panels.ts). ⌘J folds or shows the
  // right column. ⌘K / Ctrl K puts the cursor in the menu's search. The
  // old Hub under the shell sees none of them.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const what = shellShortcut(e)
      if (!what || (what === "panel" && !hasRight)) return
      e.preventDefault(); e.stopPropagation()
      if (what === "search") openSearch()
      else if (what === "panel") foldCx(!panels.p.cx.folded)
      else if (width === "wide") fold(!folded)
      else setSheet((s) => (s === "menu" || s === "search" ? null : "menu"))
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  })
  const bar = (
    <>
      {width === "phone" ? <PhoneButton label="Open the menu" icon="menu" onClick={() => setSheet("menu")} /> : null}
      {width !== "phone" ? (
        // Back and Forward walk this tab's history, as the old Hub's titlebar did (#2339).
        <span className="flex shrink-0 items-center" data-shell="history">
          <PhoneButton label="Back" aria="Back to the previous page" icon="chevron-left" disabled={!hist.back} onClick={() => history.back()} />
          <PhoneButton label="Forward" icon="chevron-right" disabled={!hist.fwd} onClick={() => history.forward()} />
        </span>
      ) : null}
      {width !== "wide" ? <PhoneButton label="Files" icon="panel-right" className="order-last ml-auto" onClick={() => setSheet("tabs")} /> : null}
      {hasRight ? (
        <PhoneButton
          label={(right ? "Hide Files" : "Show Files") + " (⌘J)"} icon="panel-right" className="order-last ml-auto"
          expanded={right} btnRef={filesBtn} onClick={() => foldCx(right)}
        />
      ) : null}
    </>
  )
  const cols = width === "phone" ? "minmax(0,1fr)" : `${w.nav}px minmax(0,1fr)` + (right ? ` ${w.cx}px` : "")
  // An edge's width, kept in its bounds next to the other column.
  const grip = (id: HubPanelId) => {
    const others = id === "nav" ? w.cx : w.nav
    return {
      id, width: w[id], ...shellPanelRange(id, viewport, others),
      onWidth: (px: number, done: boolean) => panels.setWidth(id, px, others, done),
      onReset: () => panels.resetWidth(id),
      onFold: () => (id === "nav" ? fold(true) : foldCx(true, true)),
    }
  }
  return (
    <div
      data-shell="simple" data-layout={props.view.layout} data-width={width}
      // On a computer the old Hub's 30 px status bar (hub-status.ts .hs, the
      // usage bars) stays in view below the shell (#2101 R5). A phone has no
      // status bar, so the shell takes the whole screen there.
      className={cn("fixed inset-x-0 top-0 z-30 grid bg-background text-foreground", width === "phone" ? "bottom-0" : "bottom-[30px]")}
      style={{ gridTemplateColumns: cols }}
    >
      {width === "phone" ? null : (
        <aside className="relative min-h-0 border-r border-border bg-background">
          {width === "wide" && !rail ? <PanelGrip {...grip("nav")} /> : null}
          {rail ? (
            <SideRail {...menu} onExpand={() => (width === "wide" ? fold(false) : setSheet("menu"))} onSearch={openSearch} />
          ) : (
            <SideMenu {...menu} focusSearch={kTick} action={<PhoneButton label="Collapse menu (⌘B)" icon="panel-left" onClick={() => fold(true)} slot />} />
          )}
        </aside>
      )}
      <main className="min-h-0">
        <Centre props={menu} bar={bar} onThread={setThreadId} switched={switched} landed={landed} />
      </main>
      {right ? (
        <aside
          aria-label="Right column" className="relative min-h-0 border-l border-border"
          // Esc in the right column folds it (old Hub, C16), unless something in it used the Esc, or the owner is typing.
          onKeyDown={(e) => {
            const t = e.target as HTMLElement
            if (e.key !== "Escape" || e.defaultPrevented || t.closest("input, textarea, select, [contenteditable=true]")) return
            e.preventDefault(); foldCx(true, true)
          }}
        >
          <PanelGrip {...grip("cx")} />
          <RightTabs threadId={chatThread} />
        </aside>
      ) : null}
      <Sheet open={sheet !== null} onOpenChange={(o) => { if (!o) setSheet(null) }}>
        <SheetContent
          side={sheet === "tabs" ? "right" : "left"} closeLabel={sheet === "tabs" ? "Close Files" : "Close the menu"} aria-describedby={undefined}
          // ⌘K: the menu puts the cursor in its search. Otherwise the Sheet
          // itself takes focus, so a phone does not open its keyboard.
          onOpenAutoFocus={(e) => { e.preventDefault(); if (sheet !== "search") (e.currentTarget as HTMLElement).focus() }}
        >
          <SheetTitle className="sr-only">{sheet === "tabs" ? "Files" : "Menu"}</SheetTitle>
          {sheet === "tabs" ? <RightTabs threadId={chatThread} inSheet /> : <SideMenu {...menu} focusSearch={sheet === "search" ? kTick : 0} onDone={() => setSheet(null)} />}
        </SheetContent>
      </Sheet>
    </div>
  )
}

/** An icon button of the bars. `label` is its tooltip; the shortcut in it
 *  is left out of the name a screen reader says, unless `aria` names it. */
function PhoneButton({ label, aria, icon, className, onClick, slot, disabled, expanded, btnRef }: {
  label: string; aria?: string; icon: string; className?: string; onClick: () => void; slot?: boolean
  disabled?: boolean; expanded?: boolean; btnRef?: Ref<HTMLButtonElement>
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={btnRef} variant="ghost" size="icon" aria-label={aria ?? label.replace(/ \(⌘[A-Z]\)$/, "")} aria-expanded={expanded}
          data-slot={slot ? "menu-action" : undefined} className={cn("size-8", className)} disabled={disabled} onClick={onClick}
        >
          <Icon name={icon} />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/** Set once the shell has been shown. Coming back to it is a link inside the
 *  Hub, such as an agent picked in the side menu on another page (#2593), and
 *  keeps the menu's rule. */
let shown = false

/** The route: the boot's viewer, the layout now, the agents of this Hub,
 *  and what the hash puts in the centre (the chat, Tasks, Automations or
 *  Waiting on you). */
export default function ShellPage({ params }: HubPageProps) {
  const [landed] = useState(() => !shown && opensOnChat(window.AX_HUB_HASH ?? location.hash))
  useEffect(() => { shown = true }, [])
  const boot = useMemo(() => readBoot(), [])
  // Re-read on each draw: coming back from Settings › Layout redraws the page.
  const view = currentLayout(boot)
  const agents = useQuery({ queryKey: ["agents"], queryFn: () => apiGet<RawAgent[] | AgentsReply>("/api/agents") })
  const list = agents.data ? shellAgents(agents.data) : agents.isError ? [] : undefined
  // `agent=` in the hash: an agent picked in the side menu on another page (#2593).
  const asked = params.get("agent") || undefined
  const [agent, setAgent] = useState<string | undefined>(asked)
  useEffect(() => { if (asked) setAgent(asked) }, [asked])
  useEffect(() => { if (!agent && list?.length) setAgent(list[0].id) }, [agent, list])
  const { pane, open, project, by } = shellPane(params)
  const [tasksView, setTasksView] = useState<TasksView>(() => readTasksView())
  const onTasksView = (v: TasksView) => { setTasksView(v); saveTasksView(v) }
  // Picking an agent while another pane is open goes back to the chat with it.
  // The menu's rows, grouped by state, as the old Hub's menu draws them
  // (#2388); patched in place on each read, keyed by agent.
  const rows = useQuery({ queryKey: ["hub-agents"], queryFn: () => apiGet<HaModel>(hubAgentsUrl()), refetchInterval: 5_000 })
  // A working agent opens its live run on its Task page (#2101 R26).
  const onAgent = (id: string) => {
    const row = rows.data?.rows.find((r) => r.id === id)
    if (row && rowOpens(row) === "run") { location.hash = runHref(row); return }
    setAgent(id); if (pane !== "chat") navigate({ page: SHELL_PAGE })
  }
  // From an answer's label (#2721): the chat with the agent picked, even a
  // working one, on the same page.
  const onSwitch = (id: string) => setAgent(id)
  // Waiting on you's count: the same read as its pane (ShellWaiting.tsx).
  const waiting = useQuery({ queryKey: ["shell-waiting"], queryFn: () => apiGet<WaitingReply>(WAITING_URL), refetchInterval: 15_000 })
  const needs = waitingCount(waiting.data)
  // The open ideas, the Ideas item's count (#2156): the same read as its
  // pane (ShellIdeas.tsx). The owner's inbox, so only the owner reads it.
  const ideaList = useQuery({ queryKey: IDEAS_QUERY_KEY, queryFn: () => apiGet<IdeasReply>(IDEAS_URL), enabled: boot.owner, refetchInterval: 60_000 })
  const ideas = openIdeas(ideaList.data)
  // The open incidents, the Queue item's count (#3177). The owner's, as the page.
  const incidents = useOpenIncidents(boot.owner)
  // The Hub's menu (#2149): the owner's, so only the owner reads it (the
  // route is the owner's too). Until it is saved, or while the request
  // fails, the side menu is the default list. A saved menu.json that can't
  // be parsed reads back as the "everything" preset (hub-menu.ts read()).
  const menu = useQuery({ queryKey: MENU_QUERY_KEY, queryFn: () => apiGet<MenuReply>(MENU_API), enabled: boot.owner })
  // The coding sessions open on this Mac (#2109 S1, S2), the owner's only.
  const localRows = useLocalSessions(boot.owner)
  const localOpen = pane === "mac" ? open ?? undefined : undefined
  const local = (needle: string, onDone?: () => void) => <LocalSessionsGroup rows={localRows} current={localOpen} needle={needle} onDone={onDone} />
  return (
    <SimpleShell
      view={view} owner={boot.owner} agents={list} model={rows.data} needs={needs} ideas={ideas} incidents={incidents} agent={agent} onAgent={onAgent} onSwitch={onSwitch} menu={menu.data} hubHref={hubFeedHref(boot.pages)} local={local} localRows={localRows}
      landed={landed} pane={pane} openTask={open} project={project} by={by} tasksView={tasksView} onTasksView={onTasksView}
    />
  )
}
