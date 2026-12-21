// --- Which provider, model and voice each voice job uses (#2859) ---
//
// voice.jobs.{live,stt,tts} in agentx.json picks them. A job left out
// keeps what the settings before #2859 gave, so a node that never saved
// the new keys runs exactly as before:
//   live  voice.live.engine: classic is this computer's turn-by-turn talk
//   stt   inside a Claude voice talk, ElevenLabs Scribe
//   tts   inside a Claude voice talk, ElevenLabs Flash in the agent's voice
// Speech outside a live talk (narration, the classic loop, phone and
// WhatsApp voice notes) still follows voice.provider and voice.stt.

import type { DaemonConfig } from "@/daemon/config"
import { voiceProvider, type VoiceJob, type VoiceProviderId } from "./index"

type VoiceConfig = Partial<DaemonConfig["voice"]> | undefined

export interface JobChoice {
  provider: VoiceProviderId
  /** The model to use: the picked one, else the provider's default. */
  model: string
  /** The picked voice; absent when none is picked. */
  voice?: string
  /** True when voice.jobs set it; false when it comes from the old settings. */
  set: boolean
}

const choice = (job: VoiceJob, provider: VoiceProviderId, picked?: { model?: string; voice?: string }, set = true): JobChoice => ({
  provider,
  model: picked?.model || voiceProvider(provider)?.defaultModel[job] || "",
  ...(picked?.voice ? { voice: picked.voice } : {}),
  set,
})

/** The live talk's engine. */
export function liveJob(voice: VoiceConfig): JobChoice {
  const j = voice?.jobs?.live
  if (j) return choice("live", j.provider, j)
  const engine = voice?.live?.engine ?? "classic"
  // Caption mode (#3668) has no talking provider: like classic, this computer.
  return choice("live", engine === "classic" || engine === "caption" ? "system" : engine, undefined, false)
}

/** Speech to text inside a live talk. */
export function liveSttJob(voice: VoiceConfig): JobChoice {
  const j = voice?.jobs?.stt
  return j ? choice("stt", j.provider, j) : choice("stt", "elevenlabs", undefined, false)
}

/** Text to speech inside a live talk. */
export function liveTtsJob(voice: VoiceConfig): JobChoice {
  const j = voice?.jobs?.tts
  return j ? choice("tts", j.provider, j) : choice("tts", "elevenlabs", undefined, false)
}

/** The old engine name for a live provider, for the screens that still show it. */
export function engineOf(provider: VoiceProviderId): "classic" | "qwen" | "claude" | "gemini" {
  return provider === "qwen" || provider === "claude" || provider === "gemini" ? provider : "classic"
}
