// --- One memory across channels (#2467 item 10) ---
//
// A request is often talked about in more than one place: the owner asks
// in the app chat, the agent answers there, then a call-back rings on
// voice or a job wake runs later. Each of those runs in its own session,
// so before this a voice call-back saw only the request's headline and
// its close proof. On 27 Nov lead-agent said in the app chat that the
// Settings button still opened the old page, then said on the call-back
// that "the new Settings is live" (req-01M8DT7N1VP035C8SCE9HQC5AQ).
//
// Here: the latest lines from every chat the request was discussed in
// (its own chat and the chats its linked runs ran in), as one block the
// answering run reads first. No model call, read from the session files.

/** One chat a request was discussed in. */
export interface ChatRef { channel: string; chatId: string }

/** One saved line of a chat, oldest first, as SessionStore.recentByChatId
 *  returns it. */
export interface NoteLine {
  ts: string
  role: "user" | "agent"
  senderName: string
  content: string
  agentId?: string
}

/** Reads a chat's lines since an ISO time. Never throws for the caller:
 *  channelNotes swallows a failing read. */
export type ReadChat = (chat: ChatRef, sinceISO: string) => NoteLine[]

export const NOTES_LIMITS = {
  /** Chats read at most, the request's own first. */
  chats: 4,
  /** Latest lines kept per chat. */
  linesPerChat: 3,
  /** Characters kept per line. */
  lineChars: 280,
  /** How far back a chat is read, at most. */
  maxDays: 7,
} as const

export const NOTES_HEAD =
  "[Latest notes on this request from every channel it was discussed in, newest last. " +
  "Read them before you answer. Where they disagree with the proof or with what you are about to say, " +
  "say so and check, do not repeat the proof.]"
export const NOTES_END = "[End notes]"

const same = (a: ChatRef, b: ChatRef) => a.channel === b.channel && a.chatId === b.chatId

/** The chats in order, without repeats and without `skip` (the chat the
 *  answer is given in, whose history the run already has). */
export function distinctChats(chats: ChatRef[], skip?: ChatRef | null): ChatRef[] {
  const out: ChatRef[] = []
  for (const c of chats) {
    if (!c.channel || !c.chatId) continue
    if (skip && same(c, skip)) continue
    if (out.some((o) => same(o, c))) continue
    out.push(c)
    if (out.length >= NOTES_LIMITS.chats) break
  }
  return out
}

function clipLine(s: string): string {
  const flat = s.replace(/\s+/g, " ").trim()
  return flat.length > NOTES_LIMITS.lineChars ? flat.slice(0, NOTES_LIMITS.lineChars - 1) + "…" : flat
}

/** "2026-11-27 06:34Z" from an ISO time; the raw text when it is not one. */
function stamp(ts: string): string {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(ts) ? `${ts.slice(0, 10)} ${ts.slice(11, 16)}Z` : ts
}

/** The block, or "" when no chat has a line since the request began.
 *  `since` is the request's creation time (ms), held to NOTES_LIMITS.maxDays. */
export function channelNotes(opts: {
  chats: ChatRef[]
  read: ReadChat
  since: number
  now: number
  skip?: ChatRef | null
}): string {
  const floor = opts.now - NOTES_LIMITS.maxDays * 24 * 60 * 60_000
  const sinceISO = new Date(Math.max(opts.since, floor)).toISOString()
  const parts: string[] = []
  for (const chat of distinctChats(opts.chats, opts.skip)) {
    let lines: NoteLine[]
    try {
      lines = opts.read(chat, sinceISO)
    } catch {
      continue // one chat that cannot be read leaves the others
    }
    const kept = lines.filter((l) => l.content && l.content.trim()).slice(-NOTES_LIMITS.linesPerChat)
    if (!kept.length) continue
    parts.push(`From ${chat.channel} (${chat.chatId}):`)
    for (const l of kept) {
      const who = l.senderName || (l.role === "agent" ? l.agentId || "agent" : "user")
      parts.push(`  [${stamp(l.ts)}] ${who}: ${clipLine(l.content)}`)
    }
  }
  return parts.length ? [NOTES_HEAD, ...parts, NOTES_END].join("\n") : ""
}
