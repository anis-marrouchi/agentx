import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdtempSync, readFileSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { daemonConfigSchema, literalSecretProblems } from "../src/daemon/config"
import { applyVoiceSettings, checkVoiceSettings, voiceSettingsView } from "../src/daemon/voice-settings-api"
import { referencedEnvNames, writeEnvSecret } from "../src/daemon/secrets-env"
import { QWEN_LIVE_KEY_ENV, qwenKeyEnvName, saveQwenLiveKey, type LiveKeyDeps } from "../src/voice/live-settings"
import { wallSettingsTarget } from "../src/daemon/wall-actions"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import VoicePane from "../src/hub/settings/VoicePane"
import { choices, keptVoice, voicesFor } from "../src/hub/settings/VoiceJobs"
import { QWEN_40_VOICES, QWEN_LIVE_VOICE_MODEL, qwenVoiceFor } from "../src/voice/live/qwen-live"
import { voiceProvider } from "../src/voice/providers"
import { paneDef, rowDef } from "../src/hub/settings/panes"
import { VOICE_JOBS, VOICE_PROVIDERS } from "../src/voice/providers"
import { buildSettingsIndex, searchSettings } from "../src/hub/settings/search"
import { TooltipProvider } from "../src/hub/ui"

// #2796 PR 1: the orb's talk engine and Qwen Live's settings live in the
// one voice settings API; the key goes to .env and never comes back.

const KEY = "sk-live-test-0123456789abcdef"
const rawConfig = (): any => ({
  node: { id: "n", name: "n" },
  agents: { writer: { name: "Writer", tier: "claude-code", workspace: "/tmp" } },
})
const parse = (raw: any) => daemonConfigSchema.parse(raw)

describe("voice.live in agentx.json", () => {
  it("defaults to the classic engine, so nothing changes for anyone who does not pick Qwen", () => {
    const v = parse(rawConfig()).voice
    expect(v.live).toEqual({ engine: "classic", turnPauseMs: 2000, quickPauseMs: 0, appleModel: false, earlyAnswer: false, actWhileSpeaking: false, screen: false, qwen: { region: "ap-southeast-1", model: "qwen-audio-3.1-live" } })
    expect(v.provider).toBe("system")
  })

  it("refuses a key written into the file; a ${VAR} reference is fine", () => {
    const literal = { ...rawConfig(), voice: { live: { qwen: { apiKey: KEY } } } }
    const problems = literalSecretProblems(literal)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain("voice.live.qwen.apiKey")
    expect(problems[0]).not.toContain(KEY)
    expect(literalSecretProblems({ ...rawConfig(), voice: { live: { qwen: { apiKey: "${QWEN_LIVE_API_KEY}" } } } })).toEqual([])
  })
})

describe("/voice/settings: engine and qwen (C1)", () => {
  it("accepts the engine and Qwen's place and model", () => {
    const cfg = parse(rawConfig())
    expect(checkVoiceSettings({ general: { engine: "qwen", provider: "elevenlabs", qwen: { workspace: "ws-abc123", region: "cn-beijing", model: "qwen-audio-3.1-live" } } }, cfg)).toEqual([])
    expect(checkVoiceSettings({ general: { qwen: { workspace: "llm-cqa1example" } } }, cfg)).toEqual([])
  })

  it("refuses a bad engine, region or workspace, and a key sent as a setting", () => {
    const cfg = parse(rawConfig())
    const paths = (p: any) => checkVoiceSettings(p, cfg).map((e) => e.path)
    expect(paths({ general: { engine: "nosuch" } })).toEqual(["general.engine"])
    expect(paths({ general: { qwen: { region: "us-east-1" } } })).toEqual(["general.qwen.region"])
    expect(paths({ general: { qwen: { workspace: "WS with spaces" } } })).toEqual(["general.qwen.workspace"])
    const key = checkVoiceSettings({ general: { qwen: { apiKey: KEY } } } as any, cfg)
    expect(key.map((e) => e.path)).toEqual(["general.qwen.apiKey"])
    expect(JSON.stringify(key)).not.toContain(KEY)
  })

  it("writes voice.live, and null puts a field back to its default", () => {
    const raw = rawConfig()
    applyVoiceSettings(raw, { general: { engine: "qwen", qwen: { workspace: "ws-abc123", region: "cn-beijing" } } })
    expect(raw.voice.live).toEqual({ engine: "qwen", qwen: { workspace: "ws-abc123", region: "cn-beijing" } })
    applyVoiceSettings(raw, { general: { qwen: { region: null, workspace: "" } } })
    expect(raw.voice.live.qwen).toEqual({})
    expect(parse(raw).voice.live.qwen.region).toBe("ap-southeast-1")
  })

  it("shows the engine and whether a key is set, never the key", () => {
    process.env.QWEN_TEST_KEY_2796 = KEY
    try {
      const raw = { ...rawConfig(), voice: { provider: "elevenlabs", live: { engine: "qwen", qwen: { apiKey: "${QWEN_TEST_KEY_2796}", workspace: "ws-abc123" } } } }
      const cfg = daemonConfigSchema.parse(JSON.parse(JSON.stringify(raw).replace("${QWEN_TEST_KEY_2796}", KEY)))
      const view = voiceSettingsView(cfg, [])
      expect(view.general.engine).toBe("qwen")
      expect(view.general.provider).toBe("elevenlabs")
      expect(view.general.qwen).toEqual({ workspace: "ws-abc123", region: "ap-southeast-1", model: "qwen-audio-3.1-live", keySet: true })
      expect(JSON.stringify(view)).not.toContain(KEY)
      expect(voiceSettingsView(parse(rawConfig()), []).general.qwen.keySet).toBe(false)
    } finally { delete process.env.QWEN_TEST_KEY_2796 }
  })

  it("the Hub saves under the owner's write guard", () => {
    expect(wallSettingsTarget("POST", "/api/admin/wall/settings/voice/settings")).toBe("/api/admin/voice/settings")
    expect(wallSettingsTarget("POST", "/api/admin/wall/settings/voice/key")).toBe("/api/admin/voice/key")
    expect(wallSettingsTarget("POST", "/api/admin/wall/settings/voice/provider-key")).toBe("/api/admin/voice/provider-key")
  })
})

describe("the Qwen key goes to .env and can be replaced (C2)", () => {
  let dir: string
  let cfg: any
  let env: NodeJS.ProcessEnv
  let reloads: number
  const deps = (): LiveKeyDeps => ({
    readConfig: () => cfg,
    mutate: async (fn) => { const next = JSON.parse(JSON.stringify(cfg)); fn(next); cfg = next },
    writeSecret: (name, value, replace) => writeEnvSecret({ name, value, replace }, { envPath: join(dir, ".env"), referenced: referencedEnvNames(cfg), env }).replaced,
    reload: async () => { reloads++ },
  })
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "voice-key-"))
    cfg = rawConfig()
    env = {}
    reloads = 0
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it("first save: agentx.json refers to it, .env holds it, the answer does not", async () => {
    const r = await saveQwenLiveKey({ value: ` ${KEY} ` }, deps())
    expect(r).toEqual({ name: QWEN_LIVE_KEY_ENV, set: true, replaced: false })
    expect(JSON.stringify(r)).not.toContain(KEY)
    expect(cfg.voice.live.qwen.apiKey).toBe("${QWEN_LIVE_API_KEY}")
    expect(JSON.stringify(cfg)).not.toContain(KEY)
    expect(readFileSync(join(dir, ".env"), "utf8")).toContain(`QWEN_LIVE_API_KEY=${KEY}`)
    expect(reloads).toBe(1)
  })

  it("saving twice: Replace changes it; without Replace it is refused", async () => {
    await saveQwenLiveKey({ value: KEY }, deps())
    await expect(saveQwenLiveKey({ value: "sk-second" }, deps())).rejects.toMatchObject({ status: 409 })
    const r = await saveQwenLiveKey({ value: "sk-second", replace: true }, deps())
    expect(r.replaced).toBe(true)
    const text = readFileSync(join(dir, ".env"), "utf8")
    expect(text).toContain("QWEN_LIVE_API_KEY=sk-second")
    expect(text).not.toContain(KEY)
  })

  it("a failed .env write leaves agentx.json without the reference (N2)", async () => {
    const failing: LiveKeyDeps = { ...deps(), writeSecret: () => { throw new Error("disk full") } }
    await expect(saveQwenLiveKey({ value: KEY }, failing)).rejects.toThrow("disk full")
    expect(qwenKeyEnvName(cfg)).toBeNull()
    expect(reloads).toBe(0)
  })

  it("keeps the variable agentx.json already names", async () => {
    cfg.voice = { live: { qwen: { apiKey: "${MY_QWEN}" } } }
    expect(qwenKeyEnvName(cfg)).toBe("MY_QWEN")
    expect((await saveQwenLiveKey({ value: KEY }, deps())).name).toBe("MY_QWEN")
    expect(readFileSync(join(dir, ".env"), "utf8")).toContain(`MY_QWEN=${KEY}`)
  })

  it("refuses an empty or multi-word key without echoing it", async () => {
    await expect(saveQwenLiveKey({ value: "  " }, deps())).rejects.toThrow("Paste the key.")
    const e = await saveQwenLiveKey({ value: "sk-a sk-b" }, deps()).catch((x) => x)
    expect(e.message).not.toContain("sk-a")
    expect(reloads).toBe(0)
  })
})

describe("Settings › Voice pane", () => {
  const providersOf = (keys: Record<string, boolean> = {}) => VOICE_PROVIDERS.map((p) => ({
    id: p.id, label: p.label, jobs: [...p.jobs],
    inTalk: VOICE_JOBS.filter((j) => (j === "stt" && !!p.transcriber) || (j === "tts" && !!p.pcmSpeaker)),
    ...(p.keyEnv ? { keyEnv: p.keyEnv, keySet: !!keys[p.id] } : {}),
  }))
  const render = (general: Record<string, unknown>, opts: { keys?: Record<string, boolean>; options?: Record<string, unknown> } = {}) => {
    const client = new QueryClient()
    client.setQueryData(["settings", "voice"], { general, providers: providersOf(opts.keys) })
    for (const [k, v] of Object.entries(opts.options ?? {})) client.setQueryData(["voice-options", ...k.split(":")], v)
    return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(TooltipProvider, null, createElement(VoicePane))))
  }
  const unset = (provider: string, model: string) => ({ provider, model, set: false })
  const jobs = { live: unset("system", "classic"), stt: unset("elevenlabs", "scribe_v1"), tts: unset("elevenlabs", "eleven_flash_v2_5") }
  const base = { stt: "auto", localStt: "whisper-cpp", provider: "elevenlabs", engine: "classic", liveEngine: "classic", qwen: { workspace: "", region: "ap-southeast-1", model: "qwen-audio-3.1-live", keySet: false }, jobs }
  const claude = { ...base, engine: "claude", liveEngine: "claude", jobs: { ...jobs, live: unset("claude", "agent") } }
  const rowsOf = (html: string) => [...html.matchAll(/data-row="([^"]+)"/g)].map((m) => m[1])

  it("shows how the phone's Chat talks (#3269), and nothing from a daemon before it", () => {
    expect(rowsOf(render(base))).not.toContain("vo-phone-mode")
    expect(rowsOf(render({ ...base, phoneMode: "conversation" }))).toContain("vo-phone-mode")
  })

  it("offers local Whisper and setup help only for turn-by-turn speech", () => {
    const html = render({ ...base, stt: "local" })
    expect(html).toContain("Whisper on this Mac")
    expect(html).toContain('data-disclosure="whisper-setup"')
    for (const engine of ["claude", "qwen"]) {
      expect(render({ ...base, engine, liveEngine: engine })).not.toContain("vo-classic-stt")
    }
  })

  it("Gemini Live (#3449) hides the turn-by-turn speech rows and asks for its key until it has one", () => {
    const gemini = { ...base, engine: "claude", liveEngine: "gemini", jobs: { ...jobs, live: unset("gemini", "gemini-live-duplex-1") } }
    const html = render(gemini)
    expect(html).not.toContain("vo-classic-stt")
    expect(html).toContain("Gemini Live needs its key below.")
    // engine reads "claude" for older desktop apps (#3463); the page follows liveEngine.
    expect(html).not.toContain("Agent voice listens hands-free")
    expect(render(gemini, { keys: { gemini: true } })).not.toContain("Gemini Live needs its key")
    expect(render(base)).not.toContain("Gemini Live needs its key")
  })

  it("Captions only (#3668) shows who hears, never who speaks, whatever live provider is saved", () => {
    const caption = { ...base, engine: "claude", liveEngine: "caption", liveScreen: false, jobs: { ...jobs, live: { provider: "gemini", model: "gemini-live-duplex-1", set: true } } }
    const html = render(caption, { keys: { elevenlabs: true } })
    expect(rowsOf(html).slice(0, 4)).toEqual(["talk", "vo-engine", "vo-stt", "vo-provider"])
    expect(html).toContain("shown as text with no spoken reply")
    expect(html).not.toContain("Gemini Live needs its key")
    expect(html).not.toContain("Agent voice listens hands-free")
    expect(render(base)).not.toContain("shown as text with no spoken reply")
    expect(searchSettings(buildSettingsIndex(), "caption mode").some((h) => h.row === "vo-engine")).toBe(true)
  })

  it("Captions only is saved as the engine, and picking a provider leaves it (#3668)", () => {
    const raw = rawConfig()
    const engine = () => voiceSettingsView(parse(raw), []).general.liveEngine
    applyVoiceSettings(raw, { general: { jobs: { live: { provider: "claude" }, stt: { provider: "system" } } } })
    applyVoiceSettings(raw, { general: { engine: "caption" } })
    expect(engine()).toBe("caption")
    expect(raw.voice.jobs).toEqual({ stt: { provider: "system" } })
    applyVoiceSettings(raw, { general: { jobs: { live: { provider: "system" } } } })
    expect(engine()).toBe("classic")
  })

  it("shows the screen sharing switch on Gemini Live only, as saved (#3693)", () => {
    const gemini = { ...base, engine: "claude", liveEngine: "gemini", liveScreen: false, jobs: { ...jobs, live: unset("gemini", "gemini-live-duplex-1") } }
    const switchOf = (html: string) => html.match(/<button[^>]*aria-label="Share my screen with Gemini"[^>]*>/)?.[0]
    expect(render(gemini)).toContain("uses more paid tokens")
    expect(switchOf(render(gemini))).toContain('aria-checked="false"')
    expect(switchOf(render({ ...gemini, liveScreen: true }))).toContain('aria-checked="true"')
    expect(switchOf(render({ ...base, liveScreen: false }))).toBeUndefined()
    expect(searchSettings(buildSettingsIndex(), "share my screen").some((h) => h.row === "vo-live-screen")).toBe(true)
  })

  it("keeps the extra talk and answer settings in two closed folds, on every engine (#3802)", () => {
    const more = { turnPause: 2000, quickPause: 0, earlyAnswer: false, actWhileSpeaking: false, workEffort: "", appleModel: false, appleModelAvailable: true, firstLine: true, spokenMaxChars: 500, fallback: "system", listener: "", pointer: true }
    const rows = ["vo-turn-pause", "vo-quick-pause", "vo-early-answer", "vo-work-effort", "vo-apple-model", "vo-first-line", "vo-spoken-max", "vo-fallback", "vo-listener", "vo-pointer"]
    for (const general of [{ ...base, ...more }, { ...claude, ...more }]) {
      const html = render(general)
      expect(rowsOf(html).filter((r) => rows.includes(r))).toEqual(rows)
      expect(html).toContain('data-disclosure="talk-more"')
      expect(html).toContain('data-disclosure="talk-answers"')
      expect(html).toContain("Changing one ends an open live talk, except the talk model and its effort.")
    }
    // A daemon from before #3802 sends none of them.
    expect(rowsOf(render(base)).filter((r) => rows.includes(r))).toEqual([])
    for (const id of rows) expect(rowDef("voice", id).open).toBe(rows.indexOf(id) < 5 ? "talk-more" : "talk-answers")
    for (const [words, row] of [["appleModel", "vo-apple-model"], ["fast hearing", "vo-quick-pause"], ["early answer", "vo-early-answer"], ["workEffort", "vo-work-effort"], ["turn pause", "vo-turn-pause"]]) {
      expect(searchSettings(buildSettingsIndex(), words).some((h) => h.row === row), words).toBe(true)
    }
  })

  it("shows the talk model with Captions only, in the fold elsewhere, and says what is wrong with it (#3833)", () => {
    const list = { models: [{ id: "opus", label: "Opus 9", effort: true }], fallback: { label: "Haiku 4.5", effort: false } }
    const page = (over: Record<string, unknown>) => {
      const client = new QueryClient()
      client.setQueryData(["voice-talk-models"], list)
      client.setQueryData(["settings", "voice"], { general: { ...base, quickPause: 0, talkModel: "", talkEffort: "", ...over }, providers: providersOf() })
      return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(TooltipProvider, null, createElement(VoicePane))))
    }
    const fold = 'data-disclosure="talk-more"'
    const caption = page({ engine: "claude", liveEngine: "caption", talkModel: "opus" })
    expect(caption.indexOf('data-row="vo-talk-model"')).toBeLessThan(caption.indexOf(fold))
    expect(caption.indexOf('data-row="vo-talk-effort"')).toBeGreaterThan(caption.indexOf(fold))
    expect(caption).not.toMatch(/no longer offers|has no effort level/)
    const classic = page({})
    expect(classic.indexOf('data-row="vo-talk-model"')).toBeGreaterThan(classic.indexOf(fold))
    expect(classic).toContain("Haiku 4.5 has no effort level")
    expect(page({ talkModel: "sonnet" })).toContain("Claude Code no longer offers Sonnet. Haiku 4.5 is used until you pick another.")
    // A daemon from before #3833 sends neither.
    expect(render({ ...base, quickPause: 0 })).not.toContain("vo-talk-")
    for (const [words, row] of [["planner", "vo-talk-model"], ["captions only", "vo-talk-model"], ["talk model effort", "vo-talk-effort"]]) {
      expect(searchSettings(buildSettingsIndex(), words).some((h) => h.row === row), words).toBe(true)
    }
  })

  it("Apple's model cannot be turned on without it, but can be turned off (#3802)", () => {
    const at = (appleModel: boolean, appleModelAvailable: boolean) => render({ ...base, quickPause: 0, turnPause: 2000, workEffort: "", appleModel, appleModelAvailable })
    const switchOf = (html: string) => html.match(/<button[^>]*aria-label="Short commands in your own words \(trial\)"[^>]*>/)![0]
    expect(switchOf(at(false, true))).toContain('aria-checked="false"')
    expect(switchOf(at(false, true))).not.toContain(' disabled=""')
    expect(at(false, true)).not.toContain("Not available on this computer")
    expect(switchOf(at(false, false))).toContain(' disabled=""')
    expect(at(false, false)).toContain("Not available on this computer")
    expect(switchOf(at(true, false))).toContain('aria-checked="true"')
    expect(switchOf(at(true, false))).not.toContain(' disabled=""')
  })

  it("draws only rows search knows, under Connections, found by 'integrations'", () => {
    const html = render(base)
    const drawn = rowsOf(html)
    expect(drawn).toEqual(["talk", "vo-engine", "vo-classic-stt", "vo-provider", "orb-lumen", "keys", "key-gemini", "key-elevenlabs", "key-openai", "qwen", "qw-key", "qw-workspace", "qw-region", "qw-test", "qw-model"])
    const index = buildSettingsIndex()
    for (const id of drawn) expect(index.some((e) => e.pane === "voice" && e.row === id), id).toBe(true)
    expect(paneDef("voice").group).toBe("connections")
    expect(searchSettings(index, "integrations").some((h) => h.pane === "voice")).toBe(true)
    expect(searchSettings(index, "elevenlabs")[0]).toMatchObject({ pane: "voice" })
    // #3583: shown as Agent voice; "claude" still finds the engine row.
    for (const q of ["agent voice", "claude"]) expect(searchSettings(index, q).some((h) => h.row === "vo-engine"), q).toBe(true)
    expect(render(claude)).toContain("Agent voice listens hands-free")
  })

  it("asks for a key in a password field with no value; with one set it shows Set and Replace", () => {
    expect(render(base)).toMatch(/<input[^>]*type="password"[^>]*value=""/)
    const set = render({ ...base, qwen: { ...base.qwen, keySet: true } }, { keys: { elevenlabs: true, openai: true, qwen: true, gemini: true } })
    expect(set).not.toContain('type="password"')
    expect(set).toContain(">Set<")
    expect(set).toContain(">Replace<")
  })

  it("says what is missing; once set, no note: the orb talks live", () => {
    expect(render(base)).not.toContain("needs its key")
    expect(render({ ...base, engine: "qwen", liveEngine: "qwen" })).toContain("Qwen Live needs its key and workspace below.")
    const ready = render({ ...base, engine: "qwen", liveEngine: "qwen", qwen: { ...base.qwen, keySet: true, workspace: "llm-cqa1example" } })
    expect(ready).not.toContain("needs its key")
    expect(ready).not.toContain("next release")
  })

  it("carries the docs marks Mirage reads: one shot, the engine first and in focus, only on the live job (noqta/mirage#30)", () => {
    const html = render(claude, { keys: { elevenlabs: true } })
    const marks = [...html.matchAll(/<div (data-mirage-[^>]*)>/g)].map((m) => m[1])
    expect(marks).toEqual([
      'data-mirage-shot="voice-talk"',
      'data-mirage-step="1" data-mirage-focus="" data-mirage-label="Talk engine"',
      'data-mirage-step="3" data-mirage-label="Speaking voice"',
    ])
  })

  it("the workspace hint names both id forms, llm- and ws-", () => {
    expect(render(base)).toContain('placeholder="llm-… or ws-…"')
  })

  it("Claude voice adds who hears and who speaks, each only from providers that stream", () => {
    expect(rowsOf(render(base))).not.toContain("vo-stt")
    const html = render(claude, { keys: { elevenlabs: true } })
    expect(rowsOf(html).slice(0, 4)).toEqual(["talk", "vo-engine", "vo-stt", "vo-tts"])
    const ask = VOICE_PROVIDERS.filter((p) => p.transcriber).map((p) => p.id)
    // This computer hears and speaks in a talk too (#3396).
    expect(ask).toEqual(["system", "elevenlabs", "openai"])
    expect(html).not.toContain("needs its key")
  })

  it("a provider with no key says so instead of listing models", () => {
    const html = render({ ...claude, jobs: { ...claude.jobs, stt: { provider: "openai", model: "gpt-4o-mini-transcribe", set: true } } }, { keys: { elevenlabs: true } })
    expect(html).toContain("OpenAI needs its key under Service keys.")
  })

  it("shows model and voice rows only when there is a choice, with Default named first", () => {
    const tts = { models: [{ id: "eleven_flash_v2_5", label: "Flash v2.5" }, { id: "eleven_multilingual_v2", label: "Multilingual v2" }], voices: [{ id: "v1", label: "Rachel", detail: "female" }], defaults: { model: "eleven_flash_v2_5", voice: "21m" } }
    const stt = { models: [{ id: "scribe_v1", label: "Scribe v1" }], voices: [], defaults: { model: "scribe_v1", voice: null } }
    const html = render(claude, { keys: { elevenlabs: true }, options: { "elevenlabs:tts": tts, "elevenlabs:stt": stt, "claude:live": { models: [{ id: "agent", label: "x" }], voices: [], defaults: { model: "agent", voice: null } } } })
    const rows = rowsOf(html)
    expect(rows).toContain("vo-tts-model")
    expect(rows).toContain("vo-tts-voice")
    expect(rows).not.toContain("vo-stt-model")
    expect(rows).not.toContain("vo-live-model")
  })

  it("lists Default first, naming it; empty voice is the agent's own; a saved id not listed stays", () => {
    const list = [{ id: "eleven_flash_v2_5", label: "Flash v2.5" }, { id: "v1", label: "Rachel", detail: "female" }]
    expect(choices(list, "", "eleven_flash_v2_5").map((o) => o.label)).toEqual(["Default (Flash v2.5)", "Flash v2.5", "Rachel, female"])
    expect(choices(list, "", null)[0]).toEqual({ value: "", label: "The agent's own voice" })
    expect(choices(list, "gone-id", null).at(-1)).toEqual({ value: "gone-id", label: "gone-id" })
  })

  it("Engine voice lists only the voices the engine model takes, and drops one it refuses", async () => {
    const p = voiceProvider("qwen")!
    const models = await p.listModels("live", { key: KEY })
    const voices = await p.listVoices("live", { key: KEY })
    const [flash, preview] = models.map((m) => m.id)
    expect(flash).toBe(QWEN_LIVE_VOICE_MODEL)
    expect(voicesFor(voices, flash!).map((v) => v.id)).toEqual(["daniel", "eric_v3.1", "hannah", "longanqian_v3.1"])
    expect(voicesFor(voices, preview!).map((v) => v.id)).toEqual(QWEN_40_VOICES)
    // What the list offers is what the talk really sends.
    for (const m of [flash!, preview!]) for (const v of voices) expect(voicesFor(voices, m).includes(v), `${m} ${v.id}`).toBe(qwenVoiceFor(m, v.id) === v.id)
    expect(keptVoice(voices, preview!, "daniel")).toBeNull()
    expect(keptVoice(voices, preview!, "maiya")).toBe("maiya")
    expect(keptVoice(voices, flash!, "david_v3.1")).toBe("david_v3.1")

    const options = { "qwen:live": { models, voices, defaults: { model: flash, voice: null } } }
    const pane = (model: string, voice?: string) => render({ ...base, engine: "qwen", liveEngine: "qwen", jobs: { ...jobs, live: { provider: "qwen", model, set: true, voice } } }, { keys: { qwen: true }, options })
    expect(rowsOf(pane(preview!))).toContain("vo-live-voice")
    expect(rowsOf(pane(flash!, "daniel"))).toContain("vo-live-voice")
    // The closed list draws no label here, so its first choice is read from choices().
    expect(models.map((m) => m.agentVoice)).toEqual([undefined, false])
    expect(choices([], "", null, "The model's default voice")).toEqual([{ value: "", label: "The model's default voice" }])
  })

  it("every voice provider with a key has its own key row (Qwen keeps its group)", () => {
    for (const p of VOICE_PROVIDERS.filter((x) => x.keyEnv && x.id !== "qwen")) expect(() => rowDef("voice", `key-${p.id}`)).not.toThrow()
  })
})
