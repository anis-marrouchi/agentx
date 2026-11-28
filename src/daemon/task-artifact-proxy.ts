import type { IncomingMessage, ServerResponse } from "http"
import { basename } from "path"
import { Readable } from "stream"
import { APP_FILES_PATH, fileHeaders } from "./app-files-api"
import { ARTIFACT_LIMITS, artifactType } from "@/utils/artifact-sentinel"

// --- GET /api/task/artifact: a file a run sent, for the Hub's Session tab (#2101 R15) ---
//
// The dashboard half, owner only (board-dashboard.ts checks that and the
// node allowlist). The node's own mesh-gated GET /app-files
// (app-files-api.ts) does the real checks, as it does for the phone's
// files (app-files.ts): only a regular file inside the agent's workspace,
// of a type that is served, under the size cap. The headers are set here
// again from the declared name, so a node can't make the Hub run a page.

/** Waiting for the node to start answering; the body may take longer. */
const HEADERS_TIMEOUT_MS = 15_000

export async function proxyTaskArtifact(
  req: IncomingMessage,
  res: ServerResponse,
  target: { url: string; token?: string },
  agent: string,
  file: string,
): Promise<void> {
  const method = req.method === "HEAD" ? "HEAD" : "GET"
  const type = artifactType(file)
  if (!type) return json(res, 415, { error: "this type of file is not served" })

  const ac = new AbortController()
  res.on("close", () => ac.abort())
  const timer = setTimeout(() => ac.abort(), HEADERS_TIMEOUT_MS)
  let r: Response
  try {
    const qs = new URLSearchParams({ agent, file })
    r = await fetch(`${target.url.replace(/\/+$/, "")}${APP_FILES_PATH}?${qs}`, {
      method,
      headers: {
        ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}),
        ...(typeof req.headers.range === "string" ? { Range: req.headers.range } : {}),
      },
      signal: ac.signal,
    })
  } catch {
    return json(res, 502, { error: "The computer that made this file did not answer." })
  } finally {
    clearTimeout(timer)
  }

  if (r.status !== 200 && r.status !== 206) {
    const detail = await r.json().then((j: any) => j?.error).catch(() => "")
    // The node's refusals mean something to the owner; anything else is the
    // node failing (or too old to have the route).
    const status = [403, 404, 413, 415, 416].includes(r.status) ? r.status : 502
    return json(res, status, { error: detail || `The computer that made this file answered HTTP ${r.status}.` })
  }
  const length = Number(r.headers.get("content-length") || 0)
  if (length > ARTIFACT_LIMITS.bytes) {
    ac.abort()
    return json(res, 413, { error: "the file is too large" })
  }
  const range = r.headers.get("content-range")
  res.writeHead(r.status, {
    ...fileHeaders(type.mime, basename(file), type.kind),
    ...(r.headers.get("content-length") ? { "Content-Length": String(length) } : {}),
    ...(r.status === 206 && range ? { "Content-Range": range } : {}),
  })
  if (method === "HEAD" || !r.body) { res.end(); return }
  // Never more than the cap, whatever the node sends.
  let sent = 0
  const body = Readable.fromWeb(r.body as any)
  body.on("data", (chunk: Buffer) => {
    sent += chunk.length
    if (sent > ARTIFACT_LIMITS.bytes) { body.destroy(); res.destroy() }
  })
  body.on("error", () => res.destroy())
  body.pipe(res)
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" })
  res.end(JSON.stringify(body))
}
