// --- Voice settings for the AgentX Voice settings window ---
//
//   GET  /voice/settings   what the window shows: general settings, each
//                          agent's voice, and the installed system voices
//   POST /voice/settings   save a change: {general?, agents?: {<id>: {...}}}
//                          null or "" puts a field back to its default.
//                          400 {error, errors: [{path, message}]} when a
//                          value is refused; nothing is written then.
//   POST /voice/stt-models {language}: download what that language's saved
//                          speech-to-text engine needs (#3908)
//   POST /voice/preview    {agentId, voice?, text?}: say a sample in that
//                          agent's voice with the unsaved changes applied
//
// agentx.json is the only copy: the app keeps none. A save is checked in
// full first (our own rules, then the config schema), then written in
// place through applyConfigMutation, never by renaming a new file over
// the old one, which macOS's file watcher would lose track of. After the
// write the file is read back; if it is not exactly what was meant, the
// previous text is put back.

import { readFileSync, writeFileSync } from "fs"
import type { DaemonConfig } from "@/daemon/config"
import { applyConfigMutation, findConfigPath } from "@/daemon/config-mutator"
import { presenceLook } from "@/voice/presence"
import { ORB_PALETTES, VOICE_ANIMATIONS, VOICE_LOOKS, VOICE_READY_SOUNDS, agentPalette, type VoiceAnimations, type VoiceLook, type VoiceReadySound } from "@/voice/orb-palettes"
import { resolveAgentVoice, voiceRef, label } from "@/voice/agent-voice"
import { STT_SETTINGS, type SttEngine, type SttHost, type SttSetting } from "@/voice/transcribe"
import { engineHere, LANGUAGE_ENGINES, type SttByLanguage } from "@/voice/stt-by-language"
import { downloadTinyasr, STT_LANGUAGES, tinyasrFiles, type SttLanguage, type TinyasrFiles } from "@/voice/tinyasr"
import type { SystemVoice } from "@/voice/system-voices"
import type { VoiceRef } from "@/voice/speaker"
import { DEFAULT_HOTKEYS, describeHotkey, parseHotkey } from "@/voice/hotkey"
import type { Pronunciation } from "@/voice/pronounce"
import { SPOKEN_MAX_CHARS } from "@/voice/speakable"
import { LIVE_ENGINES, PHONE_VOICE_MODES, QWEN_LIVE_DEFAULT_MODEL, QWEN_LIVE_REGIONS, type LiveEngine, type PhoneVoiceMode, type QwenLiveRegion } from "@/voice/live-settings"
import { DEFAULT_END_MS, TURN_PAUSE_MAX_MS, TURN_PAUSE_MIN_MS } from "@/voice/live/endpointer"
import { voiceProvider, VOICE_JOBS, type VoiceJob, type VoiceProviderId } from "@/voice/providers"
import { TALK_EFFORTS, type TalkEffort } from "@/voice/talk-model"
import { readTalkModels } from "@/voice/talk-models"
import { engineOf, type JobChoice } from "@/voice/providers/jobs"
import { JOB_LABEL, jobsView, providersView } from "./voice-providers-api"

type Provider = "system" | "elevenlabs"
type Narrate = "off" | "on" | "all"
type Priority = "high" | "normal" | "low"

/** The shortcut that opens the menu. Fixed, so no setting may take it. */
export const MENU_HOTKEY = "cmd+opt+a"
/** The shortcut that opens the open-requests list (#1455). Fixed too. */
export const LIST_HOTKEY = "cmd+opt+o"

export interface AgentVoicePatch {
  provider?: Provider | null
  system?: string | null
  elevenlabsVoiceId?: string | null
  rate?: number | null
  narrate?: Narrate | null
  priority?: Priority | null
  hotkey?: string | null
  /** The orb's (and pointer's) colour: agents[].presence.color. */
  color?: string | null
  /** The orb's gradient: agents[].presence.palette. */
  palette?: string | null
}

export interface VoiceSettingsPatch {
  general?: {
    provider?: Provider
    stt?: SttSetting
    /** A language's own engine (#3908): voice.sttByLanguage. null or ""
     *  puts a language back on the main setting. */
    sttByLanguage?: Partial<Record<SttLanguage, SttEngine | "" | null>>
    localStt?: LocalStt
    endOfTurn?: EndOfTurn
    hotkeys?: { talk?: string; stop?: string; paste?: string }
    card?: { timeout?: number; maxHeight?: number }
    look?: VoiceLook
    startReduced?: boolean
    orbTextAlways?: boolean
    stroll?: boolean
    animations?: VoiceAnimations
    answers?: VoiceAnswers
    readySound?: VoiceReadySound
    listOnHover?: boolean
    /** The whole list, replacing the saved one; null or [] clears it. */
    pronunciations?: Pronunciation[] | null
    /** The orb's talk engine (#2796): voice.live.engine. */
    engine?: LiveEngine
    /** Claude voice: the quiet, in ms, that ends the owner's turn (#3312).
     *  null: the default, and caption mode acts before it again (#3668). */
    turnPause?: number | null
    /** Gemini Live sees the front window (#3693): voice.live.screen. */
    liveScreen?: boolean
    /** Fast hearing, in ms; 0 is off (#3615): voice.live.quickPauseMs. */
    quickPause?: number
    /** Apple's on-device model reads short commands (#3802): voice.live.appleModel. */
    appleModel?: boolean
    /** An answer prepared at the first pause (#3894): voice.live.earlyAnswer. */
    earlyAnswer?: boolean
    /** A safe screen command done before the person stops (#3894): voice.live.actWhileSpeaking. */
    actWhileSpeaking?: boolean
    /** voice.live.workEffort; null or "" is "not set". */
    workEffort?: WorkEffort | "" | null
    /** voice.talk (#3833): opus, sonnet or haiku; null or "" is the default. */
    talkModel?: string | null
    talkEffort?: TalkEffort | "" | null
    /** How the phone app's Chat talks (#3269): voice.phone.mode. */
    phoneMode?: PhoneVoiceMode
    /** Say or show the first sentence before the work is done: voice.firstLine. */
    firstLine?: boolean
    /** The longest answer said aloud, in characters: voice.spokenMaxChars. */
    spokenMaxChars?: number
    /** When ElevenLabs cannot speak: voice.fallback. */
    fallback?: "system" | "none"
    /** What agents call the person; null or "" is "the user": voice.listener. */
    listener?: string | null
    /** The agent's drawn pointer in a lesson: voice.pointer. */
    pointer?: boolean
    /** Qwen Live's place and model; the key is saved apart (live-settings.ts).
     *  null or "" puts a field back to its default. */
    qwen?: { workspace?: string | null; region?: QwenLiveRegion | null; model?: string | null }
    /** Each job's provider, model and voice (#2859): voice.jobs. null puts
     *  a job back to the old settings. Keys are saved apart (keys.ts). */
    jobs?: Partial<Record<VoiceJob, VoiceJobPatch | null>>
  }
  agents?: Record<string, AgentVoicePatch>
}

export interface VoiceJobPatch { provider: VoiceProviderId; model?: string | null; voice?: string | null }

type LocalStt = "whisper-cpp" | "parakeet"
/** When an answer is ready (#1455): wait until picked, or play at once. */
type VoiceAnswers = "wait" | "play"
type EndOfTurn = "vad" | "volume"
export const WORK_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const
type WorkEffort = (typeof WORK_EFFORTS)[number]

export interface SettingsError { path: string; message: string }

export interface VoiceSettingsView {
  general: {
    provider: Provider
    fallback: "system" | "none"
    stt: SttSetting
    localStt: LocalStt
    endOfTurn: EndOfTurn
    hotkeys: { talk: string; stop: string; paste: string }
    /** The answer shown in the pill: seconds open once spoken (0: until
     *  closed) and its tallest height in points. */
    card: { timeout: number; maxHeight: number }
    /** What shows the assistant's state: the orb or the character. */
    look: VoiceLook
    /** The pill starts reduced to its orb. */
    startReduced: boolean
    /** The orb's words stay on screen; off, they show while the pointer is on the orb (#3573). */
    orbTextAlways: boolean
    /** The character strolls when it has nothing to do. */
    stroll: boolean
    /** How often the character plays a small animation by itself. */
    animations: VoiceAnimations
    /** When an answer is ready: "wait" until picked, or "play" at once. */
    answers: VoiceAnswers
    /** The Mac sound played once when an answer is ready and waits. */
    readySound: VoiceReadySound
    /** The sounds it may be. */
    readySounds: readonly VoiceReadySound[]
    /** Half a second's hover on the pill opens the open-requests list. */
    listOnHover: boolean
    /** How words are said aloud without changing how they are written. */
    pronunciations: Pronunciation[]
    /** The orb's talk engine as desktop apps built before #3463 read it:
     *  they know only qwen and claude, so a Gemini pick with its key reads
     *  "claude" (the daemon opens the engine its own settings pick), and
     *  one without its key reads "classic". */
    engine: "classic" | "qwen" | "claude"
    /** The orb's talk engine (#2796, #3463). "classic" speaks with `provider`. */
    liveEngine: LiveEngine
    /** Claude voice: the quiet, in ms, that ends the owner's turn (#3312). */
    turnPause: number
    /** Gemini Live sees the front window (#3693); off by default, it costs more. */
    liveScreen: boolean
    /** Fast hearing, in ms; 0 is off (#3615). */
    quickPause: number
    /** Apple's on-device model reads short commands (#3802), and whether
     *  this computer has that model ready. */
    appleModel: boolean
    appleModelAvailable: boolean
    earlyAnswer: boolean
    actWhileSpeaking: boolean
    /** How hard the agent thinks in a live talk; "" when not set. */
    workEffort: WorkEffort | ""
    talkModel: string
    talkEffort: TalkEffort | ""
    phoneMode: PhoneVoiceMode
    firstLine: boolean
    spokenMaxChars: number
    /** What agents call the person; "" when not set. */
    listener: string
    pointer: boolean
    /** Qwen Live's settings. The key itself is never shown: only whether
     *  one is set. */
    qwen: { workspace: string; region: QwenLiveRegion; model: string; keySet: boolean }
    /** Each job's pick (#2859); `set` is false where the old settings decide. */
    jobs: { live: JobChoice; stt: JobChoice; tts: JobChoice }
  }
  /** Every voice provider, the jobs it can do, and whether its key is set. */
  providers: ReturnType<typeof providersView>
  agents: Array<{
    id: string
    name: string
    /** Resolved: presence.color, else derived from the id. */
    color: string
    /** True when presence.color is set, false when derived. */
    colorSet: boolean
    /** presence.palette; absent when the orb follows the colour. */
    palette?: string
    /** The palette the orb uses without one: nearest the colour. */
    paletteDefault: string
    voice: {
      provider?: Provider
      /** The configured system voice; absent when unset or per language. */
      system?: string
      /** A per-language list is set; the window leaves it alone. */
      systemPerLanguage: boolean
      elevenlabsVoiceId?: string
      rate?: number
      narrate?: Narrate
      priority?: Priority
      hotkey?: string
    }
    /** What actually speaks now, for the window to show. */
    speaks: { provider: Provider; systemVoice: string | null }
  }>
  systemVoices: Array<{ id: string; label: string; locale: string }>
  /** Every orb palette, for the window's picker. */
  palettes: Array<{ id: string; label: string; colors: string[] }>
  menuHotkey: string
  /** Speech to text per language (#3908). */
  languageStt?: LanguageSttView
}

export interface LanguageSttView {
  /** What each language is set to; one left out uses the main setting. */
  rows: SttByLanguage
  /** The engines this computer has; none without FFmpeg, which the
   *  language detector needs. TinyASR may still need its download. */
  engines: SttEngine[]
  /** Bytes each still needs, and the download that runs or last ran. */
  files: TinyasrFiles
}

/** Starts the download a language's saved engine needs (#3908). The language
 *  detector is needed by every engine, TinyASR's model by TinyASR alone. */
export function downloadLanguageStt(language: unknown, rows: SttByLanguage, download = downloadTinyasr): { ok: true } | { ok: false; error: string } {
  const l = STT_LANGUAGES.find((x) => x === language)
  if (!l) return { ok: false, error: `language must be one of ${STT_LANGUAGES.join(", ")}` }
  if (!rows[l]) return { ok: false, error: "This language uses the main setting, which needs no download." }
  void download(rows[l] === "tinyasr" ? l : undefined)
  return { ok: true }
}

/** `onDeviceModel`: this computer has Apple's model ready (hasLanguageModel).
 *  `sttHost`: its speech-to-text engines; without it `languageStt` is left out. */
export function voiceSettingsView(config: DaemonConfig, installed: SystemVoice[], onDeviceModel = false, sttHost?: SttHost): VoiceSettingsView {
  const v = config.voice
  const providers = providersView(config)
  // Caption mode (#3668) is a way of working, not a live provider: it is
  // named as such, and reads "claude" to older apps, so they open the live socket.
  const caption = v.live?.engine === "caption"
  const liveEngine: LiveEngine = caption ? "caption" : engineOf(jobsView(config).live.provider)
  const geminiKey = providers.some((p) => p.id === "gemini" && p.keySet === true)
  const engine = caption ? "claude" : liveEngine === "gemini" ? (geminiKey ? "claude" : "classic") : liveEngine as "classic" | "qwen" | "claude"
  return {
    ...(sttHost ? {
      languageStt: { rows: v.sttByLanguage ?? {}, engines: sttHost.ffmpeg ? LANGUAGE_ENGINES.filter((e) => engineHere(e, sttHost)) : [], files: tinyasrFiles() },
    } : {}),
    general: {
      provider: v.provider,
      fallback: v.fallback,
      stt: v.stt ?? "auto",
      localStt: (v.localStt as string) === "mlx-whisper" ? "whisper-cpp" : v.localStt ?? "whisper-cpp",
      endOfTurn: v.endOfTurn ?? "vad",
      hotkeys: { ...DEFAULT_HOTKEYS, ...(v.hotkeys ?? {}) },
      card: { timeout: v.card.timeout, maxHeight: v.card.maxHeight },
      look: v.look,
      startReduced: v.startReduced,
      orbTextAlways: v.orbTextAlways ?? false,
      stroll: v.stroll,
      animations: v.animations,
      answers: v.answers ?? "wait",
      readySound: v.readySound ?? "Pop",
      readySounds: VOICE_READY_SOUNDS,
      listOnHover: v.listOnHover ?? true,
      pronunciations: v.pronunciations ?? [],
      engine,
      liveEngine,
      turnPause: v.live?.turnPauseMs ?? DEFAULT_END_MS,
      liveScreen: v.live?.screen ?? false,
      quickPause: v.live?.quickPauseMs ?? 0,
      appleModel: v.live?.appleModel ?? false,
      appleModelAvailable: onDeviceModel,
      earlyAnswer: v.live?.earlyAnswer ?? false,
      actWhileSpeaking: v.live?.actWhileSpeaking ?? false,
      workEffort: v.live?.workEffort ?? "",
      talkModel: v.talk?.model ?? "",
      talkEffort: v.talk?.effort ?? "",
      phoneMode: v.phone?.mode ?? "hold",
      firstLine: v.firstLine ?? true,
      spokenMaxChars: v.spokenMaxChars ?? SPOKEN_MAX_CHARS,
      listener: v.listener ?? "",
      pointer: v.pointer ?? true,
      qwen: {
        workspace: v.live?.qwen?.workspace ?? "",
        region: v.live?.qwen?.region ?? "ap-southeast-1",
        model: v.live?.qwen?.model ?? QWEN_LIVE_DEFAULT_MODEL,
        keySet: !!v.live?.qwen?.apiKey,
      },
      jobs: jobsView(config),
    },
    providers,
    agents: Object.entries(config.agents).map(([id, a]) => {
      const av = a.voice ?? {}
      const resolved = resolveAgentVoice(id, config.agents, v, installed)
      const color = presenceLook(id, a).color
      const palette = agentPalette(a.presence, v.palette)
      return {
        id,
        name: a.name || id,
        color,
        colorSet: !!a.presence?.color,
        ...(palette.set ? { palette: palette.id } : {}),
        paletteDefault: agentPalette({ color: a.presence?.color }, v.palette).id,
        voice: {
          ...(av.provider ? { provider: av.provider } : {}),
          ...(typeof av.system === "string" ? { system: av.system } : {}),
          systemPerLanguage: !!av.system && typeof av.system !== "string",
          ...(av.elevenlabsVoiceId ? { elevenlabsVoiceId: av.elevenlabsVoiceId } : {}),
          ...(av.rate ? { rate: av.rate } : {}),
          ...(av.narrate ? { narrate: av.narrate } : {}),
          ...(av.priority ? { priority: av.priority } : {}),
          ...(av.hotkey ? { hotkey: av.hotkey } : {}),
        },
        speaks: { provider: resolved.provider, systemVoice: resolved.systemVoiceName },
      }
    }),
    systemVoices: installed.map((s) => ({ id: s.id, label: label(s), locale: s.locale })),
    palettes: ORB_PALETTES.map(({ id, label, colors }) => ({ id, label, colors })),
    menuHotkey: MENU_HOTKEY,
  }
}

const AGENT_FIELDS = new Set(["provider", "system", "elevenlabsVoiceId", "rate", "narrate", "priority", "hotkey", "color", "palette"])
const PRESENCE_FIELDS = new Set(["color", "palette"])
/** The answer card's limits, as the config schema has them. */
export const CARD_LIMITS = { timeout: [0, 600], maxHeight: [120, 800] } as const
/** Fast hearing and the spoken limit, as the config schema has them. */
const QUICK_PAUSE_LIMITS = [0, 400] as const
const SPOKEN_LIMITS = [300, 1500] as const
const between = (x: unknown, [min, max]: readonly [number, number]) => Number.isInteger(x) && (x as number) >= min && (x as number) <= max
const clear = (x: unknown) => x === null || x === ""

/** Our own checks, with messages a person can act on. The config schema
 *  still runs afterwards, on the whole file. */
export function checkVoiceSettings(patch: VoiceSettingsPatch, config: DaemonConfig): SettingsError[] {
  const errors: SettingsError[] = []
  const err = (path: string, message: string) => errors.push({ path, message })
  if (!patch || typeof patch !== "object") return [{ path: "", message: "Send an object with general and/or agents" }]
  for (const k of Object.keys(patch)) if (k !== "general" && k !== "agents") err(k, `"${k}" is not a voice setting`)

  const g = patch.general ?? {}
  for (const k of Object.keys(g)) if (!["provider", "earlyAnswer", "actWhileSpeaking", "stt", "sttByLanguage", "localStt", "endOfTurn", "hotkeys", "card", "look", "startReduced", "orbTextAlways", "stroll", "animations", "answers", "readySound", "listOnHover", "pronunciations", "engine", "turnPause", "liveScreen", "quickPause", "appleModel", "workEffort", "talkModel", "talkEffort", "phoneMode", "firstLine", "spokenMaxChars", "fallback", "listener", "pointer", "qwen", "jobs"].includes(k)) err(`general.${k}`, `"${k}" is not a general voice setting`)
  if (g.provider !== undefined && !["system", "elevenlabs"].includes(g.provider)) err("general.provider", "Voice provider must be system or elevenlabs")
  if (g.stt !== undefined && !(STT_SETTINGS as readonly string[]).includes(g.stt)) err("general.stt", `Speech to text must be one of ${STT_SETTINGS.join(", ")}`)
  if (g.sttByLanguage !== undefined) {
    if (!g.sttByLanguage || typeof g.sttByLanguage !== "object" || Array.isArray(g.sttByLanguage)) err("general.sttByLanguage", "Speech to text per language must be an object")
    else for (const [k, value] of Object.entries(g.sttByLanguage)) {
      if (!(STT_LANGUAGES as readonly string[]).includes(k)) err(`general.sttByLanguage.${k}`, `"${k}" is not a language here (${STT_LANGUAGES.join(", ")})`)
      else if (!clear(value) && !(LANGUAGE_ENGINES as readonly unknown[]).includes(value)) err(`general.sttByLanguage.${k}`, `The engine for "${k}" must be one of ${LANGUAGE_ENGINES.join(", ")}`)
    }
  }
  if (g.localStt !== undefined && !["whisper-cpp", "parakeet"].includes(g.localStt)) err("general.localStt", "The engine on this Mac must be whisper-cpp or parakeet")
  if (g.endOfTurn !== undefined && !["vad", "volume"].includes(g.endOfTurn)) err("general.endOfTurn", "The end of a turn must be vad or volume")
  if (g.look !== undefined && !VOICE_LOOKS.includes(g.look)) err("general.look", `The assistant is shown as ${VOICE_LOOKS.join(" or ")}`)
  if (g.startReduced !== undefined && typeof g.startReduced !== "boolean") err("general.startReduced", "Start reduced must be on or off")
  if (g.orbTextAlways !== undefined && typeof g.orbTextAlways !== "boolean") err("general.orbTextAlways", "Always show the orb's text must be on or off")
  if (g.stroll !== undefined && typeof g.stroll !== "boolean") err("general.stroll", "Character strolls when idle must be on or off")
  if (g.animations !== undefined && !VOICE_ANIMATIONS.includes(g.animations)) err("general.animations", `Character plays when idle must be ${VOICE_ANIMATIONS.slice(0, -1).join(", ")} or ${VOICE_ANIMATIONS.at(-1)}`)
  if (g.answers !== undefined && !["wait", "play"].includes(g.answers)) err("general.answers", "When an answer is ready must be wait or play")
  if (g.readySound !== undefined && !VOICE_READY_SOUNDS.includes(g.readySound)) err("general.readySound", `Soft sound must be one of ${VOICE_READY_SOUNDS.join(", ")}`)
  if (g.listOnHover !== undefined && typeof g.listOnHover !== "boolean") err("general.listOnHover", "Open the list on hover must be on or off")
  if (g.pronunciations != null) errors.push(...checkPronunciations(g.pronunciations))
  if (g.engine !== undefined && !LIVE_ENGINES.includes(g.engine)) err("general.engine", "The talk engine must be classic, qwen, claude, gemini or caption")
  if (g.turnPause != null && !(Number.isInteger(g.turnPause) && g.turnPause >= TURN_PAUSE_MIN_MS && g.turnPause <= TURN_PAUSE_MAX_MS)) err("general.turnPause", `The pause that ends a turn is ${TURN_PAUSE_MIN_MS} to ${TURN_PAUSE_MAX_MS} ms`)
  if (g.liveScreen !== undefined && typeof g.liveScreen !== "boolean") err("general.liveScreen", "Share my screen with Gemini must be on or off")
  if (g.quickPause !== undefined && !between(g.quickPause, QUICK_PAUSE_LIMITS)) err("general.quickPause", `Fast hearing is ${QUICK_PAUSE_LIMITS.join(" to ")} ms; 0 is off`)
  if (g.appleModel !== undefined && typeof g.appleModel !== "boolean") err("general.appleModel", "Short commands in your own words must be on or off")
  if (g.earlyAnswer !== undefined && typeof g.earlyAnswer !== "boolean") err("general.earlyAnswer", "Early answer must be on or off")
  if (g.actWhileSpeaking !== undefined && typeof g.actWhileSpeaking !== "boolean") err("general.actWhileSpeaking", "Act while I speak must be on or off")
  if (g.workEffort !== undefined && !clear(g.workEffort) && !(WORK_EFFORTS as readonly unknown[]).includes(g.workEffort)) err("general.workEffort", `The effort must be ${WORK_EFFORTS.join(", ")}, or empty for not set`)
  if (g.talkModel !== undefined && !clear(g.talkModel) && !(typeof g.talkModel === "string" && /^[a-z0-9][a-z0-9.-]{0,79}$/.test(g.talkModel))) err("general.talkModel", "The talk model is a name such as opus, sonnet or haiku, or empty for the default")
  if (g.talkEffort !== undefined && !clear(g.talkEffort) && !(TALK_EFFORTS as readonly unknown[]).includes(g.talkEffort)) err("general.talkEffort", `The effort must be ${TALK_EFFORTS.join(", ")}, or empty for the default`)
  if (g.phoneMode !== undefined && !PHONE_VOICE_MODES.includes(g.phoneMode)) err("general.phoneMode", `Voice in the phone's Chat must be ${PHONE_VOICE_MODES.join(" or ")}`)
  if (g.firstLine !== undefined && typeof g.firstLine !== "boolean") err("general.firstLine", "First sentence early must be on or off")
  if (g.spokenMaxChars !== undefined && !between(g.spokenMaxChars, SPOKEN_LIMITS)) err("general.spokenMaxChars", `The longest spoken answer is ${SPOKEN_LIMITS.join(" to ")} characters`)
  if (g.fallback !== undefined && !["system", "none"].includes(g.fallback)) err("general.fallback", "When ElevenLabs cannot speak must be system or none")
  if (g.listener !== undefined && !clear(g.listener) && !(typeof g.listener === "string" && /^[^\r\n]{1,80}$/.test(g.listener.trim()))) err("general.listener", "The name agents call you is one line of 1 to 80 characters")
  if (g.pointer !== undefined && typeof g.pointer !== "boolean") err("general.pointer", "Show the agent's pointer must be on or off")
  if (g.qwen !== undefined) {
    if (!g.qwen || typeof g.qwen !== "object") err("general.qwen", "Qwen Live settings must be an object")
    else {
      for (const k of Object.keys(g.qwen)) if (!["workspace", "region", "model"].includes(k)) err(`general.qwen.${k}`, k === "apiKey" ? "Save the key with the key field; it goes to .env" : `"${k}" is not a Qwen Live setting`)
      const q = g.qwen
      if (!clear(q.workspace) && q.workspace !== undefined && !(typeof q.workspace === "string" && /^[a-z0-9][a-z0-9-]{0,62}$/.test(q.workspace))) err("general.qwen.workspace", "The workspace id is letters, digits and dashes")
      if (!clear(q.region) && q.region !== undefined && !QWEN_LIVE_REGIONS.includes(q.region as QwenLiveRegion)) err("general.qwen.region", `The region must be ${QWEN_LIVE_REGIONS.join(" or ")}`)
      if (!clear(q.model) && q.model !== undefined && !(typeof q.model === "string" && /^[\w.-]{1,80}$/.test(q.model))) err("general.qwen.model", "The model is a model id such as qwen-audio-3.1-live")
    }
  }
  if (g.jobs !== undefined) errors.push(...checkJobs(g.jobs))
  for (const [k, value] of Object.entries(g.hotkeys ?? {})) {
    if (!["talk", "stop", "paste"].includes(k)) { err(`general.hotkeys.${k}`, `"${k}" is not a shortcut the window sets`); continue }
    const r = parseHotkey(String(value ?? ""))
    if (!r.ok) err(`general.hotkeys.${k}`, `The ${k} shortcut ${r.error}`)
  }
  for (const [k, value] of Object.entries(g.card ?? {})) {
    const limits = CARD_LIMITS[k as keyof typeof CARD_LIMITS]
    if (!limits) { err(`general.card.${k}`, `"${k}" is not an answer card setting`); continue }
    const what = k === "timeout" ? "The answer's time on screen" : "The answer's tallest height"
    if (typeof value !== "number" || !(value >= limits[0] && value <= limits[1])) err(`general.card.${k}`, `${what} must be between ${limits[0]} and ${limits[1]}`)
  }

  for (const [id, a] of Object.entries(patch.agents ?? {})) {
    if (!config.agents[id]) { err(`agents.${id}`, `There is no agent "${id}"`); continue }
    const name = config.agents[id].name || id
    for (const k of Object.keys(a ?? {})) if (!AGENT_FIELDS.has(k)) err(`agents.${id}.${k}`, `"${k}" is not a voice setting`)
    if (a.provider != null && !["system", "elevenlabs"].includes(a.provider)) err(`agents.${id}.provider`, `${name}: voice provider must be system or elevenlabs`)
    if (a.rate != null && (typeof a.rate !== "number" || !(a.rate >= 0.75 && a.rate <= 1.5))) err(`agents.${id}.rate`, `${name}: speaking speed must be between 0.75 and 1.5`)
    if (a.narrate != null && !["off", "on", "all"].includes(a.narrate)) err(`agents.${id}.narrate`, `${name}: narration must be off, on or all`)
    if (a.priority != null && !["high", "normal", "low"].includes(a.priority)) err(`agents.${id}.priority`, `${name}: queue priority must be high, normal or low`)
    if (a.color != null && a.color !== "" && !/^#[0-9a-fA-F]{6}$/.test(a.color)) err(`agents.${id}.color`, `${name}: colour must look like #1E90FF`)
    if (a.palette != null && a.palette !== "" && !ORB_PALETTES.some((p) => p.id === a.palette)) err(`agents.${id}.palette`, `${name}: palette must be one of ${ORB_PALETTES.map((p) => p.id).join(", ")}`)
    if (a.system != null && typeof a.system !== "string") err(`agents.${id}.system`, `${name}: system voice must be a voice name or id`)
    if (a.elevenlabsVoiceId != null && typeof a.elevenlabsVoiceId !== "string") err(`agents.${id}.elevenlabsVoiceId`, `${name}: ElevenLabs voice must be a voice id`)
    if (a.hotkey != null && a.hotkey !== "") {
      const r = parseHotkey(a.hotkey)
      if (!r.ok) err(`agents.${id}.hotkey`, `${name}: the shortcut ${r.error}`)
    }
  }
  if (errors.length) return errors

  // No two actions on one shortcut, counting the ones not being changed.
  const owners = new Map<string, string[]>()
  const own = (key: string | undefined, who: string) => {
    if (!key) return
    const r = parseHotkey(key)
    if (!r.ok) return
    owners.set(r.value, [...(owners.get(r.value) ?? []), who])
  }
  own(MENU_HOTKEY, "open the menu")
  own(LIST_HOTKEY, "open requests")
  const hk = { ...DEFAULT_HOTKEYS, ...(config.voice.hotkeys ?? {}), ...(g.hotkeys ?? {}) }
  own(hk.talk, "talk"); own(hk.stop, "stop"); own(hk.paste, "smart paste")
  for (const [id, a] of Object.entries(config.agents)) {
    const p = patch.agents?.[id]
    const key = p && "hotkey" in p ? (clear(p.hotkey) ? undefined : p.hotkey!) : a.voice?.hotkey
    own(key, `ask ${a.name || id}`)
  }
  for (const [key, who] of owners) {
    if (who.length > 1) err("hotkeys", `${describeHotkey(key)} is used for both ${who.slice(0, -1).join(", ")} and ${who[who.length - 1]}; give each its own shortcut`)
  }
  return errors
}

/** A model or voice id: one line, no quotes or angle brackets. */
const OPTION_ID = /^[^\s"'`<>\\]{1,120}$/

/** The jobs part of a patch: each provider known and able to do its job. */
export function checkJobs(jobs: unknown): SettingsError[] {
  const errors: SettingsError[] = []
  if (!jobs || typeof jobs !== "object" || Array.isArray(jobs)) return [{ path: "general.jobs", message: "Voice jobs must be an object of live, stt and tts" }]
  for (const [job, pick] of Object.entries(jobs as Record<string, any>)) {
    const at = `general.jobs.${job}`
    if (!VOICE_JOBS.includes(job as VoiceJob)) { errors.push({ path: at, message: `"${job}" is not a voice job (${VOICE_JOBS.join(", ")})` }); continue }
    if (pick === null) continue
    if (!pick || typeof pick !== "object") { errors.push({ path: at, message: `The ${JOB_LABEL[job as VoiceJob]} pick must be an object` }); continue }
    for (const k of Object.keys(pick)) if (!["provider", "model", "voice"].includes(k)) errors.push({ path: `${at}.${k}`, message: k === "apiKey" ? "Save the key with the key field; it goes to .env" : `"${k}" is not part of a voice job` })
    const p = voiceProvider(String(pick.provider ?? ""))
    if (!p) errors.push({ path: `${at}.provider`, message: `There is no voice provider "${pick.provider ?? ""}"` })
    else if (!p.jobs.includes(job as VoiceJob)) errors.push({ path: `${at}.provider`, message: `${p.label} cannot do ${JOB_LABEL[job as VoiceJob]}` })
    for (const k of ["model", "voice"] as const) {
      const v = pick[k]
      if (!clear(v) && v !== undefined && !(typeof v === "string" && OPTION_ID.test(v.trim()))) errors.push({ path: `${at}.${k}`, message: `The ${k} must be an id from the provider's list` })
    }
  }
  return errors
}

/** The most pairs voice.pronunciations holds, as the config schema has it. */
export const PRONUNCIATIONS_MAX = 200
/** The most heard forms one pair lists (#2996). */
export const HEARD_MAX = 10

const LANGS = ["en", "fr", "ar"]
const heardOk = (h: any): boolean => {
  const limited = !!h && typeof h === "object"
  const text = limited ? h.text : h
  if (typeof text !== "string" || !text.trim() || text.trim().length > 80) return false
  return !limited || (Object.keys(h).every((k) => k === "text" || k === "languages")
    && Array.isArray(h.languages) && h.languages.length > 0 && h.languages.every((l: unknown) => LANGS.includes(l as string)))
}

/** A pronunciation list as the window or the CLI sends it. */
export function checkPronunciations(list: unknown): SettingsError[] {
  const errors: SettingsError[] = []
  if (!Array.isArray(list)) return [{ path: "general.pronunciations", message: "Pronunciations must be a list of written and spoken pairs" }]
  if (list.length > PRONUNCIATIONS_MAX) errors.push({ path: "general.pronunciations", message: `At most ${PRONUNCIATIONS_MAX} pronunciations` })
  const seen = new Set<string>()
  list.forEach((p: any, i) => {
    const at = `general.pronunciations.${i}`
    const written = typeof p?.written === "string" ? p.written.trim() : ""
    const spoken = typeof p?.spoken === "string" ? p.spoken.trim() : ""
    if (!written || written.length > 80) errors.push({ path: `${at}.written`, message: `Pronunciation ${i + 1}: the written form must be 1 to 80 characters` })
    if (!spoken || spoken.length > 120) errors.push({ path: `${at}.spoken`, message: `Pronunciation ${i + 1}: the spoken form must be 1 to 120 characters` })
    if (p?.languages !== undefined && (!Array.isArray(p.languages) || p.languages.some((l: unknown) => !LANGS.includes(l as string)))) {
      errors.push({ path: `${at}.languages`, message: `Pronunciation ${i + 1}: languages must be en, fr or ar` })
    }
    if (p?.heard !== undefined && (!Array.isArray(p.heard) || p.heard.length > HEARD_MAX || !p.heard.every(heardOk))) {
      errors.push({ path: `${at}.heard`, message: `Pronunciation ${i + 1}: heard must be at most ${HEARD_MAX} forms of 1 to 80 characters, each with languages en, fr or ar if it is limited` })
    }
    for (const k of Object.keys(p ?? {})) if (!["written", "spoken", "languages", "heard"].includes(k)) errors.push({ path: `${at}.${k}`, message: `Pronunciation ${i + 1}: "${k}" is not a field (written, spoken, languages, heard)` })
    const key = written.toLowerCase().replace(/\s+/g, " ")
    if (key && seen.has(key)) errors.push({ path: `${at}.written`, message: `"${written}" has two pronunciations; keep one` })
    seen.add(key)
  })
  return errors
}

/** Apply a checked patch to the raw agentx.json object, in place. */
export function applyVoiceSettings(raw: any, patch: VoiceSettingsPatch): void {
  const g = patch.general
  if (g) {
    raw.voice ??= {}
    if (g.provider !== undefined) raw.voice.provider = g.provider
    if (g.stt !== undefined) raw.voice.stt = g.stt
    if (g.sttByLanguage !== undefined) {
      const rows = { ...raw.voice.sttByLanguage }
      for (const [k, value] of Object.entries(g.sttByLanguage)) {
        if (clear(value)) delete rows[k]
        else rows[k] = value
      }
      if (Object.keys(rows).length) raw.voice.sttByLanguage = rows
      else delete raw.voice.sttByLanguage
    }
    if (g.localStt !== undefined) raw.voice.localStt = g.localStt
    if (g.endOfTurn !== undefined) raw.voice.endOfTurn = g.endOfTurn
    if (g.look !== undefined) raw.voice.look = g.look
    if (g.startReduced !== undefined) raw.voice.startReduced = g.startReduced
    if (g.orbTextAlways !== undefined) raw.voice.orbTextAlways = g.orbTextAlways
    if (g.stroll !== undefined) raw.voice.stroll = g.stroll
    if (g.animations !== undefined) raw.voice.animations = g.animations
    if (g.answers !== undefined) raw.voice.answers = g.answers
    if (g.readySound !== undefined) raw.voice.readySound = g.readySound
    if (g.listOnHover !== undefined) raw.voice.listOnHover = g.listOnHover
    if (g.turnPause !== undefined) {
      raw.voice.live ??= {}
      if (g.turnPause === null) delete raw.voice.live.turnPauseMs
      else raw.voice.live.turnPauseMs = g.turnPause
    }
    if (g.liveScreen !== undefined) {
      raw.voice.live ??= {}
      raw.voice.live.screen = g.liveScreen
    }
    if (g.quickPause !== undefined) {
      raw.voice.live ??= {}
      raw.voice.live.quickPauseMs = g.quickPause
    }
    if (g.appleModel !== undefined) {
      raw.voice.live ??= {}
      raw.voice.live.appleModel = g.appleModel
    }
    if (g.earlyAnswer !== undefined) {
      raw.voice.live ??= {}
      raw.voice.live.earlyAnswer = g.earlyAnswer
    }
    if (g.actWhileSpeaking !== undefined) {
      raw.voice.live ??= {}
      raw.voice.live.actWhileSpeaking = g.actWhileSpeaking
    }
    if (g.workEffort !== undefined) {
      raw.voice.live ??= {}
      if (clear(g.workEffort)) delete raw.voice.live.workEffort
      else raw.voice.live.workEffort = g.workEffort
    }
    for (const [key, value] of [["model", g.talkModel], ["effort", g.talkEffort]] as const) {
      if (value === undefined) continue
      raw.voice.talk ??= {}
      if (clear(value)) delete raw.voice.talk[key]
      else raw.voice.talk[key] = value
    }
    if (g.phoneMode !== undefined) {
      raw.voice.phone ??= {}
      raw.voice.phone.mode = g.phoneMode
    }
    if (g.firstLine !== undefined) raw.voice.firstLine = g.firstLine
    if (g.spokenMaxChars !== undefined) raw.voice.spokenMaxChars = g.spokenMaxChars
    if (g.fallback !== undefined) raw.voice.fallback = g.fallback
    if (g.pointer !== undefined) raw.voice.pointer = g.pointer
    if (g.listener !== undefined) {
      const name = g.listener?.trim()
      if (name) raw.voice.listener = name
      else delete raw.voice.listener
    }
    if (g.engine !== undefined) {
      raw.voice.live ??= {}
      raw.voice.live.engine = g.engine
      // The engine picked the old way is the live job now (#2859).
      if (raw.voice.jobs && g.jobs?.live === undefined) delete raw.voice.jobs.live
    }
    for (const [job, pick] of Object.entries(g.jobs ?? {})) {
      raw.voice.jobs ??= {}
      if (!pick) delete raw.voice.jobs[job]
      else {
        raw.voice.jobs[job] = {
          provider: pick.provider,
          ...(clear(pick.model) || pick.model === undefined ? {} : { model: String(pick.model).trim() }),
          ...(clear(pick.voice) || pick.voice === undefined ? {} : { voice: String(pick.voice).trim() }),
        }
        // Screens that still read the engine see the same choice.
        if (job === "live") {
          raw.voice.live ??= {}
          raw.voice.live.engine = engineOf(pick.provider)
        }
      }
      if (!Object.keys(raw.voice.jobs).length) delete raw.voice.jobs
    }
    for (const [k, value] of Object.entries(g.qwen ?? {})) {
      raw.voice.live ??= {}
      raw.voice.live.qwen ??= {}
      if (clear(value)) delete raw.voice.live.qwen[k]
      else raw.voice.live.qwen[k] = String(value).trim()
    }
    if (g.pronunciations !== undefined) {
      const list = (g.pronunciations ?? []).map((p) => ({
        written: p.written.trim(), spoken: p.spoken.trim(),
        ...(p.languages?.length ? { languages: p.languages } : {}),
        ...(p.heard?.length ? { heard: p.heard.map((h) => typeof h === "string" ? h.trim() : { text: h.text.trim(), languages: h.languages }) } : {}),
      }))
      if (list.length) raw.voice.pronunciations = list
      else delete raw.voice.pronunciations
    }
    for (const [k, value] of Object.entries(g.hotkeys ?? {})) {
      const r = parseHotkey(String(value))
      if (!r.ok) continue
      raw.voice.hotkeys ??= {}
      raw.voice.hotkeys[k] = r.value
    }
    for (const [k, value] of Object.entries(g.card ?? {})) {
      raw.voice.card ??= {}
      raw.voice.card[k] = value
    }
  }
  for (const [id, a] of Object.entries(patch.agents ?? {})) {
    const agent = raw.agents?.[id]
    if (!agent) continue
    for (const [k, value] of Object.entries(a)) {
      if (PRESENCE_FIELDS.has(k)) {
        if (clear(value)) {
          if (agent.presence) {
            delete agent.presence[k]
            if (!Object.keys(agent.presence).length) delete agent.presence
          }
        } else {
          agent.presence ??= {}
          agent.presence[k] = k === "color" ? String(value).toUpperCase() : value
        }
        continue
      }
      if (clear(value)) {
        if (agent.voice) delete agent.voice[k]
      } else {
        agent.voice ??= {}
        agent.voice[k] = k === "hotkey" ? (parseHotkey(String(value)) as { value: string }).value : value
      }
    }
    if (agent.voice && !Object.keys(agent.voice).length) delete agent.voice
  }
}

export type SaveResult =
  | { ok: true; path: string }
  | { ok: false; status: number; error: string; errors: SettingsError[] }

let saving: Promise<unknown> = Promise.resolve()

/** Check, write agentx.json in place, and read it back. One save at a time. */
export function saveVoiceSettings(patch: VoiceSettingsPatch, config: DaemonConfig, configPath?: string, talkModels = readTalkModels): Promise<SaveResult> {
  const run = saving.then(() => save(patch, config, configPath, talkModels))
  saving = run.catch(() => {})
  return run
}

async function save(patch: VoiceSettingsPatch, config: DaemonConfig, configPath: string | undefined, talkModels: typeof readTalkModels): Promise<SaveResult> {
  const errors = checkVoiceSettings(patch, config)
  const talkModel = patch?.general?.talkModel
  if (!errors.length && talkModel) {
    // With no list to check against, the name is kept: a refused model falls back.
    const list = await talkModels().catch(() => null)
    if (list && !list.models.some((m) => m.id === talkModel)) errors.push({ path: "general.talkModel", message: `Claude Code does not offer "${talkModel}". Pick one of ${list.models.map((m) => m.label).join(", ")}` })
  }
  if (errors.length) return { ok: false, status: 400, error: errors.map((e) => e.message).join("\n"), errors }

  const path = findConfigPath(configPath)
  let before: string
  try { before = readFileSync(path, "utf8") } catch (e: any) {
    return { ok: false, status: 500, error: `Cannot read ${path}: ${e.message}`, errors: [] }
  }
  const result = await applyConfigMutation((raw) => applyVoiceSettings(raw, patch), { configPath: path, reload: false })
  if (!result.success) {
    const schema = (result.error ?? "").startsWith("Validation failed")
    const issues = schema
      ? (result.error ?? "").split("\n").slice(1).map((l) => l.trim()).filter(Boolean)
        .map((l) => { const i = l.indexOf(": "); return { path: l.slice(0, i), message: l.slice(i + 2) } })
      : []
    // A failed write may have cut the file short: put the old text back.
    if (!schema) restore(path, before)
    return {
      ok: false, status: schema ? 400 : 500,
      error: schema ? `agentx.json would not be valid:\n${issues.map((i) => `${i.path}: ${i.message}`).join("\n")}` : result.error ?? "Save failed",
      errors: issues,
    }
  }
  const meant = JSON.stringify(result.after, null, 2) + "\n"
  let now = ""
  try { now = readFileSync(path, "utf8") } catch { /* compared below */ }
  if (now !== meant) {
    restore(path, before)
    return { ok: false, status: 500, error: "agentx.json did not save as expected; the previous version was put back", errors: [] }
  }
  return { ok: true, path }
}

function restore(path: string, text: string): void {
  try { writeFileSync(path, text) } catch { /* nothing more to do */ }
}

export interface PreviewRequest {
  agentId?: string
  voice?: Pick<AgentVoicePatch, "provider" | "system" | "elevenlabsVoiceId" | "rate">
  text?: string
}

/** The voice and line a preview speaks: the agent's voice with the unsaved
 *  changes on top. An error message when the request cannot be spoken. */
export function previewLine(body: PreviewRequest, config: DaemonConfig, installed: SystemVoice[]): { voice: VoiceRef; text: string; agentId: string } | { error: string } {
  const id = String(body?.agentId ?? "")
  const agent = config.agents[id]
  if (!agent) return { error: `There is no agent "${id}"` }
  const draft = body.voice ?? {}
  const errors = checkVoiceSettings({ agents: { [id]: draft } }, config).filter((e) => e.path !== "hotkeys")
  if (errors.length) return { error: errors.map((e) => e.message).join("\n") }
  const voice: Record<string, unknown> = { ...(agent.voice ?? {}) }
  for (const [k, value] of Object.entries(draft)) {
    if (clear(value)) delete voice[k]
    else voice[k] = value
  }
  const agents = { ...config.agents, [id]: { ...agent, voice } } as DaemonConfig["agents"]
  const name = agent.name || id
  const text = String(body.text ?? "").trim().slice(0, 300) || `Hello, this is ${name}. This is how I sound.`
  return { voice: voiceRef(resolveAgentVoice(id, agents, config.voice, installed)), text, agentId: id }
}
