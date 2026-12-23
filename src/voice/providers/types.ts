// --- One interface for every voice provider (#2859) ---
//
// A voice provider serves one or more of three jobs:
//   live  the orb's talk engine (turn by turn, Qwen Live, Claude voice)
//   stt   speech to text: the person's words, written
//   tts   text to speech: the agent's words, spoken
// Each provider lives in one file of this folder and is listed once in
// ./index.ts; nothing else names a provider to choose it. Settings ›
// Voice asks a provider for its models and voices: from its API where it
// has one, a fixed list where not. Its key, when it needs one, sits in
// .env under `keyEnv`; agentx.json refers to it as "${NAME}" (keys.ts).

import { VOICE_JOBS, type VoiceJob, type VoiceProviderId } from "./ids"

export { VOICE_JOBS, type VoiceJob, type VoiceProviderId }

/** One model or voice a provider offers. */
export interface VoiceOption {
  id: string
  label: string
  /** A short second line: language, gender, "default". */
  detail?: string
  /** On a voice: the only models that take it; absent when all do. */
  models?: string[]
  /** On a model: false when it refuses the agents' usual voices, so with none
   *  picked its own default speaks. */
  agentVoice?: false
}

/** What a provider call needs: its key (null when unset or not needed). */
export interface ProviderCtx {
  key: string | null
  fetch?: typeof fetch
  signal?: AbortSignal
}

/** Words from one turn's WAV (16 kHz mono PCM16). */
export type Transcriber = (wav: Buffer, signal: AbortSignal) => Promise<string>
/** Speaks one line as raw 24 kHz mono PCM16, chunk by chunk, as it arrives. */
export type PcmSpeaker = (text: string, signal: AbortSignal, onPcm: (pcm: Buffer) => void) => Promise<void>

export interface VoiceProvider {
  id: VoiceProviderId
  /** The name Settings shows. */
  label: string
  /** The jobs it can do. */
  jobs: readonly VoiceJob[]
  /** The .env name of its key; absent when it needs none. */
  keyEnv?: string
  /** The model a job uses when none is picked. */
  defaultModel: Partial<Record<VoiceJob, string>>
  /** The voice a job uses when none is picked (and the agent has none). */
  defaultVoice?: Partial<Record<VoiceJob, string>>
  /** Models for a job: the provider's API where it lists them, else fixed. */
  listModels(job: VoiceJob, ctx: ProviderCtx): Promise<VoiceOption[]>
  /** Voices for a job; empty when the job has no voice to pick. */
  listVoices(job: VoiceJob, ctx: ProviderCtx): Promise<VoiceOption[]>
  /** Speech to text inside a live talk (the Claude voice engine's ears). */
  transcriber?(ctx: ProviderCtx, model: string): Transcriber
  /** Text to speech inside a live talk (the Claude voice engine's voice). */
  pcmSpeaker?(ctx: ProviderCtx, model: string, voice: { id: string; rate?: number }): PcmSpeaker
}

/** A provider's answer that was not OK, as one short line with no key in it. */
export async function providerError(label: string, what: string, r: Response): Promise<Error> {
  const body = (await r.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 160)
  return new Error(`${label} ${what} ${r.status}${body ? `: ${body}` : ""}`)
}

/** Reads a streamed body to the end, handing each chunk on. */
export async function pipeChunks(r: Response, onPcm: (pcm: Buffer) => void): Promise<void> {
  const reader = r.body!.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    if (value?.length) onPcm(Buffer.from(value))
  }
}

/** A turn's abort, or `ms`: a stuck call must not hold the talk. */
export function withLimit<T>(signal: AbortSignal, ms: number, run: (s: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController()
  const limit = setTimeout(() => ac.abort(), ms)
  const stop = () => ac.abort()
  signal.addEventListener("abort", stop, { once: true })
  return run(ac.signal).finally(() => {
    clearTimeout(limit)
    signal.removeEventListener("abort", stop)
  })
}
