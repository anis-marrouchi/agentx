// --- Spoken turns in the agent Chat (#2108 part 2): the parts ---
//
// The data and its order are in voice-thread.ts; this draws them. A spoken
// turn looks like a typed one (the question right, the answer as prose) with
// a mic mark, its time and length; a switch is a divider line, as the
// daemon's call notes are.
import { useInfiniteQuery } from "@tanstack/react-query"
import { useMemo } from "react"
import { apiGet } from "../api"
import { stamp } from "../feed/model"
import { Button, Icon, cn } from "../ui"
import { runHref, whenLabel } from "./latest"
import { spokenItems, spokenLength, switchLine, unreachableLine, voiceThreadUrl, type VoiceItem, type VoicePage } from "./voice-thread"

/** The agent's spoken turns, newest page first; refreshed while open. */
export function useSpokenTurns(agentId: string | undefined) {
  const q = useInfiniteQuery({
    queryKey: ["hub-voice-thread", agentId],
    queryFn: ({ pageParam }) => apiGet<VoicePage>(voiceThreadUrl(agentId!, pageParam)),
    initialPageParam: null as string | null,
    getNextPageParam: (p: VoicePage) => p.next,
    enabled: !!agentId,
    refetchInterval: 15_000,
  })
  const pages = q.data?.pages
  const items = useMemo(() => spokenItems(pages ?? []), [pages])
  return { items, unreachable: pages?.[0]?.unreachable ?? null, older: q.hasNextPage, loadOlder: q.fetchNextPage, loadingOlder: q.isFetchingNextPage, retry: q.refetch }
}

function When({ ms }: { ms: number }) {
  return <time dateTime={new Date(ms).toISOString()} title={stamp(ms)}>{whenLabel(ms)}</time>
}

/** The mic mark with the turn's time and length. */
function SpokenMark({ at, ms }: { at: number; ms?: number | null }) {
  const length = spokenLength(ms ?? null)
  return (
    <span className="flex items-center gap-1 text-xs text-muted-foreground" data-shell="spoken-mark">
      <Icon name="mic" className="size-3.5" /><span className="sr-only">Spoken,</span>
      <When ms={at} />{length ? <span>· {length}</span> : null}
    </span>
  )
}

/** One spoken item: a turn, a phone turn said aloud, or a switch divider. */
export function SpokenTurn({ item, agentId, name, onSwitch }: {
  item: VoiceItem; agentId: string; name: (id: string) => string; onSwitch?: (id: string) => void
}) {
  if (item.kind === "switch") {
    const local = item.direction === "to" && !item.peer && onSwitch
    return (
      <div role="separator" data-shell="voice-switch" className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="h-px flex-1 bg-border" />
        <Icon name="arrow-right-left" className="size-3.5" />
        <span>{switchLine(item, name)}</span>
        {local ? <Button variant="ghost" size="xs" onClick={() => onSwitch(item.other)} data-shell="voice-switch-open">Open {name(item.other)}</Button> : null}
        <span className="h-px flex-1 bg-border" />
      </div>
    )
  }
  if (item.kind === "chat") {
    const user = item.role === "user"
    return (
      <div data-role={item.role} data-shell="spoken-turn" className={cn("flex flex-col gap-1 text-sm", user ? "items-end self-end max-w-[85%]" : "min-w-0")}>
        <SpokenMark at={item.at} />
        <div className={cn("whitespace-pre-wrap", user && "rounded-lg bg-muted px-3 py-2")}>{item.content}</div>
      </div>
    )
  }
  const running = item.status === "running"
  const clipped = item.answerChars > item.answerPreview.length
  return (
    <div className="flex flex-col gap-4" data-shell="spoken-turn">
      <div data-role="user" className="flex max-w-[85%] flex-col items-end gap-1 self-end text-sm">
        <SpokenMark at={item.at} ms={item.durationMs} />
        <div className="whitespace-pre-wrap rounded-lg bg-muted px-3 py-2">{item.question}</div>
      </div>
      <div data-role="assistant" className="flex min-w-0 flex-col items-start gap-1 text-sm">
        {item.error ? <span className="whitespace-pre-wrap text-err-ink">{item.error}</span>
          : running ? <span className="text-muted-foreground" role="status">Thinking…</span>
          : <div className="whitespace-pre-wrap">{item.answerPreview}{clipped ? "…" : ""}</div>}
        {item.taskPath ? (
          <Button variant="ghost" size="xs" className="-ml-2 text-muted-foreground" asChild>
            <a href={runHref({ id: agentId, taskId: item.id, nodeUrl: "" })} data-shell="open-task"><Icon name="external-link" className="size-3.5" />Open task</a>
          </Button>
        ) : null}
      </div>
    </div>
  )
}

/** Above the turns: older spoken turns, and the line for a computer that did
 *  not answer, with Retry (#2700 review F2: not the end of the thread). */
export function SpokenHead({ agentName, unreachable, older, loadingOlder, onOlder, onRetry }: {
  agentName: string; unreachable: VoicePage["unreachable"]; older: boolean; loadingOlder: boolean; onOlder: () => void; onRetry: () => void
}) {
  if (!unreachable && !older) return null
  return (
    <div className="flex flex-col items-center gap-2 text-xs text-muted-foreground" data-shell="spoken-head">
      {older ? <Button variant="ghost" size="xs" disabled={loadingOlder} onClick={onOlder} data-shell="spoken-older">{loadingOlder ? "Loading…" : "Older spoken turns"}</Button> : null}
      {unreachable ? (
        <p className="flex items-center gap-2" data-shell="spoken-unreachable">
          {unreachableLine(agentName, unreachable.peer)}
          <Button variant="outline" size="xs" onClick={onRetry}><Icon name="rotate-ccw" />Retry</Button>
        </p>
      ) : null}
    </div>
  )
}
