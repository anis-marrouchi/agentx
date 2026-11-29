// Text helpers of the simulated Telegram window (SimChat.vue, #2664).

export interface ChatPart { t: string; link?: boolean }

const LINK = /(^|[\s(])(\/[a-z][a-z0-9_]*|t\.me\/[A-Za-z0-9_]+|@[A-Za-z0-9_]{3,})/g

/** Splits a message into plain text and the parts Telegram shows in blue:
 *  bot commands (/newbot), t.me links and @usernames. Builds no HTML. */
export function chatParts(text: string): ChatPart[] {
  const out: ChatPart[] = []
  let at = 0
  for (const m of text.matchAll(LINK)) {
    const start = m.index! + m[1]!.length
    if (start > at) out.push({ t: text.slice(at, start) })
    out.push({ t: m[2]!, link: true })
    at = start + m[2]!.length
  }
  if (at < text.length) out.push({ t: text.slice(at) })
  return out
}

const HUES = ["red", "orange", "violet", "green", "cyan", "blue", "pink"] as const

/** The avatar colour of a chat: one of seven, fixed per chat id. */
export function chatHue(id: string): (typeof HUES)[number] {
  return HUES[[...id].reduce((n, ch) => n + ch.charCodeAt(0), 0) % HUES.length]!
}
