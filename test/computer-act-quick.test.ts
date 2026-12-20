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

  it("passes the kind of click to the helper, and hovers without clicking (#3457)", async () => {
    const seen: string[][] = []
    const act = actWith(async (argv) => { seen.push(argv); return null }, true)
    await act({ ...step, button: "right", clicks: 2, modifiers: ["cmd", "shift"] })
    expect(seen[1]!.slice(-6)).toEqual(["--button", "right", "--clicks", "2", "--mod", "cmd+shift"])
    seen.length = 0
    await act({ action: "hover", dx: -20, dy: 0 })
    await act({ action: "hover", rect: step.rect })
    expect(seen).toEqual([
      ["point", "--dx", "-20", "--dy", "0", "--hover", "--instant", "--hold", "0"],
      ["point", "--x", "1", "--y", "2", "--w", "30", "--h", "20", "--hover", "--instant", "--hold", "0"],
    ])
  })

  it("travels and holds in a lesson, as before", async () => {
    const [point] = await calls(false)
    expect(point).toContain("--label")
    expect(point).not.toContain("--instant")
    expect(point.slice(-2)).toEqual(["--hold", "0.3"])
  })
})

describe("act: key bursts and the click's own check (Skydive 2048 run, 12-17)", () => {
  it("sends a burst through one helper call and reads back what it did", async () => {
    const seen: string[][] = []
    const act = actWith(async (argv) => { seen.push(argv); return { error: null, out: { ok: true, pressed: 120, stopped: false, changed: true } } }, true)
    const r = await act({ action: "keys", keys: ["up", "cmd+z"], delayMs: 60, forMs: 5000 })
    expect(seen).toEqual([["keys", "--names", "up,cmd+z", "--delay", "60", "--for", "5"]])
    expect(r).toEqual({ error: null, changed: true, pressed: 120, stopped: false })
  })

  it("passes on whether a click changed the window", async () => {
    const act = actWith(async (argv) => argv[0] === "click" ? { error: null, out: { ok: true, clicked: true, changed: false } } : null, true)
    expect(await act(step)).toEqual({ error: null, changed: false })
  })

  it("one key with check asks the helper to compare the window (#3612)", async () => {
    const seen: string[][] = []
    const act = actWith(async (argv) => { seen.push(argv); return { error: null, out: { ok: true, pressed: true, changed: true } } }, true)
    expect(await act({ action: "key", keys: "cmd+z", check: true })).toEqual({ error: null, changed: true })
    expect(await act({ action: "key", keys: "up" })).toEqual({ error: null })
    expect(seen).toEqual([["key", "--name", "z", "--mod", "cmd", "--check"], ["key", "--name", "up"]])
  })
})
