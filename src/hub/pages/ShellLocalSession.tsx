// --- One coding session on this Mac, read only (#2109 S1, S2) ---
//
// The centre pane `#page=home&pane=mac&open=<session id>`, opened from the
// side menu's "On this Mac" group (shell/LocalSessions.tsx): what the person
// asked in that terminal and the final answer to each, from the session's
// own hooks (attach/local-sessions.ts). No tool steps, no terminal output,
// and no box to write in: talking to a session is S3, notify-only for a
// session AgentX did not start (research note §5).
import { useQuery } from "@tanstack/react-query"
import { Suspense, lazy, type ReactNode } from "react"
import { apiGet, HubApiError } from "../api"
import { localName, localStateWord, localThreadUrl, shortModel, toolName, type LocalThread } from "../local-sessions"
import { shortAgo } from "../tasks"
import { StateIcon } from "../shell/SideMenu"
import { AfSkeletonRows, EmptyState, Icon } from "../ui"

const ChatMarkdown = lazy(() => import("../shell/ChatMarkdown"))

function Answer({ md }: { md: string }) {
  return (
    <Suspense fallback={<div className="whitespace-pre-wrap text-sm">{md}</div>}>
      <ChatMarkdown md={md} streaming={false} />
    </Suspense>
  )
}

export function LocalSessionPane({ id, phoneBar }: { id: string | null; phoneBar?: ReactNode }) {
  const q = useQuery({
    queryKey: ["hub-local-session", id], queryFn: () => apiGet<LocalThread>(localThreadUrl(id ?? "")),
    enabled: !!id, refetchInterval: 5_000, retry: false,
  })
  const t = q.data
  const gone = q.error instanceof HubApiError && q.error.status === 404
  return (
    <section aria-label={(t ? toolName(t.tool) : "Coding") + " session, view only"} data-shell="local-session" className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        {phoneBar}
        <Icon name="square-terminal" className="size-4 text-muted-foreground" />
        <h1 className="min-w-0 truncate text-sm font-medium">{t ? localName(t) : "Coding session"}</h1>
        {t ? (
          <span className="flex shrink-0 items-center gap-1.5 text-xs text-(--ax-text-2)">
            <StateIcon state={t.state} />{localStateWord(t.state)}
          </span>
        ) : null}
        <span data-shell="view-only" className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-sm border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">
          <Icon name="eye" className="size-3" />View only
        </span>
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
              {t.turns_.length === 0 ? (
                <EmptyState icon="message-square" title="Nothing asked yet">What you type in that terminal shows here once you send it.</EmptyState>
              ) : t.turns_.map((turn, i) => (
                <div key={turn.at + ":" + i} className="flex flex-col gap-3" data-shell="local-turn">
                  <div data-role="user" className="max-w-[85%] self-end whitespace-pre-wrap rounded-lg bg-muted px-3 py-2 text-sm">{turn.prompt}</div>
                  {turn.answer !== undefined ? (
                    <div data-role="assistant" className="min-w-0 text-sm"><Answer md={turn.answer} /></div>
                  ) : i === t.turns_.length - 1 && t.state === "working" ? (
                    <div data-role="assistant" className="flex items-center gap-1.5 text-xs text-muted-foreground"><StateIcon state="working" />Working in the terminal</div>
                  ) : null}
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </section>
  )
}
