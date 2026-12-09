// --- One coding session on this Mac (#2109 S1, S2, S3) ---
//
// The centre pane `#page=home&pane=mac&open=<session id>`, opened from the
// side menu's "On this Mac" group (shell/LocalSessions.tsx): what the person
// asked in that terminal and the final answer to each, from the session's
// own hooks (attach/local-sessions.ts). No tool steps, no terminal output.
//
// S3: under a Claude Code session, a box to write to it. The message waits
// in that session's inbox and the terminal says so at the end of its turn;
// the person runs /inbox there to answer it. AgentX never takes the turn of
// a session it did not start (research note §5, attach/hub-talk.ts). Codex
// and Gemini CLI sessions have no inbox and stay view only.
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Suspense, lazy, useState, type FormEvent, type ReactNode } from "react"
import { apiGet, apiPost, HubApiError } from "../api"
import { canTalk, hubStateLine, localName, localSendUrl, localStateWord, localThreadUrl, shortModel, threadEntries, toolName, type LocalThread } from "../local-sessions"
import { shortAgo } from "../tasks"
import { StateIcon } from "../shell/SideMenu"
import { BoxMic, appendWords } from "../shell/Mic"
import { FEED_COMPOSER } from "../feed/frame"
import { AfSkeletonRows, EmptyState, Icon, Kbd, Tooltip, TooltipContent, TooltipTrigger, cn } from "../ui"

const ChatMarkdown = lazy(() => import("../shell/ChatMarkdown"))

function Answer({ md }: { md: string }) {
  return (
    <Suspense fallback={<div className="whitespace-pre-wrap text-sm">{md}</div>}>
      <ChatMarkdown md={md} streaming={false} />
    </Suspense>
  )
}

/** The box under a Claude Code session: the message waits for /inbox there. */
function SessionBox({ id, onSent }: { id: string; onSent: () => void }) {
  const [text, setText] = useState("")
  const [note, setNote] = useState("")
  const [sending, setSending] = useState(false)
  const send = async (e?: FormEvent) => {
    e?.preventDefault()
    const body = text.trim()
    if (sending || !body) return
    setSending(true); setNote("Sending…")
    try {
      await apiPost(localSendUrl(id), { text: body })
      setText(""); setNote("Sent. It waits in the terminal until you run /inbox there."); onSent()
    } catch (err) { setNote("Not sent: " + (err as Error).message) }
    setSending(false)
  }
  return (
    <form onSubmit={send} aria-label="Write to this session" data-shell="local-box" className={cn(FEED_COMPOSER, "mx-auto w-full max-w-3xl")}>
      <textarea
        rows={1} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } }}
        placeholder="Write to this session. You answer it with /inbox in the terminal." aria-label="Message for this session"
        className="max-h-[200px] min-h-6 w-full resize-none bg-transparent text-base leading-normal text-foreground outline-none [field-sizing:content] placeholder:text-muted-foreground md:text-sm"
      />
      <div className="flex min-h-8 items-center gap-2">
        <span role="status" aria-live="polite" className="min-w-0 truncate text-xs text-muted-foreground">{note}</span>
        <span className="ml-auto" />
        <BoxMic append={(w) => setText((t) => appendWords(t, w))} onNote={(n) => setNote(n?.text ?? "")} disabled={sending} />
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="submit" aria-label="Send" disabled={!text.trim() || sending}
              className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-full bg-primary text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:bg-muted disabled:text-muted-foreground">
              <Icon name="arrow-up" />
            </button>
          </TooltipTrigger>
          <TooltipContent>Send <Kbd>Enter</Kbd></TooltipContent>
        </Tooltip>
      </div>
    </form>
  )
}

export function LocalSessionPane({ id, phoneBar }: { id: string | null; phoneBar?: ReactNode }) {
  const qc = useQueryClient()
  const q = useQuery({
    queryKey: ["hub-local-session", id], queryFn: () => apiGet<LocalThread>(localThreadUrl(id ?? "")),
    enabled: !!id, refetchInterval: 5_000, retry: false,
  })
  const t = q.data
  const gone = q.error instanceof HubApiError && q.error.status === 404
  const talk = !!t && !!id && !gone && canTalk(t)
  return (
    <section aria-label={(t ? toolName(t.tool) : "Coding") + " session" + (talk ? "" : ", view only")} data-shell="local-session" className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        {phoneBar}
        <Icon name="square-terminal" className="size-4 text-muted-foreground" />
        <h1 className="min-w-0 truncate text-sm font-medium">{t ? localName(t) : "Coding session"}</h1>
        {t ? (
          <span className="flex shrink-0 items-center gap-1.5 text-xs text-(--ax-text-2)">
            <StateIcon state={t.state} />{localStateWord(t.state)}
          </span>
        ) : null}
        {t && !talk ? (
          <span data-shell="view-only" className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-sm border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">
            <Icon name="eye" className="size-3" />View only
          </span>
        ) : null}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-5 sm:px-6">
          {!id || gone ? (
            <EmptyState icon="square-terminal" title="This session is not open any more">
              It ended, or it has had no activity for 12 hours. Open sessions are listed under On this Mac in the menu.
            </EmptyState>
          ) : q.isError ? (
            <EmptyState icon="unplug" title="Could not read this session">{q.error instanceof Error ? q.error.message : "The daemon did not answer."}</EmptyState>
          ) : !t ? <AfSkeletonRows /> : (
            <>
              <p data-shell="local-where" className="text-xs leading-relaxed text-muted-foreground">
                {toolName(t.tool)} in <span className="font-mono text-(--ax-text-2)">{t.cwd || "an unknown folder"}</span>
                {t.model ? <> · {shortModel(t.model)}</> : null} · opened {shortAgo(t.startedAt)} ago.
                {" "}Only your prompts and its final answers show here, never its steps or files.
              </p>
              {threadEntries(t).length === 0 ? (
                <EmptyState icon="message-square" title="Nothing asked yet">
                  {talk ? "What you type in that terminal or in the box below shows here." : "What you type in that terminal shows here once you send it."}
                </EmptyState>
              ) : threadEntries(t).map((e) => e.kind === "hub" ? (
                <div key={e.message.id} className="flex flex-col items-end gap-1" data-shell="local-hub-message" data-state={e.message.state}>
                  <div data-role="user" className="max-w-[85%] whitespace-pre-wrap rounded-lg bg-muted px-3 py-2 text-sm">{e.message.text}</div>
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <Icon name={e.message.state === "expired" ? "clock" : e.message.state === "answered" ? "check" : "inbox"} className="size-3.5" />
                    {hubStateLine(e.message)}
                  </span>
                </div>
              ) : (
                <div key={"t:" + e.at} className="flex flex-col gap-3" data-shell="local-turn">
                  <div data-role="user" className="max-w-[85%] self-end whitespace-pre-wrap rounded-lg bg-muted px-3 py-2 text-sm">{e.turn.prompt}</div>
                  {e.turn.answer !== undefined ? (
                    <div data-role="assistant" className="min-w-0 text-sm"><Answer md={e.turn.answer} /></div>
                  ) : e.last && t.state === "working" ? (
                    <div data-role="assistant" className="flex items-center gap-1.5 text-xs text-muted-foreground"><StateIcon state="working" />Working in the terminal</div>
                  ) : null}
                </div>
              ))}
            </>
          )}
        </div>
      </div>
      {talk && id ? (
        <div className="shrink-0 px-4 sm:px-6">
          <SessionBox id={id} onSent={() => void qc.invalidateQueries({ queryKey: ["hub-local-session", id] })} />
        </div>
      ) : null}
    </section>
  )
}
