// whisper.cpp as the talk's ears (#3855).
import { describe, expect, it } from "vitest"
import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { oneLine, cppIdleMs, serverArgs, whisperCppVad, WhisperCppWorker } from "../src/voice/whisper-cpp-worker"
import { sttEngines } from "../src/voice/transcribe"
import { localTranscriber } from "../src/voice/providers/system"

describe("whisper.cpp worker", () => {
  it("writes the words on one line", () => {
    expect(oneLine(" Hello there.\n  How are you?\r\n")).toBe("Hello there. How are you?")
  })
  it("ends after 2 idle minutes unless set; 0 keeps it", () => {
    expect(cppIdleMs({})).toBe(120_000)
    expect(cppIdleMs({ AGENTX_WHISPER_CPP_IDLE_MIN: "0" })).toBe(0)
  })
  it("listens for speech only when the detector's file is here", () => {
    const vad = join(mkdtempSync(join(tmpdir(), "vad-")), "v.bin"); writeFileSync(vad, "x")
    expect(whisperCppVad({ AGENTX_WHISPER_CPP_VAD: vad })).toBe(vad)
    expect(whisperCppVad({ AGENTX_WHISPER_CPP_VAD: "/nonexistent" })).toBeNull()
    expect(whisperCppVad({ AGENTX_WHISPER_CPP_VAD: "0" })).toBeNull()
    expect(serverArgs("/m", 1, vad).slice(-8)).toEqual(["--vad", "-vm", vad, "-vp", "400", "-vt", "0.35", "-sns"])
    expect(serverArgs("/m", 1, null)).not.toContain("--vad")
  })
  it("fails once when the program cannot start, and is not retried", async () => {
    const w = new WhisperCppWorker({ server: "/nonexistent/whisper-server", model: "/x" }, "/bin/ffmpeg", 1000, 5000)
    const f = join(mkdtempSync(join(tmpdir(), "cpp-")), "a.wav"); writeFileSync(f, "x")
    await expect(w.transcribe(f)).rejects.toThrow(/did not start/)
    expect(w.failed).toBe(true)
    expect(w.running).toBe(false)
  })
})

describe("the talk's ears", () => {
  const host = { key: null, ffmpeg: "/bin/ffmpeg" }
  it("is whisper.cpp, whatever model was saved", async () => {
    for (const model of [undefined, "whisper-cpp", "mlx-whisper-base"]) {
      const used: string[] = []
      const cpp = { start: async () => 1, failed: false, transcribe: async () => { used.push("cpp"); return "hi" } } as any
      await localTranscriber(host, model, () => cpp)(Buffer.alloc(4), new AbortController().signal)
      expect(used).toEqual(["cpp"])
    }
  })
  it("says so when whisper.cpp fails, with no Python Whisper behind it", async () => {
    const cpp = { start: async () => 1, failed: false, transcribe: async () => { throw new Error("down") } } as any
    await expect(localTranscriber(host, undefined, () => cpp)(Buffer.alloc(4), new AbortController().signal)).rejects.toThrow(/down/)
  })
})

describe("voice notes on this computer", () => {
  const host = { key: null, ffmpeg: "/bin/ffmpeg" }
  it("uses whisper.cpp only", () => {
    expect(sttEngines("local", { ...host, cpp: true })).toEqual(["whisper-cpp"])
    expect(sttEngines("local", { ...host, cpp: false })).toEqual([])
  })
})
