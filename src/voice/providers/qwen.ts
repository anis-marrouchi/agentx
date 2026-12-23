// Qwen Live: a full-duplex talk engine (#2796, #2859). Model Studio lists
// neither its live models nor its voices, so both are fixed: the voice
// models its live endpoint accepts (qwen-live.ts, checked 2026-11-30) and
// the voices measured there (voice-live-wiring.ts), then the 4.0 ones from Qwen's docs. Its workspace and
// region stay in voice.live.qwen.

import { QWEN_LIVE_KEY_ENV } from "../live-settings"
import { QWEN_40_VOICES, QWEN_LIVE_VOICE_MODEL } from "../live/qwen-live"
import type { VoiceProvider } from "./types"

const QWEN_40_MODEL = "qwen-audio-4.0-realtime-preview"

export const qwen: VoiceProvider = {
  id: "qwen",
  label: "Qwen Live",
  jobs: ["live"],
  keyEnv: QWEN_LIVE_KEY_ENV,
  defaultModel: { live: QWEN_LIVE_VOICE_MODEL },
  async listModels(job) {
    if (job !== "live") return []
    return [
      { id: QWEN_LIVE_VOICE_MODEL, label: "3.1 realtime flash", detail: "default" },
      { id: QWEN_40_MODEL, label: "4.0 realtime preview", agentVoice: false },
    ]
  },
  async listVoices(job) {
    if (job !== "live") return []
    // Each model refuses the other's voices (qwenVoiceFor, #3767).
    const flash = [QWEN_LIVE_VOICE_MODEL]
    return [
      { id: "daniel", label: "Daniel", detail: "male", models: flash },
      { id: "eric_v3.1", label: "Eric", detail: "male", models: flash },
      { id: "hannah", label: "Hannah", detail: "female", models: flash },
      { id: "longanqian_v3.1", label: "Longanqian", detail: "female", models: flash },
      ...QWEN_40_VOICES.map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1), models: [QWEN_40_MODEL] })),
    ]
  },
}
