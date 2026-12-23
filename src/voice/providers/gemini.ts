// Gemini Live: Google's full-duplex talk engine (#3449). Opt-in: picked as
// the live job's provider in Settings › Voice; nothing else changes. Its
// live models are not listed by an endpoint the key can read for this API,
// so they are fixed (aistudio.google.com/docs/live-api, read 2026-12-17);
// Fola is the docs' default voice.
//
// It has no speech job in Settings; its speech model speaks only for the
// voice itself, when a finished answer is told past it (#3783). That model
// takes the live voices by name (tried with Fola, 2026-12-23) and streams
// 24 kHz mono PCM16, the format the orb plays.

import { GEMINI_DEFAULT_VOICE, GEMINI_LIVE_DUPLEX_MODEL, GEMINI_LIVE_MODEL } from "../live/gemini-live"
import { VOICE_KEY_ENVS } from "./ids"
import { providerError, type VoiceProvider } from "./types"

const SPEECH_API = "https://generativelanguage.googleapis.com/v1beta/interactions"
const SPEECH_MODEL = "gemini-3.8-flash-tts"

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
  pcmSpeaker: (ctx, model, voice) => async (text, signal, onPcm) => {
    if (!ctx.key) throw new Error("Gemini needs its key (GEMINI_API_KEY).")
    const r = await (ctx.fetch ?? fetch)(SPEECH_API, {
      method: "POST",
      headers: { "x-goog-api-key": ctx.key, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: model || SPEECH_MODEL, stream: true, store: false,
        input: [{ type: "user_input", content: [{ type: "text", text }] }],
        response_format: { type: "audio" },
        generation_config: { speech_config: [{ voice: voice.id || GEMINI_DEFAULT_VOICE }] },
      }),
      signal,
    })
    if (!r.ok || !r.body) throw await providerError("Gemini", "text to speech", r)
    let spoke = false
    let left = ""
    for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
      const lines = (left + chunk).split("\n")
      left = lines.pop()!
      for (const line of lines) {
        const data = line.startsWith("data:") ? line.slice(5).trim() : ""
        if (!data || data === "[DONE]") continue
        const ev = JSON.parse(data)
        if (ev.event_type === "error") throw new Error(`Gemini text to speech: ${String(ev.error?.message ?? "failed").slice(0, 160)}`)
        if (ev.event_type !== "step.delta" || ev.delta?.type !== "audio" || !ev.delta.data) continue
        spoke = true
        onPcm(Buffer.from(ev.delta.data, "base64"))
      }
    }
    if (!spoke) throw new Error("Gemini text to speech sent no sound.")
  },
}
