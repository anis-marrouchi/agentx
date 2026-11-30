// --- What /voice/live needs from the daemon: settings, the agent, /ask (#2796 PR 2) ---
//
// Kept apart from index.ts so the rules are tested without a daemon:
// which engine and key a talk opens with, which agent its tasks go to,
// and the Settings › Voice test (open a session, then close it).

import type { IncomingMessage } from "http"
import type { DaemonConfig } from "./config"
import { LiveSession, type OrbSocket } from "@/voice/live/session"
import { QwenLive, QwenLiveError, type QwenLiveConfig, type WsFactory } from "@/voice/live/qwen-live"
import type { LiveUsageStore } from "@/voice/live/usage-store"

/** Qwen's settings when a live talk can open, or why it cannot. */
export function liveConfigOf(config: DaemonConfig): QwenLiveConfig | { refuse: string } {
  const live = config.voice.live
  if (live?.engine !== "qwen") return { refuse: "Live voice is off: Settings › Voice has the classic engine." }
  const q = live.qwen
  if (!q.apiKey || !q.workspace) return { refuse: "Qwen Live needs its key and workspace in Settings › Voice." }
  return { apiKey: q.apiKey, workspace: q.workspace, region: q.region, model: q.model }
}

/** True when a reload must end open talks (C5): the engine, key, workspace,
 *  region or model changed. The key is compared as loaded, so a new key in
 *  .env behind the same `${QWEN_LIVE_API_KEY}` counts too (Hakim's N1). */
export function liveSettingsChanged(prev: DaemonConfig, next: DaemonConfig): boolean {
  return JSON.stringify(prev.voice?.live ?? null) !== JSON.stringify(next.voice?.live ?? null)
}

/** The orb's chosen agent (?agent=), when it is one of ours; else the node's default. */
export function liveAgentOf(config: DaemonConfig, url: string | undefined): string {
  const asked = new URL(url ?? "/", "http://x").searchParams.get("agent") ?? ""
  if (asked && config.agents[asked]) return asked
  return config.node.defaultAgent || Object.keys(config.agents)[0] || ""
}

/** One task, run through this daemon's own /ask: the orb's call path. */
export function askVia(askUrl: string) {
  return async (agent: string, message: string, signal: AbortSignal): Promise<string> => {
    const r = await fetch(askUrl, {
      method: "POST", signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, agent, session: "voice-live" }),
    })
    const data: any = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(typeof data?.error === "string" ? data.error : `ask answered ${r.status}`)
    return String(data?.full ?? data?.text ?? "")
  }
}

export function liveSessionFactory(o: {
  config: () => DaemonConfig
  askUrl: string
  usage: LiveUsageStore
  log: (line: string) => void
  ws?: WsFactory
}) {
  return (socket: OrbSocket, req: Pick<IncomingMessage, "url">): LiveSession | { refuse: string } => {
    const cfg = o.config()
    const qwen = liveConfigOf(cfg)
    if ("refuse" in qwen) return qwen
    return new LiveSession(socket, { qwen, agent: liveAgentOf(cfg, req.url), ask: askVia(o.askUrl), usage: o.usage, log: o.log, ws: o.ws })
  }
}

/** Settings › Voice › Test: opens a session and closes it at once. */
export async function testLive(config: DaemonConfig, ws?: WsFactory): Promise<{ ok: true } | { ok: false; error: string }> {
  const live = config.voice.live
  const q = live?.qwen
  if (!q?.apiKey || !q.workspace) return { ok: false, error: "Save the key and the workspace first." }
  const s = new QwenLive({ apiKey: q.apiKey, workspace: q.workspace, region: q.region, model: q.model }, {}, ws)
  try {
    await s.open()
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof QwenLiveError ? e.message : "Qwen Live could not start." }
  } finally {
    s.close()
  }
}
