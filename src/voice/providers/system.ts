// This computer: the turn-by-turn talk, Whisper or Parakeet on the Mac,
// and the free Mac voices (#2859). No key. Its voices are the installed
// ones (system-voices.ts); it cannot stream speech into a live talk.

import { listSystemVoices } from "../system-voices"
import { label } from "../agent-voice"
import type { VoiceProvider } from "./types"

export const system: VoiceProvider = {
  id: "system",
  label: "This computer",
  jobs: ["live", "stt", "tts"],
  defaultModel: { live: "classic", stt: "mlx-whisper" },
  async listModels(job) {
    if (job === "live") return [{ id: "classic", label: "Turn by turn" }]
    if (job === "stt") return [
      { id: "mlx-whisper", label: "mlx-whisper", detail: "all languages" },
      { id: "parakeet", label: "Parakeet", detail: "European languages, no Arabic" },
    ]
    return []
  },
  async listVoices(job) {
    if (job !== "tts") return []
    return listSystemVoices().map((v) => ({ id: v.id, label: label(v), detail: v.locale }))
  },
}
