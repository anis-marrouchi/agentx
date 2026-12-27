// --- The Task page's Run tab: the run's artifacts, then its other runs (#2101) ---
//
// The owner 2026-11-30: when an agent works on a job, its page used to show, at
// the side, what the current run makes (its artifacts) and the earlier runs
// of the same job. This tab brings both back, first in the side panel
// (TaskPage.tsx), open by default once the request has a run:
//
//   Artifacts  what the run in view writes, edits or sends: from its live
//              output while it goes, then from its record. The Hub chat's
//              right column draws the same list (shell/FilesPanel.tsx,
//              Run artifacts): the same helpers and wall-files.ts markup.
//   Past runs  the request's other runs, newest first, each opening in
//              place (TaskRuns.tsx PastRuns). The one opened is the run in
//              view; "Current run" goes back to the live or newest one.
//
// Loaded on its own, with TaskRuns (TaskPage lazy-loads this file).
import { useQuery } from "@tanstack/react-query"
import { useMemo, useState, type MouseEvent } from "react"
import { filesTabHtml, runFileHtml, runFilesOf, type RunFiles } from "../../daemon/ui/pages/wall-files"
import { runArtifactsHtml, splitRunFiles } from "../shell/FilesPanel"
import { useRunStream, type StreamRun } from "../shell/run-stream"
import { runFilesQuery } from "../shell/SessionTab"
import { AfLoader, AfStateLabel, Button, Icon } from "../ui"
import TaskRuns from "./TaskRuns"
import { Ago } from "./parts"
import { isRunning, runNodeUrl, runView, runningTaskIds, sideRun, type RequestRun } from "./runs"
import type { LiveSnapshot, TaskNode } from "./task-data"

const words = (e: unknown) => (e instanceof Error ? e.message : String(e))

export default function RunSide({ runs, taskNode, live, run, now, nameOf, watched, onWatch, past = true }: {
  runs: RequestRun[]; taskNode: TaskNode | null | undefined; live: LiveSnapshot | undefined; run: string | null; now: number
  nameOf: (id: string) => string; watched: string | null; onWatch: (taskId: string) => void
  /** Off for a run no request tracks: it has no other runs, and the page
   *  draws the run itself beside (TaskPage.tsx RunAlone, #2777). */
  past?: boolean
}) {
  const running = useMemo(() => runningTaskIds(live), [live])
  const view = runView(runs, run, running, watched)
  // The past run opened in the list below; the address can name one, and
  // a new `run=` there (a link, Back) picks it again (#2478 C3).
  const [picked, setPicked] = useState<string | null>(view.opened)
  const [seen, setSeen] = useState(view.opened)
  if (view.opened !== seen) { setSeen(view.opened); setPicked(view.opened) }
  const shown = sideRun(view, picked)
  const current = sideRun(view, null)
  const going = !!shown && isRunning(shown, running)
  // A run going on another machine streams from there (#2478 C1).
  const node = runNodeUrl(taskNode, live, going ? shown.taskId : null)
  const src: StreamRun | null = shown && node ? { node, agent: shown.agentId, task: shown.taskId } : null
  const [reopen, setReopen] = useState(0)
  // While it goes, the files come from its output; once it ends, from its
  // record, and until that is read, from what it streamed.
  const liveText = useRunStream(going ? src : null, going, reopen)
  const liveFiles = useMemo(() => (liveText ? runFilesOf(liveText, liveText) : null), [liveText])
  const rec = useQuery({ ...runFilesQuery(src ?? { node: "", agent: "", task: "" }), enabled: !!src && !going })
  const files = going ? liveFiles : rec.data ?? liveFiles
  const reload = () => { if (going) setReopen((n) => n + 1); else void rec.refetch() }

  return (
    <div data-slot="task-run-side" className="flex flex-col gap-4">
      {shown && (
        <section data-files="run" aria-label="Run artifacts" className="flex flex-col gap-2">
          <div className="flex min-h-8 items-center gap-2">
            <span className="flex min-w-0 flex-1 items-baseline gap-1.5 text-[13px]">
              <span className="shrink-0 font-medium">{shown !== current ? "An earlier run" : going ? "This run" : "Last run"}</span>
              <span className="truncate text-xs text-muted-foreground">{nameOf(shown.agentId)}{shown.at > 0 && <> · <Ago at={shown.at} now={now} /></>}</span>
            </span>
            {going ? <AfStateLabel state="running" label="Working" /> : null}
            {shown !== current ? <Button variant="outline" size="xs" onClick={() => setPicked(null)}>Current run</Button> : null}
            <Button variant="ghost" size="icon-xs" aria-label="Reload" title="Reload" onClick={reload}>
              <Icon name="refresh-cw" className="size-3.5" />
            </Button>
          </div>
          {!src ? <p className="ax-wall__empty text-[13px]">No machine to read this run from.</p>
            : <Artifacts key={shown.taskId} task={shown.taskId} at={src} files={files} live={going} loading={rec.isLoading} error={rec.error} onReload={reload} />}
        </section>
      )}
      {past && <TaskRuns runs={runs} taskNode={taskNode} live={live} run={run} now={now} nameOf={nameOf} part="past" watched={watched} onWatch={onWatch} onOpen={setPicked} />}
    </div>
  )
}

/** One run's artifacts: what it made, what it only read one click away, and
 *  one file opened in place with a Back to the list (FilesPanel.tsx's way). */
function Artifacts({ task, at, files, live, loading, error, onReload }: {
  task: string; at: StreamRun; files: RunFiles | null; live: boolean; loading: boolean; error: unknown; onReload: () => void
}) {
  const split = useMemo(() => (files ? splitRunFiles(files) : null), [files])
  const [open, setOpen] = useState<{ list: "made" | "read"; path: string } | null>(null)
  const [showRead, setShowRead] = useState(false)

  // The markup's own buttons (data-cx), as in FilesPanel.tsx.
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const b = (e.target as Element).closest<HTMLElement>("[data-cx]")
    if (!b) return
    const what = b.getAttribute("data-cx")
    if (what === "freload") onReload()
    else if (what === "wfile" && split) {
      const list = b.getAttribute("data-src") === "read:" + task ? "read" : "made"
      const f = split[list].files[Number(b.getAttribute("data-i"))]
      if (f) setOpen({ list, path: f.path })
    }
  }
  // wall-files.ts escapes every value it puts in its markup. Its empty
  // state brings a Reload of its own: the header's is the one shown.
  const markup = (html: string) => (
    <div className="min-w-0 text-[13px] [&_.ax-af-empty_.wcx\_\_re]:hidden" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
  )

  if (open) {
    return (
      <div data-shell="files" className="flex flex-col gap-2">
        <Button variant="ghost" size="xs" className="-ml-2 self-start" onClick={() => setOpen(null)}>
          <Icon name="arrow-left" className="size-3.5" />Run artifacts
        </Button>
        {markup(runFileHtml(split?.[open.list].files.find((f) => f.path === open.path)))}
      </div>
    )
  }
  if (!files && live) return <p className="ax-wall__empty text-[13px]">Nothing yet. The files this run writes, edits or sends show here as it works.</p>
  if (!files && loading) return <AfLoader>Reading the run…</AfLoader>
  if (!files && error) return <p className="ax-wall__empty text-[13px]">This run's files are not available: {words(error)}.</p>
  const read = split?.read.files.length ?? 0
  return (
    <div data-shell="files" className="flex flex-col gap-2">
      {markup(runArtifactsHtml(split?.made ?? null, "run:" + task, live, { node: at.node, agent: at.agent }))}
      {read ? (
        <Button variant="ghost" size="xs" className="-ml-2 self-start text-muted-foreground" aria-expanded={showRead} onClick={() => setShowRead((s) => !s)}>
          <Icon name={showRead ? "chevron-down" : "chevron-right"} className="size-3.5" />Files it only read ({read})
        </Button>
      ) : null}
      {read && showRead ? markup(filesTabHtml(split!.read, { key: "read:" + task })) : null}
    </div>
  )
}
