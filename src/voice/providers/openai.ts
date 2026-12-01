// OpenAI: its transcription models hear, its speech models speak (#2859).
// Models come from its API (GET /v1/models), kept to the ones for the
// job; its voices are not listed by any endpoint, so they are fixed (the
// list on platform.openai.com/docs/guides/text-to-speech).
//
// Speech asks for response_format "pcm": raw 24 kHz mono PCM16, the
// format the orb plays, streamed as it is made.

import { pipeChunks, providerError, withLimit, type ProviderCtx, type VoiceOption, type VoiceProvider } from "./types"
import { VOICE_KEY_ENVS } from "./ids"

const API = "https://api.openai.com/v1"

const VOICES = ["alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer", "verse"]

/** Which of its models serve a job, by name. */
const FOR_JOB: Record<"stt" | "tts", RegExp> = {
  stt: /transcribe|whisper/i,
  tts: /tts/i,
}

export const openai: VoiceProvider = {
  id: "openai",
  label: "OpenAI",
  jobs: ["stt", "tts"],
  keyEnv: VOICE_KEY_ENVS.openai,
  defaultModel: { stt: "gpt-4o-mini-transcribe", tts: "gpt-4o-mini-tts" },
  defaultVoice: { tts: "alloy" },

  async listModels(job, ctx) {
    if (job !== "stt" && job !== "tts") return []
    const r = await (ctx.fetch ?? fetch)(`${API}/models`, { headers: auth(ctx), signal: ctx.signal ?? AbortSignal.timeout(10_000) })
    if (!r.ok) throw await providerError("OpenAI", "models", r)
    const j = (await r.json()) as { data?: Array<{ id?: string }> }
    return (j.data ?? [])
      .map((m) => m.id ?? "")
      .filter((id) => FOR_JOB[job].test(id) && !/realtime|audio-preview/i.test(id))
      .sort()
      .map((id): VoiceOption => ({ id, label: id }))
  },

  async listVoices(job) {
    return job === "tts" ? VOICES.map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1) })) : []
  },

  transcriber: (ctx, model) => (wav, signal) => withLimit(signal, 30_000, async (s) => {
    const fd = new FormData()
    fd.set("model", model || "gpt-4o-mini-transcribe")
    fd.set("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "turn.wav")
    const r = await (ctx.fetch ?? fetch)(`${API}/audio/transcriptions`, { method: "POST", headers: auth(ctx), body: fd, signal: s })
    if (!r.ok) throw await providerError("OpenAI", "speech to text", r)
    const j = (await r.json()) as { text?: unknown }
    return typeof j.text === "string" ? j.text.trim() : ""
  }),

  pcmSpeaker: (ctx, model, voice) => async (text, signal, onPcm) => {
    const speed = voice.rate && voice.rate !== 1 ? Math.min(4, Math.max(0.25, voice.rate)) : undefined
    const r = await (ctx.fetch ?? fetch)(`${API}/audio/speech`, {
      method: "POST",
      headers: { ...auth(ctx), "Content-Type": "application/json" },
      body: JSON.stringify({ model: model || "gpt-4o-mini-tts", voice: voice.id || "alloy", input: text, response_format: "pcm", ...(speed ? { speed } : {}) }),
      signal,
    })
    if (!r.ok || !r.body) throw await providerError("OpenAI", "text to speech", r)
    await pipeChunks(r, onPcm)
  },
}

function auth(ctx: ProviderCtx): Record<string, string> {
  if (!ctx.key) throw new Error("OpenAI needs its key (OPENAI_API_KEY).")
  return { Authorization: `Bearer ${ctx.key}` }
}
