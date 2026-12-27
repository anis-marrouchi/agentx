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

describe("the talk picks the engine", () => {
  const host = { key: null, mlx: "/m", whisper: null, ffmpeg: "/bin/ffmpeg" }
  it("uses whisper.cpp by default and for its own id, not for an MLX model", async () => {
    for (const [model, wantCpp] of [[undefined, true], ["whisper-cpp", true], ["mlx-whisper-base", false]] as const) {
      const used: string[] = []
      const cpp = { start: async () => 1, failed: false, transcribe: async () => { used.push("cpp"); return "hi" } } as any
      const mlx = { transcribe: async () => { used.push("mlx"); return "hi" }, failed: false } as any
      await localTranscriber(host, model, () => mlx, () => cpp)(Buffer.alloc(4), new AbortController().signal)
      expect(used).toEqual([wantCpp ? "cpp" : "mlx"])
    }
  })
  it("falls back to MLX when whisper.cpp fails", async () => {
    const cpp = { start: async () => 1, failed: false, transcribe: async () => { throw new Error("down") } } as any
    const mlx = { transcribe: async () => "from mlx", failed: false } as any
    expect(await localTranscriber(host, undefined, () => mlx, () => cpp)(Buffer.alloc(4), new AbortController().signal)).toBe("from mlx")
  })
})

describe("voice notes on this computer", () => {
  const host = { key: null, mlx: "/m", whisper: null, ffmpeg: "/bin/ffmpeg" }
  it("tries whisper.cpp before the Python Whisper", () => {
    expect(sttEngines("local", { ...host, cpp: true })).toEqual(["whisper-cpp", "mlx-whisper"])
    expect(sttEngines("local", { ...host, cpp: true, mlx: null })).toEqual(["whisper-cpp"])
    expect(sttEngines("local", { ...host, cpp: false })).toEqual(["mlx-whisper"])
  })
})
