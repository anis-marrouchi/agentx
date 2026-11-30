import type { ReloadAnswer } from "@/daemon/config-mutate"
import { referencedEnvNames } from "@/daemon/secrets-env"
import { TELEGRAM_ALLOW_EVERYONE } from "./telegram"

// --- Settings › Channels › Telegram: add or edit an account (#2487 C1) ---
//
// One save does it all, so connecting a bot needs no hand edit:
//   1. the pasted token is checked with Telegram getMe (the real @username
//      comes back with it);
//   2. the daemon writes it to this machine's .env (POST /secrets/env), and
//      agentx.json keeps only `${NAME}`;
//   3. "Who may write" becomes the account's allowFrom;
//   4. the daemon reloads, and its answer says whether it is live now or
//      waits for a restart (only the first bot on a machine does).
// The token never reaches a log line, an error or an answer: checkBotToken
// and every error path scrub it.

const ID_RE = /^-?\d{1,20}$/
const HANDLE_RE = /^@[A-Za-z0-9_]{4,32}$/

/** Why one "Who may write" entry is refused, or null when it is fine. */
export function allowEntryProblem(entry: string): string | null {
  if (entry === TELEGRAM_ALLOW_EVERYONE || ID_RE.test(entry) || HANDLE_RE.test(entry)) return null
  return `"${entry.slice(0, 40)}" is not a Telegram id or @handle.`
}

/** The account's allowFrom from what the dialog sent: trimmed, a bare name
 *  gets its @, duplicates go. Null clears it (the shared list applies). */
export function parseAllowFrom(input: unknown): string[] | null {
  if (input === null) return null
  if (!Array.isArray(input)) throw new SettingsError("Who may write must be a list.")
  const out: string[] = []
  for (const raw of input) {
    let v = String(raw ?? "").trim()
    if (!v) continue
    if (/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(v)) v = "@" + v
    const why = allowEntryProblem(v)
    if (why) throw new SettingsError(why)
    if (!out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v)
  }
  if (out.includes(TELEGRAM_ALLOW_EVERYONE)) return [TELEGRAM_ALLOW_EVERYONE]
  return out
}

/** The default .env name for an account's token. */
export function tokenEnvName(accountId: string): string {
  return `TG_${accountId.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "")}_BOT_TOKEN`
}

export class SettingsError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

/** Take the token (and the token in a /bot<token>/ path) out of any text. */
export function scrubToken(text: string, token: string): string {
  if (!token) return text
  return text.split(token).join("<token>")
}

export const TOKEN_REFUSED = "Telegram did not accept this token. Copy it again from BotFather."

/** Ask Telegram who the token belongs to. Throws a SettingsError with fixed
 *  text: never the token, never the URL it was in. */
export async function checkBotToken(token: string, fetchFn: typeof fetch = fetch, timeoutMs = 10_000): Promise<{ username: string }> {
  if (!/^\d{5,16}:[A-Za-z0-9_-]{30,64}$/.test(token)) throw new SettingsError("That does not look like a bot token. It looks like 123456789:AA…, from BotFather.")
  let r: Response
  try {
    r = await fetchFn(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(timeoutMs) })
  } catch {
    throw new SettingsError("Could not reach Telegram to check the token. Try again.", 502)
  }
  const d = await r.json().catch(() => null) as { ok?: boolean; result?: { username?: string; is_bot?: boolean } } | null
  if (!r.ok || !d?.ok || !d.result?.username) throw new SettingsError(TOKEN_REFUSED)
  return { username: d.result.username }
}

export interface TelegramSaveDeps {
  readConfig: () => any
  /** mutateAgentxConfig with skipReload. */
  mutate: (fn: (cfg: any) => string) => { summary: string }
  /** POST /secrets/env on this machine's daemon. */
  writeSecret: (name: string, value: string, replace: boolean) => Promise<void>
  /** Is NAME set already (this machine's .env)? */
  envHas: (name: string) => boolean
  reload: () => Promise<ReloadAnswer | null>
  fetch?: typeof fetch
}

export interface TelegramSaveResult {
  summary: string
  /** Live now, or waits for a daemon restart. */
  restartRequired: boolean
  /** The daemon did not answer the reload. */
  daemonDown?: boolean
  botUsername?: string
  tokenEnv: string
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "")
const NAME_RE = /^[A-Z_][A-Z0-9_]*$/

/** Is NAME used by agentx.json anywhere but this account's own token? */
function usedElsewhere(cfg: any, accountId: string, name: string): boolean {
  const copy = JSON.parse(JSON.stringify(cfg ?? {}))
  const acc = copy?.channels?.telegram?.accounts?.[accountId]
  if (acc) delete acc.token
  return referencedEnvNames(copy).has(name)
}

function currentName(token: unknown): string {
  const m = typeof token === "string" ? /^\$\{([A-Z_][A-Z0-9_]*)\}$/.exec(token) : null
  return m ? m[1] : ""
}

/** Add (`edit` false) or edit one Telegram account. */
export async function saveTelegramAccount(body: any, edit: boolean, deps: TelegramSaveDeps): Promise<TelegramSaveResult> {
  const id = str(body?.id)
  const p = edit ? (body?.patch ?? {}) : (body ?? {})
  if (!id) throw new SettingsError(edit ? "Account id is required." : "Give the account a name.")
  if (!edit && !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(id)) throw new SettingsError("Use lowercase letters, digits, - or _ for the account name.")
  const cfg = deps.readConfig() ?? {}
  const existing = cfg?.channels?.telegram?.accounts?.[id]
  if (edit && !existing) throw new SettingsError(`Account "${id}" not found.`, 404)
  if (!edit && existing) throw new SettingsError(`Telegram account "${id}" already exists.`, 409)
  const agentBinding = str(p.agentBinding)
  if (!edit && !agentBinding) throw new SettingsError("Choose an agent to bind this account to.")
  if (agentBinding && !cfg?.agents?.[agentBinding]) throw new SettingsError(`Unknown agent "${agentBinding}".`)
  const allowFrom = p.allowFrom === undefined ? undefined : parseAllowFrom(p.allowFrom)

  const token = str(p.botToken)
  const typedName = str(p.botTokenEnv)
  if (typedName && !NAME_RE.test(typedName)) throw new SettingsError("Type the variable name, such as TG_SUPPORT_BOT_TOKEN, not the token.")
  const ownName = currentName(existing?.token)
  let name = typedName || ownName
  if (!name) {
    // A free default: an old account's token can still sit in .env.
    const base = tokenEnvName(id)
    name = base
    for (let n = 2; deps.envHas(name) || usedElsewhere(cfg, id, name); n++) {
      if (n > 9) throw new SettingsError("Pick a .env variable name under Advanced.")
      name = `${base}_${n}`
    }
  }
  if (usedElsewhere(cfg, id, name)) throw new SettingsError(`${name} is already used by another setting. Pick another name.`, 409)
  if (!edit && !token && !typedName) throw new SettingsError("Paste the bot token from BotFather.")

  let botUsername = p.botUsername === undefined ? undefined : str(p.botUsername).replace(/^@+/, "")
  try {
    if (token) {
      botUsername = (await checkBotToken(token, deps.fetch)).username
      // Replace only this account's own variable; a new one must be free.
      await deps.writeSecret(name, token, edit && name === ownName)
    }
  } catch (e: any) {
    const err = e instanceof SettingsError ? e : new SettingsError("Could not save the token.")
    throw new SettingsError(scrubToken(err.message, token), err.status)
  }

  const { summary } = deps.mutate((c) => {
    c.channels = c.channels || {}
    c.channels.telegram = c.channels.telegram || { enabled: true, accounts: {}, policy: { dm: "pair", group: "mention-required" } }
    c.channels.telegram.accounts = c.channels.telegram.accounts || {}
    if (!edit) {
      c.channels.telegram.enabled = true
      // Keys must match telegramAccountSchema (`token`, not `botToken`).
      c.channels.telegram.accounts[id] = { token: "${" + name + "}", agentBinding }
    }
    const acc = c.channels.telegram.accounts[id]
    if (!acc) throw new SettingsError(`Account "${id}" not found.`, 404)
    if (edit && agentBinding) acc.agentBinding = agentBinding
    if (token || typedName) acc.token = "${" + name + "}"
    if (botUsername !== undefined) { if (botUsername) acc.botUsername = botUsername; else delete acc.botUsername }
    if (allowFrom === null) delete acc.allowFrom
    else if (allowFrom !== undefined) acc.allowFrom = allowFrom
    return `${edit ? "updated" : "added"} telegram account "${id}"`
  })

  const answer = await deps.reload()
  const restartRequired = !answer || answer.restartRequired.some((x) => x === "channels" || x === "channels.telegram")
  return {
    summary, restartRequired, tokenEnv: name,
    ...(answer ? {} : { daemonDown: true }),
    ...(botUsername ? { botUsername } : {}),
  }
}
