// --- The orb's live talk engine: its settings and its key (#2796) ---
//
// `voice.live` in agentx.json picks the orb's engine: "classic" (turn by
// turn, today's loop), "qwen" (Qwen Live, full duplex), "claude" (Claude
// voice: hands-free, ElevenLabs hears and speaks, the agent answers;
// src/voice/live/claude-voice.ts), "gemini" (Gemini Live, #3449) or
// "caption" (no talking model: speech goes straight to screen actions,
// shown on the text panel; src/voice/live/caption.ts, #3668). The Qwen key is
// never written into agentx.json: it goes to .env through writeEnvSecret
// (secrets-env.ts), and agentx.json refers to it as "${QWEN_LIVE_API_KEY}".
// The reference is written only once .env holds the key (Hakim's N2), so
// a failed .env write never leaves agentx.json pointing at nothing. A
// later Replace finds the reference (writeEnvSecret only replaces a name
// agentx.json refers to). The key is never sent back, logged or put in an
// error.

/** How the phone app's Chat talks (#3269): "conversation" is the live talk,
 *  "hold" is hold-to-talk, one turn at a time. */
export const PHONE_VOICE_MODES = ["conversation", "hold"] as const
export type PhoneVoiceMode = (typeof PHONE_VOICE_MODES)[number]

export const LIVE_ENGINES = ["classic", "qwen", "claude", "gemini", "caption"] as const
export type LiveEngine = (typeof LIVE_ENGINES)[number]
/** Qwen Live's regions, from the model page (read 2026-11-30). */
export const QWEN_LIVE_REGIONS = ["ap-southeast-1", "cn-beijing"] as const
export type QwenLiveRegion = (typeof QWEN_LIVE_REGIONS)[number]
export const QWEN_LIVE_DEFAULT_MODEL = "qwen-audio-3.1-live"
/** The .env variable that holds the key, unless agentx.json names another. */
export const QWEN_LIVE_KEY_ENV = "QWEN_LIVE_API_KEY"

const REF = /^\$\{([A-Z_][A-Z0-9_]*)\}$/
/** The longest key accepted; a real one is far shorter. */
const KEY_MAX = 512

export class LiveKeyError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

export interface LiveKeyDeps {
  /** agentx.json as it is on disk, `${VAR}` references unexpanded. */
  readConfig: () => any
  /** Change agentx.json in place; throws with a reason a person can act on. */
  mutate: (fn: (cfg: any) => void) => Promise<void>
  /** writeEnvSecret: true when it replaced a value; throws with a status. */
  writeSecret: (name: string, value: string, replace: boolean) => boolean
  reload: () => Promise<unknown>
}

/** The .env name agentx.json refers to for the key, or null when none. */
export function qwenKeyEnvName(raw: any): string | null {
  const v = raw?.voice?.live?.qwen?.apiKey
  const m = typeof v === "string" ? v.match(REF) : null
  return m ? m[1] : null
}

/** Save the Qwen Live key: make agentx.json refer to it, write it to .env,
 *  then reload. Returns the variable's name, never the value. */
export async function saveQwenLiveKey(body: unknown, deps: LiveKeyDeps): Promise<{ name: string; set: true; replaced: boolean }> {
  const b = (body ?? {}) as { value?: unknown; replace?: unknown }
  const value = typeof b.value === "string" ? b.value.trim() : ""
  if (!value) throw new LiveKeyError("Paste the key.")
  if (/[\r\n\s]/.test(value) || value.length > KEY_MAX) throw new LiveKeyError("The key must be one word with no spaces.")
  const known = qwenKeyEnvName(deps.readConfig())
  const name = known ?? QWEN_LIVE_KEY_ENV
  const replaced = deps.writeSecret(name, value, b.replace === true)
  if (!known) {
    await deps.mutate((cfg) => {
      cfg.voice ??= {}
      cfg.voice.live ??= {}
      cfg.voice.live.qwen ??= {}
      cfg.voice.live.qwen.apiKey = `\${${QWEN_LIVE_KEY_ENV}}`
    })
  }
  await deps.reload()
  return { name, set: true, replaced }
}
