import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { cloudSttKeys, geminiTranscribe, googleTranscribe, openaiTranscribe, runStt, sttEngines, sttSetupHint, type SttHost } from "../src/voice/transcribe"

// Cloud speech to text (#3536): each engine against a mocked API, with a
// sentence in each of Arabic, French and English. Nothing leaves the machine.

const SAYINGS = ["مرحبا، كيف حالك؟", "Bonjour, comment allez-vous ?", "Hello, how are you?"]
let dir: string
let calls: Array<{ url: string; init: RequestInit }> = []
const mockFetch = (body: unknown, status = 200) =>
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init })
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status })
  }))
const rec = (name: string) => { const f = join(dir, name); writeFileSync(f, Buffer.from("fake-audio")); return f }

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "stt-cloud-")); calls = [] })
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }) })

describe("OpenAI", () => {
  it.each(SAYINGS)("sends the file with the key and returns %s", async (said) => {
    mockFetch({ text: ` ${said} ` })
    expect(await openaiTranscribe(rec("a.webm"), "audio/webm;codecs=opus", "sk-x")).toBe(said)
    expect(calls[0].url).toBe("https://api.openai.com/v1/audio/transcriptions")
    expect((calls[0].init.headers as any).Authorization).toBe("Bearer sk-x")
    expect((calls[0].init.body as FormData).get("model")).toBe("gpt-4o-transcribe")
  })
  it("fails with the status when the API refuses", async () => {
    mockFetch("nope", 401)
    await expect(openaiTranscribe(rec("a.webm"), "audio/webm", "bad")).rejects.toThrow(/OpenAI 401/)
  })
})

describe("Gemini", () => {
  it.each(SAYINGS)("sends the audio inline and returns %s", async (said) => {
    mockFetch({ candidates: [{ content: { parts: [{ text: said }, { text: "" }] } }] })
    expect(await geminiTranscribe(rec("a.m4a"), "audio/mp4", "g-key")).toBe(said)
    expect(calls[0].url).toContain("/gemini-3.5-flash-lite:generateContent")
    expect((calls[0].init.headers as any)["x-goog-api-key"]).toBe("g-key")
    expect(JSON.parse(String(calls[0].init.body)).contents[0].parts[1].inlineData.mimeType).toBe("audio/mp4")
  })
  it("uses the model set in AGENTX_GEMINI_STT_MODEL", async () => {
    vi.stubEnv("AGENTX_GEMINI_STT_MODEL", "gemini-other")
    mockFetch({ candidates: [] })
    await geminiTranscribe(rec("a.webm"), "audio/webm", "k")
    expect(calls[0].url).toContain("/gemini-other:generateContent")
  })
  it("returns nothing for silence", async () => {
    mockFetch({ candidates: [{ content: { parts: [] } }] })
    expect(await geminiTranscribe(rec("a.webm"), "audio/webm", "k")).toBe("")
  })
  it("fails with the status", async () => {
    mockFetch("quota", 429)
    await expect(geminiTranscribe(rec("a.webm"), "audio/webm", "k")).rejects.toThrow(/Gemini 429/)
  })
})

describe("Google Cloud Speech-to-Text", () => {
  it.each(SAYINGS)("asks for en, fr and ar and joins the results for %s", async (said) => {
    mockFetch({ results: [{ alternatives: [{ transcript: said }] }, { alternatives: [{ transcript: "ok" }] }] })
    expect(await googleTranscribe(rec("a.webm"), "audio/webm;codecs=opus", "gk")).toBe(`${said} ok`)
    const sent = JSON.parse(String(calls[0].init.body))
    expect(sent.config).toMatchObject({ encoding: "WEBM_OPUS", languageCode: "en-US", alternativeLanguageCodes: ["fr-FR", "ar-SA"] })
    expect((calls[0].init.headers as any)["x-goog-api-key"]).toBe("gk")
  })
  it("reads a wav without naming an encoding", async () => {
    mockFetch({ results: [] })
    expect(await googleTranscribe(rec("a.wav"), "audio/wav", "gk")).toBe("")
    expect(JSON.parse(String(calls[0].init.body)).config.encoding).toBeUndefined()
  })
  it("refuses an iPhone m4a before calling the API", async () => {
    mockFetch({})
    await expect(googleTranscribe(rec("a.m4a"), "audio/mp4", "gk")).rejects.toThrow(/does not read m4a/)
    expect(calls).toHaveLength(0)
  })
})

describe("runStt", () => {
  it("routes each cloud engine to its own API", async () => {
    const host: SttHost = { key: null, mlx: null, whisper: null, ffmpeg: null, cloud: { openai: "o", gemini: "g", google: "x" } }
    mockFetch({ text: "t", candidates: [{ content: { parts: [{ text: "t" }] } }], results: [{ alternatives: [{ transcript: "t" }] }] })
    for (const e of ["openai", "gemini", "google"] as const) expect(await runStt(e, rec("a.webm"), "audio/webm", host, dir)).toBe("t")
    expect(calls.map((c) => new URL(c.url).host)).toEqual(["api.openai.com", "generativelanguage.googleapis.com", "speech.googleapis.com"])
  })
})

describe("engine order", () => {
  const host: SttHost = { key: "k", mlx: "/bin/mlx", whisper: null, ffmpeg: "/bin/ffmpeg", cloud: { openai: "o", gemini: "g", google: "x" } }
  it("auto never picks a cloud engine on its own", () => {
    expect(sttEngines("auto", host)).toEqual(["elevenlabs", "mlx-whisper"])
  })
  it.each(["openai", "gemini", "google"] as const)("%s goes first, then the rest", (s) => {
    expect(sttEngines(s, host)).toEqual([s, "elevenlabs", "mlx-whisper"])
  })
  it("with no key for the pick, the rest answers", () => {
    expect(sttEngines("gemini", { ...host, cloud: { openai: "o" } })).toEqual(["elevenlabs", "mlx-whisper"])
    expect(sttEngines("google", { ...host, key: null, cloud: {} })).toEqual(["mlx-whisper"])
  })
  it("local never uses a cloud engine", () => {
    expect(sttEngines("local", host)).toEqual(["mlx-whisper"])
  })
  it("says which key is missing when nothing can run", () => {
    expect(sttSetupHint("google", { key: null, mlx: null, whisper: null, ffmpeg: null, cloud: {} })).toMatch(/GOOGLE_CLOUD_API_KEY/)
  })
})

describe("cloudSttKeys", () => {
  it("reads the .env names, and a key held in agentx.json first", () => {
    expect(cloudSttKeys(undefined, { OPENAI_API_KEY: "o", GOOGLE_CLOUD_API_KEY: "g" })).toEqual({ openai: "o", google: "g" })
    expect(cloudSttKeys({ providers: { gemini: { apiKey: "inline" } } }, { GEMINI_API_KEY: "env" })).toEqual({ gemini: "inline" })
    expect(cloudSttKeys({ providers: { gemini: { apiKey: "${GEMINI_API_KEY}" } } }, { GEMINI_API_KEY: "env" })).toEqual({ gemini: "env" })
    expect(cloudSttKeys(undefined, {})).toEqual({})
  })
})
