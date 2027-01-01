// #3908: a language may have its own speech-to-text engine. With none
// picked, or when anything about it fails, the main setting answers as before.
import { mkdtempSync, readdirSync, rmSync, truncateSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { daemonConfigSchema } from "../src/daemon/config"
import { applyVoiceSettings, checkVoiceSettings, downloadLanguageStt, voiceSettingsView } from "../src/daemon/voice-settings-api"
import { wallSettingsTarget } from "../src/daemon/wall-actions"
import { isControlPost } from "../src/daemon/mesh-auth"
import { transcriptLine } from "../src/agents/context"
import { MessageRouter } from "../src/channels/router"
import { sttEngines, type SttHost } from "../src/voice/transcribe"
import { sttOrder, transcribeNote } from "../src/voice/stt-by-language"
import { downloadTinyasr, STT_LANGUAGES, tinyasrDir, tinyasrFiles, tinyasrHost } from "../src/voice/tinyasr"
import { LanguageStt, bytesNeeded, megabytes, rowState, type LanguageSttView } from "../src/hub/settings/LanguageStt"
import { buildSettingsIndex, searchSettings } from "../src/hub/settings/search"
import { TooltipProvider } from "../src/hub/ui"

const ready: SttHost = { key: "k", cpp: true, ffmpeg: "/bin/ffmpeg", tinyasr: { detector: true, languages: ["ar"] } }
const rawConfig = (): any => ({ node: { id: "n", name: "n" }, agents: { writer: { name: "Writer", tier: "claude-code", workspace: "/tmp" } } })
const parse = (raw: any) => daemonConfigSchema.parse(raw)
let logs: string[] = []
const log = (l: string) => { logs.push(l) }
const says = (language: "ar" | "fr" | "en" | null) => vi.fn(async () => language)
const same = (t: string) => t
beforeEach(() => { logs = [] })

describe("which engine hears a recording", () => {
  it("with no language picked, is the main setting's order, and the detector is not run", async () => {
    const detect = says("ar")
    expect(await sttOrder("a.ogg", "auto", {}, ready, log, detect)).toEqual(sttEngines("auto", ready).map((engine) => ({ engine })))
    expect(detect).not.toHaveBeenCalled()
  })

  it("is the language's own engine first, then the main setting's, none twice", async () => {
    const rows = { ar: "tinyasr", en: "whisper-cpp" } as const
    expect(await sttOrder("a.ogg", "auto", rows, ready, log, says("ar"))).toEqual([{ engine: "tinyasr", language: "ar" }, { engine: "elevenlabs" }, { engine: "whisper-cpp" }])
    expect(await sttOrder("a.ogg", "auto", rows, ready, log, says("en"))).toEqual([{ engine: "whisper-cpp", language: "en" }, { engine: "elevenlabs" }])
  })

  it("stays with the main setting for a language not picked, an unsure detector, a failed one, and a model not here", async () => {
    const main = sttEngines("auto", ready).map((engine) => ({ engine }))
    const rows = { ar: "tinyasr" } as const
    expect(await sttOrder("a.ogg", "auto", rows, ready, log, says("fr"))).toEqual(main)
    expect(await sttOrder("a.ogg", "auto", rows, ready, log, says(null))).toEqual(main)
    expect(await sttOrder("a.ogg", "auto", rows, ready, log, async () => { throw new Error("broken") })).toEqual(main)
    expect(logs.join()).toContain("the language detector failed, using the main setting: broken")
    expect(await sttOrder("a.ogg", "auto", { ar: "tinyasr", fr: "tinyasr" }, ready, log, says("fr"))).toEqual(main)
    const notDownloaded = { ...ready, tinyasr: { detector: false, languages: [] } }
    const detect = says("ar")
    expect(await sttOrder("a.ogg", "auto", rows, notDownloaded, log, detect)).toEqual(main)
    expect(detect).not.toHaveBeenCalled()
  })
})

describe("a chat voice note", () => {
  const run = vi.fn(async () => "salem")
  beforeEach(() => { run.mockClear() })

  it("is left to the agent, without looking at this computer, when no language is picked", async () => {
    const host = vi.fn(() => ready)
    expect(await transcribeNote("/m/a.ogg", "audio/ogg", {}, host, log, same, says("ar"), run)).toBeNull()
    expect(host).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })

  it("is written down by its language's engine", async () => {
    expect(await transcribeNote("/m/a.ogg", "audio/ogg", { ar: "tinyasr" }, () => ready, log, same, says("ar"), run)).toBe("salem")
    expect(run).toHaveBeenCalledWith("tinyasr", "/m/a.ogg", "audio/ogg", ready, "/m", "ar")
  })

  it("gets its misheard names put back (#3939)", async () => {
    const hear = (t: string) => t.replace("salem", "Salem")
    expect(await transcribeNote("/m/a.ogg", "audio/ogg", { ar: "tinyasr" }, () => ready, log, hear, says("ar"), run)).toBe("Salem")
  })

  it("is left to the agent when that engine fails: no other engine is asked", async () => {
    const broken = vi.fn(async () => { throw new Error("down") })
    expect(await transcribeNote("/m/a.ogg", "audio/ogg", { ar: "tinyasr" }, () => ready, log, same, says("ar"), broken)).toBeNull()
    expect(broken).toHaveBeenCalledTimes(1)
    expect(logs.join()).toContain("the agent will: down")
  })

  it("goes with the agent's turn; a photo, or a note nobody could write down, goes as before", async () => {
    const cwd = process.cwd()
    const dir = mkdtempSync(join(tmpdir(), "stt-router-"))
    process.chdir(dir)
    try {
      const turns: any[] = []
      const registry = {
        getAgent: (id: string) => (id === "writer" ? { name: "Writer", mentions: [] } : undefined),
        getSessionStore: () => ({ addAgentMessage: () => {} }),
        execute: async (req: any) => { turns.push(req.context); return { content: "Noted." } },
      }
      const router = new MessageRouter(registry as any, { channels: { telegram: { accounts: {} } }, agents: {} } as any, undefined, () => {})
      const adapter = { name: "whatsapp", start: async () => {}, stop: async () => {}, onMessage: () => {}, send: async () => "out", react: async () => {}, sendTyping: async () => {} } as any
      router.addChannel(adapter)
      let n = 0
      const say = (type: string) => (router as any).handleMessage(adapter, {
        id: `in-${++n}`, channel: "whatsapp", accountId: "default", sender: { id: "15550100@s.whatsapp.net", name: "C" },
        text: `message ${n}`, timestamp: new Date(), resolvedAgent: "writer", media: { type, path: "/m/file" },
      })
      await say("audio/ogg")
      const write = vi.fn(async (): Promise<string | null> => "salem")
      router.setNoteTranscriber(write)
      await say("audio/ogg")
      await say("image/png")
      write.mockRejectedValueOnce(new Error("broken"))
      await say("audio/ogg")
      expect(turns.map((t) => [t.mediaPath, t.mediaTranscript])).toEqual([["/m/file", undefined], ["/m/file", "salem"], ["/m/file", undefined], ["/m/file", undefined]])
      expect(write).toHaveBeenCalledTimes(2)
    } finally { process.chdir(cwd); rmSync(dir, { recursive: true, force: true }) }
  })

  it("reaches the agent as its words", () => {
    expect(transcriptLine("salem")).toContain('already transcribed')
    expect(transcriptLine("salem")).toContain('"salem"')
  })
})

describe("TinyASR's files", () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "tinyasr-test-")) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })
  const body = (bytes: number) => (async () => new Response(new Uint8Array(bytes))) as unknown as typeof fetch

  it("are not here until asked for, and their sizes are known before", () => {
    const f = tinyasrFiles(dir)
    expect(f.detector).toBeGreaterThan(0)
    for (const l of STT_LANGUAGES) expect(f.languages[l]).toBeGreaterThan(f.detector)
    expect(tinyasrHost(dir)).toEqual({ detector: false, languages: [] })
    expect(readdirSync(dir)).toEqual([])
    expect(tinyasrDir({ AGENTX_TINYASR_DIR: "/x" })).toBe("/x")
  })

  it("count a language only with the detector and its own model, each at its full size", () => {
    const sized = (name: string, bytes: number) => { writeFileSync(join(dir, name), ""); truncateSync(join(dir, name), bytes) }
    sized("ar.tzf.gz", 31288207)
    expect(tinyasrHost(dir)).toEqual({ detector: false, languages: [] })
    sized("tinyasr-relaxed.wasm", 881201); sized("silero_vad.onnx.gz", 1936861); sized("tinylid.bin.gz", 3878012)
    expect(tinyasrHost(dir)).toEqual({ detector: true, languages: ["ar"] })
    sized("ar.tzf.gz", 5)
    expect(tinyasrHost(dir).languages).toEqual([])
  })

  it.each([
    ["with other content", body(881201), "did not arrive correctly"],
    ["cut short", body(1000), "did not arrive correctly"],
    ["too large", body(881202), "larger than expected"],
    ["not found", (async () => new Response("no", { status: 404 })) as unknown as typeof fetch, "answered 404"],
  ])("%s are refused, leaving nothing behind", async (_name, get, why) => {
    await downloadTinyasr("ar", dir, get)
    expect(tinyasrFiles(dir).download).toMatchObject({ error: expect.stringContaining(why) })
    expect(readdirSync(dir)).toEqual([])
    await vi.waitFor(() => expect(tinyasrFiles(dir).download!.running).toBe(false))
  })
})

describe("the setting", () => {
  it("starts empty, so an update changes nothing", () => {
    expect(parse(rawConfig()).voice.sttByLanguage).toBeUndefined()
    expect(voiceSettingsView(parse(rawConfig()), [], false, ready).languageStt!.rows).toEqual({})
    expect(voiceSettingsView(parse(rawConfig()), [])).not.toHaveProperty("languageStt")
  })

  it("saves one language, and an empty choice puts it back", () => {
    const raw = rawConfig()
    applyVoiceSettings(raw, { general: { sttByLanguage: { ar: "tinyasr", en: "whisper-cpp" } } })
    applyVoiceSettings(raw, { general: { sttByLanguage: { en: null } } })
    expect(parse(raw).voice.sttByLanguage).toEqual({ ar: "tinyasr" })
    applyVoiceSettings(raw, { general: { sttByLanguage: { ar: "" } } })
    expect(raw.voice).not.toHaveProperty("sttByLanguage")
  })

  it("refuses another language or engine", () => {
    const paths = (sttByLanguage: any) => checkVoiceSettings({ general: { sttByLanguage } }, parse(rawConfig())).map((e) => e.path)
    expect(paths({ ar: "tinyasr", fr: null, en: "" })).toEqual([])
    expect(paths({ de: "tinyasr", ar: "parakeet" })).toEqual(["general.sttByLanguage.de", "general.sttByLanguage.ar"])
    expect(paths("tinyasr")).toEqual(["general.sttByLanguage"])
  })

  it("lists the engines this computer has, and none without FFmpeg", () => {
    const engines = (h: SttHost) => voiceSettingsView(parse(rawConfig()), [], false, h).languageStt!.engines
    expect(engines({ key: "", cpp: true, ffmpeg: "/bin/ffmpeg", cloud: { openai: "k" } })).toEqual(["tinyasr", "whisper-cpp", "openai"])
    expect(engines({ key: "k", cpp: true, ffmpeg: null })).toEqual([])
  })

  it("downloads only for a language with an engine, and TinyASR's model only for TinyASR", () => {
    const download = vi.fn(async () => {})
    expect(downloadLanguageStt("ar", {}, download)).toMatchObject({ ok: false })
    expect(downloadLanguageStt("de", { ar: "tinyasr" }, download)).toMatchObject({ ok: false })
    expect(download).not.toHaveBeenCalled()
    expect(downloadLanguageStt("ar", { ar: "tinyasr" }, download)).toEqual({ ok: true })
    expect(downloadLanguageStt("en", { en: "whisper-cpp" }, download)).toEqual({ ok: true })
    expect(download.mock.calls).toEqual([["ar"], [undefined]])
  })

  it("is the owner's to change: behind the Hub's write guard and the mesh gate", () => {
    expect(wallSettingsTarget("POST", "/api/admin/wall/settings/voice/stt-models")).toBe("/api/admin/voice/stt-models")
    expect(isControlPost("/voice/stt-models")).toBe(true)
  })
})

describe("the rows in Settings › Voice", () => {
  const view = (over: Partial<LanguageSttView> = {}): LanguageSttView => ({
    rows: {}, engines: ["tinyasr", "whisper-cpp"],
    files: { detector: 6_700_000, languages: { ar: 38_000_000, fr: 39_000_000, en: 40_000_000 }, download: null }, ...over,
  })
  const render = (v: LanguageSttView) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(TooltipProvider, null, createElement(LanguageStt, { view: v, disabled: false, run: async () => ({}) }))))

  it("are three, closed at first, and say what TinyASR cannot do", () => {
    const html = render(view())
    expect([...html.matchAll(/data-row="([^"]+)"/g)].map((m) => m[1])).toEqual(["vo-stt-ar", "vo-stt-fr", "vo-stt-en"])
    expect(html).toContain('data-disclosure="stt-languages" data-state="closed"')
    expect(html).toContain("mixed Arabic and French can lose words")
    expect(html).not.toContain("Download</button>")
  })

  it("know the size before a download", () => {
    expect(bytesNeeded(view(), "ar", "tinyasr")).toBe(38_000_000)
    expect(bytesNeeded(view(), "ar", "whisper-cpp")).toBe(6_700_000)
    expect(bytesNeeded(view(), "ar", "")).toBe(0)
    expect(megabytes(38_000_000)).toBe("38 MB")
  })

  it("say what is missing, how the download goes, and when it failed", () => {
    const rows = { ar: "tinyasr" }
    const files = view().files
    expect(rowState(view(), "ar")).toBeNull()
    expect(rowState(view({ rows }), "ar")).toEqual({ text: expect.stringContaining("Needs a download of 38 MB"), button: "Download" })
    expect(rowState(view({ rows, files: { ...files, download: { done: 9e6, total: 38e6, running: true } } }), "ar")).toEqual({ text: expect.stringContaining("Downloading: 9 MB of 38 MB") })
    expect(rowState(view({ rows, files: { ...files, download: { done: 9e6, total: 38e6, running: false, error: "no network" } } }), "ar")).toEqual({ text: expect.stringContaining("Download failed: no network"), button: "Try again" })
    expect(rowState(view({ rows, files: { ...files, languages: { ...files.languages, ar: 0 } } }), "ar")).toBeNull()
    expect(rowState(view({ rows: { en: "openai" } }), "en")!.text).toContain("OpenAI is not set up here")
  })

  it("are found by search, with the fold to open", () => {
    expect(searchSettings(buildSettingsIndex(), "tunisian")[0]).toMatchObject({ pane: "voice", row: "vo-stt-ar", open: "stt-languages" })
  })
})
