// ElevenLabs: Scribe hears, Flash and the other TTS models speak (#2859).
// Models and voices come from its API (GET /v1/models, GET /v1/voices);
// Scribe's models are not listed there, so they are fixed.

import { CLAUDE_VOICE_TTS_MODEL, elevenLabsPcmSpeaker, elevenLabsSttModel, elevenLabsTranscriber } from "../live/elevenlabs-stream"
import { DEFAULT_VOICE_ID } from "../agent-voice"
import { providerError, type VoiceOption, type VoiceProvider } from "./types"
import { VOICE_KEY_ENVS } from "./ids"

const API = "https://api.elevenlabs.io/v1"

const STT_MODELS: VoiceOption[] = [{ id: "scribe_v1", label: "Scribe v1" }]

export const elevenlabs: VoiceProvider = {
  id: "elevenlabs",
  label: "ElevenLabs",
  jobs: ["stt", "tts"],
  keyEnv: VOICE_KEY_ENVS.elevenlabs,
  defaultModel: { stt: "scribe_v1", tts: CLAUDE_VOICE_TTS_MODEL },
  defaultVoice: { tts: DEFAULT_VOICE_ID },

  async listModels(job, ctx) {
    if (job === "stt") return STT_MODELS
    if (job !== "tts") return []
    const r = await get("/models", ctx)
    const list = (await r.json()) as Array<{ model_id?: string; name?: string; can_do_text_to_speech?: boolean; description?: string }>
    return (Array.isArray(list) ? list : [])
      .filter((m) => m.model_id && m.can_do_text_to_speech !== false)
      .map((m) => ({ id: m.model_id!, label: m.name || m.model_id! }))
  },

  async listVoices(job, ctx) {
    if (job !== "tts") return []
    const r = await get("/voices", ctx)
    const j = (await r.json()) as { voices?: Array<{ voice_id?: string; name?: string; labels?: Record<string, string> }> }
    return (j.voices ?? [])
      .filter((v) => v.voice_id)
      .map((v) => {
        const detail = [v.labels?.gender, v.labels?.accent].filter(Boolean).join(", ")
        return { id: v.voice_id!, label: v.name || v.voice_id!, ...(detail ? { detail } : {}) }
      })
  },

  transcriber: (ctx, model) => elevenLabsTranscriber(needKey(ctx.key), ctx.fetch ?? fetch, model || elevenLabsSttModel()),
  pcmSpeaker: (ctx, model, voice) => elevenLabsPcmSpeaker(needKey(ctx.key), voice, ctx.fetch ?? fetch, model || CLAUDE_VOICE_TTS_MODEL),
}

async function get(path: string, ctx: { key: string | null; fetch?: typeof fetch; signal?: AbortSignal }): Promise<Response> {
  const r = await (ctx.fetch ?? fetch)(`${API}${path}`, { headers: { "xi-api-key": needKey(ctx.key) }, signal: ctx.signal ?? AbortSignal.timeout(10_000) })
  if (!r.ok) throw await providerError("ElevenLabs", path.slice(1), r)
  return r
}

function needKey(key: string | null): string {
  if (!key) throw new Error("ElevenLabs needs its key (ELEVENLABS_API_KEY).")
  return key
}
