// --- ElevenLabs for the Claude voice engine (#2796): words in, voice out ---
//
// Speech to text sends the turn's WAV to Scribe (transcribe.ts). Text to
// speech asks for raw 24 kHz PCM16 (output_format=pcm_24000), the format
// the orb already plays for live talks, and hands each chunk over as it
// arrives, so the first sound plays before the sentence is fully made.
// Flash v2.5 is ElevenLabs' lowest-latency model, as in speaker.ts.

import { elevenLabsSpeed } from "../speaker"
import { sayNumbers } from "../spoken-numbers"

const API = "https://api.elevenlabs.io/v1"
export const CLAUDE_VOICE_TTS_MODEL = "eleven_flash_v2_5"

/** Scribe, unless AGENTX_STT_MODEL or Settings › Voice names another. */
export const elevenLabsSttModel = (): string => process.env.AGENTX_STT_MODEL || "scribe_v1"

export function elevenLabsTranscriber(key: string, fetcher: typeof fetch = fetch, model = elevenLabsSttModel()) {
  return async (wav: Buffer, signal: AbortSignal): Promise<string> => {
    const fd = new FormData()
    fd.set("model_id", model)
    fd.set("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "turn.wav")
    // The turn's stop, or 30 s: a stuck call must not hold the talk.
    const ac = new AbortController()
    const limit = setTimeout(() => ac.abort(), 30_000)
    const stop = () => ac.abort()
    signal.addEventListener("abort", stop, { once: true })
    try {
      const r = await fetcher(`${API}/speech-to-text`, { method: "POST", headers: { "xi-api-key": key }, body: fd, signal: ac.signal })
      if (!r.ok) throw new Error(`ElevenLabs speech to text ${r.status}: ${(await r.text().catch(() => "")).slice(0, 160)}`)
      const j = (await r.json()) as { text?: unknown }
      return typeof j.text === "string" ? j.text.trim() : ""
    } finally {
      clearTimeout(limit)
      signal.removeEventListener("abort", stop)
    }
  }
}

export function elevenLabsPcmSpeaker(key: string, voice: { id: string; rate?: number }, fetcher: typeof fetch = fetch, model = CLAUDE_VOICE_TTS_MODEL) {
  return async (text: string, signal: AbortSignal, onPcm: (pcm: Buffer) => void): Promise<void> => {
    const speed = elevenLabsSpeed(voice.rate)
    const r = await fetcher(`${API}/text-to-speech/${encodeURIComponent(voice.id)}/stream?output_format=pcm_24000`, {
      method: "POST",
      headers: { "xi-api-key": key, "Content-Type": "application/json" },
      // ElevenLabs mumbles digits and ids: words only (#3061).
      body: JSON.stringify({ text: sayNumbers(text), model_id: model, ...(speed ? { voice_settings: { speed } } : {}) }),
      signal,
    })
    if (!r.ok || !r.body) throw new Error(`ElevenLabs text to speech ${r.status}: ${(await r.text().catch(() => "")).slice(0, 160)}`)
    const reader = r.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      if (value?.length) onPcm(Buffer.from(value))
    }
  }
}
