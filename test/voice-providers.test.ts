import { afterEach, describe, expect, it, vi } from "vitest"
import { daemonConfigSchema, literalSecretProblems } from "../src/daemon/config"
import { claudeVoiceIo, cloudEarsCap, fallbackSpeaker, liveConfigOf, sturdyTranscriber, testLive } from "../src/daemon/voice-live-wiring"
import { wavOf } from "../src/voice/live/endpointer"
import { providerOptions, ProviderOptionsError } from "../src/daemon/voice-providers-api"
import { applyVoiceSettings, checkVoiceSettings, voiceSettingsView } from "../src/daemon/voice-settings-api"
import { missingProviders, providersFor, voiceProvider, VOICE_KEY_ENVS, VOICE_PROVIDER_IDS, VOICE_PROVIDERS } from "../src/voice/providers"
import { liveJob, liveSttJob, liveTtsJob } from "../src/voice/providers/jobs"
import { providerKey, providerKeyEnvName, saveProviderKey, type ProviderKeyDeps } from "../src/voice/providers/keys"
import { QWEN_LIVE_VOICE_MODEL } from "../src/voice/live/qwen-live"
import { isMeshGatedPath } from "../src/daemon/mesh-auth"

// #2859 PR 1: one interface for every voice provider, a pick per job, and
// a node that never saved the new keys running exactly as before.

const KEY = "sk-test-0123456789abcdef"
const parse = (voice?: unknown) => daemonConfigSchema.parse({
  node: { id: "n", name: "n", defaultAgent: "pm" },
  agents: { pm: { name: "Hakim", tier: "claude-code", workspace: "/tmp", voice: { elevenlabsVoiceId: "mark-voice" } } },
  ...(voice ? { voice } : {}),
} as any)
const keys = (map: Record<string, string>) => (id: string) => map[id] ?? null

/** Records every call and answers with a body that streams one chunk. */
function fakeFetch(answer: (url: string) => unknown = () => ({ text: "hi" })) {
  const calls: Array<{ url: string; init: any }> = []
  const f = vi.fn(async (url: string, init: any = {}) => {
    calls.push({ url, init })
    const body = answer(url)
    return new Response(body instanceof Uint8Array ? body : JSON.stringify(body), { status: 200 })
  })
  vi.stubGlobal("fetch", f)
  return calls
}
afterEach(() => { vi.unstubAllGlobals() })

const signal = () => new AbortController().signal

describe("the registry", () => {
  it("has a provider for every id, and the five at start", () => {
    expect(missingProviders()).toEqual([])
    expect(VOICE_PROVIDERS.map((p) => p.id).sort()).toEqual([...VOICE_PROVIDER_IDS].sort())
    expect(VOICE_PROVIDER_IDS).toEqual(expect.arrayContaining(["claude", "qwen", "elevenlabs", "openai", "system"]))
  })
  it("says which provider can do which job", () => {
    expect(providersFor("live").map((p) => p.id)).toEqual(["system", "claude", "qwen", "gemini"])
    expect(providersFor("stt").map((p) => p.id)).toEqual(["system", "elevenlabs", "openai"])
    expect(providersFor("tts").map((p) => p.id)).toEqual(["system", "elevenlabs", "openai"])
  })
  it("every cloud provider that hears or speaks in a live talk has a key name; this computer needs none", () => {
    for (const p of VOICE_PROVIDERS) if (p.id !== "system" && (p.transcriber || p.pcmSpeaker)) expect(p.keyEnv).toMatch(/^[A-Z_]+$/)
    expect(voiceProvider("system")?.keyEnv).toBeUndefined()
  })
})

describe("an agentx.json with no new keys behaves as before", () => {
  it("the live job follows voice.live.engine", () => {
    expect(liveJob(parse().voice)).toMatchObject({ provider: "system", set: false })
    expect(liveJob(parse({ live: { engine: "qwen" } }).voice)).toMatchObject({ provider: "qwen", model: QWEN_LIVE_VOICE_MODEL, set: false })
    expect(liveJob(parse({ live: { engine: "claude" } }).voice)).toMatchObject({ provider: "claude", set: false })
  })
  it("Claude voice hears with Scribe and speaks with Flash in the agent's own voice", async () => {
    const cfg = parse({ live: { engine: "claude" } })
    expect(liveSttJob(cfg.voice)).toMatchObject({ provider: "elevenlabs", model: "scribe_v1", set: false })
    expect(liveTtsJob(cfg.voice)).toMatchObject({ provider: "elevenlabs", model: "eleven_flash_v2_5", set: false })
    const calls = fakeFetch((url) => (url.includes("speech-to-text") ? { text: " hello " } : new Uint8Array([1, 2])))
    const io = claudeVoiceIo(cfg, "pm", keys({ elevenlabs: "xi" }))
    if ("refuse" in io) throw new Error(io.refuse)
    expect(await io.transcribe(Buffer.alloc(10), signal())).toBe("hello")
    const pcm: Buffer[] = []
    await io.speak("Hi.", signal(), (b) => pcm.push(b))
    expect(calls[0].url).toBe("https://api.elevenlabs.io/v1/speech-to-text")
    expect((calls[0].init.body as FormData).get("model_id")).toBe("scribe_v1")
    expect(calls[1].url).toBe("https://api.elevenlabs.io/v1/text-to-speech/mark-voice/stream?output_format=pcm_24000")
    expect(JSON.parse(calls[1].init.body).model_id).toBe("eleven_flash_v2_5")
    expect(calls[1].init.headers["xi-api-key"]).toBe("xi")
    expect(Buffer.concat(pcm)).toEqual(Buffer.from([1, 2]))
  })
  it("Qwen Live opens with the settings it had, no voice model named", () => {
    const q = liveConfigOf(parse({ live: { engine: "qwen", qwen: { apiKey: KEY, workspace: "ws-1" } } }))
    expect(q).toEqual({ apiKey: KEY, workspace: "ws-1", region: "ap-southeast-1", model: "qwen-audio-3.1-live" })
  })
  it("the parsed config has empty jobs and providers", () => {
    expect(parse().voice.jobs).toEqual({})
    expect(parse().voice.providers).toEqual({})
  })
})

describe("voice.jobs picks the provider, model and voice", () => {
  it("OpenAI hears and speaks in a Claude voice talk, with the picked model and voice", async () => {
    const cfg = parse({ jobs: { live: { provider: "claude" }, stt: { provider: "openai" }, tts: { provider: "openai", model: "tts-1", voice: "nova" } } })
    const calls = fakeFetch((url) => (url.includes("transcriptions") ? { text: "yes" } : new Uint8Array([7])))
    const io = claudeVoiceIo(cfg, "pm", keys({ openai: "sk-o" }))
    if ("refuse" in io) throw new Error(io.refuse)
    expect(await io.transcribe(Buffer.alloc(4), signal())).toBe("yes")
    await io.speak("Done.", signal(), () => {})
    expect(calls[0].url).toBe("https://api.openai.com/v1/audio/transcriptions")
    expect((calls[0].init.body as FormData).get("model")).toBe("gpt-4o-mini-transcribe")
    expect(calls[1].url).toBe("https://api.openai.com/v1/audio/speech")
    expect(JSON.parse(calls[1].init.body)).toEqual({ model: "tts-1", voice: "nova", input: "Done.", response_format: "pcm" })
    expect(calls[1].init.headers.Authorization).toBe("Bearer sk-o")
  })
  it("the ElevenLabs voice picked in Settings wins over the agent's own voice", async () => {
    // pm has its own elevenlabsVoiceId ("mark-voice"), as ten agents do on Anis's Mac.
    const cfg = parse({ jobs: { live: { provider: "claude" }, tts: { provider: "elevenlabs", voice: "picked" } } })
    const calls = fakeFetch(() => new Uint8Array([1]))
    const io = claudeVoiceIo(cfg, "pm", keys({ elevenlabs: "xi" }))
    if ("refuse" in io) throw new Error(io.refuse)
    await io.speak("x", signal(), () => {})
    expect(calls[0].url).toContain("/text-to-speech/picked/stream")
  })
  it("with no voice picked, ElevenLabs keeps the agent's own voice", async () => {
    const cfg = parse({ jobs: { live: { provider: "claude" }, tts: { provider: "elevenlabs" } } })
    const calls = fakeFetch(() => new Uint8Array([1]))
    const io = claudeVoiceIo(cfg, "pm", keys({ elevenlabs: "xi" }))
    if ("refuse" in io) throw new Error(io.refuse)
    await io.speak("x", signal(), () => {})
    expect(calls[0].url).toContain("/text-to-speech/mark-voice/stream")
  })
  it("this computer hears and speaks in a live talk with no key (#3396); a missing key is refused with a reason", () => {
    const sys = parse({ jobs: { live: { provider: "claude" }, stt: { provider: "system" }, tts: { provider: "system" } } })
    expect(claudeVoiceIo(sys, "pm", keys({}))).toEqual({ transcribe: expect.any(Function), speak: expect.any(Function) })
    const noKey = parse({ jobs: { live: { provider: "claude" }, stt: { provider: "openai" } } })
    expect(claudeVoiceIo(noKey, "pm", keys({ elevenlabs: "xi" }))).toEqual({ refuse: "Agent voice needs the OpenAI key (OPENAI_API_KEY)." })
  })
  it("the live job's Qwen model and voice reach the session", () => {
    const cfg = parse({ live: { qwen: { apiKey: KEY, workspace: "ws-1" } }, jobs: { live: { provider: "qwen", model: "qwen-audio-4.0-realtime-preview", voice: "hannah" } } })
    expect(liveConfigOf(cfg)).toMatchObject({ voiceModel: "qwen-audio-4.0-realtime-preview", voice: "hannah" })
  })
  it("a live job on a provider that cannot talk is refused", async () => {
    expect(() => parse({ jobs: { live: { provider: "nosuch" } } })).toThrow()
    const cfg = parse({ jobs: { live: { provider: "system" } } })
    expect(liveConfigOf(cfg)).toEqual({ refuse: expect.stringMatching(/classic engine/) })
    expect(await testLive(parse({ jobs: { live: { provider: "claude" } } }), undefined, () => null)).toEqual({ ok: false, error: expect.stringContaining("ElevenLabs key") })
  })
})

describe("models and voices for Settings", () => {
  it("ElevenLabs voices and TTS models come from its API", async () => {
    const calls = fakeFetch((url) => url.endsWith("/voices")
      ? { voices: [{ voice_id: "v1", name: "Mark", labels: { gender: "male", accent: "american" } }] }
      : [{ model_id: "eleven_flash_v2_5", name: "Flash v2.5", can_do_text_to_speech: true }, { model_id: "x_stt", can_do_text_to_speech: false }])
    const o = await providerOptions(parse(), "elevenlabs", "tts", keys({ elevenlabs: "xi" }))
    expect(o.voices).toEqual([{ id: "v1", label: "Mark", detail: "male, american" }])
    expect(o.models).toEqual([{ id: "eleven_flash_v2_5", label: "Flash v2.5" }])
    expect(o.defaults).toEqual({ model: "eleven_flash_v2_5", voice: "21m00Tcm4TlvDq8ikWAM" })
    expect(calls.every((c) => c.init.headers["xi-api-key"] === "xi")).toBe(true)
  })
  it("OpenAI models are kept to the job; its voices are a fixed list", async () => {
    fakeFetch(() => ({ data: [{ id: "gpt-4o" }, { id: "tts-1" }, { id: "gpt-4o-mini-tts" }, { id: "whisper-1" }, { id: "gpt-4o-realtime-preview" }] }))
    const tts = await providerOptions(parse(), "openai", "tts", keys({ openai: "sk" }))
    expect(tts.models.map((m) => m.id)).toEqual(["gpt-4o-mini-tts", "tts-1"])
    expect(tts.voices.map((v) => v.id)).toContain("nova")
    const stt = await providerOptions(parse(), "openai", "stt", keys({ openai: "sk" }))
    expect(stt.models.map((m) => m.id)).toEqual(["whisper-1"])
    expect(stt.voices).toEqual([])
  })
  it("Qwen's lists are fixed and need no call", async () => {
    const calls = fakeFetch()
    const o = await providerOptions(parse(), "qwen", "live", keys({ qwen: KEY }))
    expect(o.models[0].id).toBe(QWEN_LIVE_VOICE_MODEL)
    expect(o.voices.map((v) => v.id)).toContain("daniel")
    expect(calls).toEqual([])
  })
  it("refuses an unknown provider, a job it cannot do, and a missing key", async () => {
    const err = (p: Promise<unknown>) => p.then(() => null, (e: ProviderOptionsError) => [e.status, e.message])
    expect(await err(providerOptions(parse(), "nosuch", "tts"))).toEqual([404, 'There is no voice provider "nosuch".'])
    expect(await err(providerOptions(parse(), "qwen", "tts", keys({ qwen: KEY })))).toEqual([400, "Qwen Live cannot do text to speech."])
    expect(await err(providerOptions(parse(), "openai", "tts", keys({})))).toEqual([409, "Save the OpenAI key first."])
  })
  it("the list route needs a mesh token off this host", () => {
    expect(isMeshGatedPath("/voice/providers/options")).toBe(true)
  })
  it("a provider error comes back without the key", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("bad key", { status: 401 })))
    const e = await providerOptions(parse(), "openai", "tts", keys({ openai: "sk-secret" })).catch((x) => x)
    expect(e.status).toBe(502)
    expect(e.message).toBe("OpenAI models 401: bad key")
    expect(e.message).not.toContain("sk-secret")
  })
})

describe("keys", () => {
  it("are read from the reference, then the provider's .env name", () => {
    expect(providerKey(parse({ providers: { openai: { apiKey: "loaded" } } }).voice, "openai", {})).toBe("loaded")
    expect(providerKey(parse().voice, "openai", { OPENAI_API_KEY: "env" })).toBe("env")
    expect(providerKey(parse().voice, "openai", {})).toBeNull()
    expect(providerKey(parse().voice, "system", { OPENAI_API_KEY: "env" })).toBeNull()
    expect(providerKey(parse({ live: { qwen: { apiKey: "q" } } }).voice, "qwen", {})).toBe("q")
  })
  it("a literal key in agentx.json is refused", () => {
    expect(literalSecretProblems({ voice: { providers: { openai: { apiKey: "sk-literal" } } } })).toEqual([
      'voice.providers.openai.apiKey: put the value in .env and write "${OPENAI_API_KEY}" here',
    ])
    expect(literalSecretProblems({ voice: { providers: { openai: { apiKey: "${OPENAI_API_KEY}" } } } })).toEqual([])
  })
  it("the literal-key hint names the provider's own key name", () => {
    expect(literalSecretProblems({ voice: { providers: { qwen: { apiKey: "sk-literal" } } } })).toEqual([
      'voice.providers.qwen.apiKey: put the value in .env and write "${QWEN_LIVE_API_KEY}" here',
    ])
    for (const p of VOICE_PROVIDERS) expect(p.keyEnv).toBe(VOICE_KEY_ENVS[p.id])
  })

  const deps = (raw: any, has: string[] = []) => {
    const log: string[] = []
    const d: ProviderKeyDeps = {
      readConfig: () => raw,
      mutate: async (fn) => { fn(raw); log.push("mutate") },
      writeSecret: (name, value, replace) => { log.push(`write ${name} ${value.length} ${replace}`); return has.includes(name) },
      reload: async () => { log.push("reload") },
      has: (n) => has.includes(n),
    }
    return { d, log }
  }

  it("a new key goes to .env first, then agentx.json refers to it", async () => {
    const raw: any = {}
    const { d, log } = deps(raw)
    const r = await saveProviderKey("openai", { value: ` ${KEY} ` }, d)
    expect(r).toEqual({ provider: "openai", name: "OPENAI_API_KEY", set: true, replaced: false })
    expect(JSON.stringify(r)).not.toContain(KEY)
    expect(log).toEqual([`write OPENAI_API_KEY ${KEY.length} false`, "mutate", "reload"])
    expect(raw.voice.providers.openai.apiKey).toBe("${OPENAI_API_KEY}")
    expect(providerKeyEnvName(raw, "openai")).toBe("OPENAI_API_KEY")
  })
  it("a name already set (ElevenLabs before Settings had it) is referred to first, so Replace works", async () => {
    const raw: any = {}
    const { d, log } = deps(raw, ["ELEVENLABS_API_KEY"])
    const r = await saveProviderKey("elevenlabs", { value: KEY, replace: true }, d)
    expect(r.replaced).toBe(true)
    expect(log).toEqual(["mutate", `write ELEVENLABS_API_KEY ${KEY.length} true`, "reload"])
  })
  it("Qwen keeps its own place; a provider with no key, or an unknown one, is refused", async () => {
    const raw: any = {}
    const { d } = deps(raw)
    expect(await saveProviderKey("qwen", { value: KEY }, d)).toMatchObject({ provider: "qwen", name: "QWEN_LIVE_API_KEY" })
    expect(raw.voice.live.qwen.apiKey).toBe("${QWEN_LIVE_API_KEY}")
    await expect(saveProviderKey("system", { value: KEY }, d)).rejects.toThrow("This computer needs no key.")
    await expect(saveProviderKey("nope", { value: KEY }, d)).rejects.toMatchObject({ status: 404 })
    await expect(saveProviderKey("openai", { value: "two words" }, d)).rejects.toThrow("one word")
  })
})

describe("/voice/settings: jobs and providers", () => {
  it("shows the providers and each job, never a key", () => {
    const cfg = parse({ live: { engine: "qwen" }, providers: { openai: { apiKey: "sk-shown-never" } }, jobs: { tts: { provider: "openai", voice: "nova" } } })
    const view = voiceSettingsView(cfg, [])
    expect(JSON.stringify(view)).not.toContain("sk-shown-never")
    expect(view.providers.find((p) => p.id === "openai")).toEqual({ id: "openai", label: "OpenAI", jobs: ["stt", "tts"], inTalk: ["stt", "tts"], keyEnv: "OPENAI_API_KEY", keySet: true })
    expect(view.providers.find((p) => p.id === "system")).toEqual({ id: "system", label: "This computer", jobs: ["live", "stt", "tts"], inTalk: ["stt", "tts"] })
    expect(view.general.jobs.live).toMatchObject({ provider: "qwen", set: false })
    expect(view.general.jobs.stt).toEqual({ provider: "elevenlabs", model: "scribe_v1", set: false })
    expect(view.general.jobs.tts).toEqual({ provider: "openai", model: "gpt-4o-mini-tts", voice: "nova", set: true })
  })
  it("the engine shown is the live job's", () => {
    expect(voiceSettingsView(parse({ jobs: { live: { provider: "claude" } } }), []).general.engine).toBe("claude")
  })
  it("checks each job: a known provider that can do it, ids from a list", () => {
    const cfg = parse()
    expect(checkVoiceSettings({ general: { jobs: { tts: { provider: "elevenlabs", model: "eleven_flash_v2_5", voice: "21m00Tcm4TlvDq8ikWAM" }, stt: null } } }, cfg)).toEqual([])
    const paths = (jobs: unknown) => checkVoiceSettings({ general: { jobs } } as any, cfg).map((e) => e.path)
    expect(paths({ talk: { provider: "openai" } })).toEqual(["general.jobs.talk"])
    expect(paths({ live: { provider: "openai" } })).toEqual(["general.jobs.live.provider"])
    expect(paths({ tts: { provider: "nope" } })).toEqual(["general.jobs.tts.provider"])
    expect(paths({ tts: { provider: "openai", voice: "a b" } })).toEqual(["general.jobs.tts.voice"])
    expect(paths({ tts: { provider: "openai", apiKey: KEY } })).toEqual(["general.jobs.tts.apiKey"])
  })
  it("saves a job, keeps the engine in step, and null puts a job back", () => {
    const raw: any = { voice: { live: { engine: "qwen" } } }
    applyVoiceSettings(raw, { general: { jobs: { live: { provider: "claude" }, tts: { provider: "openai", model: "", voice: " nova " } } } })
    expect(raw.voice.jobs).toEqual({ live: { provider: "claude" }, tts: { provider: "openai", voice: "nova" } })
    expect(raw.voice.live.engine).toBe("claude")
    applyVoiceSettings(raw, { general: { engine: "classic" } })
    expect(raw.voice.jobs).toEqual({ tts: { provider: "openai", voice: "nova" } })
    applyVoiceSettings(raw, { general: { jobs: { tts: null } } })
    expect(raw.voice.jobs).toBeUndefined()
    expect(() => daemonConfigSchema.parse({ node: { id: "n", name: "n" }, agents: {}, voice: raw.voice })).not.toThrow()
  })
  it("every provider is in the registry by the id the config allows", () => {
    for (const id of VOICE_PROVIDER_IDS) expect(voiceProvider(id)?.id).toBe(id)
  })
})

describe("speech to text in a Claude voice talk survives a failed request (#2902 step 4)", () => {
  const ears = (label: string, answers: Array<string | Error>) => {
    let n = 0
    return { label, calls: () => n, run: async () => { const a = answers[Math.min(n++, answers.length - 1)]; if (a instanceof Error) throw a; return a } }
  }

  it("retries the picked provider once", async () => {
    const first = ears("ElevenLabs", [new Error("fetch failed"), "hello"])
    const logs: string[] = []
    expect(await sturdyTranscriber(first, null, (l) => logs.push(l))(Buffer.alloc(4), signal())).toBe("hello")
    expect(first.calls()).toBe(2)
    expect(logs).toEqual(["[voice-live] speech to text failed on ElevenLabs (fetch failed), trying again"])
  })

  it("after two failures, the other provider hears it", async () => {
    const first = ears("ElevenLabs", [new Error("fetch failed")])
    const other = ears("OpenAI", ["hello"])
    const logs: string[] = []
    expect(await sturdyTranscriber(first, other, (l) => logs.push(l))(Buffer.alloc(4), signal())).toBe("hello")
    expect([first.calls(), other.calls()]).toEqual([2, 1])
    expect(logs[1]).toBe("[voice-live] speech to text failed on ElevenLabs (fetch failed), trying OpenAI")
  })

  it("all failed: the last error goes to the turn, which says it did not catch that", async () => {
    const t = sturdyTranscriber(ears("ElevenLabs", [new Error("a")]), ears("OpenAI", [new Error("b")]), () => {})
    await expect(t(Buffer.alloc(4), signal())).rejects.toThrow("b")
  })

  it("a try with no answer within the cap is logged and the next one runs", async () => {
    let calls = 0
    const first = {
      label: "ElevenLabs",
      run: (_: Buffer, s: AbortSignal) => ++calls > 1 ? Promise.resolve("hello")
        : new Promise<string>((_, reject) => s.addEventListener("abort", () => reject(new Error("This operation was aborted")))),
    }
    const logs: string[] = []
    expect(await sturdyTranscriber(first, null, (l) => logs.push(l), 20)(Buffer.alloc(4), signal())).toBe("hello")
    expect(logs).toEqual(["[voice-live] speech to text failed on ElevenLabs (no answer in 20 ms), trying again"])
  })

  it("a cloud try gets 4 s on a normal turn, more on a long one, never over 10 s (#3410)", () => {
    const wav = (seconds: number) => wavOf(Buffer.alloc(seconds * 16_000 * 2), 16_000)
    expect(cloudEarsCap(wav(3))).toBe(4_000)
    expect(cloudEarsCap(wav(10))).toBe(4_000)
    expect(cloudEarsCap(wav(20))).toBe(8_000)
    expect(cloudEarsCap(wav(60))).toBe(10_000)
    expect(cloudEarsCap(Buffer.alloc(4))).toBe(4_000)
  })

  it("the cap can be worked out from the turn's audio", async () => {
    let calls = 0
    const first = {
      label: "ElevenLabs",
      run: (_: Buffer, s: AbortSignal) => ++calls > 1 ? Promise.resolve("hello")
        : new Promise<string>((_, reject) => s.addEventListener("abort", () => reject(new Error("This operation was aborted")))),
    }
    const logs: string[] = []
    expect(await sturdyTranscriber(first, null, (l) => logs.push(l), (w) => w.length * 5)(Buffer.alloc(4), signal())).toBe("hello")
    expect(logs[0]).toContain("(no answer in 20 ms)")
  })

  it("a stopped turn is not retried", async () => {
    const ac = new AbortController()
    const first = { label: "ElevenLabs", run: async () => { ac.abort(); throw new Error("aborted") } }
    const other = ears("OpenAI", ["hello"])
    await expect(sturdyTranscriber(first, other, () => {})(Buffer.alloc(4), ac.signal)).rejects.toThrow("aborted")
    expect(other.calls()).toBe(0)
  })

  it("wired: ElevenLabs down twice, OpenAI (it has a key) writes the turn down", async () => {
    const calls: Array<{ url: string; init: any }> = []
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: any = {}) => {
      calls.push({ url, init })
      return url.includes("openai")
        ? new Response(JSON.stringify({ text: "from openai" }), { status: 200 })
        : new Response("down", { status: 503 })
    }))
    const logs: string[] = []
    const io = claudeVoiceIo(parse({ live: { engine: "claude" } }), "pm", keys({ elevenlabs: "xi", openai: "sk-o" }), (l) => logs.push(l))
    if ("refuse" in io) throw new Error(io.refuse)
    expect(await io.transcribe(Buffer.alloc(10), signal())).toBe("from openai")
    expect(calls.map((c) => c.url)).toEqual([
      "https://api.elevenlabs.io/v1/speech-to-text",
      "https://api.elevenlabs.io/v1/speech-to-text",
      "https://api.openai.com/v1/audio/transcriptions",
    ])
    expect(logs).toHaveLength(2)
  })

  it("wired: no key for the other provider, only the retry", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })))
    const io = claudeVoiceIo(parse({ live: { engine: "claude" } }), "pm", keys({ elevenlabs: "xi" }))
    if ("refuse" in io) throw new Error(io.refuse)
    await expect(io.transcribe(Buffer.alloc(10), signal())).rejects.toThrow()
    expect((fetch as any).mock.calls).toHaveLength(2)
  })
})

describe("the missed-answer fallback speaks in Gemini's own voice (#3783)", () => {
  const talk = { jobs: { live: { provider: "gemini", voice: "Puck" }, tts: { provider: "openai" } } }
  const both = keys({ gemini: KEY, openai: KEY })
  const event = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`
  const sound = (...bytes: number[]) => event({ event_type: "step.delta", delta: { type: "audio", data: Buffer.from(bytes).toString("base64") } })

  /** Gemini answers with these stream pieces; OpenAI with two bytes of sound. */
  function speech(gemini: () => Response | Promise<Response>) {
    const calls: Array<{ url: string; init: any }> = []
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: any = {}) => {
      calls.push({ url: String(url), init })
      return String(url).includes("googleapis.com") ? gemini() : new Response(Buffer.from([9, 9]))
    }))
    return calls
  }
  const stream = (...parts: string[]) => () => new Response(new ReadableStream({
    start(c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); c.close() },
  }))
  async function tell(log: string[] = []) {
    const heard: number[] = []
    await fallbackSpeaker(parse(talk), "pm", both, (l) => log.push(l))!("Done.", (pcm) => heard.push(...pcm), signal())
    return heard
  }

  it("speaks with the talk's voice, a stream cut anywhere", async () => {
    const all = sound(1, 2) + sound(3, 4) + "data: [DONE]\n\n"
    const calls = speech(stream(all.slice(0, 25), all.slice(25)))
    expect(await tell()).toEqual([1, 2, 3, 4])
    expect(calls).toHaveLength(1)
    const body = JSON.parse(calls[0].init.body)
    expect(body.generation_config.speech_config).toEqual([{ voice: "Puck" }])
    expect(body.input[0].content[0].text).toBe("Done.")
    expect(calls[0].url).not.toContain(KEY)
  })

  it("another voice tells it when Gemini's fails before any sound", async () => {
    for (const bad of [() => new Response("no", { status: 429 }), stream("data: [DONE]\n\n")]) {
      const log: string[] = []
      speech(bad)
      expect(await tell(log)).toEqual([9, 9])
      expect(log.join()).toContain("another voice does")
    }
  })

  it("an answer half told is not told again in another voice", async () => {
    const calls = speech(stream(sound(1, 2), event({ event_type: "error", error: { message: "broke" } })))
    await expect(tell()).rejects.toThrow("broke")
    expect(calls).toHaveLength(1)
  })

  it("Gemini speech is no pick for Text to speech", async () => {
    expect(voiceProvider("gemini")!.jobs).toEqual(["live"])
  })
})
