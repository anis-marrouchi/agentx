import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { EventEmitter } from "events"
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type { ChildProcess } from "child_process"
import { daemonConfigSchema } from "../src/daemon/config"
import { applyVoiceSettings, checkVoiceSettings, previewLine, saveVoiceSettings, voiceSettingsView } from "../src/daemon/voice-settings-api"
import { describeHotkey, parseHotkey } from "../src/voice/hotkey"
import { VOICE_READY_SOUNDS } from "../src/voice/orb-palettes"
import { elevenLabsSpeed, sayArgs, sayRate, type Play, type Utterance } from "../src/voice/speaker"
import { SpeechOut } from "../src/voice/speaking-queue"
import { SIRI_SAY } from "../src/voice/siri"
import { isControlPost } from "../src/daemon/mesh-auth"
import { CLAUDE_VOICE_TTS_MODEL } from "../src/voice/live/elevenlabs-stream"

// #158: the AgentX Voice settings window saves through the daemon.

const voices = [
  { id: "com.apple.voice.premium.en-US.Ava", name: "Ava", locale: "en-US", quality: "premium" as const, gender: "female" as const },
  { id: "com.apple.voice.compact.en-GB.Daniel", name: "Daniel", locale: "en-GB", quality: "standard" as const, gender: "male" as const },
]

const rawConfig = () => ({
  node: { id: "n", name: "n" },
  agents: {
    writer: { name: "Writer", tier: "claude-code", workspace: "/tmp", voice: { system: "Ava", narrate: "on" } },
    researcher: { name: "Researcher", tier: "claude-code", workspace: "/tmp", presence: { color: "#123456" } },
  },
  channels: { telegram: { enabled: false, token: "${EXAMPLE_TOKEN}" } },
})
const config = () => daemonConfigSchema.parse(rawConfig())

describe("shortcuts", () => {
  it("normalises modifiers and key names", () => {
    expect(parseHotkey("Option+Space")).toEqual({ ok: true, value: "opt+space" })
    expect(parseHotkey("cmd+alt+.")).toEqual({ ok: true, value: "opt+cmd+period" })
    expect(parseHotkey("shift+ctrl+opt+1")).toEqual({ ok: true, value: "ctrl+opt+shift+1" })
    expect(parseHotkey("f5")).toEqual({ ok: true, value: "f5" })
  })

  it("refuses shortcuts that would eat typing or cannot be pressed", () => {
    expect(parseHotkey("a").ok).toBe(false)
    expect(parseHotkey("shift+a").ok).toBe(false)
    expect(parseHotkey("opt+").ok).toBe(false)
    expect(parseHotkey("hyper+a").ok).toBe(false)
    expect(parseHotkey("opt+opt+a").ok).toBe(false)
    expect(parseHotkey("opt+backspace").ok).toBe(false)
  })

  it("shows them as the Mac does", () => {
    expect(describeHotkey("ctrl+opt+1")).toBe("⌃⌥1")
    expect(describeHotkey("opt+cmd+period")).toBe("⌥⌘.")
    expect(describeHotkey("opt+space")).toBe("⌥Space")
  })

  it("the config schema rejects a bad shortcut with a readable message", () => {
    const bad = rawConfig() as any
    bad.agents.writer.voice.hotkey = "shift+w"
    const parsed = daemonConfigSchema.safeParse(bad)
    expect(parsed.success).toBe(false)
    expect(JSON.stringify(parsed.error?.issues)).toMatch(/needs ctrl, opt or cmd/)
  })
})

describe("checkVoiceSettings", () => {
  it("accepts a normal change", () => {
    expect(checkVoiceSettings({ agents: { writer: { rate: 1.2, priority: "high", hotkey: "ctrl+opt+1", color: "#00AAFF" } } }, config())).toEqual([])
  })

  it("names the agent and the problem", () => {
    const errors = checkVoiceSettings({
      agents: {
        writer: { rate: 3, color: "blue", narrate: "loud" as never },
        nobody: { rate: 1 },
      },
    }, config())
    const text = errors.map((e) => e.message).join("\n")
    expect(text).toMatch(/Writer: speaking speed must be between 0.75 and 1.5/)
    expect(text).toMatch(/Writer: colour must look like #1E90FF/)
    expect(text).toMatch(/Writer: narration must be off, on or all/)
    expect(text).toMatch(/There is no agent "nobody"/)
  })

  it("refuses one shortcut for two actions, counting ones not being changed", () => {
    const errors = checkVoiceSettings({ agents: { writer: { hotkey: "opt+space" } } }, config())
    expect(errors[0].message).toBe("⌥Space is used for both talk and ask Writer; give each its own shortcut")
    const menu = checkVoiceSettings({ general: { hotkeys: { paste: "cmd+opt+a" } } }, config())
    expect(menu[0].message).toMatch(/open the menu/)
    const list = checkVoiceSettings({ agents: { writer: { hotkey: "cmd+opt+o" } } }, config())
    expect(list[0].message).toBe("⌥⌘O is used for both open requests and ask Writer; give each its own shortcut")
    // Moving talk away frees it for the agent in the same save.
    expect(checkVoiceSettings({ general: { hotkeys: { talk: "ctrl+space" } }, agents: { writer: { hotkey: "opt+space" } } }, config())).toEqual([])
  })

  it("accepts the local engine and the end of a turn, and refuses other values", () => {
    expect(checkVoiceSettings({ general: { localStt: "parakeet", endOfTurn: "volume" } }, config())).toEqual([])
    const errors = checkVoiceSettings({ general: { localStt: "whisper.cpp", endOfTurn: "timer" } } as never, config())
    expect(errors.map((e) => e.path)).toEqual(["general.localStt", "general.endOfTurn"])
  })

  it("accepts the orb or the character as the look, and refuses anything else", () => {
    expect(checkVoiceSettings({ general: { look: "character" } }, config())).toEqual([])
    expect(checkVoiceSettings({ general: { look: "orb" } }, config())).toEqual([])
    const errors = checkVoiceSettings({ general: { look: "mascot" } } as never, config())
    expect(errors).toEqual([{ path: "general.look", message: "The assistant is shown as orb or character" }])
  })

  it("refuses unknown settings instead of dropping them", () => {
    const errors = checkVoiceSettings({ agents: { writer: { volume: 3 } as never }, colour: 1 } as never, config())
    expect(errors.map((e) => e.path)).toEqual(expect.arrayContaining(["colour", "agents.writer.volume"]))
  })
})

describe("applyVoiceSettings", () => {
  it("sets, normalises and clears fields, leaving the rest alone", () => {
    const raw: any = rawConfig()
    applyVoiceSettings(raw, {
      general: { stt: "local", hotkeys: { talk: "Control+Space" } },
      agents: {
        writer: { system: null, rate: 1.25, hotkey: "cmd+ctrl+2" },
        researcher: { color: null, priority: "low" },
      },
    })
    expect(raw.voice).toEqual({ stt: "local", hotkeys: { talk: "ctrl+space" } })
    expect(raw.agents.writer.voice).toEqual({ narrate: "on", rate: 1.25, hotkey: "ctrl+cmd+2" })
    expect(raw.agents.researcher.presence).toBeUndefined()
    expect(raw.agents.researcher.voice).toEqual({ priority: "low" })
    expect(raw.channels.telegram.token).toBe("${EXAMPLE_TOKEN}")
  })

  it("sets the pause that ends a Claude voice turn: 2 s by default, 800 to 5000 ms (#3312)", () => {
    expect(voiceSettingsView(config(), []).general.turnPause).toBe(2000)
    expect(checkVoiceSettings({ general: { turnPause: 2500 } }, config())).toEqual([])
    for (const bad of [500, 6000, 1.5, "2000"]) {
      expect(checkVoiceSettings({ general: { turnPause: bad } } as never, config()).map((e) => e.path)).toEqual(["general.turnPause"])
    }
    const raw: any = rawConfig()
    applyVoiceSettings(raw, { general: { turnPause: 2500 } })
    expect(raw.voice).toEqual({ live: { turnPauseMs: 2500 } })
    expect(daemonConfigSchema.parse(raw).voice.live.turnPauseMs).toBe(2500)
  })

  it("writes the local engine and the end of a turn", () => {
    const raw: any = rawConfig()
    applyVoiceSettings(raw, { general: { localStt: "parakeet", endOfTurn: "volume" } })
    expect(raw.voice).toEqual({ localStt: "parakeet", endOfTurn: "volume" })
  })

  it("starts reduced to the orb unless told to start with the full pill", () => {
    expect(voiceSettingsView(config(), []).general.startReduced).toBe(true)
    expect(checkVoiceSettings({ general: { startReduced: false } }, config())).toEqual([])
    expect(checkVoiceSettings({ general: { startReduced: true } }, config())).toEqual([])
    expect(checkVoiceSettings({ general: { startReduced: "yes" } } as never, config()))
      .toEqual([{ path: "general.startReduced", message: "Start reduced must be on or off" }])
    const raw: any = {}
    applyVoiceSettings(raw, { general: { startReduced: true } })
    expect(raw.voice).toEqual({ startReduced: true })
  })

  it("keeps the character where it rests unless told to stroll (#482)", () => {
    expect(voiceSettingsView(config(), []).general.stroll).toBe(false)
    expect(checkVoiceSettings({ general: { stroll: true } }, config())).toEqual([])
    expect(checkVoiceSettings({ general: { stroll: "yes" } } as never, config()))
      .toEqual([{ path: "general.stroll", message: "Character strolls when idle must be on or off" }])
    const raw: any = {}
    applyVoiceSettings(raw, { general: { stroll: true } })
    expect(raw.voice).toEqual({ stroll: true })
  })

  it("lets the character play by itself sometimes, more, less or never (#571)", () => {
    expect(voiceSettingsView(config(), []).general.animations).toBe("sometimes")
    for (const often of ["off", "rarely", "sometimes", "often"] as const) expect(checkVoiceSettings({ general: { animations: often } }, config())).toEqual([])
    expect(checkVoiceSettings({ general: { animations: "always" } } as never, config()))
      .toEqual([{ path: "general.animations", message: "Character plays when idle must be off, rarely, sometimes or often" }])
    const raw: any = {}
    applyVoiceSettings(raw, { general: { animations: "off" } })
    expect(raw.voice).toEqual({ animations: "off" })
  })

  it("waits for a pick by default, plays at once when asked, and opens the list on hover (#1455)", () => {
    const view = voiceSettingsView(config(), []).general
    expect(view.answers).toBe("wait")
    expect(view.listOnHover).toBe(true)
    expect(checkVoiceSettings({ general: { answers: "play", listOnHover: false } }, config())).toEqual([])
    expect(checkVoiceSettings({ general: { answers: "later" } } as never, config()))
      .toEqual([{ path: "general.answers", message: "When an answer is ready must be wait or play" }])
    expect(checkVoiceSettings({ general: { listOnHover: "yes" } } as never, config()))
      .toEqual([{ path: "general.listOnHover", message: "Open the list on hover must be on or off" }])
    const raw: any = {}
    applyVoiceSettings(raw, { general: { answers: "play", listOnHover: false } })
    expect(raw.voice).toEqual({ answers: "play", listOnHover: false })
  })

  it("shows the orb's text on hover by default, and pins it when asked (#3573)", () => {
    expect(voiceSettingsView(config(), []).general.orbTextAlways).toBe(false)
    expect(daemonConfigSchema.parse({ node: { id: "n", name: "n" } }).voice.orbTextAlways).toBe(false)
    expect(checkVoiceSettings({ general: { orbTextAlways: true } }, config())).toEqual([])
    expect(checkVoiceSettings({ general: { orbTextAlways: "yes" } } as never, config()))
      .toEqual([{ path: "general.orbTextAlways", message: "Always show the orb's text must be on or off" }])
    const raw: any = {}
    applyVoiceSettings(raw, { general: { orbTextAlways: true } })
    expect(raw.voice).toEqual({ orbTextAlways: true })
  })

  it("shares the screen with Gemini only when switched on (#3693)", () => {
    const base = { node: { id: "n", name: "n" } }
    expect(voiceSettingsView(daemonConfigSchema.parse(base), []).general.liveScreen).toBe(false)
    expect(checkVoiceSettings({ general: { liveScreen: true } }, config())).toEqual([])
    expect(checkVoiceSettings({ general: { liveScreen: "yes" } } as never, config()))
      .toEqual([{ path: "general.liveScreen", message: "Share my screen with Gemini must be on or off" }])
    const raw: any = { ...base, voice: { live: { engine: "gemini" } } }
    applyVoiceSettings(raw, { general: { liveScreen: true } })
    expect(raw.voice.live).toEqual({ engine: "gemini", screen: true })
    expect(voiceSettingsView(daemonConfigSchema.parse(raw), []).general.liveScreen).toBe(true)
    applyVoiceSettings(raw, { general: { liveScreen: false } })
    expect(raw.voice.live.screen).toBe(false)
  })

  it("saves each live-talk and spoken-answer setting without resetting the others (#3802)", () => {
    const changes = { turnPause: 2500, quickPause: 200, appleModel: true, earlyAnswer: true, actWhileSpeaking: true, workEffort: "high", firstLine: false, spokenMaxChars: 900, fallback: "none", listener: "Sam", pointer: false } as const
    const raw = { ...rawConfig(), voice: { live: { engine: "gemini", screen: true, qwen: { workspace: "ws-abc123" } } } } as any
    for (const [k, v] of Object.entries(changes)) {
      const patch = { general: { [k]: v } } as any
      expect(checkVoiceSettings(patch, config())).toEqual([])
      applyVoiceSettings(raw, patch)
    }
    expect(raw.voice).toEqual({
      live: { engine: "gemini", screen: true, qwen: { workspace: "ws-abc123" }, turnPauseMs: 2500, quickPauseMs: 200, appleModel: true, earlyAnswer: true, actWhileSpeaking: true, workEffort: "high" },
      firstLine: false, spokenMaxChars: 900, fallback: "none", listener: "Sam", pointer: false,
    })
    expect(voiceSettingsView(daemonConfigSchema.parse(raw), [], true).general).toMatchObject({ ...changes, appleModelAvailable: true, liveScreen: true })
  })

  it("takes a setting back to not set, and 0 and false are values, not empty (#3802)", () => {
    const raw = { ...rawConfig(), voice: { listener: "Sam", live: { turnPauseMs: 2500, workEffort: "max", quickPauseMs: 200, appleModel: true, earlyAnswer: true, actWhileSpeaking: true } } } as any
    const patch = { general: { turnPause: null, workEffort: null, listener: "", quickPause: 0, appleModel: false, earlyAnswer: false, actWhileSpeaking: false } }
    expect(checkVoiceSettings(patch, config())).toEqual([])
    applyVoiceSettings(raw, patch)
    expect(raw.voice).toEqual({ live: { quickPauseMs: 0, appleModel: false, earlyAnswer: false, actWhileSpeaking: false } })
    // Caption mode acts sooner again only when the pause is really gone (#3668).
    expect(daemonConfigSchema.parse(raw).voice.live.turnPauseSet).toBeUndefined()
  })

  it("saves the talk model and its effort, and clears them, leaving the live talk alone (#3833)", () => {
    const raw = { ...rawConfig(), voice: { live: { engine: "caption" } } } as any
    const patch = { general: { talkModel: "opus", talkEffort: "high" } } as const
    expect(checkVoiceSettings(patch, config())).toEqual([])
    applyVoiceSettings(raw, patch)
    expect(raw.voice).toEqual({ live: { engine: "caption" }, talk: { model: "opus", effort: "high" } })
    expect(voiceSettingsView(daemonConfigSchema.parse(raw), []).general).toMatchObject(patch.general)
    applyVoiceSettings(raw, { general: { talkModel: null, talkEffort: null } })
    expect(raw.voice.talk).toEqual({})
    for (const [k, v] of [["talkModel", "--resume"], ["talkModel", 3], ["talkEffort", "huge"]]) {
      expect(checkVoiceSettings({ general: { [k]: v } } as never, config()).map((e) => e.path)).toEqual([`general.${k}`])
    }
  })

  it("refuses values the config would refuse, naming the setting (#3802)", () => {
    const bad = { quickPause: [-1, 401, 1.5, "200", null], appleModel: ["on", null], earlyAnswer: ["on", null], actWhileSpeaking: ["on", null], workEffort: ["huge", 3], firstLine: ["yes"], spokenMaxChars: [299, 1501, null], fallback: ["off"], listener: [7, "a\nb", "x".repeat(81)], pointer: [1] }
    for (const [k, values] of Object.entries(bad)) for (const v of values) {
      expect(checkVoiceSettings({ general: { [k]: v } } as never, config()).map((e) => e.path), `${k}=${v}`).toEqual([`general.${k}`])
    }
  })

  it("plays a soft sound the person picks from the Mac's own (#1455)", () => {
    const view = voiceSettingsView(config(), []).general
    expect(view.readySound).toBe("Pop")
    expect(view.readySounds).toContain("Glass")
    expect(checkVoiceSettings({ general: { readySound: "Glass" } }, config())).toEqual([])
    expect(checkVoiceSettings({ general: { readySound: "../../x" } } as never, config()))
      .toEqual([{ path: "general.readySound", message: `Soft sound must be one of ${VOICE_READY_SOUNDS.join(", ")}` }])
    const raw: any = {}
    applyVoiceSettings(raw, { general: { readySound: "Glass" } })
    expect(raw.voice).toEqual({ readySound: "Glass" })
  })

  it("writes the look, and the orb is the look when none is written", () => {
    const raw: any = rawConfig()
    expect(voiceSettingsView(config(), []).general.look).toBe("orb")
    applyVoiceSettings(raw, { general: { look: "character" } })
    expect(raw.voice).toEqual({ look: "character" })
  })
})

describe("saveVoiceSettings", () => {
  let dir: string
  let path: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agentx-voice-settings-"))
    path = join(dir, "agentx.json")
    writeFileSync(path, JSON.stringify(rawConfig(), null, 2) + "\n")
    process.env.EXAMPLE_TOKEN = "t"
  })
  afterEach(() => {
    try { chmodSync(path, 0o644) } catch { /* gone */ }
    rmSync(dir, { recursive: true, force: true })
  })

  it("writes agentx.json in place: same file, new content", async () => {
    const inode = statSync(path).ino
    const res = await saveVoiceSettings({ agents: { writer: { rate: 1.1, color: "#abcdef" } } }, config(), path)
    expect(res).toEqual({ ok: true, path })
    expect(statSync(path).ino).toBe(inode)
    const saved = JSON.parse(readFileSync(path, "utf8"))
    expect(saved.agents.writer.voice.rate).toBe(1.1)
    expect(saved.agents.writer.presence.color).toBe("#ABCDEF")
    expect(saved.channels.telegram.token).toBe("${EXAMPLE_TOKEN}")
  })

  it("checks the talk model against Claude Code's list, and keeps the name when there is none (#3833)", async () => {
    const list = async () => ({ models: [{ id: "opus", label: "Opus 9", resolved: "claude-opus-9", effort: true }], fallback: { label: "Haiku", resolved: "h", effort: false } })
    const save = (talkModel: string, models: any) => saveVoiceSettings({ general: { talkModel } }, config(), path, models)
    expect(await save("opus", list)).toMatchObject({ ok: true })
    expect(await save("haiku", list)).toMatchObject({ ok: false, status: 400, errors: [{ path: "general.talkModel" }] })
    expect(JSON.parse(readFileSync(path, "utf8")).voice.talk).toEqual({ model: "opus" })
    expect(await save("haiku", async () => { throw new Error("signed out") })).toMatchObject({ ok: true })
  })

  it("never touches the file for a refused value", async () => {
    const before = readFileSync(path, "utf8")
    const res = await saveVoiceSettings({ agents: { writer: { rate: 9 } } }, config(), path)
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.status).toBe(400)
      expect(res.error).toMatch(/speaking speed/)
    }
    expect(readFileSync(path, "utf8")).toBe(before)
  })

  it("reports the schema's complaint when the whole file would not be valid", async () => {
    const broken: any = rawConfig()
    broken.voice = { locale: 5 }
    writeFileSync(path, JSON.stringify(broken, null, 2))
    const before = readFileSync(path, "utf8")
    const res = await saveVoiceSettings({ agents: { writer: { rate: 1.1 } } }, config(), path)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toMatch(/agentx.json would not be valid:\nvoice.locale/)
    expect(readFileSync(path, "utf8")).toBe(before)
  })

  it("leaves the file as it was when it cannot be written", async () => {
    const before = readFileSync(path, "utf8")
    chmodSync(path, 0o444)
    const res = await saveVoiceSettings({ agents: { writer: { rate: 1.1 } } }, config(), path)
    expect(res.ok).toBe(false)
    expect(readFileSync(path, "utf8")).toBe(before)
  })

  it("runs saves one at a time, so neither is lost", async () => {
    await Promise.all([
      saveVoiceSettings({ agents: { writer: { rate: 1.2 } } }, config(), path),
      saveVoiceSettings({ agents: { researcher: { priority: "high" } } }, config(), path),
    ])
    const saved = JSON.parse(readFileSync(path, "utf8"))
    expect(saved.agents.writer.voice.rate).toBe(1.2)
    expect(saved.agents.researcher.voice.priority).toBe("high")
  })
})

describe("voiceSettingsView", () => {
  it("shows each agent's voice, its colour and where the colour comes from", () => {
    const view = voiceSettingsView(config(), voices)
    const writer = view.agents.find((a) => a.id === "writer")!
    const researcher = view.agents.find((a) => a.id === "researcher")!
    expect(writer.voice).toEqual({ system: "Ava", systemPerLanguage: false, narrate: "on" })
    expect(writer.colorSet).toBe(false)
    expect(writer.color).toMatch(/^#[0-9A-F]{6}$/)
    expect(researcher).toMatchObject({ color: "#123456", colorSet: true })
    expect(view.general).toEqual({ provider: "system", fallback: "system", stt: "auto", localStt: "whisper-cpp", endOfTurn: "vad", hotkeys: { talk: "opt+space", stop: "cmd+opt+period", paste: "cmd+opt+v" }, card: { timeout: 30, maxHeight: 320 }, look: "orb", startReduced: true, orbTextAlways: false, stroll: false, animations: "sometimes", answers: "wait", readySound: "Pop", readySounds: [...VOICE_READY_SOUNDS], listOnHover: true, pronunciations: [], engine: "classic", liveEngine: "classic", turnPause: 2000, liveScreen: false, quickPause: 0, appleModel: false, appleModelAvailable: false, earlyAnswer: false, actWhileSpeaking: false, workEffort: "", talkModel: "", talkEffort: "", phoneMode: "hold", firstLine: true, spokenMaxChars: 500, listener: "", pointer: true, qwen: { workspace: "", region: "ap-southeast-1", model: "qwen-audio-3.1-live", keySet: false }, jobs: { live: { provider: "system", model: "classic", set: false }, stt: { provider: "elevenlabs", model: "scribe_v1", set: false }, tts: { provider: "elevenlabs", model: CLAUDE_VOICE_TTS_MODEL, set: false } } })
    expect(view.systemVoices.map((v) => v.id)).toEqual(voices.map((v) => v.id))
  })

  it("names Gemini Live as the orb's engine when the live job picks it (#3463)", () => {
    const raw: any = rawConfig()
    applyVoiceSettings(raw, { general: { jobs: { live: { provider: "gemini" } } } })
    expect(raw.voice.live.engine).toBe("gemini")
    const view = (key?: string) => {
      const r = structuredClone(raw)
      if (key) r.voice.providers = { ...(r.voice.providers ?? {}), gemini: { apiKey: key } }
      return voiceSettingsView(daemonConfigSchema.parse(r), []).general
    }
    expect(view("test-key")).toMatchObject({ liveEngine: "gemini", engine: "claude" })
    // Without the key: apps before #3463 talk turn by turn, as the new one does.
    const saved = process.env.GEMINI_API_KEY
    delete process.env.GEMINI_API_KEY
    try { expect(view()).toMatchObject({ liveEngine: "gemini", engine: "classic" }) } finally { if (saved !== undefined) process.env.GEMINI_API_KEY = saved }
  })
})

describe("previewLine", () => {
  it("speaks with the unsaved voice on top of the saved one", () => {
    const line = previewLine({ agentId: "writer", voice: { system: "com.apple.voice.compact.en-GB.Daniel", rate: 1.25 } }, config(), voices)
    expect("error" in line).toBe(false)
    if (!("error" in line)) {
      expect(line.voice.system).toBe("com.apple.voice.compact.en-GB.Daniel")
      expect(line.voice.rate).toBe(1.25)
      expect(line.text).toBe("Hello, this is Writer. This is how I sound.")
    }
  })

  it("refuses an unknown agent or a bad value", () => {
    expect(previewLine({ agentId: "nobody" }, config(), voices)).toEqual({ error: 'There is no agent "nobody"' })
    expect(previewLine({ agentId: "writer", voice: { rate: 4 } }, config(), voices)).toMatchObject({ error: expect.stringMatching(/speaking speed/) })
  })
})

describe("speaking speed and queue priority", () => {
  const base = { provider: "system" as const, elevenlabs: "v", system: "Daniel", fallback: true }

  it("passes the speed to say and ElevenLabs", () => {
    expect(sayRate(undefined)).toBeNull()
    expect(sayRate(1.2)).toBe(210)
    expect(sayArgs({ ...base, rate: 0.8 }, "hi")).toEqual(["-v", "Daniel", "-r", "140"])
    expect(sayArgs(base, "hi")).toEqual(["-v", "Daniel"])
    expect(elevenLabsSpeed(1.5)).toBe(1.2)
    expect(elevenLabsSpeed(0.75)).toBe(0.75)
    expect(SIRI_SAY).toContain('rate=${AGENTX_SAY_RATE:-}')
    expect(SIRI_SAY).toContain('say ${rate:+-r "$rate"} -v "$voice" -f "$txt"')
  })

  it("puts a high-priority agent's line ahead of waiting normal and low lines", async () => {
    const played: string[] = []
    const play: Play = (_f, u) => {
      const p = new EventEmitter() as ChildProcess
      played.push(u.text)
      setTimeout(() => p.emit("close", 0), 5)
      ;(p as any).kill = () => p.emit("close", null)
      return p
    }
    const s = new SpeechOut(async () => null, play, {}, () => 60_000)
    const say = (text: string, priority?: "high" | "low"): Utterance => ({ text, agentId: text, kind: "answer", voice: { ...base, ...(priority ? { priority } : {}) } })
    s.pause()
    const done = [
      s.enqueue(say("low one", "low")).done,
      s.enqueue(say("normal one")).done,
      s.enqueue(say("high one", "high")).done,
      s.enqueue(say("normal two")).done,
      s.enqueue(say("high two", "high")).done,
    ]
    expect(s.view().waiting.map((i) => i.text)).toEqual(["high one", "high two", "normal one", "normal two", "low one"])
    s.resume()
    await Promise.all(done)
    expect(played).toEqual(["high one", "high two", "normal one", "normal two", "low one"])
  })
})

describe("the settings endpoints are control POSTs", () => {
  it("needs loopback or a mesh token", () => {
    expect(isControlPost("/voice/settings")).toBe(true)
    expect(isControlPost("/voice/preview")).toBe(true)
  })
})
