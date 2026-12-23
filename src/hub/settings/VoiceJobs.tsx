// --- Settings › Voice: who does each voice job, with which model and voice (#2859) ---
//
// A job (live talk, speech to text, text to speech) has a provider, then a
// model and a voice from that provider's own list. The lists come from the
// daemon (GET /voice/providers/options), which asks the provider's API
// where it has one; no key reaches the Hub. A model or voice row shows only
// when there is a choice to make.
import { useQuery } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { apiGet } from "../api"
import { Choice } from "./fields"
import { SettingsRow } from "./parts"
import { rowDef } from "./panes"

export type VoiceJob = "live" | "stt" | "tts"
export interface JobChoice { provider: string; model: string; voice?: string; set: boolean }
export interface ProviderView { id: string; label: string; jobs: VoiceJob[]; inTalk: VoiceJob[]; keyEnv?: string; keySet?: boolean }
interface VoiceOption { id: string; label: string; detail?: string; models?: string[]; agentVoice?: false }
interface Options { models: VoiceOption[]; voices: VoiceOption[]; defaults: { model: string | null; voice: string | null } }

/** The rows each job draws: provider, model, voice. */
const ROWS: Record<VoiceJob, { provider: string; model: string; voice: string }> = {
  live: { provider: "vo-engine", model: "vo-live-model", voice: "vo-live-voice" },
  stt: { provider: "vo-stt", model: "vo-stt-model", voice: "" },
  tts: { provider: "vo-tts", model: "vo-tts-model", voice: "vo-tts-voice" },
}

const PANE = "voice"
const optionLabel = (o: VoiceOption) => (o.detail ? `${o.label}, ${o.detail}` : o.label)

/** The provider row of a job, then its model and voice rows. */
export function JobRows({ job, pick, providers, more = [], disabled, onSave }: {
  job: VoiceJob; pick: JobChoice; providers: ProviderView[]; disabled: boolean
  /** Choices that are not a provider, so they have no model or voice (caption mode, #3668). */
  more?: { value: string; label: string }[]
  onSave: (pick: { provider: string; model?: string | null; voice?: string | null }) => void
}) {
  const rows = ROWS[job]
  // Inside a live talk, hearing and speaking must stream; the live job is the talk itself.
  const able = providers.filter((p) => (job === "live" ? p.jobs.includes("live") : p.inTalk.includes(job)))
  const provider = providers.find((p) => p.id === pick.provider)
  const keyMissing = !!provider?.keyEnv && !provider.keySet
  const q = useQuery({
    queryKey: ["voice-options", pick.provider, job],
    queryFn: () => apiGet<Options>(`/api/admin/voice/options?provider=${encodeURIComponent(pick.provider)}&job=${job}`),
    enabled: !!provider && !keyMissing,
    staleTime: 5 * 60_000,
    retry: false,
  })
  const o = q.data
  const keep = { provider: pick.provider, model: pick.set ? pick.model : null, voice: pick.voice ?? null }
  const model = (pick.set && pick.model) || o?.defaults.model || ""
  const voices = voicesFor(o?.voices ?? [], model)
  const voice = keptVoice(o?.voices ?? [], model, pick.voice) ?? ""
  const noVoice = o?.models.find((m) => m.id === model)?.agentVoice === false ? "The model's default voice" : undefined

  return <>
    <Mark on={job === "live"} step={1} focus label={rowDef(PANE, rows.provider).label}>
      <SettingsRow
        pane={PANE} row={rows.provider}
        control={<Choice label={rowDef(PANE, rows.provider).label} value={pick.provider} options={[...able.map((p) => ({ value: p.id, label: providerLabel(p, job) })), ...more]} disabled={disabled} className="h-8 w-[220px]" onChange={(provider) => onSave({ provider })} />}
      />
    </Mark>
    {keyMissing && job !== "live" && <Note text={`${provider!.label} needs its key under Service keys.`} />}
    {q.isError && <Note text={`Could not list ${provider?.label ?? pick.provider}'s models and voices: ${(q.error as Error).message}`} />}
    {o && o.models.length > 1 && (
      <SettingsRow
        pane={PANE} row={rows.model}
        control={<Choice label={rowDef(PANE, rows.model).label} value={pick.set ? pick.model : ""} options={choices(o.models, pick.set ? pick.model : "", o.defaults.model)} disabled={disabled} className="h-8 w-[220px]" onChange={(model) => onSave({ ...keep, model: model || null, voice: keptVoice(o.voices, model || o.defaults.model || "", pick.voice) })} />}
      />
    )}
    {o && rows.voice && voices.length > 0 && (
      <Mark on={job === "live"} step={2} label={rowDef(PANE, rows.voice).label}>
        <SettingsRow
          pane={PANE} row={rows.voice}
          control={<Choice label={rowDef(PANE, rows.voice).label} value={voice} options={choices(voices, voice, job === "tts" ? null : o.defaults.voice, noVoice)} disabled={disabled} className="h-8 w-[220px]" onChange={(voice) => onSave({ ...keep, voice: voice || null })} />}
        />
      </Mark>
    )}
  </>
}

/** A provider as the list names it: "needs a key" when its key is not
 *  saved yet, so the missing step shows before it is picked (#3396). */
export function providerLabel(p: ProviderView, job: VoiceJob): string {
  return job !== "live" && p.keyEnv && !p.keySet ? `${p.label} (needs a key)` : p.label
}

/** The voices a model takes. */
export function voicesFor(voices: VoiceOption[], model: string): VoiceOption[] {
  return voices.filter((v) => !v.models || v.models.includes(model))
}

/** The picked voice while the model takes it, else none: a voice it refuses
 *  is never spoken. An id the list does not know is kept. */
export function keptVoice(voices: VoiceOption[], model: string, voice?: string): string | null {
  if (!voice) return null
  const known = voices.find((v) => v.id === voice)
  return known?.models && !known.models.includes(model) ? null : voice
}

/** "Default" first (naming what it is), then the list; a saved id the list
 *  no longer has stays, so the field never shows blank. With no default
 *  named, empty is `none`: the agent's own voice unless told otherwise. */
export function choices(list: VoiceOption[], value: string, fallback: string | null, none = "The agent's own voice") {
  const named = fallback ? list.find((x) => x.id === fallback) : undefined
  const first = fallback ? `Default (${named ? named.label : fallback})` : none
  return [
    { value: "", label: first },
    ...list.map((x) => ({ value: x.id, label: optionLabel(x) })),
    ...(value && !list.some((x) => x.id === value) ? [{ value, label: value }] : []),
  ]
}

/** Docs marks (noqta/mirage#30) on the live job's rows: a plain block
 *  around the row, so the layout is the same with or without it. */
function Mark({ on, step, focus, label, children }: { on: boolean; step: number; focus?: boolean; label: string; children: ReactNode }) {
  if (!on) return <>{children}</>
  return <div data-mirage-step={step} data-mirage-focus={focus ? "" : undefined} data-mirage-label={label}>{children}</div>
}

function Note({ text }: { text: string }) {
  return <p role="status" className="py-2.5 text-xs text-muted-foreground">{text}</p>
}
