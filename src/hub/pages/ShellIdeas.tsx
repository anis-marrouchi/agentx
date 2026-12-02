// --- Ideas in the simple shell (#2156) ---
//
// The centre's Ideas pane, the owner's inbox: one line at the top catches
// an idea (Enter saves), the open ideas follow, newest first, and the done
// and dropped ones fold under them. Start (always on an open row) opens a
// dialog: the agent, an optional project and an optional "Done when" line;
// the idea becomes a task and the pane shows its link. Edit, Mark done and
// Drop are in the row's ... menu; Open again is on a done or dropped one.
//
// `#idea=<id>` (a task's link back to its idea) opens this pane on that
// idea; an idea that is gone says so in words, not as an error.
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react"
import { apiGet, apiPost, HubApiError } from "../api"
import {
  DONE_WHEN_MAX, IDEA_GONE, IDEAS_CHOICES_URL, IDEAS_QUERY_KEY, IDEAS_URL, ideaGroups, ideaLine, ideasHref, ideaTaskHref, startBody,
  type Idea, type IdeaChoices, type IdeasReply, type StartReply,
} from "../ideas"
import { FormDialog, type Invalid } from "../settings/dialogs"
import { AgentSelect, Choice, Field, dialogInput } from "../settings/fields"
import { Ago } from "../settings/parts"
import {
  Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, EmptyState, Icon, Skeleton,
  Tooltip, TooltipContent, TooltipTrigger, cn, toast,
} from "../ui"

/** What the pane says the inbox is for, empty or not. */
export const IDEAS_HELP = "Catch an idea before it is work. Start it when it is ready: an agent gets it as a task."

const errText = (e: unknown) => (e instanceof Error ? e.message : "the computer did not answer")

/** Row actions on hover or focus; always shown on touch (orca-design C12). */
const HOVER = "can-hover:opacity-0 can-hover:transition-opacity can-hover:duration-[120ms] can-hover:ease-out can-hover:group-hover/row:opacity-100 can-hover:group-focus-within/row:opacity-100 can-hover:data-[state=open]:opacity-100"

export interface IdeaActions {
  onStart: (idea: Idea) => void
  onSave: (idea: Idea, text: string) => Promise<boolean>
  onState: (idea: Idea, state: Idea["state"]) => void
}

/** The capture line: one input, Enter saves, the words stay on a failure. */
export function IdeaCapture({ onAdd }: { onAdd: (text: string) => Promise<void> }) {
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const go = async (e: FormEvent) => {
    e.preventDefault()
    if (!text.trim() || busy) return
    setBusy(true); setError("")
    try { await onAdd(text); setText("") } catch (err) { setError("Not saved: " + errText(err)) } finally { setBusy(false) }
  }
  return (
    <form onSubmit={go} data-ideas="capture" className="flex flex-col gap-1">
      <label className="flex h-10 items-center gap-2 rounded-md border border-input bg-background px-3 shadow-xs focus-within:ring-2 focus-within:ring-ring">
        <Icon name="lightbulb" className="text-muted-foreground" />
        <input
          value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} disabled={busy} autoComplete="off"
          placeholder="Drop an idea, Enter saves" aria-label="New idea" aria-invalid={error ? true : undefined}
          className="min-w-0 flex-1 border-0 bg-transparent p-0 text-base outline-none placeholder:text-muted-foreground md:text-sm"
        />
      </label>
      {error ? <p role="alert" className="px-1 text-xs text-destructive">{error}</p> : null}
    </form>
  )
}

/** The words of an idea, edited in place: Enter saves, Esc puts them back. */
function EditBox({ idea, onSave, onDone }: { idea: Idea; onSave: IdeaActions["onSave"]; onDone: () => void }) {
  const [text, setText] = useState(idea.text)
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { box.current?.focus(); box.current?.select() }, [])
  const onKey = async (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onDone(); return }
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return
    e.preventDefault()
    if (text.trim() === idea.text) { onDone(); return }
    if (await onSave(idea, text)) onDone()
  }
  return (
    <textarea
      ref={box} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => void onKey(e)} onBlur={onDone}
      rows={Math.min(6, Math.max(1, text.split("\n").length))} maxLength={2000} aria-label="Edit the idea"
      className="w-full resize-none rounded-md border border-input bg-background px-2 py-1 text-base shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:text-[13px]"
    />
  )
}

/** One idea: its words, when, what became of it; Start always on an open
 *  one, the rest in ... . */
export function IdeaRow({ idea, focus, actions, agentName }: { idea: Idea; focus?: boolean; actions: IdeaActions; agentName?: (id: string) => string }) {
  const [editing, setEditing] = useState(false)
  // Edit picked: the menu must not take the focus back to its button as it
  // closes, or the edit box would lose it (and close) at once.
  const toEdit = useRef(false)
  const line = ideaLine(idea, agentName)
  const open = idea.state === "open"
  const pending = open && !!idea.request
  return (
    <div
      data-idea={idea.id} data-state={idea.state} data-focus={focus || undefined}
      className="group/row flex items-start gap-3 border-b border-border px-3 py-2.5 last:border-b-0 data-[focus]:bg-accent"
    >
      <div className="min-w-0 flex-1">
        {editing
          ? <EditBox idea={idea} onSave={actions.onSave} onDone={() => setEditing(false)} />
          : <p className={cn("whitespace-pre-wrap break-words text-[13px]", !open && "text-muted-foreground")}>{idea.text}</p>}
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <Ago iso={idea.createdAt} />
          {line ? <span className={pending ? "text-foreground" : undefined}>{line}</span> : null}
          {idea.request && !pending ? <a href={ideaTaskHref(idea.request)} data-ideas="task" className="text-link hover:underline">Open the task</a> : null}
        </p>
      </div>
      {open ? <Button size="xs" variant="outline" onClick={() => actions.onStart(idea)} data-ideas="start">Start</Button> : null}
      {open && pending ? null : (
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-xs" aria-label="More actions" className={cn("text-muted-foreground data-[state=open]:bg-muted", HOVER)}>
                  <Icon name="ellipsis" />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>More actions</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" aria-label="Idea actions" onCloseAutoFocus={(e) => { if (toEdit.current) { e.preventDefault(); toEdit.current = false } }}>
            {open ? (
              <>
                <DropdownMenuItem onSelect={() => { toEdit.current = true; setEditing(true) }}><Icon name="pencil" className="text-muted-foreground" />Edit</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => actions.onState(idea, "done")}><Icon name="circle-check" className="text-muted-foreground" />Mark done</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => actions.onState(idea, "dropped")}><Icon name="trash-2" className="text-muted-foreground" />Drop</DropdownMenuItem>
              </>
            ) : idea.request ? (
              <DropdownMenuItem onSelect={() => { location.hash = ideaTaskHref(idea.request!) }}><Icon name="arrow-up-right" className="text-muted-foreground" />Open the task</DropdownMenuItem>
            ) : (
              <DropdownMenuItem onSelect={() => actions.onState(idea, "open")}><Icon name="rotate-ccw" className="text-muted-foreground" />Open again</DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}

export interface IdeasBodyProps {
  reply?: IdeasReply
  error?: string | null
  onRetry?: () => void
  /** The idea the address names (`#idea=<id>`). */
  open?: string | null
  actions: IdeaActions
  agentName?: (id: string) => string
  /** The done and dropped ideas start folded (orca-design C22). */
  showClosed?: boolean
  onShowClosed?: (v: boolean) => void
}

/** Loading, error, gone, empty, or the open ideas then the folded rest. */
export function IdeasBody({ reply, error, onRetry, open, actions, agentName, showClosed = false, onShowClosed }: IdeasBodyProps) {
  if (error) {
    return (
      <EmptyState title="Could not read the ideas" action={<Button size="sm" variant="outline" onClick={onRetry}>Try again</Button>}>
        <span role="alert">{error}</span>
      </EmptyState>
    )
  }
  if (!reply) return <div className="flex flex-col gap-2"><Skeleton className="h-9 w-full" /><Skeleton className="h-9 w-full" /><Skeleton className="h-9 w-2/3" /></div>
  const { open: opened, closed } = ideaGroups(reply.ideas)
  const named = open ? reply.ideas.find((i) => i.id === open) : undefined
  const gone = open && !named
  const folded = !showClosed && !(named && named.state !== "open")
  const row = (i: Idea) => <IdeaRow key={i.id} idea={i} focus={i.id === open} actions={actions} agentName={agentName} />
  return (
    <div data-ideas="list" className="flex flex-col gap-3">
      {gone ? (
        <p role="status" data-ideas="gone" className="flex items-center gap-2 rounded-md border border-border px-3 py-2 text-[13px]">
          <Icon name="info" className="text-muted-foreground" />
          <span className="flex-1">{IDEA_GONE}</span>
          <a href={ideasHref()} className="text-xs text-link hover:underline">Show the inbox</a>
        </p>
      ) : null}
      {reply.damaged ? (
        <p role="alert" className="rounded-md border border-border px-3 py-2 text-[13px] text-destructive">The ideas file can't be read. Fix or remove .agentx/ideas.json on the computer; nothing in it is changed until then.</p>
      ) : null}
      {opened.length ? (
        <div className="rounded-md border border-border">{opened.map(row)}</div>
      ) : !closed.length ? (
        <EmptyState icon="lightbulb" title="No ideas yet">{IDEAS_HELP}</EmptyState>
      ) : (
        <p className="px-1 text-[13px] text-muted-foreground">No open ideas. Drop one in the line above.</p>
      )}
      {closed.length ? (
        <section aria-label="Done and dropped">
          <button
            type="button" aria-expanded={!folded} onClick={() => onShowClosed?.(folded)} data-ideas="closed"
            className="flex h-8 w-full cursor-pointer items-center gap-1.5 px-1 text-[11px] font-medium uppercase tracking-[.06em] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Icon name="chevron-right" className={cn("size-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none", !folded && "rotate-90")} />
            Started, done and dropped
            <span className="font-normal tracking-normal tabular-nums">{closed.length}</span>
          </button>
          {folded ? null : <div className="rounded-md border border-border">{closed.map(row)}</div>}
        </section>
      ) : null}
    </div>
  )
}

/** Start: the agent, an optional project and an optional "Done when"
 *  line. The server checks the project (N1) and makes one task (C4, N2). */
export function StartDialog({ idea, choices, onOpenChange, onStarted }: {
  idea: Idea | null; choices?: IdeaChoices; onOpenChange: (v: boolean) => void; onStarted: (r: StartReply) => void
}) {
  const [f, setF] = useState({ agent: "", project: "", doneWhen: "" })
  useEffect(() => { if (idea) setF({ agent: idea.agent ?? "", project: idea.project ?? "", doneWhen: "" }) }, [idea])
  const agent = f.agent || choices?.agents[0]?.id || ""
  const submit = async (): Promise<Invalid> => {
    if (!idea) return
    const read = startBody({ ...f, agent })
    if ("problem" in read) return { field: read.field, text: read.problem }
    onStarted(await apiPost<StartReply>(`${IDEAS_URL}/${idea.id}/start`, read.body))
  }
  const words = idea ? (idea.text.length > 140 ? idea.text.slice(0, 139) + "…" : idea.text) : ""
  return (
    <FormDialog open={!!idea} onOpenChange={onOpenChange} title="Start this idea" description={words} submit="Start" onSubmit={submit}>
      <Field label="Agent" help="It gets the idea as a task, owed to you, within a minute.">
        {!choices ? <Skeleton className="h-9 w-full" />
          : choices.agents.length ? <AgentSelect label="Agent" agents={choices.agents} value={agent} onChange={(v) => setF((x) => ({ ...x, agent: v }))} />
          : <span className="text-xs text-muted-foreground">No agent on this computer yet. Add one on the Agents page.</span>}
      </Field>
      <Field label="Project" help="Optional. The task is filed under it.">
        <Choice
          label="Project" value={f.project} onChange={(v) => setF((x) => ({ ...x, project: v }))} disabled={!choices}
          options={[{ value: "", label: "No project" }, ...(choices?.projects ?? []).map((p) => ({ value: p, label: <span className="font-mono text-xs">{p}</span> }))]}
        />
      </Field>
      <Field label="Done when" help={`Optional, up to ${DONE_WHEN_MAX} characters. Added as the task's last line.`}>
        <input className={dialogInput} value={f.doneWhen} onChange={(e) => setF((x) => ({ ...x, doneWhen: e.target.value }))} maxLength={DONE_WHEN_MAX} placeholder="The page is live" autoComplete="off" />
      </Field>
    </FormDialog>
  )
}

/** The line that keeps the task's link in view after a Start. */
function Started({ r, onClose }: { r: StartReply; onClose: () => void }) {
  return (
    <p role="status" data-ideas="started" className="flex items-center gap-2 rounded-md border border-border px-3 py-2 text-[13px]">
      <Icon name="circle-check" className="text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{r.existing ? "Already started: it is the same task." : "Started. The agent picks it up within a minute."}</span>
      <a href={ideaTaskHref(r.request)} className="text-xs text-link hover:underline">Open the task</a>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label="Close" onClick={onClose} className="text-muted-foreground"><Icon name="x" /></Button>
        </TooltipTrigger>
        <TooltipContent>Close</TooltipContent>
      </Tooltip>
    </p>
  )
}

/** The pane: the inbox read, the capture line, the list and Start. */
export function IdeasPane({ open, phoneBar }: { open: string | null; phoneBar?: ReactNode }) {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: IDEAS_QUERY_KEY, queryFn: () => apiGet<IdeasReply>(IDEAS_URL), refetchInterval: 30_000 })
  const [starting, setStarting] = useState<Idea | null>(null)
  const [started, setStarted] = useState<StartReply | null>(null)
  const [showClosed, setShowClosed] = useState(false)
  const choices = useQuery({ queryKey: ["hub-ideas-choices"], queryFn: () => apiGet<IdeaChoices>(IDEAS_CHOICES_URL), enabled: !!starting, staleTime: 60_000 })
  const names = new Map((choices.data?.agents ?? []).map((a) => [a.id, a.name]))
  const agentName = (id: string) => names.get(id) ?? id
  const reload = () => qc.invalidateQueries({ queryKey: IDEAS_QUERY_KEY })
  // The named idea scrolls into view once the list is in.
  useEffect(() => {
    if (!open || !list.data) return
    document.querySelector(`[data-idea="${CSS.escape(open)}"]`)?.scrollIntoView({ block: "nearest" })
  }, [open, list.data])
  const fail = (e: unknown) => {
    toast.error("Not saved: " + errText(e))
    if (e instanceof HubApiError && (e.status === 409 || e.status === 404)) void reload()
  }
  const actions: IdeaActions = {
    onStart: (idea) => setStarting(idea),
    onSave: async (idea, text) => {
      try { await apiPost(`${IDEAS_URL}/${idea.id}`, { text, revision: list.data?.revision ?? 0 }); await reload(); return true } catch (e) { fail(e); return false }
    },
    onState: (idea, state) => { apiPost(`${IDEAS_URL}/${idea.id}`, { state }).then(reload, fail) },
  }
  const add = async (text: string) => { await apiPost(IDEAS_URL, { text }); await reload() }
  const count = list.data ? ideaGroups(list.data.ideas).open.length : null
  return (
    <section aria-label="Ideas" data-shell="ideas" className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        {phoneBar}
        <h1 className="truncate text-sm font-medium">Ideas</h1>
        {count !== null ? <span className="text-xs tabular-nums text-muted-foreground" aria-label={`${count} open`}>{count}</span> : null}
      </header>
      <div className="mx-auto flex min-h-0 w-full max-w-[784px] flex-1 flex-col gap-3 overflow-y-auto px-4 py-4">
        <IdeaCapture onAdd={add} />
        {started ? <Started r={started} onClose={() => setStarted(null)} /> : null}
        <IdeasBody
          reply={list.data} error={list.isError ? errText(list.error) : null} onRetry={() => void list.refetch()} open={open}
          actions={actions} agentName={agentName} showClosed={showClosed} onShowClosed={setShowClosed}
        />
      </div>
      <StartDialog
        idea={starting} choices={choices.data} onOpenChange={(v) => { if (!v) setStarting(null) }}
        onStarted={(r) => { setStarted(r); void reload() }}
      />
    </section>
  )
}
