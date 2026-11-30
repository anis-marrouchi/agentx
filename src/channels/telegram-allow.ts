// --- Telegram "Who may write": what an allowFrom entry may be (#2487 C1) ---
//
// Pure, no Node imports: the daemon (telegram-settings.ts) and the Hub's
// Telegram dialog check entries with the same rules. Same forms the adapter
// matches (telegram.ts isAllowed): a user id, a group chat id (negative),
// an @username, or * for everyone.

/** Allowlist entry that admits every sender: a public, customer-facing bot.
 *  Never the default — an owner must add it on purpose. */
export const TELEGRAM_ALLOW_EVERYONE = "*"

const ID_RE = /^-?\d{1,20}$/
const HANDLE_RE = /^@[A-Za-z0-9_]{4,32}$/
const BARE_RE = /^[A-Za-z][A-Za-z0-9_]{3,31}$/

/** One typed entry, tidied: trimmed, a bare name gets its @. */
export function tidyAllowEntry(raw: string): string {
  const v = raw.trim()
  return BARE_RE.test(v) ? "@" + v : v
}

/** Why one entry is refused, or null when it is fine. */
export function allowEntryProblem(entry: string): string | null {
  if (entry === TELEGRAM_ALLOW_EVERYONE || ID_RE.test(entry) || HANDLE_RE.test(entry)) return null
  return `"${entry.slice(0, 40)}" is not a Telegram id or @handle.`
}
