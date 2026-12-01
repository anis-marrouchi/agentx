// Claude voice: the agent itself answers a hands-free talk (#2796). It
// has no ears or voice of its own: the speech-to-text and text-to-speech
// jobs give them (voice-live-wiring.ts), ElevenLabs when none is picked.
// Its model is the agent's own, so there is nothing to pick here.

import type { VoiceProvider } from "./types"

export const claude: VoiceProvider = {
  id: "claude",
  label: "Claude voice",
  jobs: ["live"],
  defaultModel: { live: "agent" },
  async listModels(job) {
    return job === "live" ? [{ id: "agent", label: "The agent's own model", detail: "low effort" }] : []
  },
  async listVoices() {
    return []
  },
}
