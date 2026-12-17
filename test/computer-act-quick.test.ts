import { describe, expect, it } from "vitest"
import { actWith } from "../src/voice/live-teach-screen"

const step = { action: "click" as const, rect: { x: 1, y: 2, width: 30, height: 20 }, label: "Equals" }
const calls = async (quick: boolean) => {
  const seen: string[][] = []
  await actWith(async (argv) => { seen.push(argv); return null }, quick)(step)
  return seen
}

describe("act: how the real mouse reaches a click (#3410)", () => {
  it("jumps there with no hold when the drawn pointer shows the target", async () => {
    const [point, click] = await calls(true)
    expect(point).toEqual(["point", "--x", "1", "--y", "2", "--w", "30", "--h", "20", "--instant", "--hold", "0"])
    expect(click).toEqual(["click", "--settle", "0.1", "--expect", "Equals"])
  })

  it("travels and holds in a lesson, as before", async () => {
    const [point] = await calls(false)
    expect(point).toContain("--label")
    expect(point).not.toContain("--instant")
    expect(point.slice(-2)).toEqual(["--hold", "0.3"])
  })
})
