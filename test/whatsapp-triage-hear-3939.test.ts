import { expect, it, vi } from "vitest"

vi.mock("../src/voice/transcribe", async (original) => ({
  ...(await original<typeof import("../src/voice/transcribe")>()),
  detectSttHost: () => ({ key: "k", cpp: false, ffmpeg: null }),
  runStt: async () => "the acmeyat order",
}))
import { transcriber } from "../src/whatsapp-triage/daemon"

it("a triage voice note gets its misheard names put back (#3939)", async () => {
  const write = transcriber(() => "elevenlabs", () => ({}), () => {}, (t) => t.replace("acmeyat", "Acme"))
  expect(await write("/m/a.ogg", "audio/ogg")).toBe("the Acme order")
})
