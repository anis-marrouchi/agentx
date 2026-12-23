import type { ResumeChange, ResumeComment, WorkReader, WorkRecord, WorkRef } from "./types"

// --- An issue or merge request with its comments, links and changes, from GitLab ---
//
// A brief reads up to 20 of these, so each asks for as little as it can:
// comments without GitLab's own system notes (those cost the server the
// most), and no title for an issue that a list of links already described.

const TIMEOUT_MS = 10_000
const time = (v: unknown) => Date.parse(String(v ?? "")) || 0

function changeOf(mr: any): ResumeChange {
  const state = mr.state === "merged" ? "merged" : mr.state === "closed" ? "closed" : mr.draft ? "draft" : "open"
  const ref = String(mr.references?.full ?? `!${mr.iid}`)
  return {
    ref, project: ref.replace(/!\d+$/, ""), title: mr.title ?? "", by: mr.author?.username ?? "?", state,
    at: time(state === "merged" ? mr.merged_at : mr.created_at), url: mr.web_url ?? "", branch: mr.source_branch,
  }
}

function commentsOf(notes: any[], url: string): ResumeComment[] {
  return notes.filter((n) => !n.system)
    .map((n) => ({ at: time(n.created_at), by: n.author?.username ?? "?", text: n.body ?? "", url: `${url}#note_${n.id}` }))
}

/** One read of GitLab's API; throws on anything but a good answer. `token` is
 *  read at each call: the asking agent's own, when it has one. */
export function gitlabGet(host: string, token: () => string | undefined, fetchImpl: typeof fetch = fetch): (path: string) => Promise<Response> {
  const base = `${host.replace(/\/+$/, "")}/api/v4`
  return async (path) => {
    const t = token()
    if (!t) throw new Error("no GitLab token")
    const res = await fetchImpl(`${base}${path}`, { headers: { "PRIVATE-TOKEN": t }, signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!res.ok) throw new Error(`GitLab answered ${res.status}`)
    return res
  }
}

export function gitlabReader(host: string, token: () => string | undefined, fetchImpl: typeof fetch = fetch): WorkReader {
  const read = gitlabGet(host, token, fetchImpl)
  const get = async (path: string): Promise<any> => (await read(path)).json()
  return async (project, ref, withLinks): Promise<WorkRecord> => {
    const at = `/projects/${encodeURIComponent(project)}/${ref.change ? "merge_requests" : "issues"}/${ref.number}`
    const seen = ref.seen as any
    const [item, notes, linked, changes] = await Promise.all([
      seen ?? get(at),
      seen?.user_notes_count === 0 ? [] : get(`${at}/notes?activity_filter=only_comments&sort=desc&order_by=created_at&per_page=100`),
      withLinks ? get(ref.change ? `${at}/closes_issues` : `${at}/links`) : [],
      ref.change ? [] : get(`${at}/related_merge_requests?per_page=100`),
    ])
    const links: WorkRef[] = (linked as any[]).filter((l) => l.project_id === item.project_id).map((l) => ({ number: l.iid, change: false, seen: l }))
    return {
      ref, title: item.title ?? "", url: item.web_url ?? "", comments: commentsOf(notes, item.web_url ?? ""),
      changes: (ref.change ? [item] : changes as any[]).map(changeOf), links,
    }
  }
}
