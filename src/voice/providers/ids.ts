// The voice jobs and provider ids, with no imports, so the config schema
// can name them without loading the providers. ./index.ts checks that
// every id here has its provider.

export const VOICE_JOBS = ["live", "stt", "tts"] as const
export type VoiceJob = (typeof VOICE_JOBS)[number]

export const VOICE_PROVIDER_IDS = ["system", "claude", "qwen", "gemini", "elevenlabs", "openai"] as const
export type VoiceProviderId = (typeof VOICE_PROVIDER_IDS)[number]

/** The .env name each keyed provider's key lives under; a provider file
 *  takes its keyEnv from here, so the config checks name the same one. */
export const VOICE_KEY_ENVS: Partial<Record<VoiceProviderId, string>> = {
  qwen: "QWEN_LIVE_API_KEY",
  gemini: "GEMINI_API_KEY",
  elevenlabs: "ELEVENLABS_API_KEY",
  openai: "OPENAI_API_KEY",
}
