// --- The right column's Changes and File tabs (#2101 R15, restored) ---
//
// The old Hub's right panel (#2188, wall-context.client.ts) had them; the
// React Files panel lost them. Restored here for the chat in view:
//   - Changes: the Diff view (#2102) of the open request the chat's agent
//     works on (it owns it, or holds its active plan step), newest first,
//     when that request lives on a GitHub or GitLab issue, PR or MR
//     (GET /api/admin/wall/diff). Select a line to draft a comment on it;
//     the drafts go to the agent as one message
//     (POST /api/admin/wall/diff-comments), as before.
//   - File: one file the PR changes, whole, at the PR's head, its added
//     lines marked (GET /api/admin/wall/diff-file), from a file's File
//     button in Changes.
// The requests come from the Tasks read (GET /api/admin/wall?peer=fleet),
// the same cache as the Tasks pane. A request kept on a mesh peer is read
// at that peer. The diff table keeps the old view's classes (WALL_DIFF_CSS,
// which the Hub document already loads), so it looks as it did.
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import type { DiffFile, DiffLine } from "../../daemon/diff-parse"
import { apiFetch, apiPost } from "../api"
import { isOpen, taskPageHref } from "../task/task-data"
import type { TaskPost } from "../tasks"
import { AfLoader, Button, Icon, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, cn } from "../ui"

/** A Tasks post with what Changes needs (WallPost in wall-api.ts). */
export type ChangesPost = Pick<TaskPost, "id" | "state" | "headline" | "owner" | "updatedAt" | "node"> & {
  /** The forge home that has a diff ("owner/repo#12"), else null. */
  mergeRef?: string | null
  /** The agent that holds the active plan step. */
  stepAgent?: string | null
}

/** GET /api/admin/wall/diff (wall-diff.ts). */
export interface WallDiffReply {
  prs: Array<{ ref: string; title: string; state: string; headSha: string | null }>
  ref: string | null
  provider?: string
  headSha: string | null
  files: DiffFile[]
  truncated: boolean
  /** The whole PR's added and removed lines, before the cap. Absent from
   *  a node older than #2101 v4 PR 4. */
  adds?: number
  dels?: number
}

/** GET /api/admin/wall/diff-file (wall-diff.ts). */
export interface DiffFileReply {
  ref: string; headSha: string | null; path: string; status: string
  lines: string[]; truncated: boolean; changed: number[]
}

/** A file opened from Changes: its path, and the PR it was read on. */
export interface OpenFile { path: string; pr: string }

/** The open requests an agent works on that have a diff, newest first (at most 8). */
export function changesRequests(posts: readonly ChangesPost[] | undefined, agent: string | undefined): ChangesPost[] {
  if (!agent || !posts) return []
  return posts
    .filter((p) => !!p.mergeRef && isOpen(p.state) && (p.owner === agent || p.stepAgent === agent))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, 8)
}

const qs = (o: Record<string, string>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString()
export const diffUrl = (id: string, pr = "") => "/api/admin/wall/diff?" + qs({ id, pr })
export const diffFileUrl = (id: string, path: string, pr = "") => "/api/admin/wall/diff-file?" + qs({ id, path, pr })
const peerOf = (p: ChangesPost) => p.node?.peer ?? null
const read = <T,>(path: string, peer: string | null) => apiFetch<T>(path, { headers: peer ? { "X-Agentx-Peer": peer } : {} })

/** The diff read of a request's PR (`pr` "" for its first open one), read
 *  at the node that keeps it. One cache entry per PR, shared by Changes
 *  and the Task page's plan step counts (#2101 v4 PR 4). */
export const wallDiffQuery = (id: string, peer: string | null, pr = "") => ({
  queryKey: ["wall-diff", id, peer, pr],
  queryFn: () => read<WallDiffReply>(diffUrl(id, pr), peer),
  staleTime: 60_000,
})
const words = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** A file's added and deleted line counts. */
export function diffCounts(f: Pick<DiffFile, "hunks">): { adds: number; dels: number } {
  let adds = 0, dels = 0
  for (const h of f.hunks ?? []) for (const l of h.lines) { if (l.kind === "add") adds++; else if (l.kind === "del") dels++ }
  return { adds, dels }
}

/** A PR's "+N −M" from its diff read: the node's whole-PR counts, else (an
 *  older node) the files' own when the diff came whole. Null when the read
 *  names no PR, or a cut diff from an older node would undercount. */
export function prCounts(d: Pick<WallDiffReply, "ref" | "files" | "truncated" | "adds" | "dels"> | null | undefined): { adds: number; dels: number } | null {
  if (!d || !d.ref) return null
  if (typeof d.adds === "number" && typeof d.dels === "number") return { adds: d.adds, dels: d.dels }
  if (d.truncated) return null
  let adds = 0, dels = 0
  for (const f of d.files ?? []) { const c = diffCounts(f); adds += c.adds; dels += c.dels }
  return { adds, dels }
}

/** The line a comment names: the old side for a deleted line, else the new. */
export function lineAt(l: DiffLine): { side: "old" | "new"; line: number } {
  return l.kind === "del" ? { side: "old", line: l.oldLine ?? 0 } : { side: "new", line: l.newLine ?? 0 }
}

/** "1 comment", "3 comments". */
export const commentsWord = (n: number) => n + (n === 1 ? " comment" : " comments")

interface Draft { file: string; side: "old" | "new"; line: number; code: string; text: string }
type Editing = { file: string; side: "old" | "new"; line: number; code: string; text: string; n: number | null }
const keyOf = (c: { file: string; side: string; line: number }) => c.file + "\n" + c.side + "\n" + c.line

/** The request the tab is about: a link to its Task page, and a picker when the agent has several. */
function RequestHead({ post, list, onPick, path }: { post: ChangesPost; list: ChangesPost[]; onPick?: (id: string) => void; path?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      {list.length > 1 && onPick ? (
        <Select value={post.id} onValueChange={onPick}>
          <SelectTrigger aria-label="The request in view" className="h-8 w-full text-[13px] font-medium">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {list.map((p) => <SelectItem key={p.id} value={p.id}>{p.headline}</SelectItem>)}
          </SelectContent>
        </Select>
      ) : (
        <a href={taskPageHref(post.id, { peer: peerOf(post) })} className="truncate text-[13px] font-medium text-foreground hover:underline" title="Open the request">{post.headline}</a>
      )}
      {path ? <code className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{path}</code> : null}
    </div>
  )
}

/** Changes: the request's PR or MR diff, with line comments. */
export function ChangesTab({ post, list, onPick, onOpenFile }: {
  post: ChangesPost; list: ChangesPost[]; onPick: (id: string) => void; onOpenFile: (f: OpenFile) => void
}) {
  const [pr, setPr] = useState("")
  const [folded, setFolded] = useState<Record<number, boolean>>({})
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [at, setAt] = useState<{ ref: string; headSha: string | null } | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [note, setNote] = useState("")
  const [sending, setSending] = useState(false)
  const diff = useQuery(wallDiffQuery(post.id, peerOf(post), pr))
  const d = diff.data
  const where = d?.provider === "gitlab" ? "GitLab" : "GitHub"

  const head = (
    <div className="flex min-h-8 items-start gap-2">
      <div className="min-w-0 flex-1"><RequestHead post={post} list={list} onPick={onPick} /></div>
      <Button variant="ghost" size="icon-xs" aria-label="Reload" title="Reload" onClick={() => void diff.refetch()}>
        <Icon name="refresh-cw" className="size-3.5" />
      </Button>
    </div>
  )

  let body
  if (diff.isLoading) body = <AfLoader>Loading the diff…</AfLoader>
  else if (diff.error) {
    body = (
      <div className="wfl__err" role="alert">
        <span>Diff not available: {words(diff.error)}.</span>
        <Button variant="outline" size="xs" onClick={() => void diff.refetch()}>Retry</Button>
      </div>
    )
  } else if (!d || !d.ref) body = <p className="ax-wall__empty text-[13px]">No pull or merge request names this issue yet.</p>
  else {
    const addDraft = () => {
      if (!editing) return
      const text = editing.text.trim()
      if (!text) { setNote("Write the comment first."); return }
      const c: Draft = { file: editing.file, side: editing.side, line: editing.line, code: editing.code, text }
      if (!at) setAt({ ref: d.ref!, headSha: d.headSha })
      setDrafts((all) => (editing.n == null ? [...all, c] : all.map((x, i) => (i === editing.n ? c : x))))
      setEditing(null); setNote("")
    }
    const send = async () => {
      if (sending || !drafts.length) return
      setSending(true); setNote("Sending…")
      // The PR and commit the drafts were written on, not the one shown now.
      const on = at ?? { ref: d.ref!, headSha: d.headSha }
      try {
        const r = await apiPost<{ message?: string; moved?: boolean; headSha?: string }>("/api/admin/wall/diff-comments", {
          id: post.id, pr: on.ref, ...(on.headSha ? { headSha: on.headSha } : {}),
          comments: drafts.map(({ file, side, line, text, code }) => ({ file, side, line, text, code })),
        }, peerOf(post))
        setDrafts([]); setAt(null); setEditing(null)
        setNote((r?.message || "Sent.") + (r?.moved ? " Careful: the pull or merge request has moved to " + String(r.headSha || "").slice(0, 12) + " since you read these lines. Reload the diff to see it." : ""))
      } catch (e) { setNote("Not sent: " + words(e)) } // A failed send keeps every draft.
      setSending(false)
    }
    body = (
      <section className="flex flex-col gap-2" aria-label={"Diff of " + d.ref} data-changes="diff">
        <p className="wcx__at">{d.ref}{d.headSha ? <> at <span className="wdf__sha" title="Head commit read">{d.headSha.slice(0, 12)}</span></> : null}</p>
        {d.prs.length > 1 ? (
          <Select value={d.ref} onValueChange={(v) => { if (v !== d.ref) { setEditing(null); setFolded({}); setPr(v) } }} disabled={drafts.length > 0}>
            <SelectTrigger aria-label="Pull or merge request" title={drafts.length ? "Send or remove the drafted comments first" : undefined} className="h-8 w-full text-[13px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {d.prs.map((x) => <SelectItem key={x.ref} value={x.ref}>{x.ref + (x.title ? " · " + x.title : "") + " · " + x.state}</SelectItem>)}
            </SelectContent>
          </Select>
        ) : null}
        {d.truncated ? <p className="wdf__cut">The diff is long: only its first lines are shown. The rest is on {where}.</p> : null}
        {!d.files.length ? <p className="ax-wall__empty text-[13px]">No changed files.</p> : null}
        {d.files.map((f, fi) => {
          const { adds, dels } = diffCounts(f)
          const shut = !!folded[fi]
          return (
            <div key={f.file + fi} className="wdf__f" data-changes-file={f.file}>
              <div className="wdf__fhr">
                <button type="button" className="wdf__fh" aria-expanded={!shut} onClick={() => setFolded((s) => ({ ...s, [fi]: !s[fi] }))}>
                  <Icon name={shut ? "chevron-right" : "chevron-down"} className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="wdf__fn">{f.oldFile ? f.oldFile + " → " + f.file : f.file}</span>
                  {f.status !== "modified" ? <span className="text-xs text-muted-foreground">{f.status}</span> : null}
                  <span className="wdf__ct"><b className="is-add">+{adds}</b> <b className="is-del">−{dels}</b></span>
                </button>
                {f.status === "removed" || f.status === "binary" ? null : (
                  <Button variant="ghost" size="xs" className="h-auto rounded-none border-l border-border" title="The whole file at the head commit" onClick={() => onOpenFile({ path: f.file, pr: d.ref! })}>
                    <Icon name="file-text" className="size-3.5" />File
                  </Button>
                )}
              </div>
              {shut ? null : f.status === "binary" ? <p className="wdf__cut">Binary file: not shown.</p> : (
                <>
                  <div className="wdf__w">
                    <table className="wdf__t"><tbody>
                      {f.hunks.map((h, hi) => [
                        <tr key={"h" + hi} className="wdf__hh"><td colSpan={3}>{h.header}</td></tr>,
                        ...h.lines.flatMap((l, li) => {
                          const { side, line } = lineAt(l)
                          const key = keyOf({ file: f.file, side, line })
                          const on = !!editing && keyOf(editing) === key
                          const pick = () => setEditing(on && editing!.n == null ? null : { file: f.file, side, line, code: l.text, text: "", n: null })
                          const rows = [
                            <tr
                              key={hi + ":" + li} className={cn("wdf__l", "is-" + l.kind, on && "is-on")} tabIndex={0} title="Comment on this line"
                              onClick={pick} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); pick() } }}
                            >
                              <td className="wdf__n">{l.oldLine ?? ""}</td><td className="wdf__n">{l.newLine ?? ""}</td>
                              <td className="wdf__c"><span className="wdf__s" aria-hidden="true">{l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}</span>{l.text}</td>
                            </tr>,
                          ]
                          const mine = drafts.map((c, n) => ({ c, n })).filter(({ c, n }) => keyOf(c) === key && !(editing && editing.n === n))
                          if (mine.length) {
                            rows.push(
                              <tr key={hi + ":" + li + ":d"} className="wdf__dr"><td colSpan={3}><ul>
                                {mine.map(({ c, n }) => (
                                  <li key={n}>
                                    <span className="wdf__dt" dir="auto">{c.text}</span>
                                    <Button variant="ghost" size="xs" onClick={() => setEditing({ ...c, n })}>Edit</Button>
                                    <Button variant="ghost" size="xs" onClick={() => { setDrafts((all) => all.filter((_, i) => i !== n)); setEditing(null) }}>Remove</Button>
                                  </li>
                                ))}
                              </ul></td></tr>,
                            )
                          }
                          if (on) {
                            rows.push(
                              <tr key={hi + ":" + li + ":e"} className="wdf__ed"><td colSpan={3}>
                                <textarea
                                  autoFocus rows={3} maxLength={2000} value={editing!.text} placeholder="Your comment on this line" aria-label="Your comment on this line"
                                  onChange={(e) => { const text = e.target.value; setEditing((x) => (x ? { ...x, text } : x)) }}
                                  onKeyDown={(e) => { if (e.key === "Escape") setEditing(null) }}
                                  className="block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring md:text-sm"
                                />
                                <div className="mt-1.5 flex gap-1.5">
                                  <Button size="xs" onClick={addDraft}>{editing!.n == null ? "Add" : "Save"}</Button>
                                  <Button variant="ghost" size="xs" onClick={() => setEditing(null)}>Cancel</Button>
                                </div>
                              </td></tr>,
                            )
                          }
                          return rows
                        }),
                      ])}
                    </tbody></table>
                  </div>
                  {f.truncated ? <p className="wdf__cut">Cut short here: the rest of this file is on {where}.</p> : null}
                </>
              )}
            </div>
          )
        })}
        <div className="sticky bottom-0 flex items-center gap-2 bg-background py-1.5">
          <span className="mr-auto text-xs text-muted-foreground">{drafts.length ? commentsWord(drafts.length) + " drafted" : "Select a line to comment on it."}</span>
          <Button size="xs" disabled={sending || !drafts.length} onClick={() => void send()}>Send {commentsWord(drafts.length)} to agent</Button>
        </div>
        <p role="status" aria-live="polite" className="min-h-4 text-xs text-muted-foreground">{note}</p>
      </section>
    )
  }
  return <div data-shell="files" data-files="changes" className="flex flex-col gap-2">{head}{body}</div>
}

/** File: one file the PR changes, whole, at its head, added lines marked. */
export function FileTab({ post, file, onBack }: { post: ChangesPost; file: OpenFile; onBack: () => void }) {
  const f = useQuery({
    queryKey: ["wall-diff-file", post.id, peerOf(post), file.pr, file.path],
    queryFn: () => read<DiffFileReply>(diffFileUrl(post.id, file.path, file.pr), peerOf(post)),
    staleTime: 60_000,
  })
  const d = f.data
  let body
  if (f.isLoading) body = <AfLoader>Loading the file…</AfLoader>
  else if (f.error) {
    body = (
      <div className="wfl__err" role="alert">
        <span>File not available: {words(f.error)}.</span>
        <Button variant="outline" size="xs" onClick={() => void f.refetch()}>Retry</Button>
      </div>
    )
  } else if (!d) body = null
  else if (d.status === "removed") body = <p className="ax-wall__empty text-[13px]">{d.ref} removes this file.</p>
  else if (d.status === "binary") body = <p className="ax-wall__empty text-[13px]">Binary file: not shown.</p>
  else {
    const changed = new Set(d.changed)
    body = (
      <>
        <p className="wcx__at">{d.ref}{d.headSha ? <> at <span className="wdf__sha">{d.headSha.slice(0, 12)}</span></> : null} · {d.changed.length} lines added or changed</p>
        <div className="wdf__w">
          <table className="wdf__t wcx__file"><tbody>
            {d.lines.map((l, i) => (
              <tr key={i} className={changed.has(i + 1) ? "is-add" : undefined}><td className="wdf__n">{i + 1}</td><td className="wdf__c">{l}</td></tr>
            ))}
          </tbody></table>
        </div>
        {d.truncated ? <p className="wdf__cut">The file is long: only its first lines are shown.</p> : null}
      </>
    )
  }
  return (
    <div data-shell="files" data-files="file" className="flex flex-col gap-2">
      <div className="flex min-h-8 items-center gap-2">
        <Button variant="ghost" size="xs" className="-ml-2 mr-auto" onClick={onBack}>
          <Icon name="arrow-left" className="size-3.5" />Changes
        </Button>
      </div>
      <RequestHead post={post} list={[post]} path={file.path} />
      {body}
    </div>
  )
}
