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
import { liveInstructions, personaOf, LIVE_HISTORY_TURNS, type LiveTurn } from "@/voice/live/context"
import type { AssistantStore } from "./assistant-store"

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

/** Qwen Live voices of each sound, checked on the live endpoint 2026-11-30
 *  (3.1 realtime-flash): median pitch daniel 117 Hz, hannah 195 Hz. Sent
 *  nothing, Qwen speaks longanqian_v3.1, a woman's voice (261 Hz). */
export const QWEN_LIVE_MALE_VOICE = "daniel"
export const QWEN_LIVE_FEMALE_VOICE = "hannah"

/** The voice an agent speaks with in a live talk: its own `voice.qwen`,
 *  else a woman's voice when its `voice.gender` is female, else a man's. */
export function liveVoiceOf(config: DaemonConfig, agent: string): string {
  const v = config.agents[agent]?.voice
  if (v?.qwen) return v.qwen
  return v?.gender === "female" ? QWEN_LIVE_FEMALE_VOICE : QWEN_LIVE_MALE_VOICE
}

/** One task, run through this daemon's own /ask: the orb's call path. */
export function askVia(askUrl: string) {
  return async (agent: string, message: string, signal: AbortSignal): Promise<string> => {
    const r = await fetch(askUrl, {
      method: "POST", signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, agent, session: "voice-live", live: true }),
    })
    const data: any = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(typeof data?.error === "string" ? data.error : `ask answered ${r.status}`)
    return String(data?.full ?? data?.text ?? "")
  }
}

/** One agent's chat as a live talk sees it: what was said, and where a
 *  talk's own exchanges are kept. */
export interface LiveChat {
  history: LiveTurn[]
  record: (said: string, answer: string) => void
}

/**
 * The agent's newest Hub chat, the one the classic orb and the Hub chat
 * reopen (#2101): its last turns go into the voice's instructions, and each
 * spoken exchange is added to it. With no chat yet, the first exchange
 * starts one.
 */
export function assistantChat(store: AssistantStore, agent: string): LiveChat {
  let threadId = store.listThreads(1, agent)[0]?.id
  const history: LiveTurn[] = threadId
    ? store.messages(threadId)
      .filter((m) => m.status === "done" && m.content && !m.notice)
      .slice(-LIVE_HISTORY_TURNS)
      .map((m) => ({ role: m.role, content: m.content }))
    : []
  return {
    history,
    record: (said, answer) => {
      const question = said || "(spoken)"
      if (!threadId) threadId = store.createThread(agent, null, question).id
      const seq = store.appendTurn(threadId, question)
      store.resolve(threadId, seq, answer || "(no answer)", "done")
    },
  }
}

export function liveSessionFactory(o: {
  config: () => DaemonConfig
  askUrl: string
  usage: LiveUsageStore
  log: (line: string) => void
  /** The agent's chat; none when the node has no SQLite. */
  chat?: (agent: string) => LiveChat | undefined
  ws?: WsFactory
}) {
  return (socket: OrbSocket, req: Pick<IncomingMessage, "url">): LiveSession | { refuse: string } => {
    const cfg = o.config()
    const qwen = liveConfigOf(cfg)
    if ("refuse" in qwen) return qwen
    const agent = liveAgentOf(cfg, req.url)
    let chat: LiveChat | undefined
    try { chat = o.chat?.(agent) } catch (e: any) {
      // The talk still opens, as the agent but without the chat so far.
      o.log(`[voice-live] chat of ${agent} not read: ${e?.message ?? e}`)
    }
    const a = cfg.agents[agent]
    const name = a?.name || agent
    const instructions = liveInstructions({ name, persona: personaOf(name, a?.systemPrompt), style: a?.voice?.style }, chat?.history)
    return new LiveSession(socket, {
      qwen: { ...qwen, instructions, voice: liveVoiceOf(cfg, agent) }, agent, ask: askVia(o.askUrl), usage: o.usage, log: o.log, ws: o.ws,
      ...(chat ? { record: chat.record } : {}),
    })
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
