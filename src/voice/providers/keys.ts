// --- A voice provider's key: where it is read, and how Settings saves it (#2859) ---
//
// The key is never written into agentx.json: it goes to .env through
// writeEnvSecret, and agentx.json refers to it as "${NAME}" at
// voice.providers.<id>.apiKey (Qwen keeps voice.live.qwen.apiKey, where it
// was first). The key is never sent back, logged or put in an error.
//
// Read order: the reference in agentx.json, then the provider's own .env
// name, then (ElevenLabs only) the key files speaker.ts has always read.
// So a node set up before #2859 keeps its key with no change.

import type { DaemonConfig } from "@/daemon/config"
import { LiveKeyError, saveQwenLiveKey, type LiveKeyDeps } from "../live-settings"
import { elevenLabsKey } from "../speaker"
import { voiceProvider } from "./index"

const REF = /^\$\{([A-Z_][A-Z0-9_]*)\}$/
const KEY_MAX = 512

type VoiceConfig = Partial<DaemonConfig["voice"]> | undefined

/** The key as loaded (references expanded), or null when unset. */
export function providerKey(voice: VoiceConfig, id: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const p = voiceProvider(id)
  if (!p?.keyEnv) return null
  const loaded = id === "qwen" ? voice?.live?.qwen?.apiKey : voice?.providers?.[id as keyof NonNullable<NonNullable<VoiceConfig>["providers"]>]?.apiKey
  if (loaded && !REF.test(loaded)) return loaded
  if (env[p.keyEnv]) return env[p.keyEnv]!
  return id === "elevenlabs" ? elevenLabsKey() : null
}

/** Where agentx.json refers to a provider's key. */
function refOf(raw: any, id: string): unknown {
  return id === "qwen" ? raw?.voice?.live?.qwen?.apiKey : raw?.voice?.providers?.[id]?.apiKey
}

/** The .env name agentx.json refers to for the key, or null when none. */
export function providerKeyEnvName(raw: any, id: string): string | null {
  const v = refOf(raw, id)
  const m = typeof v === "string" ? v.match(REF) : null
  return m ? m[1] : null
}

export interface ProviderKeyDeps extends LiveKeyDeps {
  /** True when .env or this process already has the name. */
  has: (name: string) => boolean
}

/** Save a provider's key: write it to .env, make agentx.json refer to it,
 *  then reload. Returns the variable's name, never the value. */
export async function saveProviderKey(id: string, body: unknown, deps: ProviderKeyDeps): Promise<{ provider: string; name: string; set: true; replaced: boolean }> {
  const p = voiceProvider(id)
  if (!p) throw new LiveKeyError(`There is no voice provider "${id}".`, 404)
  if (!p.keyEnv) throw new LiveKeyError(`${p.label} needs no key.`)
  if (p.id === "qwen") return { provider: p.id, ...(await saveQwenLiveKey(body, deps)) }

  const b = (body ?? {}) as { value?: unknown; replace?: unknown }
  const value = typeof b.value === "string" ? b.value.trim() : ""
  if (!value) throw new LiveKeyError("Paste the key.")
  if (/[\r\n\s]/.test(value) || value.length > KEY_MAX) throw new LiveKeyError("The key must be one word with no spaces.")

  const known = providerKeyEnvName(deps.readConfig(), p.id)
  const name = known ?? p.keyEnv
  const refer = () => deps.mutate((cfg) => {
    cfg.voice ??= {}
    cfg.voice.providers ??= {}
    cfg.voice.providers[p.id] ??= {}
    cfg.voice.providers[p.id].apiKey = `\${${name}}`
  })
  // A name already set (e.g. ELEVENLABS_API_KEY from before Settings had
  // it) is referred to first, so Replace may change it. A new name is
  // referred to only once .env holds it, so a failed write never leaves
  // agentx.json pointing at nothing.
  const referFirst = !known && deps.has(name)
  if (referFirst) await refer()
  const replaced = deps.writeSecret(name, value, b.replace === true)
  if (!known && !referFirst) await refer()
  await deps.reload()
  return { provider: p.id, name, set: true, replaced }
}
