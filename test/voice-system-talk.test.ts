// This computer in a live talk (#3396): local Whisper ears, the computer's own voice.
import { describe, expect, it } from "vitest"
import { localTranscriber, renderCommand, wavPcm } from "../src/voice/providers/system"
import { WINDOWS_SAY } from "../src/native/say-to-file"
import { SIRI_SAY } from "../src/voice/siri"
import { providerLabel } from "../src/hub/settings/VoiceJobs"

/** A WAV as `say` writes it: fmt, then a FLLR pad chunk, then data. */
function wav(pcm: Buffer): Buffer {
  const fmt = Buffer.alloc(24)
  fmt.write("fmt ", 0, "ascii"); fmt.writeUInt32LE(16, 4)
  const fllr = Buffer.alloc(8 + 6)
  fllr.write("FLLR", 0, "ascii"); fllr.writeUInt32LE(6, 4)
  const data = Buffer.alloc(8)
  data.write("data", 0, "ascii"); data.writeUInt32LE(pcm.length, 4)
  const head = Buffer.alloc(12)
  head.write("RIFF", 0, "ascii"); head.write("WAVE", 8, "ascii")
  return Buffer.concat([head, fmt, fllr, data, pcm])
}

const signal = () => new AbortController().signal

describe("the computer's voice as talk PCM", () => {
  it("takes the data chunk, past any other chunk", () => {
    const pcm = Buffer.from([1, 2, 3, 4, 5, 6])
    expect(wavPcm(wav(pcm))).toEqual(pcm)
  })
  it("refuses a file that is not WAV", () => {
    expect(() => wavPcm(Buffer.from("nope"))).toThrow(/no WAV/)
  })
  it("on a Mac goes through the shared script, so a Siri voice switches", () => {
    const [cmd, args, env] = renderCommand({ id: "com.apple.ttsbundle.gryphon-neural_aaron_en-US_premium", rate: 1.2 }, "/tmp/x.wav", "darwin", () => "/s.sh")
    expect([cmd, args]).toEqual(["/bin/sh", ["/s.sh", "com.apple.ttsbundle.gryphon-neural_aaron_en-US_premium"]])
    expect(env).toEqual({ AGENTX_SAY_OUT: "/tmp/x.wav", AGENTX_SAY_RATE: "210" })
  })
  it("on a Mac without the script calls say itself, writing 24 kHz PCM16", () => {
    const [cmd, args] = renderCommand({ id: "com.apple.voice.premium.en-US.Ava" }, "/tmp/x.wav", "darwin", () => null)
    expect(cmd).toBe("say")
    expect(args).toEqual(["-v", "com.apple.voice.premium.en-US.Ava", "-o", "/tmp/x.wav", "--file-format=WAVE", "--data-format=LEI16@24000"])
  })
  it("on Windows asks SAPI, with names in the environment, not the script", () => {
    const [cmd, args, env] = renderCommand({ id: "Microsoft Zira Desktop", rate: 1.5 }, "C:\\t\\x.wav", "win32")
    expect(cmd).toBe("powershell.exe")
    expect(args.at(-1)).toBe(WINDOWS_SAY)
    expect(WINDOWS_SAY).not.toContain("Zira")
    expect(WINDOWS_SAY).toContain("SpeechAudioFormatInfo(24000")
    expect(env).toEqual({ AGENTX_SAY_OUT: "C:\\t\\x.wav", AGENTX_SAY_VOICE: "Microsoft Zira Desktop", AGENTX_SAY_RATE: "5" })
  })
  it("elsewhere says to pick a cloud voice", () => {
    expect(() => renderCommand({ id: "" }, "/tmp/x.wav", "linux")).toThrow(/ElevenLabs or OpenAI/)
  })
  it("the shared script writes to a file only when asked", () => {
    expect(SIRI_SAY).toContain("out=${AGENTX_SAY_OUT:-}")
    expect(SIRI_SAY).toContain('${out:+-o "$out" --file-format=WAVE --data-format=LEI16@24000}')
  })
})

describe("local Whisper as the talk's ears", () => {
  it("says what is missing instead of calling a cloud", async () => {
    await expect(localTranscriber({ key: null, mlx: null, whisper: null, ffmpeg: "/bin/ffmpeg" })(Buffer.alloc(0), signal())).rejects.toThrow(/install mlx-whisper/)
    await expect(localTranscriber({ key: null, mlx: "/bin/mlx_whisper", whisper: null, ffmpeg: null })(Buffer.alloc(0), signal())).rejects.toThrow(/no ffmpeg/)
  })
})

describe("Settings names a provider that needs its key", () => {
  const openai = { id: "openai", label: "OpenAI", jobs: ["stt", "tts"] as const, inTalk: ["stt", "tts"] as const, keyEnv: "OPENAI_API_KEY" }
  it("before it is picked", () => {
    expect(providerLabel({ ...openai, jobs: [...openai.jobs], inTalk: [...openai.inTalk], keySet: false }, "stt")).toBe("OpenAI (needs a key)")
    expect(providerLabel({ ...openai, jobs: [...openai.jobs], inTalk: [...openai.inTalk], keySet: true }, "tts")).toBe("OpenAI")
    expect(providerLabel({ id: "system", label: "This computer", jobs: ["stt"], inTalk: ["stt"] }, "stt")).toBe("This computer")
  })
})
