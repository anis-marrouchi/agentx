import { describe, expect, it } from "vitest"
import { actWith } from "../src/voice/live-teach-screen"

const step = { action: "click" as const, rect: { x: 1, y: 2, width: 30, height: 20 }, label: "Equals" }
const into = ["--at", "16,12", "--field", "Equals"]
const calls = async (quick: boolean) => {
  const seen: string[][] = []
  await actWith(async (argv) => { seen.push(argv); return null }, quick)(step)
  return seen
}

describe("act: how the real mouse reaches a click (#3410)", () => {
  it("jumps there with no hold when the drawn pointer shows the target", async () => {
    const seen: string[][] = []
    await actWith(async (argv) => { seen.push(argv); return null }, true)({ ...step, drive: true })
    const [point, click] = seen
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

  it("tells the helper of a yes to draft, and never forces (#3819)", async () => {
    const typed = async (draft?: boolean) => {
      const seen: string[][] = []
      await actWith(async (argv) => { seen.push(argv); return null }, true)({ ...step, action: "type", text: "hi", draft })
      return seen.at(-1)
    }
    expect(await typed(true)).toEqual(["type", "--text", "hi", "--draft", ...into])
    expect(await typed(false)).toEqual(["type", "--text", "hi", ...into])
    expect(await typed()).toEqual(["type", "--text", "hi", ...into])
  })

  it("names the field typing is meant for, and passes on which one took it (#3880)", async () => {
    const type = (out: Record<string, unknown>, role?: string) => {
      const seen: string[][] = []
      return actWith(async (argv) => { seen.push(argv); return { error: null, out } }, true)({ ...step, role, action: "type", text: "hi" })
        .then((r) => ({ r, argv: seen.at(-1) }))
    }
    expect((await type({ ok: true, field: "Subject" })).r).toEqual({ error: null, field: "Subject" })
    expect((await type({ ok: true })).r).toEqual({ error: null, unchecked: true })
    // A button may open its field anywhere: nothing to check against.
    expect(await type({ ok: true }, "AXButton")).toEqual({ r: { error: null }, argv: ["type", "--text", "hi"] })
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
    expect(await act({ ...step, drive: true })).toEqual({ error: null, changed: false, via: "pointer" })
  })

  it("one key with check asks the helper to compare the window (#3612)", async () => {
    const seen: string[][] = []
    const act = actWith(async (argv) => { seen.push(argv); return { error: null, out: { ok: true, pressed: true, changed: true } } }, true)
    expect(await act({ action: "key", keys: "cmd+z", check: true })).toEqual({ error: null, changed: true })
    expect(await act({ action: "key", keys: "up" })).toEqual({ error: null })
    expect(seen).toEqual([["key", "--name", "z", "--mod", "cmd", "--check"], ["key", "--name", "up"]])
  })
})

describe("act: a plain click goes through Accessibility first (#3504)", () => {
  const button = { ...step, role: "AXButton" }

  it("presses the control where it is and leaves the real pointer alone", async () => {
    const seen: string[][] = []
    const act = actWith(async (argv) => { seen.push(argv); return { error: null, out: { ok: true, clicked: true, via: "ax", changed: true } } }, true)
    expect(await act(button)).toEqual({ error: null, changed: true, via: "accessibility" })
    expect(seen).toEqual([["press", "--x", "16", "--y", "12", "--settle", "0.1", "--expect", "Equals"]])
  })

  it("clicks in the background when there is no press, and logs why", async () => {
    const seen: string[][] = []
    const logged: string[] = []
    const act = actWith(async (argv) => { seen.push(argv); return argv[0] === "press" ? { error: "no Accessibility press at 16,12", out: {} } : null }, true, (l) => logged.push(l))
    expect(await act(button)).toEqual({ error: null, changed: null, via: "background" })
    expect(seen[1]).toEqual(["bgclick", "--x", "16", "--y", "12", "--settle", "0.1", "--expect", "Equals"])
    expect(seen).toHaveLength(2)
    expect(logged).toEqual(['[computer] Accessibility press not used for "Equals": no Accessibility press at 16,12; clicking in the background'])
  })

  it.each(["the helper did not answer press within 15000 ms", "the helper stopped (signal SIGKILL) during press"])("#3756: %s: it may have pressed, so the pointer does not click it again", async (error) => {
    const seen: string[][] = []
    const act = actWith(async (argv) => { seen.push(argv); return argv[0] === "press" ? { error, out: {} } : null }, true, () => {})
    expect(await act(button)).toMatchObject({ error })
    expect(seen.map((a) => a[0])).toEqual(["press"])
  })

  it("keeps the pointer for other clicks, typing, drive mode and lessons", async () => {
    for (const [s, quick] of [
      [{ ...button, button: "right" as const }, true], [{ ...button, clicks: 2 }, true], [{ ...button, modifiers: ["cmd"] }, true],
      [{ ...button, drive: true }, true], [{ ...button, action: "type" as const, text: "hi" }, true], [button, false],
    ] as const) {
      const seen: string[][] = []
      await actWith(async (argv) => { seen.push(argv); return null }, quick)(s)
      expect(seen.map((a) => a[0]).slice(0, 2)).toEqual(["point", "click"])
    }
  })
})

describe("act: the background, before the real pointer (#3504)", () => {
  const act = (reply: (verb: string) => { error: string | null; out: Record<string, unknown> }) => {
    const seen: string[][] = [], logged: string[] = []
    return { seen, logged, act: actWith(async (argv) => { seen.push(argv); return reply(argv[0]!) }, true, (l) => logged.push(l)) }
  }
  const ok = { error: null, out: { ok: true, changed: true } }

  it("clicks words read off the window, and a bare point, without the pointer", async () => {
    const s = act(() => ok)
    expect(await s.act({ ...step, role: "OCRText" })).toEqual({ error: null, changed: true, via: "background" })
    await s.act({ action: "click", rect: step.rect, label: "" })
    expect(s.seen).toEqual([
      ["bgclick", "--x", "16", "--y", "12", "--settle", "0.1", "--expect", "Equals"],
      ["bgclick", "--x", "16", "--y", "12", "--settle", "0.1"],
    ])
  })

  it("falls back to the pointer when the helper sent nothing, and logs why", async () => {
    const s = act((v) => v === "bgclick" ? { error: "serve answers key, click, press", out: {} } : ok)
    expect(await s.act({ ...step, role: "OCRText" })).toMatchObject({ error: null, via: "pointer" })
    expect(s.seen.map((a) => a[0])).toEqual(["bgclick", "point", "click"])
    expect(s.logged).toEqual(['[computer] background click not used for "Equals": serve answers key, click, press; clicking with the pointer'])
  })

  it.each(["refusing to click: something is covering it", "the helper did not answer bgclick within 15000 ms"])("does not click again after: %s", async (error) => {
    const s = act((v) => v === "bgclick" ? { error, out: {} } : ok)
    expect(await s.act({ ...step, role: "OCRText" })).toEqual({ error })
    expect(s.seen).toHaveLength(1)
  })

  it("sends keys to a named app, and says when the helper is too old", async () => {
    const to = { app: "Chrome", title: "2048", refuse: ["Messages", "Mail"] }
    const s = act(() => ({ error: null, out: { ok: true, pressed: 1, changed: true } }))
    expect(await s.act({ action: "key", keys: "Cmd+L", check: true, to })).toMatchObject({ error: null, changed: true })
    await s.act({ action: "key", keys: "cmd+,", to })
    await s.act({ action: "keys", keys: ["up", "left"], delayMs: 60, forMs: 2000, to })
    const app = ["bgkeys", "--app", "Chrome", "--title", "2048", "--refuse", "Messages,Mail", "--names"]
    expect(s.seen).toEqual([[...app, "cmd+l"], [...app, "cmd+comma"], [...app, "up,left", "--delay", "60", "--for", "2"]])
    const old = act(() => ({ error: "unknown verb; use read | key", out: {} }))
    expect((await old.act({ action: "key", keys: "up", to })).error).toContain("agentx desktop install")
  })
})
