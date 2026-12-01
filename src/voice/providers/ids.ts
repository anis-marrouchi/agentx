// The voice jobs and provider ids, with no imports, so the config schema
// can name them without loading the providers. ./index.ts checks that
// every id here has its provider.

export const VOICE_JOBS = ["live", "stt", "tts"] as const
export type VoiceJob = (typeof VOICE_JOBS)[number]

export const VOICE_PROVIDER_IDS = ["system", "claude", "qwen", "elevenlabs", "openai"] as const
export type VoiceProviderId = (typeof VOICE_PROVIDER_IDS)[number]
