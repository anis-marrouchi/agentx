// --- Slack text format (#2118) ---
//
// Slack sends text with its own markup (`<@U123>`, `<#C1|name>`,
// `<https://x|label>`, `&amp;`) and shows replies in "mrkdwn", which is not
// Markdown (`*bold*`, `_italic_`, `<url|label>`). These two pure functions
// translate at the edge so agents read and write ordinary Markdown.

/** Slack's limit is 40 000 characters, but long messages get cut in the
 *  client view; 3 900 matches the Telegram chunk size. */
export const SLACK_CHUNK_CHARS = 3900

/** Unicode emoji the router reacts with, to Slack reaction names. */
const REACTION_NAMES: Record<string, string> = {
  "👀": "eyes",
  "✅": "white_check_mark",
  "❌": "x",
  "👍": "+1",
  "👎": "-1",
  "⏳": "hourglass_flowing_sand",
  "⚠️": "warning",
  "🔁": "repeat",
}

/** Slack reaction name for an emoji, or undefined when there is none. */
export function slackReactionName(emoji: string | undefined): string | undefined {
  if (!emoji) return "eyes"
  const plain = emoji.replace(/^:|:$/g, "")
  if (/^[a-z0-9_+-]+$/.test(plain)) return plain
  return REACTION_NAMES[emoji]
}

/** Does this Slack text mention the user id (`<@U123>` or `<@U123|name>`)? */
export function mentionsUser(text: string, userId: string): boolean {
  return new RegExp(`<@${userId}(\\|[^>]*)?>`).test(text)
}

/**
 * Slack markup to plain text: drops the bot's own mention, turns other user
 * mentions into `@name` (from `names`, else the id), channel links into
 * `#name`, links into `label (url)` and unescapes `&amp; &lt; &gt;`.
 * `@atlas` typed as plain text is left alone, so agent mentions still match.
 */
export function fromSlackText(text: string, botUserId?: string, names: Record<string, string> = {}): string {
  let out = text
  if (botUserId) out = out.replace(new RegExp(`<@${botUserId}(\\|[^>]*)?>`, "g"), "")
  out = out
    .replace(/<@([UW][A-Z0-9]+)(?:\|([^>]*))?>/g, (_m, id: string, label?: string) => `@${names[id] || label || id}`)
    .replace(/<#([CG][A-Z0-9]+)(?:\|([^>]*))?>/g, (_m, id: string, label?: string) => `#${label || id}`)
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, "@$1")
    .replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]*))?>/g, (_m, label?: string) => label || "@group")
    .replace(/<(mailto:)?([^>|]+)\|([^>]+)>/g, (_m, mailto: string | undefined, url: string, label: string) =>
      mailto || label === url ? label : `${label} (${url})`)
    .replace(/<((?:https?|mailto):[^>]+)>/g, (_m, url: string) => url.replace(/^mailto:/, ""))
  out = out.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
  return out.replace(/[ \t]{2,}/g, " ").trim()
}

function escapeSlack(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

/** Markdown outside code, one line at a time. */
function inlineToMrkdwn(line: string): string {
  // Links first, with placeholders, so escaping does not touch their `<>`.
  const links: string[] = []
  let s = line.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, label: string, url: string) => {
    links.push(`<${url}|${escapeSlack(label)}>`)
    return `\u0000${links.length - 1}\u0000`
  })
  // Inline code keeps its text as is (escaped only).
  const codes: string[] = []
  s = s.replace(/`([^`]+)`/g, (_m, code: string) => {
    codes.push("`" + escapeSlack(code) + "`")
    return `\u0001${codes.length - 1}\u0001`
  })
  s = escapeSlack(s)
  const heading = /^#{1,6}\s+(.*)$/.exec(s)
  if (heading) s = `\u0002${heading[1].replace(/\*\*/g, "")}\u0002`
  s = s
    .replace(/\*\*([^*]+)\*\*/g, "\u0002$1\u0002")
    .replace(/__([^_]+)__/g, "\u0002$1\u0002")
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?![*\w])/g, "$1_$2_")
    .replace(/~~([^~]+)~~/g, "~$1~")
    .replace(/\u0002/g, "*")
    .replace(/^(\s*)[-*]\s+/, "$1• ")
  s = s.replace(/\u0001(\d+)\u0001/g, (_m, i: string) => codes[Number(i)])
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => links[Number(i)])
}

/** Markdown to Slack mrkdwn. Code blocks keep their text (fence language
 *  dropped, Slack does not use it). */
export function toSlackMrkdwn(markdown: string): string {
  const lines = markdown.split("\n")
  const out: string[] = []
  let inFence = false
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      out.push("```")
      continue
    }
    out.push(inFence ? escapeSlack(line) : inlineToMrkdwn(line))
  }
  return out.join("\n")
}

/** A chat id for Slack: `<channel>` or `<channel>:<thread_ts>`. */
export function parseSlackChatId(chatId: string): { channel: string; threadTs?: string } {
  const i = chatId.indexOf(":")
  if (i < 0) return { channel: chatId }
  return { channel: chatId.slice(0, i), threadTs: chatId.slice(i + 1) || undefined }
}

export function slackChatId(channel: string, threadTs?: string): string {
  return threadTs ? `${channel}:${threadTs}` : channel
}
