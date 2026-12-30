// --- Settings › Voice: speech to text per language (#3908) ---
//
// One row per language, each on the main setting until a person picks an
// engine. The daemon says which engines this computer has and how much one
// still has to download (voice-settings-api.ts, `languageStt`). A download
// starts only after its size was shown and accepted here.
import { Button } from "../ui"
import { useConfirm } from "./dialogs"
import { Choice, type Send } from "./fields"
import { Disclosure, SettingsRow } from "./parts"
import { rowDef } from "./panes"

type Language = "ar" | "fr" | "en"

export interface LanguageSttView {
  rows: Partial<Record<Language, string>>
  engines: string[]
  files: {
    /** Bytes still needed: by any choice, and by TinyASR in each language. */
    detector: number
    languages: Record<Language, number>
    download: { done: number; total: number; running: boolean; error?: string } | null
  }
}

const PANE = "voice"
const LANGUAGES: { id: Language; name: string }[] = [
  { id: "ar", name: "Arabic" },
  { id: "fr", name: "French" },
  { id: "en", name: "English" },
]
const NAMES: Record<string, string> = {
  tinyasr: "TinyASR on this computer", "whisper-cpp": "Whisper on this computer",
  elevenlabs: "ElevenLabs", openai: "OpenAI", gemini: "Gemini", google: "Google Cloud",
}
const nameOf = (engine: string) => NAMES[engine] ?? engine
const note = "py-2.5 text-xs text-muted-foreground"

export const megabytes = (bytes: number) => `${Math.max(1, Math.round(bytes / 1e6))} MB`

/** Bytes to download before `engine` can write `language`; none on the main setting. */
export const bytesNeeded = (view: LanguageSttView, language: Language, engine: string) =>
  !engine ? 0 : engine === "tinyasr" ? view.files.languages[language] : view.files.detector

/** What a row says when its engine is not ready, and the button to fix it. */
export function rowState(view: LanguageSttView, language: Language): { text: string; button?: string } | null {
  const engine = view.rows[language] ?? ""
  if (!engine) return null
  if (!view.engines.includes(engine)) return { text: `${nameOf(engine)} is not set up here. The main setting is used.` }
  const bytes = bytesNeeded(view, language, engine)
  if (!bytes) return null
  const d = view.files.download
  if (d?.running) return { text: `Downloading: ${megabytes(d.done)} of ${megabytes(d.total)}. The main setting is used until then.` }
  if (d?.error) return { text: `Download failed: ${d.error}. The main setting is used.`, button: "Try again" }
  return { text: `Needs a download of ${megabytes(bytes)}. The main setting is used until then.`, button: "Download" }
}

export function LanguageStt({ view, disabled, run }: { view: LanguageSttView; disabled: boolean; run: Send }) {
  const { ask, dialog } = useConfirm()
  const save = (language: Language, engine: string) =>
    run("POST", "voice/settings", { general: { sttByLanguage: { [language]: engine || null } } }, "Saved. It applies from the next recording.")
  const download = (language: Language) =>
    run("POST", "voice/stt-models", { language }, "Saved. The download has started.")
  const pick = (language: Language, name: string, engine: string) => {
    const bytes = bytesNeeded(view, language, engine)
    // A failed save is in the group's status line.
    if (!bytes) return void save(language, engine).catch(() => {})
    ask({
      title: `Download ${megabytes(bytes)} for ${name}?`,
      text: engine === "tinyasr"
        ? "TinyASR's files come from GitHub and stay on this computer. Your recordings are not sent anywhere for it."
        : `A small language detector comes from GitHub, to know when a recording is in ${name}. It runs on this computer.`,
      yes: "Download", variant: "default",
      run: async () => { await save(language, engine); await download(language) },
    })
  }
  return (
    <Disclosure id="stt-languages" label="Speech to text per language">
      <p className={note}>
        For voice notes and the phone app. A recording clearly in one of these languages goes to its engine. If that is unsure or fails, the main setting is used.
        TinyASR writes one language per recording, so mixed Arabic and French can lose words.
      </p>
      {!view.engines.length && <p role="status" className={note}>Install FFmpeg on this computer first. It is needed to tell the languages apart.</p>}
      {LANGUAGES.map(({ id, name }) => {
        const def = rowDef(PANE, `vo-stt-${id}`)
        const value = view.rows[id] ?? ""
        const state = rowState(view, id)
        const engines = value && !view.engines.includes(value) ? [...view.engines, value] : view.engines
        return (
          <SettingsRow key={id} pane={PANE} row={def.id} help={state && <span role="status">{state.text}</span>} control={<>
            {state?.button && <Button variant="outline" size="sm" disabled={disabled} onClick={() => void download(id).catch(() => {})}>{state.button}</Button>}
            <Choice label={`Speech to text for ${def.label}`} value={value} disabled={disabled || (!view.engines.length && !value)} className="h-8 w-[220px]"
              options={[{ value: "", label: "Same as the main setting" }, ...engines.map((e) => ({ value: e, label: nameOf(e) }))]}
              onChange={(engine) => pick(id, name, engine)} />
          </>} />
        )
      })}
      {dialog}
    </Disclosure>
  )
}
