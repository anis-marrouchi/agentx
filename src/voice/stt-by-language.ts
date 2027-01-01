// Speech to text per language (#3908): voice.sttByLanguage may name an
// engine for Arabic, French or English. The detector says which language a
// recording is in, and that engine hears it first. The main setting's order
// follows, and answers alone when no language is picked, when the detector
// is not sure, or when the engine or its files are not here.

import { dirname } from "path"
import { runStt, sttEngines, type SttEngine, type SttHost, type SttSetting } from "./transcribe"
import { STT_LANGUAGES, tinyasrWorker, type SttLanguage } from "./tinyasr"

/** The engines a language can be given, as Settings lists them. */
export const LANGUAGE_ENGINES = ["tinyasr", "whisper-cpp", "elevenlabs", "openai", "gemini", "google"] as const satisfies readonly SttEngine[]
export type SttByLanguage = Partial<Record<SttLanguage, SttEngine>>

/** Whether this computer can run `engine`. For TinyASR: with its model for
 *  `language` here, or, with no language given, once it is downloaded. */
export function engineHere(engine: SttEngine, host: SttHost, language?: SttLanguage): boolean {
  if (engine === "tinyasr") return !!host.ffmpeg && (!language || !!host.tinyasr?.languages.includes(language))
  if (engine === "whisper-cpp") return !!host.ffmpeg && !!host.cpp
  if (engine === "elevenlabs") return !!host.key
  return !!host.cloud?.[engine]
}

/** Whether any language's engine could be used here at all. */
export const languageRowsUsable = (rows: SttByLanguage, host: SttHost): boolean =>
  !!host.ffmpeg && !!host.tinyasr?.detector && STT_LANGUAGES.some((l) => rows[l] && engineHere(rows[l]!, host, l))

export type DetectLanguage = (file: string, ffmpeg: string) => Promise<SttLanguage | null>

/** The language's own engine for this recording, or null for the main setting. */
export async function languageEngine(
  file: string, rows: SttByLanguage, host: SttHost, log: (line: string) => void,
  detect: DetectLanguage = (f, ffmpeg) => tinyasrWorker().detect(f, ffmpeg),
): Promise<{ engine: SttEngine; language: SttLanguage } | null> {
  if (!languageRowsUsable(rows, host)) return null
  let language: SttLanguage | null
  try {
    language = await detect(file, host.ffmpeg!)
  } catch (e: any) {
    log(`[voice] the language detector failed, using the main setting: ${String(e?.message ?? e).split("\n")[0].slice(0, 160)}`)
    return null
  }
  const engine = language && rows[language]
  return language && engine && engineHere(engine, host, language) ? { engine, language } : null
}

/** The engines to try on this recording, in order. `language` goes with the
 *  first one only. */
export async function sttOrder(
  file: string, setting: SttSetting, rows: SttByLanguage, host: SttHost, log: (line: string) => void, detect?: DetectLanguage,
): Promise<Array<{ engine: SttEngine; language?: SttLanguage }>> {
  const main = sttEngines(setting, host)
  const own = await languageEngine(file, rows, host, log, detect)
  return own ? [own, ...main.filter((e) => e !== own.engine).map((engine) => ({ engine }))] : main.map((engine) => ({ engine }))
}

/** A chat voice note, written down when its language has its own engine and
 *  that engine works. Null: the agent transcribes the file, as it does with
 *  no language picked. The main setting is not asked here, so a note never
 *  goes to a cloud engine nobody picked for it. `hear` puts misheard names
 *  back (#3939). */
export async function transcribeNote(
  file: string, mime: string, rows: SttByLanguage, host: () => SttHost, log: (line: string) => void,
  hear: (text: string) => string, detect?: DetectLanguage, run: typeof runStt = runStt,
): Promise<string | null> {
  if (!STT_LANGUAGES.some((l) => rows[l])) return null
  const h = host()
  const own = await languageEngine(file, rows, h, log, detect)
  if (!own) return null
  try {
    return hear(await run(own.engine, file, mime, h, dirname(file), own.language)) || null
  } catch (e: any) {
    log(`[voice] ${own.engine} could not write a voice note down, the agent will: ${String(e?.message ?? e).split("\n")[0].slice(0, 160)}`)
    return null
  }
}
