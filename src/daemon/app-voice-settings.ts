import type { IncomingMessage, ServerResponse } from "http"
import { readJson } from "./app-fleet"
import type { DaemonTarget } from "./app-chat-relay"
import type { VoiceSettingsPatch, VoiceSettingsView } from "./voice-settings-api"

// --- Phone app: voice settings (/api/app/voice/settings, #3269) ---
//
//   GET   {general: {phoneMode, engine, talkModel, jobs: {live}}, providers}
//   POST  {general: {phoneMode?, engine?, talkModel?, jobs?: {live}}}
//
// `engine` is the live talk's engine in both. The daemon's own answer calls
// it liveEngine, as its `engine` is what older desktop apps read.
//
// Runs behind the device-token check in app-routes.ts: a paired phone is
// the owner's, as for the live talk (app-voice-live.ts). Nothing is kept
// here. Both verbs go to the daemon's /voice/settings, which desktop
// Settings › Voice uses too, so agentx.json stays the only copy and the
// daemon's checks and messages are the same on both. The phone sees and
// changes only the fields below; the rest of the settings stay on the
// computer.

export const APP_VOICE_SETTINGS_PATH = "/api/app/voice/settings"
const FIELDS = new Set(["phoneMode", "engine", "talkModel", "jobs"])

/** The part of the settings a phone may see. */
export function phoneVoiceSettings(view: VoiceSettingsView) {
  const g = view.general
  return {
    general: { phoneMode: g.phoneMode, engine: g.liveEngine, talkModel: g.talkModel, jobs: { live: g.jobs.live } },
    providers: view.providers
      .filter((p) => p.jobs.includes("live"))
      .map((p) => ({ id: p.id, label: p.label, ...("keySet" in p ? { keySet: p.keySet } : {}) })),
  }
}

/** Why a phone may not send this body, or null. The values themselves are
 *  checked by the daemon (checkVoiceSettings). */
export function phonePatchProblem(body: Record<string, unknown>): string | null {
  const g = body.general
  if (Object.keys(body).some((k) => k !== "general") || !isObject(g) || !Object.keys(g).length) return "Send {\"general\": {…}} with the settings to change."
  const other = Object.keys(g).find((k) => !FIELDS.has(k))
  if (other) return `"${other}" can't be changed from the phone.`
  if (g.jobs !== undefined && (!isObject(g.jobs) || Object.keys(g.jobs).some((k) => k !== "live"))) return "Only the live talk's engine can be changed from the phone."
  return null
}

export async function handleAppVoiceSettings(req: IncomingMessage, res: ServerResponse, path: string, method: string, daemon: DaemonTarget): Promise<boolean> {
  if (path !== APP_VOICE_SETTINGS_PATH) return false
  if (method === "GET") return relay(res, daemon)
  if (method !== "POST") return json(res, 405, { error: "GET or POST" })
  // A cross-site form can't send JSON.
  if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
    return json(res, 415, { error: "Send the body as application/json." })
  }
  let body: Record<string, unknown>
  try { body = await readJson(req, 4096) } catch { return json(res, 400, { error: "expected a small JSON object" }) }
  const problem = phonePatchProblem(body)
  if (problem) return json(res, 400, { error: problem })
  return relay(res, daemon, body as VoiceSettingsPatch)
}

/** Reads the daemon's settings, or saves `patch`, and answers with the phone's part. */
async function relay(res: ServerResponse, daemon: DaemonTarget, patch?: VoiceSettingsPatch): Promise<true> {
  let status: number
  let out: any
  try {
    const r = await fetch(daemon.url.replace(/\/+$/, "") + "/voice/settings", {
      method: patch ? "POST" : "GET",
      headers: { ...(patch ? { "Content-Type": "application/json" } : {}), ...(daemon.token ? { Authorization: `Bearer ${daemon.token}` } : {}) },
      ...(patch ? { body: JSON.stringify(patch) } : {}),
      signal: AbortSignal.timeout(30_000),
    })
    status = r.status
    out = await r.json().catch(() => null)
  } catch (e: any) {
    return json(res, 502, { error: e?.name === "TimeoutError" ? "AgentX took too long to answer." : "Could not reach AgentX on this computer." })
  }
  if (status !== 200) {
    return json(res, status, { error: out?.error ?? `AgentX answered HTTP ${status}.`, ...(out?.errors ? { errors: out.errors } : {}) })
  }
  const view = patch ? out?.settings : out
  // The dashboard can be newer than the daemon until both restart.
  if (!view?.general?.phoneMode) return json(res, 503, { error: "AgentX on this computer is too old for voice settings on the phone. Update it." })
  return json(res, 200, phoneVoiceSettings(view))
}

const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x)

function json(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
  res.end(JSON.stringify(body))
  return true
}
