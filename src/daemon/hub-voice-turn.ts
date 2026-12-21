import type { IncomingMessage, ServerResponse } from "http"
import { isStop } from "@/voice/talk"
import type { DaemonTarget } from "./app-chat-relay"
import { readRaw } from "./voice-io-api"

// --- A spoken turn from the Hub (#2108 PR B) ---
//
// Holding Space in the agent Chat's empty box talks to the agent the way
// Option-Space does: the same daemon calls, in the same order as the
// AgentX Voice app (apps/mac-voice main.swift, the release path):
//
//   press      POST /voice/hush            whatever is speaking stops, the queue holds
//   no words   POST /voice/queue/resume    nothing was said: the queue plays on
//   words      POST /voice/door {text}     2xx: a talk, a lesson or "stop" took them; done
//              "stop" with nothing to stop  POST /voice/stop; done
//              POST /voice/address {text, target}   "Ops, …" asks Ops this once
//              POST /ask {message, agent, session}  the real voice mode: "talk to X" switches
//              POST /voice/queue {text, agentId, kind: "answer"}  this Mac says the answer
//
// The routes, on the dashboard, the owner's alone:
//   POST /api/hub/voice/hush
//   POST /api/hub/voice/resume
//   POST /api/hub/voice/turn {text, agent, session}
//
// The session is the Hub window's own ("hub:<random>"), so a "talk to Ops"
// said in the Hub does not move Option-Space (design note v2, 2.3). Only an
// /ask answer is queued: the browser never chooses what this Mac says.

export const HUB_VOICE_PREFIX = "/api/hub/voice/"
const TEXT_MAX = 4000
const ID = /^[A-Za-z0-9_.:@-]{1,128}$/
const SESSION = /^hub:[A-Za-z0-9-]{6,64}$/

export interface DaemonReply { status: number; body: any }
/** One POST to this Mac's daemon. */
export type DaemonCall = (path: string, body: Record<string, unknown>) => Promise<DaemonReply>

export type HubVoiceTurn =
  | { outcome: "door" }
  | { outcome: "stopped" }
  | { outcome: "switched"; agentId: string; text: string }
  | { outcome: "answered"; agentId: string; text: string; said: boolean }
  | { outcome: "dropped"; agentId: string }
  | { outcome: "failed"; error: string; agentId?: string }

const ok = (r: DaemonReply) => r.status >= 200 && r.status < 300

/** The words after the release: door, then the agent, then the queue. */
export async function runHubVoiceTurn(
  input: { text: string; agent: string; session: string },
  call: DaemonCall,
): Promise<HubVoiceTurn> {
  const text = input.text.trim()
  if (ok(await call("/voice/door", { text }))) return { outcome: "door" }
  if (isStop(text)) {
    await call("/voice/stop", {})
    return { outcome: "stopped" }
  }
  const addressed = await call("/voice/address", { text, target: input.agent })
  const agent = ok(addressed) && typeof addressed.body?.agentId === "string" && addressed.body.agentId ? addressed.body.agentId : input.agent
  const asked = await call("/ask", { message: text, agent, session: input.session })
  const b = asked.body ?? {}
  const agentId = typeof b.agentId === "string" && b.agentId ? b.agentId : agent
  if (b.dropped) return { outcome: "dropped", agentId }
  if (!ok(asked)) return { outcome: "failed", agentId, error: typeof b.error === "string" ? b.error : `HTTP ${asked.status}` }
  const said = typeof b.text === "string" ? b.text.trim() : ""
  if (!said) return { outcome: "failed", agentId, error: "no answer" }
  const queued = await call("/voice/queue", { text: said, agentId, kind: "answer" })
  if (b.switched) return { outcome: "switched", agentId, text: said }
  return { outcome: "answered", agentId, text: said, said: ok(queued) }
}

export function isHubVoicePath(path: string): boolean {
  return path === HUB_VOICE_PREFIX + "hush" || path === HUB_VOICE_PREFIX + "resume" || path === HUB_VOICE_PREFIX + "turn"
}

/** A DaemonCall to this dashboard's own daemon, with its token. */
export function daemonCall(daemon: DaemonTarget, fetchFn: typeof fetch = fetch): DaemonCall {
  return async (path, body) => {
    const r = await fetchFn(daemon.url + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(daemon.token ? { Authorization: `Bearer ${daemon.token}` } : {}) },
      body: JSON.stringify(body),
    })
    return { status: r.status, body: await r.json().catch(() => ({})) }
  }
}

export async function handleHubVoice(
  req: IncomingMessage, res: ServerResponse, path: string,
  deps: { owner: boolean; call: DaemonCall; log?: (m: string) => void },
): Promise<true> {
  if (!deps.owner) { req.resume(); return json(res, 401, { error: "unauthorized" }) }
  if (req.method !== "POST") { req.resume(); return json(res, 405, { error: "POST" }) }
  const raw = await readRaw(req, 16 * 1024)
  if (!raw) return json(res, 413, { error: "request too large" })
  let body: any
  try { body = JSON.parse(raw.toString("utf8") || "{}") } catch { return json(res, 400, { error: "expected JSON" }) }
  try {
    if (path.endsWith("/hush")) { const r = await deps.call("/voice/hush", {}); return json(res, r.status, r.body) }
    if (path.endsWith("/resume")) { const r = await deps.call("/voice/queue/resume", {}); return json(res, r.status, r.body) }
    const text = typeof body?.text === "string" ? body.text.slice(0, TEXT_MAX) : ""
    const agent = typeof body?.agent === "string" ? body.agent : ""
    const session = typeof body?.session === "string" ? body.session : ""
    if (!text.trim()) return json(res, 400, { error: "text is required" })
    if (!ID.test(agent)) return json(res, 400, { error: "agent is required" })
    if (!SESSION.test(session)) return json(res, 400, { error: "session must be hub:<id>" })
    const turn = await runHubVoiceTurn({ text, agent, session }, deps.call)
    deps.log?.(`[hub-voice] ${agent} → ${turn.outcome}${"agentId" in turn && turn.agentId ? ` (${turn.agentId})` : ""}`)
    return json(res, 200, turn)
  } catch (e: any) {
    return json(res, 502, { error: "could not reach the daemon", message: e?.message || String(e) })
  }
}

function json(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
  res.end(JSON.stringify(body))
  return true
}
