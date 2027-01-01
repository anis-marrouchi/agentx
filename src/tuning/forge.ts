// --- The issue a job is about, read on its forge (#2490) ---
//
// The state now, whether it moved since the last run, and the open pull
// or merge requests that name it. Read only, with the connectors the
// request checks use; a read that fails is said, never guessed.

import { forgeGet, forgeHeaders, type ForgeConnectors } from "@/requests/checkers/issue"
import type { MovementReader } from "@/requests/checkers/issue-movement"

export type Forge = "github" | "gitlab"
export interface HomeState { state: string; movedAt?: number; openPrs: Array<{ ref: string; link?: string }> }
export type HomeReader = (home: string, text: string) => Promise<HomeState | { error: string } | null>

/** The forge a home is on: from the link that named it, else the node's
 *  default. Never tried on both: the same path can be another project. */
export function forgeOfHome(home: string, text: string, fallback: Forge | null): Forge | null {
  if (home.includes("!")) return "gitlab"
  const m = /^(.+)#(\d+)$/.exec(home)
  if (!m) return null
  const at = text.toLowerCase()
  if (at.includes(`github.com/${m[1]}/issues/${m[2]}`) || at.includes(`github.com/${m[1]}/pull/${m[2]}`)) return "github"
  if (at.includes(`/${m[1]}/-/issues/${m[2]}`)) return "gitlab"
  return fallback
}

export function homeReader(connectors: ForgeConnectors, movement: MovementReader, fallback: Forge | null, doFetch: typeof fetch = fetch): HomeReader {
  return async (home, text) => {
    const forge = forgeOfHome(home, text, fallback)
    const m = /^(.+)([#!])(\d+)$/.exec(home)
    if (!forge || !m) return null
    const [, project, , n] = m
    const [read, prs] = await Promise.all([movement(forge, home), openPrs(forge, project, n, m[2] === "!")])
    if (!read.ok) return { error: read.error }
    const movedAt = read.times.length ? Math.max(...read.times) : undefined
    return { state: read.state, ...(movedAt ? { movedAt } : {}), openPrs: prs }
  }

  async function openPrs(forge: Forge, project: string, n: string, isMr: boolean): Promise<HomeState["openPrs"]> {
    if (isMr) return []
    if (forge === "github") {
      const c = connectors.github
      if (!c) return []
      const q = encodeURIComponent(`repo:${project} is:pr is:open ${n}`)
      const r = await forgeGet(doFetch, `${c.apiUrl.replace(/\/$/, "")}/search/issues?per_page=10&q=${q}`, forgeHeaders("github", connectors))
      if (!r.ok || !Array.isArray(r.body?.items)) return []
      const names = new RegExp(`(?:#|/issues/)${n}\\b`)
      return r.body.items
        .filter((p: any) => String(p?.number) !== n && names.test(`${p?.title ?? ""}\n${p?.body ?? ""}`))
        .slice(0, 3).map((p: any) => ({ ref: `#${p.number}`, link: String(p.html_url ?? "") || undefined }))
    }
    const c = connectors.gitlab
    if (!c) return []
    const r = await forgeGet(doFetch, `${c.url.replace(/\/$/, "")}/api/v4/projects/${encodeURIComponent(project)}/issues/${n}/related_merge_requests`, forgeHeaders("gitlab", connectors))
    if (!r.ok || !Array.isArray(r.body)) return []
    return r.body.filter((p: any) => p?.state === "opened").slice(0, 3).map((p: any) => ({ ref: `!${p.iid}`, link: String(p.web_url ?? "") || undefined }))
  }
}
