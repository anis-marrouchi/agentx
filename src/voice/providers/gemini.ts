// Gemini Live: Google's full-duplex talk engine (#3449). Opt-in: picked as
// the live job's provider in Settings › Voice; nothing else changes. Its
// live models are not listed by an endpoint the key can read for this API,
// so they are fixed (aistudio.google.com/docs/live-api, read 2026-12-17);
// Fola is the docs' default voice.

import { GEMINI_DEFAULT_VOICE, GEMINI_LIVE_DUPLEX_MODEL, GEMINI_LIVE_MODEL } from "../live/gemini-live"
import { VOICE_KEY_ENVS } from "./ids"
import type { VoiceProvider } from "./types"

export const gemini: VoiceProvider = {
  id: "gemini",
  label: "Gemini Live",
  jobs: ["live"],
  keyEnv: VOICE_KEY_ENVS.gemini,
  defaultModel: { live: GEMINI_LIVE_DUPLEX_MODEL },
  defaultVoice: { live: GEMINI_DEFAULT_VOICE },
  async listModels(job) {
    if (job !== "live") return []
    return [
      { id: GEMINI_LIVE_DUPLEX_MODEL, label: "Live Duplex 1", detail: "default, full duplex" },
      { id: GEMINI_LIVE_MODEL, label: "Live 1", detail: "turn by turn, 70+ languages" },
    ]
  },
  async listVoices(job) {
    return job === "live" ? [{ id: GEMINI_DEFAULT_VOICE, label: GEMINI_DEFAULT_VOICE, detail: "default" }] : []
  },
}
