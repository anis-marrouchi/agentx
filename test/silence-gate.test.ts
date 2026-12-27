import { describe, expect, it, vi } from "vitest"
import { gateTranscriber, holdsSpeech, speechSegments } from "../src/voice/silence"

describe("silence gate in front of every engine (#3855)", () => {
  it("reads the detector's count", () => {
    expect(speechSegments("Detected 0 speech segments:\n")).toBe(0)
    expect(speechSegments("Detected 3 speech segments:\nSpeech segment 0: ...")).toBe(3)
    expect(speechSegments("garbage")).toBeNull()
  })

  it("answers nothing, and does not call the engine, when there is no speech", async () => {
    const inner = vi.fn(async () => "you")
    const t = gateTranscriber(inner, async () => false)
    expect(await t(Buffer.alloc(8), new AbortController().signal)).toBe("")
    expect(inner).not.toHaveBeenCalled()
  })

  it("passes speech on to the engine", async () => {
    const inner = vi.fn(async () => "hello")
    expect(await gateTranscriber(inner, async () => true)(Buffer.alloc(8), new AbortController().signal)).toBe("hello")
    expect(inner).toHaveBeenCalledOnce()
  })

  it("fails open: with no detector model the audio goes on", async () => {
    expect(await holdsSpeech("/nonexistent.wav", { AGENTX_WHISPER_CPP_VAD: "0" })).toBe(true)
    expect(await holdsSpeech("/nonexistent.wav", { AGENTX_WHISPER_CPP_VAD: "/nonexistent/model.bin" })).toBe(true)
  })
})

describe("saved Python Whisper settings (#3855)", () => {
  it("read as whisper.cpp", async () => {
    const { daemonConfigSchema } = await import("../src/daemon/config")
    const c = daemonConfigSchema.parse({ node: { id: "n", name: "n", defaultAgent: "coder" }, agents: { coder: { name: "Coder", tier: "claude-code", workspace: "/tmp" } }, voice: { localStt: "mlx-whisper" } })
    expect(c.voice.localStt).toBe("whisper-cpp")
  })
})
