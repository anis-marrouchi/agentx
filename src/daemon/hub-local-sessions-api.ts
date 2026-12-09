// --- /api/admin/hub/local-sessions (#2109 S1, S3) ---
//
//   GET  /api/admin/hub/local-sessions[/<id>]   the list, one session's thread
//   POST /api/admin/hub/local-sessions/<id>/send  a message for that session
//        ({ text }), queued in its inbox until the person runs /inbox there
//
// The Hub's "On this Mac" group: the Claude Code sessions a person opened on
// this machine, from the daemon's /attach/local (attach/local-sessions.ts).
// The dashboard is its own process, so it asks the daemon, which answers
// loopback callers only. Owner only: a thread carries the person's own
// prompts and the answers they got.

export const LOCAL_SESSIONS_PATH = "/api/admin/hub/local-sessions"

/** The daemon path for a Hub path, or null when it is not this route. */
export function localSessionsTarget(method: string, path: string): string | null {
  if (method === "GET" && path === LOCAL_SESSIONS_PATH) return "/attach/local"
  const prefix = LOCAL_SESSIONS_PATH + "/"
  if (!path.startsWith(prefix)) return null
  // A session id is Claude Code's UUID; anything else is not asked for.
  const m = path.slice(prefix.length).match(/^([A-Za-z0-9-]{1,80})(\/send)?$/)
  if (!m) return null
  if (method === "GET" && !m[2]) return "/attach/local/" + m[1]
  if (method === "POST" && m[2]) return "/attach/local/" + m[1] + "/send"
  return null
}

/** Ask the daemon; its status and body go back as they are. `send` makes
 *  it a POST with that body. */
export async function readLocalSessions(daemonUrl: string, target: string, fetchImpl: typeof fetch = fetch, send?: unknown): Promise<{ status: number; body: unknown }> {
  const base = daemonUrl.replace(/\/+$/, "")
  try {
    const r = await fetchImpl(base + target, {
      signal: AbortSignal.timeout(3000),
      ...(send === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(send) }),
    })
    const body = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
    return { status: r.status, body }
  } catch (e: any) {
    return { status: 502, body: { error: "daemon unreachable", message: e?.message || String(e) } }
  }
}
