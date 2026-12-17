// --- The voice provider registry (#2859) ---
//
// Adding a provider: one file in this folder, its id in ./ids.ts, and its
// line below.

import { VOICE_PROVIDER_IDS, type VoiceJob, type VoiceProviderId } from "./ids"
import type { VoiceProvider } from "./types"
import { system } from "./system"
import { claude } from "./claude"
import { qwen } from "./qwen"
import { gemini } from "./gemini"
import { elevenlabs } from "./elevenlabs"
import { openai } from "./openai"

export const VOICE_PROVIDERS: readonly VoiceProvider[] = [system, claude, qwen, gemini, elevenlabs, openai]

const byId = new Map(VOICE_PROVIDERS.map((p) => [p.id, p]))

export function voiceProvider(id: string): VoiceProvider | undefined {
  return byId.get(id as VoiceProviderId)
}

/** The providers that can do a job, in registry order. */
export function providersFor(job: VoiceJob): VoiceProvider[] {
  return VOICE_PROVIDERS.filter((p) => p.jobs.includes(job))
}

/** Ids listed in ./ids.ts with no provider here; empty when they agree. */
export function missingProviders(): string[] {
  return VOICE_PROVIDER_IDS.filter((id) => !byId.has(id))
}

export * from "./types"
export * from "./ids"
