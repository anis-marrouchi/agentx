// #3612: the voice scenarios bench and soak run, and a talk gives back what it held.
import { describe, it, expect } from "vitest"
import { ENGINES, SCENARIOS, runScenario, soak } from "../bench/voice-scenarios"

describe("voice scenarios bench (#3612)", () => {
  it.each(ENGINES)("%s: a simple key is done on the short path", async (engine) => {
    const [t] = await runScenario(engine, SCENARIOS[0])
    expect(t).toMatchObject({ kind: "key", bar: 300, path: "short" })
    expect(t.ms).toBeGreaterThan(0)
  }, 15_000)

  it.each(["gemini", "qwen"] as const)("%s: \"cancel all\" with nothing running does not hold back the next command (soak finding)", async (engine) => {
    const t = await runScenario(engine, { name: "stop then key", lines: ["Cancel all.", "Next tab."], gapMs: 1_200 })
    expect(t.at(-1)).toMatchObject({ say: "Next tab.", path: "short" })
  }, 15_000)

  it("a short soak ends with the queue empty and nothing missed", async () => {
    const r = await soak("qwen", 8, undefined, 2)
    expect(r.missed).toBe(0)
    expect(r.queueEnd).toBe(0)
    expect(r.listenersEnd).toBe(r.listenersStart)
  }, 40_000)
})
