// --- Settings › Voice: the voice providers and their lists (#2859) ---
//
//   GET /voice/providers/options?provider=<id>&job=<live|stt|tts>
//       {provider, job, models, voices, defaults: {model, voice}}
//       The lists come from the provider's API where it has one (ElevenLabs
//       models and voices, OpenAI models), a fixed list where not. The
//       daemon answers because it holds the keys; no key is sent back.

import type { DaemonConfig } from "./config"
import { providersFor, voiceProvider, VOICE_JOBS, VOICE_PROVIDERS, type VoiceJob, type VoiceOption } from "@/voice/providers"
import { liveJob, type JobChoice } from "@/voice/providers/jobs"
import { providerKey } from "@/voice/providers/keys"

export interface ProviderOptions {
  provider: string
  job: VoiceJob
  models: VoiceOption[]
  voices: VoiceOption[]
  defaults: { model: string | null; voice: string | null }
}

export class ProviderOptionsError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

type KeyOf = (provider: string) => string | null

/** One provider's models and voices for a job. */
export async function providerOptions(config: DaemonConfig, providerId: string, job: string, keyOf: KeyOf = (id) => providerKey(config.voice, id)): Promise<ProviderOptions> {
  const p = voiceProvider(providerId)
  if (!p) throw new ProviderOptionsError(`There is no voice provider "${providerId}".`, 404)
  if (!VOICE_JOBS.includes(job as VoiceJob)) throw new ProviderOptionsError(`The job must be ${VOICE_JOBS.join(", ")}.`, 400)
  const j = job as VoiceJob
  if (!p.jobs.includes(j)) throw new ProviderOptionsError(`${p.label} cannot do ${JOB_LABEL[j]}.`, 400)
  const key = keyOf(p.id)
  if (p.keyEnv && !key) throw new ProviderOptionsError(`Save the ${p.label} key first.`, 409)
  try {
    const ctx = { key, signal: AbortSignal.timeout(10_000) }
    const [models, voices] = await Promise.all([p.listModels(j, ctx), p.listVoices(j, ctx)])
    return { provider: p.id, job: j, models, voices, defaults: { model: p.defaultModel[j] ?? null, voice: p.defaultVoice?.[j] ?? null } }
  } catch (e: any) {
    throw new ProviderOptionsError(String(e?.message ?? e).slice(0, 200), 502)
  }
}

export const JOB_LABEL: Record<VoiceJob, string> = { live: "live talk", stt: "speech to text", tts: "text to speech" }

/** What Settings › Voice shows of the providers: no key, only whether one is set. */
export function providersView(config: DaemonConfig, keyOf: KeyOf = (id) => providerKey(config.voice, id)) {
  return VOICE_PROVIDERS.map((p) => ({
    id: p.id,
    label: p.label,
    jobs: [...p.jobs],
    ...(p.keyEnv ? { keyEnv: p.keyEnv, keySet: !!keyOf(p.id) } : {}),
  }))
}

/** Each job's pick: live always (the old engine when unset); speech to
 *  text and text to speech only when voice.jobs sets them. */
export function jobsView(config: DaemonConfig): { live: JobChoice; stt: JobChoice | null; tts: JobChoice | null } {
  const j = config.voice.jobs ?? {}
  const pick = (job: "stt" | "tts"): JobChoice | null => {
    const c = j[job]
    if (!c) return null
    return { provider: c.provider, model: c.model || voiceProvider(c.provider)?.defaultModel[job] || "", ...(c.voice ? { voice: c.voice } : {}), set: true }
  }
  return { live: liveJob(config.voice), stt: pick("stt"), tts: pick("tts") }
}

/** The provider ids that can do a job, for a refusal message. */
export const providerIdsFor = (job: VoiceJob): string[] => providersFor(job).map((p) => p.id)
