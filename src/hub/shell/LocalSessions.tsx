// --- The side menu's "On this Mac" group (#2109 S1) ---
//
// Under the agents, the Claude Code, Codex and Gemini CLI sessions a
// person opened on this machine, in the agent rows' look and state order (Working, then
// Answered, then Open), folded from its header like the agent groups.
// A row opens the session's thread in the centre, read only
// (pages/ShellLocalSession.tsx). Owner only: the rows come from the
// owner's admin route. The group is left out while there is no session,
// so a Mac without Claude Code sees no new header.
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { apiGet } from "../api"
import { LOCAL_SESSIONS_KEY, LOCAL_SESSIONS_URL, localCount, localHref, localLine, localName, localRows, localStateWord, type LocalReply, type LocalRow } from "../local-sessions"
import { shortAgo } from "../tasks"
import { Icon, cn } from "../ui"
import { StateIcon } from "./SideMenu"

const ring = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
const FOLD_KEY = "ax-hub-local-folded"
const SHOW = 3

function readFolded(): boolean {
  try { return localStorage.getItem(FOLD_KEY) === "1" } catch { return false }
}

/** The rows, read every 5 s like the agent rows. */
export function useLocalSessions(enabled: boolean): LocalRow[] | undefined {
  const q = useQuery({ queryKey: LOCAL_SESSIONS_KEY, queryFn: () => apiGet<LocalReply>(LOCAL_SESSIONS_URL), refetchInterval: 5_000, enabled, retry: false })
  return q.data ? localRows(q.data) : undefined
}

function LocalRowItem({ r, current, onDone }: { r: LocalRow; current: boolean; onDone?: () => void }) {
  const name = localName(r)
  return (
    <a
      href={localHref(r.sessionId)} data-shell-local={r.sessionId} data-state={r.state} aria-current={current ? "page" : undefined} onClick={onDone}
      className={cn("flex min-h-11 items-center gap-2.5 rounded-sm px-2 py-1.5 font-normal pointer-coarse:min-h-12", ring, current ? "bg-accent" : "hover:bg-(--ax-surface-2)")}
    >
      <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-sm border border-border bg-card text-(--ax-text-2)">
        <Icon name="square-terminal" className="size-3.5" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="min-w-0 truncate text-[13px] font-semibold text-foreground" title={name}>{name}</span>
          <time dateTime={new Date(r.lastEventAt).toISOString()} title={new Date(r.lastEventAt).toLocaleString()} className="ml-auto shrink-0 text-[11.5px] tabular-nums text-muted-foreground">
            {shortAgo(r.lastEventAt)}
          </time>
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-(--ax-text-2)">
          <StateIcon state={r.state} />
          <span className="truncate">{localLine(r)}</span>
        </span>
      </span>
      <span className="sr-only"> ({localStateWord(r.state)})</span>
    </a>
  )
}

/** The group, or nothing while no session is open (or the read fails). */
export function LocalSessionsGroup({ rows, current, needle, onDone }: { rows?: LocalRow[]; current?: string; needle?: string; onDone?: () => void }) {
  const [folded, setFolded] = useState(readFolded)
  const [all, setAll] = useState(false)
  const shown = (rows ?? []).filter((r) => !needle || localName(r).toLowerCase().includes(needle))
  if (!shown.length) return null
  // A live list shows 3, then Show all (N) (orca-design C22); the open one always shows.
  const capped = !all && !needle && shown.length > SHOW
  const listed = capped ? shown.filter((r, i) => i < SHOW || r.sessionId === current) : shown
  const fold = () => setFolded((f) => { try { localStorage.setItem(FOLD_KEY, f ? "0" : "1") } catch { /* private window */ } return !f })
  const { total, working } = localCount(shown)
  return (
    <section aria-label="On this Mac: coding sessions, view only" data-shell-group="local">
      <button type="button" aria-expanded={!folded} onClick={fold} className={cn("mt-1.5 mb-0.5 flex w-full items-center gap-1.5 rounded-sm px-2 py-1.5 text-left text-[13px] font-medium text-foreground hover:bg-(--ax-surface-2) cursor-pointer", ring)}>
        <Icon name="chevron-right" className={cn("size-3.5 text-muted-foreground transition-transform duration-150 ease-out motion-reduce:transition-none", !folded && "rotate-90")} />
        <span className="flex-1">On this Mac</span>
        <span className="text-xs font-normal tabular-nums text-muted-foreground" title={working + " working"}>{total}</span>
      </button>
      {!folded ? (
        <>
          {listed.map((r) => <LocalRowItem key={r.sessionId} r={r} current={r.sessionId === current} onDone={onDone} />)}
          {shown.length > SHOW && !needle ? (
            <button type="button" aria-expanded={!capped} onClick={() => setAll((a) => !a)} className={cn("mb-1 block w-full rounded-sm py-1 pr-2 pl-[46px] text-left text-[12.5px] text-muted-foreground hover:bg-(--ax-surface-2) hover:text-foreground cursor-pointer", ring)}>
              {capped ? `Show all (${shown.length})` : "Show fewer"}
            </button>
          ) : null}
        </>
      ) : null}
    </section>
  )
}
