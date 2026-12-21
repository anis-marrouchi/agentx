// The Hub's Voice thread: one agent's spoken and typed turns together (#2108).
//
//   GET /api/hub/voice-thread?agent=&before=&limit=
//       {agent, peer, items, next, unreachable}: newest first, `limit`
//       (default 20, at most 50) items per page. `next` is the `before` for
//       the page after this one (ms since the epoch), null on the last page.
//
// Sources, merged by time (design note v2, #2108 c7086585380):
//   (a) voice turns: task_traces rows on the voice channel with chat id
//       "voice:<agent>", read through listVoiceHistory with its chat filter;
//   (b) the agent's local phone conversations (app-chat-store), typed turns
//       and the open-requests voice turns with their `via: "voice"` mark;
//   (c) voice_switches rows at either end, as dividers.
// App-channel task_traces rows are never read, so an open-requests voice
// turn shows once, from (b), where its question and answer already sit.
//
// An agent on a mesh peer: its turns live on the peer. They are read live
// from the peer's /voice/history with chat=voice:<this node>, and this side
// keeps only the rows whose chatId is exactly that (a peer that ignores the
// filter, or predates it, cannot leak another node's turns into the thread).
// When the peer cannot be reached, `unreachable` names it and the page still
// holds this node's dividers. Nothing is copied to this node.
//
// Gated like /voice/history (isMeshGatedPath): loopback free, off-box needs
// the mesh token.

import type Database from "better-sqlite3"
import type { AppChatMessage, AppChatStore } from "@/daemon/app-chat-store"
import { listVoiceHistory, clip, HISTORY_DEFAULT_LIMIT, HISTORY_MAX_LIMIT, type VoiceExchangeSummary } from "@/daemon/voice-history-api"
import { voiceSwitchesOf } from "@/storage/voice-switches"
import type { Reply } from "@/daemon/voice-talk-api"

export const VOICE_THREAD_PATH = "/api/hub/voice-thread"
/** Cap on a typed turn's text in the thread; the full text is in its conversation. */
export const CHAT_CONTENT_MAX = 2_000
const PEER_TIMEOUT_MS = 4_000

export type VoiceThreadItem =
  | {
      kind: "voice"
      id: string
      at: number
      status: string
      durationMs: number | null
      question: string
      answerPreview: string
      answerChars: number
      error: string | null
      /** The task page on this node; null for a peer's turn. */
      taskPath: string | null
    }
  | {
      kind: "chat"
      id: string
      at: number
      role: AppChatMessage["role"]
      content: string
      via: "voice" | null
      status: AppChatMessage["status"] | null
      conversationId: string
    }
  | {
      kind: "switch"
      id: string
      at: number
      /** "to": this agent handed the session to `other`. "from": `other`
       *  handed the session to this agent. */
      direction: "to" | "from"
      other: string
      /** The mesh peer of the agent switched to, when remote. */
      peer: string | null
    }

export interface VoiceThreadPage {
  agent: string
  /** The mesh peer hosting the agent; null for a local agent. */
  peer: string | null
  items: VoiceThreadItem[]
  next: string | null
  /** Set when the agent's peer could not be read for this page. */
  unreachable: { peer: string; error: string } | null
}

export interface PeerTarget { peer: string; url: string; headers: Record<string, string> }

export interface VoiceThreadDeps {
  db: Database.Database | null
  chats: Pick<AppChatStore, "messagesWith"> | null
  /** This node's id: the chat id a peer files our voice turns under. */
  nodeId: string
  isLocal: (agentId: string) => boolean
  /** The peer hosting a remote agent, with its mesh auth; null when unknown. */
  peerOf: (agentId: string) => PeerTarget | null
  fetch?: typeof fetch
  now?: () => number
}

export function isVoiceThreadPath(path: string): boolean {
  return path === VOICE_THREAD_PATH
}

function limitOf(raw: string | null): number {
  const n = parseInt(String(raw ?? ""), 10)
  if (!Number.isFinite(n) || n < 1) return HISTORY_DEFAULT_LIMIT
  return Math.min(n, HISTORY_MAX_LIMIT)
}

function voiceItem(x: VoiceExchangeSummary, local: boolean): VoiceThreadItem {
  return {
    kind: "voice", id: `v:${x.id}`, at: x.at, status: x.status, durationMs: x.durationMs,
    question: x.question, answerPreview: x.answerPreview, answerChars: x.answerChars, error: x.error,
    taskPath: local ? `/tasks/${encodeURIComponent(x.id)}?agent=${encodeURIComponent(x.agentId)}&channel=voice` : null,
  }
}

/** Reads a peer's voice rows for this node. Throws when it cannot. */
async function peerRows(
  deps: VoiceThreadDeps, target: PeerTarget, agent: string, before: number, limit: number,
): Promise<VoiceExchangeSummary[]> {
  const chat = `voice:${deps.nodeId}`
  const qs = new URLSearchParams({ agent, chat, limit: String(limit + 1), before: String(before) })
  const res = await (deps.fetch ?? fetch)(`${target.url.replace(/\/$/, "")}/voice/history?${qs}`, {
    headers: target.headers, signal: AbortSignal.timeout(PEER_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = await res.json() as { exchanges?: unknown }
  const rows = Array.isArray(body?.exchanges) ? body.exchanges as VoiceExchangeSummary[] : []
  // Our filter, whatever the peer did with `chat`: only this node's turns,
  // only this agent's, only inside the page window.
  return rows.filter((r) => r && r.chatId === chat && r.agentId === agent && typeof r.at === "number" && r.at < before)
    .map((r) => ({ ...r, question: clip(String(r.question ?? ""), 200), answerPreview: clip(String(r.answerPreview ?? ""), 240) }))
}

export async function readVoiceThread(
  deps: VoiceThreadDeps, q: { agent?: string | null; before?: string | null; limit?: string | null },
): Promise<{ ok: true; page: VoiceThreadPage } | { ok: false; status: number; error: string }> {
  const db = deps.db
  if (!db) return { ok: false, status: 503, error: "sqlite not opened" }
  const agent = (q.agent ?? "").trim()
  if (!agent || agent.length > 120) return { ok: false, status: 400, error: "agent is required" }
  const beforeRaw = (q.before ?? "").trim()
  if (beforeRaw && !/^\d+$/.test(beforeRaw)) return { ok: false, status: 400, error: "before: a time in ms since the epoch" }
  const before = beforeRaw ? Number(beforeRaw) : (deps.now ?? Date.now)() + 1
  const limit = limitOf(q.limit ?? null)

  const local = deps.isLocal(agent)
  const target = local ? null : deps.peerOf(agent)
  if (!local && !target) return { ok: false, status: 404, error: `Unknown agent: ${agent}` }

  const items: VoiceThreadItem[] = []
  // Each source can fill the page alone: take limit+1 of each.
  let full = false
  let unreachable: VoiceThreadPage["unreachable"] = null
  if (local) {
    const page = listVoiceHistory(db, { agent, chat: `voice:${agent}`, limit: limit + 1, before: String(before) })
    if (page.ok) {
      items.push(...page.exchanges.map((x) => voiceItem(x, true)))
      if (page.exchanges.length > limit || page.next) full = true
    }
    const msgs = deps.chats?.messagesWith("local", agent, before, limit + 1) ?? []
    if (msgs.length > limit) full = true
    for (const m of msgs) {
      items.push({
        kind: "chat", id: `m:${m.id}`, at: m.at, role: m.role,
        content: m.content.length > CHAT_CONTENT_MAX ? `${m.content.slice(0, CHAT_CONTENT_MAX)}…` : m.content,
        via: m.via === "voice" ? "voice" : null, status: m.status ?? null, conversationId: m.conversationId,
      })
    }
  } else if (target) {
    try {
      const rows = await peerRows(deps, target, agent, before, limit)
      if (rows.length > limit) full = true
      items.push(...rows.map((x) => voiceItem(x, false)))
    } catch (e: any) {
      unreachable = { peer: target.peer, error: String(e?.message ?? e).slice(0, 200) }
    }
  }

  items.sort(byNewest)
  let page = items.slice(0, limit)
  const more = full || items.length > limit
  // Keep every turn sharing the boundary millisecond on this page, so the
  // next page (strictly older) neither repeats nor drops one. Only the
  // limit+1 rows read per source are seen: more than that in one source at
  // the edge millisecond would skip the rest (not seen in practice).
  if (more && page.length) {
    const edge = page[page.length - 1].at
    page = items.filter((it, i) => i < limit || it.at === edge)
  }
  const oldest = more && page.length ? page[page.length - 1].at : 0

  // Dividers inside this page's window: from its oldest turn (or the start
  // of time on the last page) up to `before`.
  for (const s of voiceSwitchesOf(db, agent, oldest, before)) {
    const to = s.fromAgent === agent
    page.push({
      kind: "switch", id: `s:${s.session}:${s.at}:${to ? "to" : "from"}`, at: s.at,
      direction: to ? "to" : "from", other: to ? s.toAgent : s.fromAgent, peer: to ? s.peer : null,
    })
  }
  page.sort(byNewest)

  return {
    ok: true,
    page: { agent, peer: target?.peer ?? null, items: page, next: more && page.length ? String(oldest) : null, unreachable },
  }
}

function byNewest(a: VoiceThreadItem, b: VoiceThreadItem): number {
  return b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
}

export async function handleVoiceThread(deps: VoiceThreadDeps, method: string, query: URLSearchParams): Promise<Reply> {
  if (method !== "GET") return { status: 405, body: { error: "GET" } }
  const r = await readVoiceThread(deps, { agent: query.get("agent"), before: query.get("before"), limit: query.get("limit") })
  return r.ok ? { status: 200, body: r.page } : { status: r.status, body: { error: r.error } }
}
