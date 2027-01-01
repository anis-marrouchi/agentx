import type Database from "better-sqlite3"
import { dirname } from "path"
import { elevenLabsKey } from "@/voice/speaker"
import { cloudSttKeys, detectSttHost, runStt, type SttSetting } from "@/voice/transcribe"
import { sttOrder, type SttByLanguage } from "@/voice/stt-by-language"
import type { WhatsappTriageConfig } from "./config"
import { sendWithWacli } from "./drafts"
import { mediaDescriber } from "./media"
import { TriageService, type TriageDeps } from "./service"
import { TriageStore } from "./store"

// --- The daemon's triage service, with this computer's wacli and STT ---

/** Voice note to words with the engines voice input uses, or null. */
export function transcriber(setting: () => SttSetting, rows: () => SttByLanguage, log: (m: string) => void, hear: (text: string) => string) {
  return async (file: string, mime: string): Promise<string | null> => {
    const host = detectSttHost(elevenLabsKey(), cloudSttKeys())
    for (const { engine, language } of await sttOrder(file, setting(), rows(), host, log)) {
      try {
        return hear(await runStt(engine, file, mime, host, dirname(file), language))
      } catch (e: any) {
        log(`[whatsapp-triage] ${engine} transcription failed: ${String(e?.message ?? e).split("\n")[0]}`)
      }
    }
    return null
  }
}

export function createTriageService(opts: {
  db: Database.Database
  root: string
  config: () => WhatsappTriageConfig
  stt: () => SttSetting
  sttByLanguage: () => SttByLanguage
  /** Puts misheard names back in a transcript (#3939). */
  hear: (text: string) => string
  execute: TriageDeps["execute"]
  notify: TriageDeps["notify"]
  log: (m: string) => void
}): TriageService {
  return new TriageService({
    root: opts.root,
    store: new TriageStore(opts.db),
    config: opts.config,
    execute: opts.execute,
    notify: opts.notify,
    send: sendWithWacli,
    describeMedia: mediaDescriber({
      root: opts.root,
      wacli: () => opts.config().wacli,
      transcribe: transcriber(opts.stt, opts.sttByLanguage, opts.log, opts.hear),
    }),
    log: opts.log,
  })
}
