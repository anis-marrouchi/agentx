// Claude voice: the agent itself answers a hands-free talk (#2796). It
// has no ears or voice of its own: the speech-to-text and text-to-speech
// jobs give them (voice-live-wiring.ts), ElevenLabs when none is picked.
// Its model is the agent's own unless a lighter talk model is picked
// (voice.jobs.live.model, #2902): then the spoken turn runs on that model
// and real work is handed to the agent's own model in the background.

import type { VoiceProvider } from "./types"

/** The agent's own model: no talk model, today's behaviour. */
export const AGENT_MODEL = "agent"

export const claude: VoiceProvider = {
  id: "claude",
  // Shown as "Agent voice" (#3583): the agent talks on any model. The id
  // stays "claude" so saved settings keep working.
  label: "Agent voice",
  jobs: ["live"],
  defaultModel: { live: AGENT_MODEL },
  async listModels(job) {
    return job === "live"
      ? [
          { id: AGENT_MODEL, label: "The agent's own model", detail: "low effort" },
          { id: "claude-sonnet-5-5", label: "Sonnet 5.5 to talk", detail: "work goes to the agent's model" },
          { id: "claude-haiku-5-5", label: "Haiku 5.5 to talk", detail: "work goes to the agent's model" },
        ]
      : []
  },
  async listVoices() {
    return []
  },
}
