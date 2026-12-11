// --- The right column's Session tab (#2101 R15) ---
//
// Every file the session's runs made, each with the run that made it
// (session-files.ts). A file opens with each run's own change; a run's name
// opens that run in Run artifacts when the chat still lists it; a file sent
// with an answer opens through the node's /app-files (GET /api/task/artifact).
// The lists and the file view are wall-files.ts's markup and classes, as in
// the other tabs.
import { useQueries, useQuery } from "@tanstack/react-query"
import { useMemo, useState } from "react"
import { apiGet } from "../api"
import { attachedOf, attachedPathsOf, runFileHtml, runFilesOf, wflIcon, type RunFiles } from "../../daemon/ui/pages/wall-files"
import { AfLoader, Button, EmptyState, Icon, cn } from "../ui"
import {
  SESSION_RUNS_MAX, artifactHref, runName, sessionFilesOf, sessionRunsOf,
  type SessionFile, type SessionPageReply, type SessionRun,
} from "./session-files"

const q = (o: Record<string, string>) => new URLSearchParams(o).toString()
const words = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** The parts of a run's record (registry.ts TaskRecord) the files read. */
interface RunRecord {
  transcript?: string; responseText?: string; message?: string; endedAt?: string
  changedFiles?: Array<{ path: string; op: "wrote" | "edited" }>; filesCompare?: "pending"
}
/** How long a pending compare is waited for: past it the node is taken to have
 *  lost it (a restart), so the list stops asking. */
const COMPARE_WAIT_MS = 2 * 60_000
const comparing = (rec: RunRecord) =>
  rec.filesCompare === "pending" && Date.now() - (Date.parse(rec.endedAt || "") || 0) < COMPARE_WAIT_MS

/** A finished run's files, from its record (GET /api/task/history). One
 *  cache key for the Session tab and Run artifacts: a run is read once. */
export function runFilesQuery(r: { node: string; agent: string; task: string }, attached: string[] = []) {
  return {
    queryKey: ["run-files", r.node, r.agent, r.task],
    queryFn: async (): Promise<RunFiles> => {
      const rec = await apiGet<RunRecord>("/api/task/history?" + q({ node: r.node, agent: r.agent, task: r.task }))
      const files = runFilesOf(rec.transcript || "", rec.responseText || "", rec.changedFiles)
      for (const a of [...attachedOf([rec.message || ""]), ...attached]) if (!files.attached.includes(a)) files.attached.push(a)
      const paths = attachedPathsOf([rec.message || ""])
      if (Object.keys(paths).length) files.attachedPaths = paths
      if (comparing(rec)) files.comparing = true
      return files
    },
    staleTime: 60_000,
    // The node saves the record again when its folder compare ends (#2777).
    refetchInterval: (query: { state: { data?: RunFiles } }) => (query.state.data?.comparing ? 2_000 : false),
  }
}

export interface SessionTabProps {
  node: string
  agent: string
  /** The newest run of the chat with a task: the session is read from it. */
  task: string
  /** The runs the chat lists: only those open in Run artifacts. */
  chatRuns: string[]
  /** Opens one of them in Run artifacts. */
  onPickRun: (task: string) => void
}

export function SessionTab({ node, agent, task, chatRuns, onPickRun }: SessionTabProps) {
  const pick = (t: string) => (chatRuns.includes(t) ? () => onPickRun(t) : null)
  const page = useQuery({
    queryKey: ["session-runs", node, agent, task],
    queryFn: () => apiGet<SessionPageReply>("/api/task/history?" + q({ node, agent, task, session: "1", limit: String(SESSION_RUNS_MAX) })),
    enabled: !!task,
  })
  const runs = useMemo(() => (page.data ? sessionRunsOf([page.data]) : []), [page.data])
  const done = runs.filter((r) => !r.running)
  const reads = useQueries({ queries: done.map((r) => ({ ...runFilesQuery({ node, agent, task: r.task }), retry: 1 })) })
  const pending = reads.some((r) => r.isPending)
  // A run whose record is still being read is left out, not failed: only an
  // error counts as "could not be read".
  const all = useMemo(
    () => sessionFilesOf(done.flatMap((run, i): Array<{ run: SessionRun; files: RunFiles | null }> => {
      const r = reads[i]
      if (r?.data) return [{ run, files: r.data }]
      return r?.isError ? [{ run, files: null }] : []
    })),
    [done.map((r) => r.task).join(","), reads.map((r) => `${r.status}:${r.dataUpdatedAt}:${r.errorUpdatedAt}`).join(",")],
  )
  const [open, setOpen] = useState<string | null>(null)
  const [showRead, setShowRead] = useState(false)

  const reload = () => { void page.refetch(); for (const r of reads) void r.refetch() }

  if (!task) return <EmptyState title="No runs yet">The files this session's runs make show here.</EmptyState>
  if (page.isLoading) return <AfLoader>Reading the session…</AfLoader>
  if (page.error) {
    return (
      <div className="wfl__err" role="alert">
        <span>The session is not available: {words(page.error)}.</span>
        <Button variant="outline" size="xs" onClick={reload}>Retry</Button>
      </div>
    )
  }

  // One file: each run's own change, newest first.
  const file = open ? [...all.made, ...all.read].find((f) => f.path === open) : null
  if (open) {
    return (
      <div data-shell="files" className="flex flex-col gap-2">
        <div className="flex min-h-8 items-center gap-2">
          <Button variant="ghost" size="xs" className="-ml-2 mr-auto" onClick={() => setOpen(null)}>
            <Icon name="arrow-left" className="size-3.5" />Session
          </Button>
        </div>
        {file ? file.by.map((b) => (
          <section key={b.task} className="flex flex-col gap-1" data-session-run={b.task}>
            <h4 className="wfl__h">{runName(b.n)} · {b.op}{b.ask ? <span className="truncate normal-case tracking-normal font-normal">{" · " + b.ask}</span> : null}</h4>
            <div className="min-w-0 text-[13px]" dangerouslySetInnerHTML={{ __html: runFileHtml(b.file) }} />
          </section>
        )) : <p className="ax-wall__empty text-[13px]">This file is not in the session any more.</p>}
      </div>
    )
  }

  const running = runs.length - done.length
  // Counts only when there is something to count (orca-design rule 16).
  // Where it runs shows only for a moved session (#3261).
  const sum = [page.data?.runsOn ? `Runs on ${page.data.runsOn.node}` : "", all.made.length ? `${all.made.length} made` : "",all.sent.length ? `${all.sent.length} sent` : "", `${runs.length} run${runs.length === 1 ? "" : "s"}`].filter(Boolean)
  return (
    <div data-shell="files" className="flex flex-col gap-2">
      <div className="flex min-h-8 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground" data-session="sum">{sum.join(" · ")}</span>
        <Button variant="ghost" size="icon-xs" aria-label="Reload" title="Reload" onClick={reload}>
          <Icon name="refresh-cw" className="size-3.5" />
        </Button>
      </div>
      {pending ? <AfLoader>Reading the runs…</AfLoader> : null}
      {all.failed ? <p className="wcx__at">{all.failed} run{all.failed === 1 ? "'s" : "s'"} record could not be read.</p> : null}
      {running ? <p className="wcx__at">{running === 1 ? "One run is" : `${running} runs are`} still going: its files show in Run artifacts.</p> : null}
      {page.data?.olderBefore ? <p className="wcx__at">Only the last {SESSION_RUNS_MAX} runs of this session are read.</p> : null}

      {!pending && !all.made.length && !all.sent.length ? (
        <p className="ax-wall__empty text-[13px]">{running ? "No files yet." : "The runs of this session made no files."}</p>
      ) : null}

      {all.made.length ? (
        <ul className="wfl" data-session="made">
          {all.made.map((f) => <MadeRow key={f.path} f={f} onOpen={() => setOpen(f.path)} pick={pick} />)}
        </ul>
      ) : null}

      {all.sent.length ? (
        <section data-session="sent">
          <h4 className="wfl__h"><span dangerouslySetInnerHTML={{ __html: wflIcon("art") }} />Sent with an answer</h4>
          <ul className="wfl">
            {all.sent.map((a) => (
              <li key={a.filename}>
                <a className="wfl__i" href={artifactHref(node, agent, a.filename)} target="_blank" rel="noopener noreferrer" title={a.filename}>
                  <span className="wfl__op is-art"><span dangerouslySetInnerHTML={{ __html: wflIcon("art") }} />file</span>
                  <b>{a.filename.replace(/^.*\//, "")}</b>
                  <small>{runName(a.n)}{a.mime ? ` · ${a.mime}` : ""}</small>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {all.read.length ? (
        <>
          <Button variant="ghost" size="xs" className="-ml-2 self-start text-muted-foreground" aria-expanded={showRead} onClick={() => setShowRead((s) => !s)}>
            <Icon name={showRead ? "chevron-down" : "chevron-right"} className="size-3.5" />Files only read ({all.read.length})
          </Button>
          {showRead ? (
            <ul className="wfl" data-session="read">
              {all.read.map((f) => <MadeRow key={f.path} f={f} onOpen={() => setOpen(f.path)} pick={pick} />)}
            </ul>
          ) : null}
        </>
      ) : null}
    </div>
  )
}

/** One file: what was done to it, its name and folder, and the runs that did it. */
function MadeRow({ f, onOpen, pick }: { f: SessionFile; onOpen: () => void; pick: (task: string) => (() => void) | null }) {
  const name = f.path.replace(/^.*\//, ""), dir = f.path.indexOf("/") >= 0 ? f.path.replace(/\/[^/]*$/, "") : ""
  const maker = f.by[0]
  const others = f.by.slice(1).filter((b) => b.op !== "read" || f.op === "read")
  return (
    <li data-session-file={f.path}>
      <div className="flex items-center gap-1">
        <button type="button" className="wfl__i min-w-0 flex-1" title={f.path} onClick={onOpen}>
          <span className={cn("wfl__op", `is-${f.op}`)}><span dangerouslySetInnerHTML={{ __html: wflIcon(f.op) }} />{f.op}</span>
          <b>{name}</b>
          <small>{dir}{others.length ? `${dir ? " · " : ""}also ${others.map((b) => runName(b.n)).join(", ")}` : ""}</small>
        </button>
        {maker ? <RunChip run={maker} onPick={pick(maker.task)} /> : null}
      </div>
    </li>
  )
}

/** The run that made a file: a button that opens it in Run artifacts when
 *  the chat lists it, else its name only. */
function RunChip({ run, onPick }: { run: Pick<SessionRun, "task" | "n" | "ask">; onPick: (() => void) | null }) {
  if (!onPick) return <span className="shrink-0 px-2 text-xs text-muted-foreground" data-run={run.task} title={run.ask || undefined}>{runName(run.n)}</span>
  return (
    <Button
      variant="ghost" size="xs" className="shrink-0 text-muted-foreground" data-run={run.task}
      title={(run.ask ? run.ask + " · " : "") + "Open this run in Run artifacts"} onClick={onPick}
    >
      {runName(run.n)}
    </Button>
  )
}
