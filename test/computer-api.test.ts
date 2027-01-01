import { describe, it, expect, vi } from "vitest"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { describeComputer, handleComputer, matchesOf, LOAD_POLL_MS, MAX_DOWN_MS, OPEN_LOAD_MS, speakPointed, type ComputerDeps, type ComputerScreen, type ComputerState } from "../src/daemon/computer-api"
import { MAX_LINK, coversMost, matchByLabel, narrowToWords, openTarget, pickTarget, wordPlaces, wordsOf, scrollChecked, scrollDelta, scrollFront, settleScreen } from "../src/computer-use/act"
import { DEFAULT_SCREEN } from "../src/computer-use/capture-settings"
import { NO_SERVE_VERB } from "../src/computer-use/resident"
import { wantsScreen } from "../src/daemon/voice-presence"
import { onWheelTurned } from "../src/computer-use/wheel"
import { wheelTimings } from "../src/voice/live/session"
import { AGENTX_TOOL_NAMES } from "../src/mcp/tool-names"
import { safeResult } from "../src/voice/live/work-progress"
import type { Presence } from "../src/voice/presence"

const TREE: ComputerScreen = {
  app: "Safari", window: "GitHub", ocr: false,
  items: [
    { id: 1, role: "AXLink", label: "People", rect: { x: 100, y: 200, width: 60, height: 20 } },
    { id: 2, role: "AXTextField", label: "Search repositories", rect: { x: 300, y: 80, width: 200, height: 24 } },
    { id: 3, role: "AXButton", label: "Send", rect: { x: 500, y: 600, width: 50, height: 24 } },
    { id: 4, role: "AXButton", label: "Close tab", rect: { x: 10, y: 10, width: 16, height: 16 }, closes: true },
  ],
}
const OCR_HIT = { id: 9, role: "OCRText", label: "Pinned repositories", rect: { x: 120, y: 400, width: 160, height: 18 } }

function setup(over: Partial<ComputerDeps> & { allow?: boolean; floor?: string | null } = {}) {
  const log: string[] = []
  const moves: string[] = []
  const pressed: string[] = []
  const reads: boolean[] = []
  const pointer: Presence = {
    moveTo: (r, o) => moves.push(`move ${r.x},${r.y}${o?.highlight ? " highlight" : ""}`),
    say: (t) => moves.push(`say ${t}`), clear() {}, park() {}, close() {},
  }
  let clock = 0
  const deps: ComputerDeps = {
    isRunningTurn: (id, p) => id === "coder-agent" && p.taskId === "t1",
    allowActions: () => over.allow ?? false,
    floorHeldByOther: () => over.floor ?? null,
    pointer: () => pointer,
    read: async ({ ocr }) => { reads.push(ocr); clock += ocr ? 700 : 80; return ocr ? { ...TREE, ocr: true, items: [...TREE.items, OCR_HIT] } : TREE },
    scroll: async (text, rect) => { pressed.push(`scroll ${text}${rect ? ` @${rect.x}` : ""}`); return null },
    open: async (t) => { pressed.push(`open ${t}`); return { opened: t, error: null } },
    press: async (s) => {
      if (s.action === "key") pressed.push(`key ${s.keys}`)
      else if (s.action === "keys") pressed.push(`keys ${s.keys.join(",")} ${s.delayMs}ms${s.forMs ? ` for ${s.forMs}` : ""}`)
      else if (s.action === "hover") pressed.push(s.rect ? `hover @${s.rect.x},${s.rect.y}` : `hover by ${s.dx},${s.dy}`)
      else if (s.action === "hold") pressed.push(["hold", s.keys ?? `@${s.rect?.x}`, s.modifiers?.join("+"), s.button, `${s.seconds}s`].filter(Boolean).join(" "))
      else pressed.push([s.action, s.label, s.text, s.modifiers?.join("+"), s.button, s.clicks && `x${s.clicks}`].filter(Boolean).join(" "))
      return { error: null }
    },
    log: (m) => log.push(m),
    now: () => clock,
    ...over,
  }
  const call = (body: Record<string, unknown>, proof = { taskId: "t1" }) => handleComputer(deps, "POST", { agentId: "coder-agent", ...body }, proof)
  return { call, log, moves, pressed, reads }
}

describe("POST /computer (#2955)", () => {
  it("only an agent's own running turn may use the screen", async () => {
    const s = setup()
    expect((await s.call({ action: "look" }, { taskId: "other" })).status).toBe(403)
    expect((await s.call({ action: "fly" })).status).toBe(400)
  })

  it("look lists the front window's controls with rects and logs its time", async () => {
    const s = setup()
    const r = await s.call({ action: "look" })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, app: "Safari", window: "GitHub", ms: { readMs: 80 } })
    expect((r.body as any).items).toHaveLength(4)
    expect(s.log[0]).toMatch(/^\[computer\] coder-agent look readMs=80 totalMs=80$/)
  })

  it("tells what it pointed at, by words or by a place, and only then (#3942)", async () => {
    const pointed: unknown[] = []
    const s = setup({ pointed: (r) => pointed.push(r) })
    await s.call({ action: "point", target: "people" })
    await s.call({ action: "point", rect: { x: 1, y: 2, width: 3, height: 4 } })
    await s.call({ action: "point", target: "Wallet" })
    expect(pointed).toEqual([{ x: 100, y: 200, width: 60, height: 20 }, { x: 1, y: 2, width: 3, height: 4 }])
  })
  it("point by words moves the drawn cursor and highlights, never the real mouse", async () => {
    const s = setup()
    const r = await s.call({ action: "point", target: "people" })
    expect(r.body).toMatchObject({ ok: true, pointed: { label: "People", at: "130,210" } })
    expect(s.moves).toEqual(["move 100,200 highlight", "say People"])
    expect(s.pressed).toEqual([])
  })

  it("says the pointer's own line aloud, never a bare label (#3397)", async () => {
    const spoken: string[] = []
    const s = setup({ speak: (_id, line) => spoken.push(line) })
    await s.call({ action: "point", target: "people" })
    await s.call({ action: "point", target: "people", text: "Your team is here" })
    expect(spoken).toEqual(["Your team is here"])
  })

  it("click, scroll and open say their own line as they start (#3437)", async () => {
    const spoken: string[] = []
    const s = setup({ allow: true, speak: (_id, line) => { spoken.push(line); return true } })
    const c = await s.call({ action: "click", target: "People", say: "Opening People" })
    expect(c.body).toMatchObject({ ok: true, spoken: expect.any(String) })
    await s.call({ action: "scroll", text: "down", say: "Scrolling down" })
    await s.call({ action: "click", target: "People" })
    expect(spoken).toEqual(["Opening People", "Scrolling down"])
    expect(s.moves).toContain("say Opening People")
  })

  it("speakPointed uses the agent's live talk, else talk mode (#3397)", () => {
    const relayed: string[] = []
    const talkMode: string[] = []
    const voice = {
      talks: () => [{ agentId: "coder-agent", relay: (m: string) => { relayed.push(m); return true } }],
      talkMode: (id: string, line: string) => { talkMode.push(`${id}: ${line}`); return true },
    }
    speakPointed("coder-agent", "Voici", voice)
    speakPointed("devops-agent", "Here", voice)
    expect(relayed).toHaveLength(1)
    expect(relayed[0]).toContain("\nVoici\n")
    expect(talkMode).toEqual(["devops-agent: Here"])
  })

  it("speakPointed says the line now in a talk that can, and the point result says so (#3437)", async () => {
    const now: string[] = []
    const relayed: string[] = []
    const voice = {
      talks: () => [{ agentId: "coder-agent", relay: (m: string) => { relayed.push(m); return true }, sayNow: (l: string) => { now.push(l); return true } }],
      talkMode: () => true,
    }
    expect(speakPointed("coder-agent", "Files changed is here", voice)).toBe(true)
    expect(now).toEqual(["Files changed is here"])
    expect(relayed).toEqual([])
    const s = setup({ speak: (id, line) => speakPointed(id, line, voice) })
    const r = await s.call({ action: "point", target: "people", text: "Your team is here" })
    expect(r.body).toMatchObject({ ok: true, spoken: expect.stringContaining("do not say it again") })
    const quiet = await s.call({ action: "point", target: "people" })
    expect(quiet.body).not.toHaveProperty("spoken")
  })

  it("point with a rect skips the read: the fastest path", async () => {
    const s = setup()
    const r = await s.call({ action: "point", rect: { x: 1, y: 2, width: 3, height: 4 }, text: "here" })
    expect(r.body).toMatchObject({ ok: true, ms: { overlayMs: 0 } })
    expect(s.reads).toEqual([])
    expect(s.moves).toEqual(["move 1,2 highlight", "say here"])
  })

  it("words not in the tree are read off the window (OCR) once", async () => {
    const s = setup()
    const r = await s.call({ action: "point", target: "Pinned repositories" })
    expect(r.body).toMatchObject({ ok: true, pointed: { label: "Pinned repositories" }, ms: { readMs: 80, ocrMs: 700 } })
    expect(s.reads).toEqual([false, true])
    expect((await s.call({ action: "point", target: "Wallet" })).status).toBe(404)
  })

  it("says where the target was found and how long finding it took (#3625)", async () => {
    const s = setup()
    const tree = await s.call({ action: "point", target: "people" })
    expect(tree.body).toMatchObject({ source: "tree", ms: { readMs: 80, findMs: 80 } })
    expect(s.log[0]).toMatch(/^\[computer\] coder-agent point "people" source=tree readMs=80 findMs=80 /)
    const ocr = await s.call({ action: "point", target: "Pinned repositories" })
    expect(ocr.body).toMatchObject({ source: "ocr", ms: { readMs: 80, ocrMs: 700, findMs: 780 } })
    expect(s.log[1]).toMatch(/ source=ocr /)
    expect(describeComputer(tree.body, 200)).toMatch(/^Pointing at "People" \(found in the Accessibility tree, read 80 ms, /)
    expect(describeComputer(ocr.body, 200)).toContain("(found by reading the window's text, read 80 ms, ocr 700 ms")
  })

  it("scroll, open and point work with actions off; nothing is pressed", async () => {
    const s = setup({ allow: false })
    expect((await s.call({ action: "scroll", text: "down 5" })).status).toBe(200)
    expect((await s.call({ action: "scroll", text: "up", target: "People" })).status).toBe(200)
    expect((await s.call({ action: "open", target: "github.com" })).status).toBe(200)
    expect(s.pressed).toEqual(["scroll down 5", "scroll up @100", "open github.com"])
  })

  it("click, type and key need allowActions", async () => {
    const s = setup({ allow: false })
    for (const body of [{ action: "click", target: "People" }, { action: "type", target: "Search", text: "agentx" }, { action: "key", keys: "down" }]) {
      const r = await s.call(body)
      expect(r.status).toBe(403)
      expect((r.body as any).error).toContain("presence.allowActions")
    }
    expect(s.pressed).toEqual([])
  })

  it("with actions allowed: click and type go through the helper (its --expect and send-field guards)", async () => {
    const s = setup({ allow: true })
    expect((await s.call({ action: "click", target: "People" })).body).toMatchObject({ ok: true, clicked: { label: "People" } })
    expect((await s.call({ action: "type", target: "search repositories", text: "agentx" })).body).toMatchObject({ ok: true, typed: { label: "Search repositories" } })
    expect((await s.call({ action: "type", target: "search repositories" })).status).toBe(400)
    expect(s.pressed).toEqual(["click People", "type Search repositories agentx"])
    // The person sees where it presses first.
    expect(s.moves[0]).toBe("move 100,200 highlight")
  })

  it("send, submit, pay, delete and Enter need the person's spoken yes", async () => {
    const s = setup({ allow: true })
    const send = await s.call({ action: "click", target: "Send" })
    expect(send.status).toBe(409)
    expect((send.body as any).error).toContain("confirmed: true")
    expect((await s.call({ action: "key", keys: "return" })).status).toBe(409)
    expect((await s.call({ action: "click", target: "Send", confirmed: true })).status).toBe(200)
    expect((await s.call({ action: "key", keys: "enter", confirmed: true })).status).toBe(200)
    expect(s.pressed).toEqual(["click Send", "key enter"])
  })

  it("a new line in typed text needs the person's yes, like Enter", async () => {
    const s = setup({ allow: true })
    for (const text of ["agentx\n", "a\rb"]) {
      const r = await s.call({ action: "type", target: "search repositories", text })
      expect(r.status).toBe(409)
      expect((r.body as any).error).toContain("confirmed: true")
    }
    expect(s.pressed).toEqual([])
    expect((await s.call({ action: "type", target: "search repositories", text: "agentx\n", confirmed: true })).status).toBe(200)
    expect(s.pressed).toEqual(["type Search repositories agentx\n"])
  })

  it("double, right and modifier-clicks reach the press; unknown ones are refused (#3457)", async () => {
    const s = setup({ allow: true })
    await s.call({ action: "click", target: "people", clicks: 2 })
    await s.call({ action: "click", target: "people", button: "right" })
    const r = await s.call({ action: "click", target: "people", modifiers: "Command+Shift" })
    expect(describeComputer(r.body, r.status)).toContain('(cmd+shift) "People"')
    expect(s.pressed).toEqual(["click People x2", "click People right", "click People cmd+shift"])
    for (const bad of [{ button: "side" }, { clicks: 9 }, { modifiers: "hyper" }]) {
      expect((await s.call({ action: "click", target: "people", ...bad })).status).toBe(400)
    }
    expect(s.pressed).toHaveLength(3)
  })

  it("hover moves the real mouse onto words or a rect, or nudges it (#3457)", async () => {
    expect((await setup().call({ action: "hover", target: "people" })).status).toBe(403)
    const s = setup({ allow: true })
    await s.call({ action: "hover", target: "people" })
    await s.call({ action: "hover", rect: { x: 5, y: 6, width: 10, height: 10 } })
    await s.call({ action: "hover", text: "a bit left" })
    await s.call({ action: "hover", text: "up and right 100" })
    await s.call({ action: "hover", text: "up 10 and right 200" })
    expect(s.pressed).toEqual(["hover @100,200", "hover @5,6", "hover by -20,0", "hover by 100,-100", "hover by 200,-10"])
    expect((await s.call({ action: "hover", text: "over there" })).status).toBe(400)
  })

  it("keys are written one way before the checks and the press (#3457)", async () => {
    const s = setup({ allow: true })
    for (const keys of ["Page Up", "cmd++", "Command + Minus", "cmd+[", "fn+F5", "option+forward delete"]) {
      await s.call({ action: "key", keys, confirmed: true })
    }
    expect(s.pressed).toEqual(["key pageup", "key cmd+plus", "key cmd+-", "key cmd+[", "key fn+f5", "key alt+forwarddelete"])
    expect((await s.call({ action: "key", keys: "hyper+k" })).status).toBe(400)
    expect((await s.call({ action: "key", keys: "forward delete" })).status).toBe(409)
  })

  it("app switching, Spotlight, hide, quit and Spaces wait for a spoken yes (#3457)", async () => {
    const s = setup({ allow: true })
    const keys = ["cmd+tab", "cmd+space", "cmd+h", "cmd+m", "cmd+q", "ctrl+up", "ctrl+left", "f11", "cmd+alt+escape"]
    for (const k of keys) {
      const r = await s.call({ action: "key", keys: k })
      expect(r.status, k).toBe(409)
      expect((r.body as any).error).toContain("confirmed: true")
    }
    expect(s.pressed).toEqual([])
    for (const k of keys) expect((await s.call({ action: "key", keys: k, confirmed: true })).status, k).toBe(200)
    expect(s.pressed).toEqual(keys.map((k) => `key ${k}`))
  })

  it("close controls and cmd+w only when the words ask to close; a key leaves the app only after a yes", async () => {
    const s = setup({ allow: true })
    // "tab" finds the Close tab button, but did not ask to close anything.
    expect((await s.call({ action: "click", target: "tab" })).status).toBe(409)
    expect((await s.call({ action: "key", keys: "cmd+w" })).status).toBe(409)
    expect((await s.call({ action: "key", keys: "cmd+space" })).status).toBe(409)
    expect((await s.call({ action: "key", keys: "cmd+tab" })).status).toBe(409)
    expect((await s.call({ action: "key", keys: "cmd+w", target: "close this tab" })).status).toBe(200)
    expect(s.pressed).toEqual(["key cmd+w"])
  })

  it("nothing is shown or done while another holds the floor; look still reads", async () => {
    const s = setup({ allow: true, floor: "a demo recording" })
    for (const body of [{ action: "point", target: "People" }, { action: "scroll", text: "down" }, { action: "open", target: "github.com" }, { action: "click", target: "People" }]) {
      const r = await s.call(body)
      expect(r.status).toBe(409)
      expect((r.body as any).error).toContain("a demo recording holds the floor")
    }
    expect((await s.call({ action: "look" })).status).toBe(200)
    expect(s.moves).toEqual([])
    expect(s.pressed).toEqual([])
  })

  it("the tool is listed and its answers name the time taken", () => {
    expect(AGENTX_TOOL_NAMES).toContain("agentx_computer")
    expect(describeComputer({ ok: true, action: "point", pointed: { label: "People" }, ms: { readMs: 80, overlayMs: 1 } }, 200))
      .toBe('Pointing at "People" (read 80 ms, overlay 1 ms).')
    expect(describeComputer({ ok: false, error: "nope" }, 403)).toBe("Not done (403): nope")
  })

  it("a press's answer carries its effect on a second line, so the agent reads it (#3612)", () => {
    expect(describeComputer({ ok: true, action: "key", pressed: "up", effect: "changed", ms: { keyMs: 90 } }, 200))
      .toBe("Pressed up (key 90 ms).\nEffect: changed.")
    expect(describeComputer({ ok: true, action: "key", pressed: "cmd+c", effect: "no change", note: "Pressed cmd+c, but nothing in the window changed." }, 200))
      .toBe("Pressed cmd+c.\nEffect: no change. Pressed cmd+c, but nothing in the window changed.")
    expect(describeComputer({ ok: true, action: "key", pressed: 498, effect: "changed" }, 200)).toBe("Pressed 498 keys.\nEffect: changed.")
    expect(describeComputer({ ok: true, action: "click", clicked: { label: "Play Again" }, effect: "unknown" }, 200))
      .toBe('Clicked "Play Again".\nEffect: unknown.')
    expect(describeComputer({ ok: true, action: "hold", held: { keys: "shift", seconds: 1 }, effect: "changed" }, 200))
      .toBe("Held shift for 1 s.\nEffect: changed.")
    // No effect field (a scroll, an older daemon): nothing added.
    expect(describeComputer({ ok: true, action: "key", pressed: "up" }, 200)).toBe("Pressed up.")
  })

  it("the line a voice talk says stays the first line, without the effect (#3612)", () => {
    const text = describeComputer({ ok: true, action: "click", clicked: { label: "Play Again" }, effect: "changed", ms: { actMs: 300 } }, 200)
    expect(safeResult("mcp__agentx__agentx_computer", text)).toBe("Clicked Play Again")
  })
})

describe("scrollDelta", () => {
  it("reads a direction and lines; negative dy scrolls down", () => {
    expect(scrollDelta("down")).toMatchObject({ dy: -200, dx: 0, lines: 5 })
    expect(scrollDelta("up 3 lines")).toMatchObject({ dy: 120, lines: 3 })
    expect(scrollDelta("page down")).toMatchObject({ dy: -600, lines: 15 })
    expect(scrollDelta("down 999")?.lines).toBe(50)
    expect(scrollDelta("sideways")).toBeNull()
  })

  it("a little is two lines; top and bottom go all the way (#3457)", () => {
    expect(scrollDelta("a little down")).toMatchObject({ dy: -80, lines: 2 })
    expect(scrollDelta("up a bit")).toMatchObject({ dy: 80, lines: 2 })
    expect(scrollDelta("to the top")).toMatchObject({ dy: 40000, lines: 1000 })
    expect(scrollDelta("bottom")).toMatchObject({ dy: -40000, lines: 1000 })
  })
})

describe("scrollFront (#3633)", () => {
  const run = async (replies: { error: string | null; out: Record<string, unknown> }[], text = "down 5") => {
    const sent: string[][] = []
    let older = 0
    const err = await scrollFront(text, async (argv) => { sent.push(argv); return replies.shift()! }, async () => { older++; return null })
    return { err, sent, older }
  }
  const moved = (changed: boolean | null) => ({ error: null, out: { ok: true, scrolled: true, changed } })

  it("is one helper call when the page moves, or when that cannot be told", async () => {
    for (const changed of [true, null]) {
      const r = await run([moved(changed)])
      expect(r).toEqual({ err: null, older: 0, sent: [["glide", "--dx", "0", "--dy", "-200", "--settle", "1.2"]] })
    }
  })

  it("tries once lower down, then says nothing moved", async () => {
    const second = await run([moved(false), moved(true)])
    expect(second.err).toBeNull()
    expect(second.sent[1]).toContain("--lower")
    const never = await run([moved(false), moved(false)])
    expect(never.err).toMatch(/nothing moved there/)
    expect(never.sent).toHaveLength(2)
  })

  it("takes the older way only when the wheel did not turn", async () => {
    expect((await run([{ error: NO_SERVE_VERB, out: {} }])).older).toBe(1)
    expect((await run([{ error: "no window in front to scroll", out: { ok: false } }])).older).toBe(1)
    const stopped = await run([{ error: "the helper stopped (exit 3) during glide", out: {} }])
    expect(stopped).toMatchObject({ older: 0, err: expect.stringContaining("helper stopped") })
  })
})

describe("scrollChecked (#3410)", () => {
  const WIN = { x: 0, y: 25, width: 1200, height: 800 }
  // A fake helper capture: a watch that sees `moved`, and says where it
  // looks when armed (`says`), as helpers since #3457 do.
  const fake = (moved: boolean | "fails", says = true) => {
    const regions: any[] = []
    const capture: any = async (region: any, opts: any) => {
      regions.push(region)
      if (moved === "fails") throw new Error("no Screen Recording")
      const watched = region.kind === "rect" ? { x: region.x, y: region.y, width: region.width, height: region.height } : WIN
      if (opts.untilChanged) { opts.onArmed?.(says ? watched : undefined); return { path: "/nope", region: watched, bytes: 0, changed: moved, waitedMs: 1 } }
      return { path: "/nope", region: WIN, bytes: 0 }
    }
    return { capture, regions }
  }

  it("aims a bare scroll at the front window and checks it moved", async () => {
    const f = fake(true)
    const acted: any[] = []
    const err = await scrollChecked("down 5", null, { capture: f.capture, act: async (t, r) => { acted.push([t, r]); return null } })
    expect(err).toBeNull()
    expect(acted).toEqual([["down 5", WIN]])
    // One watch on the window, no screenshot before it (#3457).
    expect(f.regions).toEqual([{ kind: "window" }])
  })

  it("asks an older helper for the window with a screenshot, as before", async () => {
    const f = fake(true, false)
    const acted: any[] = []
    expect(await scrollChecked("down 5", null, { capture: f.capture, act: async (_t, r) => { acted.push(r); return null } })).toBeNull()
    expect(acted).toEqual([WIN])
    expect(f.regions).toEqual([{ kind: "window" }, { kind: "window" }])
  })

  it("tells the voice timings when the wheel turned, only for a turn that worked", async () => {
    const turns: number[] = []
    const stop = onWheelTurned((at) => turns.push(at))
    try {
      await scrollChecked("down 5", null, { capture: fake(true).capture, act: async () => null })
      expect(turns).toHaveLength(1)
      await scrollChecked("down 5", null, { capture: fake(true).capture, act: async () => "no helper" })
      expect(turns).toHaveLength(1)
    } finally { stop() }
    await scrollChecked("down 5", null, { capture: fake(true).capture, act: async () => null })
    expect(turns).toHaveLength(1)
    expect(wheelTimings(1000, 2400)).toBe(", wheel turned 1400ms after the last words")
    expect(wheelTimings(1000, 0)).toBe("")
  })

  it("tries once more off the middle, then says so when nothing moved", async () => {
    const acted: any[] = []
    const f = fake(false)
    const err = await scrollChecked("down 5", null, { capture: f.capture, act: async (_t, r) => { acted.push(r); return null } })
    expect(err).toContain("nothing moved")
    expect(acted).toEqual([WIN, { x: 300, y: 505, width: 600, height: 240 }])
    expect(f.regions).toEqual([{ kind: "window" }, { kind: "rect", ...WIN }])
  })

  it("retries in the middle column, never over a left sidebar (#3407)", async () => {
    // Hub Settings: a 240 px nav on the left, the page on the right. The
    // retry used to aim at the left third, so a page at its end scrolled
    // the nav and reported success.
    const acted: any[] = []
    await scrollChecked("down 5", null, { capture: fake(false).capture, act: async (_t, r) => { acted.push(r); return null } })
    const retry = acted[1]
    const cx = retry.x + retry.width / 2
    expect(retry.x).toBeGreaterThanOrEqual(WIN.x + 240)
    expect(cx).toBe(WIN.x + WIN.width / 2)
    expect(retry.y + retry.height / 2).toBeGreaterThan(WIN.y + WIN.height / 2)
  })

  it("does not retry a named target that did not move", async () => {
    const acted: any[] = []
    const rect = { x: 10, y: 20, width: 300, height: 400 }
    expect(await scrollChecked("down", rect, { capture: fake(false).capture, act: async (_t, r) => { acted.push(r); return null } })).toContain("nothing moved")
    expect(acted).toEqual([rect])
  })

  it("scrolls over a named target without reading the window", async () => {
    const f = fake(true)
    const rect = { x: 10, y: 20, width: 300, height: 400 }
    const acted: any[] = []
    expect(await scrollChecked("up", rect, { capture: f.capture, act: async (_t, r) => { acted.push(r); return null } })).toBeNull()
    expect(acted).toEqual([rect])
    expect(f.regions).toEqual([{ kind: "rect", ...rect }])
  })

  it("scrolls where the mouse is when the screen cannot be watched", async () => {
    const acted: any[] = []
    expect(await scrollChecked("down", null, { capture: fake("fails").capture, act: async (_t, r) => { acted.push(r); return null } })).toBeNull()
    expect(acted).toEqual([null])
    expect(await scrollChecked("sideways", null, { capture: fake(true).capture, act: async () => null })).toContain("no direction")
  })
})

describe("openTarget", () => {
  it("opens web addresses and paths that exist, nothing that runs", () => {
    expect(openTarget("github.com")).toEqual({ kind: "url", value: "https://github.com/" })
    expect(openTarget("https://example.com/a?b=1")).toEqual({ kind: "url", value: "https://example.com/a?b=1" })
    expect(openTarget("/tmp")).toMatchObject({ kind: "path" })
    expect(openTarget("~", "/tmp")).toEqual({ kind: "path", value: realpathSync("/tmp") })
    expect(openTarget("/no/such/place")).toMatchObject({ error: expect.stringContaining("does not exist") })
    expect(openTarget("file:///etc/passwd")).toMatchObject({ error: expect.stringContaining("file:") })
    expect(openTarget("javascript:alert(1)")).toMatchObject({ error: expect.any(String) })
    expect(openTarget("/bin/ls")).toMatchObject({ error: expect.stringContaining("program") })
    expect(openTarget("hello there")).toMatchObject({ error: expect.any(String) })
  })

  it("takes a whole compose link, and refuses one that is too long (#3880)", () => {
    const link = `https://mail.example.com/?view=cm&body=${"a%0A".repeat(500)}&end=1`
    expect(openTarget(link)).toEqual({ kind: "url", value: link })
    expect(openTarget(`https://example.com/${"a".repeat(MAX_LINK)}`)).toMatchObject({ error: expect.stringContaining("nothing was opened") })
    // Short as written, too long once encoded.
    expect(openTarget(`https://example.com/?b=${"é".repeat(2000)}`)).toMatchObject({ error: expect.stringContaining("nothing was opened") })
  })

  it("refuses apps and scripts", () => {
    if (process.platform !== "darwin") return
    expect(openTarget("/System/Applications/Calculator.app")).toMatchObject({ error: expect.stringContaining(".app") })
  })

  it("judges a link by what it points at, and refuses any bundle", () => {
    const dir = mkdtempSync(join(tmpdir(), "open-"))
    try {
      const app = join(dir, "Foo.app"), plugin = join(dir, "Thing")
      mkdirSync(join(app, "Contents"), { recursive: true })
      writeFileSync(join(app, "Contents", "Info.plist"), "")
      mkdirSync(join(plugin, "Contents"), { recursive: true })
      writeFileSync(join(plugin, "Contents", "Info.plist"), "")
      symlinkSync(app, join(dir, "notes"))
      writeFileSync(join(dir, "site.webloc"), "")
      expect(openTarget(join(dir, "notes"))).toMatchObject({ error: expect.stringContaining(".app") })
      expect(openTarget(plugin)).toMatchObject({ error: expect.stringContaining("bundle") })
      expect(openTarget(join(dir, "site.webloc"))).toMatchObject({ error: expect.stringContaining(".webloc") })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe("matchByLabel", () => {
  const items = [
    { id: 1, label: "People" }, { id: 2, label: "Search repositories" },
    { id: 3, label: "Repositories" }, { id: 4, label: "Search" },
  ]
  it("an exact label wins, then the most words shared", () => {
    expect(matchByLabel("click Search", items)?.id).toBe(4)
    expect(matchByLabel("the search repositories box", items)?.id).toBe(2)
    expect(matchByLabel("highlight people", items)?.id).toBe(1)
    expect(matchByLabel("Wallet", items)).toBeNull()
    expect(matchByLabel("click the", items)).toBeNull()
  })
  it("coversMost: more than half the request's words on the control (#3407)", () => {
    expect(coversMost("Talk engine", { label: "Usage of every engine" })).toBe(false)
    expect(coversMost("the search repositories box", { label: "Search repositories" })).toBe(true)
    expect(coversMost("Files changed", { label: "E Files changed 3" })).toBe(true)
    expect(coversMost("Talk engine", { label: "0", shown: "Talk engine" })).toBe(true)
  })
})

describe("click checks its target first (#3410)", () => {
  const FEED: ComputerScreen = {
    app: "Google Chrome", window: "Home / X", ocr: false,
    items: [
      { id: 1, role: "AXLink", label: "See more", rect: { x: 400, y: 300, width: 70, height: 18 } },
      { id: 2, role: "AXLink", label: "See more", rect: { x: 400, y: 700, width: 70, height: 18 } },
      { id: 3, role: "AXLink", label: "Explore", rect: { x: 40, y: 200, width: 80, height: 30 } },
    ],
  }
  const feed = (over: Partial<ComputerDeps> = {}) => setup({ allow: true, read: async () => FEED, ...over })

  it("pickTarget: one match, or one reading of it twice, is found; two places are ambiguous", () => {
    expect(pickTarget("Explore", FEED.items)).toEqual({ found: FEED.items[2] })
    const twice = [...FEED.items.slice(1), { id: 9, role: "OCRText", label: "See more", rect: { x: 402, y: 701, width: 66, height: 16 } }]
    expect(pickTarget("see more", twice)).toEqual({ found: FEED.items[1] })
    expect(pickTarget("see more", FEED.items)).toEqual({ ambiguous: [FEED.items[0], FEED.items[1]] })
    expect(pickTarget("see more", FEED.items, { x: 395, y: 690, width: 80, height: 30 })).toEqual({ found: FEED.items[1] })
    expect(pickTarget("Wallet", FEED.items)).toBeNull()
  })

  it("several equal matches: click refuses, lists them, and presses nothing", async () => {
    const s = feed()
    const r = await s.call({ action: "click", target: "See more" })
    expect(r.status).toBe(409)
    expect(String(r.body.error)).toMatch(/2 things in Google Chrome read "See more".*"y":300.*"y":700.*rect/)
    expect(s.pressed).toEqual([])
  })

  it("with the rect of the one meant, click presses that one", async () => {
    const s = feed()
    const r = await s.call({ action: "click", target: "See more", rect: { x: 400, y: 700, width: 70, height: 18 } })
    expect(r.body).toMatchObject({ ok: true, clicked: { label: "See more", rect: { y: 700 } } })
    expect(s.pressed).toEqual(["click See more"])
  })

  it("pickTarget with a rect: the nearest best only when it touches that place", () => {
    expect(pickTarget("see more", FEED.items, { x: 400, y: 720, width: 70, height: 18 })).toEqual({ found: FEED.items[1] })
    expect(pickTarget("see more", FEED.items, { x: 900, y: 900, width: 70, height: 18 })).toBeNull()
  })

  it("with a rect where nothing reads the target, click presses nothing, not a match elsewhere (Maps demo)", async () => {
    const MAP: ComputerScreen = {
      app: "Google Chrome", window: "Google Maps", ocr: false,
      items: [
        { id: 1, role: "AXButton", label: "Use precise location", rect: { x: 1200, y: 800, width: 40, height: 40 } },
        { id: 2, role: "AXStaticText", label: "Precise", rect: { x: 100, y: 363, width: 184, height: 40 } },
      ],
    }
    const s = setup({ allow: true, read: async () => MAP })
    const r = await s.call({ action: "click", target: "Use precise location", rect: { x: 100, y: 363, width: 184, height: 40 } })
    expect(r.status).toBe(404)
    expect(String(r.body.error)).toMatch(/Nothing at that rect/)
    expect(s.pressed).toEqual([])
  })

  it("point still goes to the first: it changes nothing", async () => {
    const s = feed()
    expect((await s.call({ action: "point", target: "See more" })).body).toMatchObject({ ok: true, pointed: { rect: { y: 300 } } })
  })
})

describe("wantsScreen: live talk asks for the presence check again (#2955)", () => {
  it("screen asks bring it back", () => {
    for (const said of ["scroll down", "Can you open github.com", "click the People link", "please highlight People",
      "show me how to add a row", "teach me Numbers", "fill the name field", "what's on my screen", "go to the settings page"]) {
      expect(wantsScreen(said), said).toBe(true)
    }
  })
  it("plain talk stays fast", () => {
    for (const said of ["how are you", "where are we on the HeyGen test", "is the PR open", "what did Hakim say", "tell me about the deploy"]) {
      expect(wantsScreen(said), said).toBe(false)
    }
  })
})

describe("the screen moved on since the last step (#3407)", () => {
  function watched(over: Partial<ComputerDeps> = {}, front: { app: string | null } = { app: "Safari" }) {
    const events: string[] = []
    const state: ComputerState = {}
    const pointer: Presence = {
      moveTo: (r) => events.push(`move ${r.x},${r.y}`), say: () => {}, clear: () => events.push("clear"), park() {}, close() {},
    }
    const s = setup({
      allow: true, state, pointer: () => pointer, frontApp: async () => front.app,
      settle: async (since) => { events.push(`settle ${since}`); return { stable: true } },
      read: async () => { events.push("read"); return TREE },
      open: async (t) => { events.push("open"); return { opened: t, error: null } },
      scroll: async () => { events.push("scroll"); return null },
      press: async (p) => { events.push(p.action); return { error: null } },
      ...over,
    })
    return { ...s, events, state, front }
  }

  it("after open, the next point waits for the screen, then reads it", async () => {
    const s = watched()
    await s.call({ action: "open", target: "https://example.com/" })
    const r = await s.call({ action: "point", target: "people" })
    expect(s.events).toEqual(["clear", "open", "settle 0", "read", "move 100,200"])
    expect((r.body as any).ms).toHaveProperty("settleMs")
  })

  it("nothing changed: no wait, the read goes at once", async () => {
    const s = watched()
    await s.call({ action: "point", target: "people" })
    await s.call({ action: "point", target: "people" })
    expect(s.events).toEqual(["read", "move 100,200", "read", "move 100,200"])
  })

  it("scroll and click drop the highlight and make the next read wait", async () => {
    const s = watched()
    await s.call({ action: "scroll", text: "down" })
    await s.call({ action: "click", target: "people" })
    await s.call({ action: "point", target: "people" })
    expect(s.events).toEqual([
      "clear", "scroll",
      "settle 0", "read", "move 100,200", "click", "clear",
      "settle 0", "read", "move 100,200",
    ])
  })

  it("only a scroll says its change was seen; a click and open wait the floor (#3894)", async () => {
    const seen: (boolean | undefined)[] = []
    const s = watched({ settle: async (_since, moved) => { seen.push(moved); return { stable: true } } })
    await s.call({ action: "scroll", text: "down" })
    await s.call({ action: "scroll", text: "down", target: "people" })
    await s.call({ action: "click", target: "people" })
    await s.call({ action: "open", target: "https://example.com/" })
    expect(seen).toEqual([true, true, false, false])
  })

  it("a scroll that moved nothing starts no wait", async () => {
    const s = watched({ scroll: async () => "nothing moved" })
    await s.call({ action: "scroll", text: "down" })
    await s.call({ action: "look" })
    expect(s.events.filter((e) => e.startsWith("settle"))).toEqual([])
  })

  it("another app in front: the old highlight goes and the read waits", async () => {
    const s = watched()
    await s.call({ action: "look" })
    s.front.app = "Finder"
    await s.call({ action: "look" })
    expect(s.events).toEqual(["read", "clear", "settle 0", "read"])
  })

  it("a settle that fails does not block the read", async () => {
    const s = watched({ settle: async () => { throw new Error("no permission") } })
    await s.call({ action: "open", target: "https://example.com/" })
    const r = await s.call({ action: "point", target: "people" })
    expect(r.status).toBe(200)
  })

  it("names a value-labelled control by what it shows, not \"0\"", async () => {
    const screen = { ...TREE, items: [{ id: 5, role: "AXSlider", label: "0", shown: "Service keys", rect: { x: 10, y: 20, width: 30, height: 40 } }] }
    const s = watched({ read: async () => screen })
    const r = await s.call({ action: "scroll", target: "service keys", text: "down" })
    expect(describeComputer(r.body, r.status)).toMatch(/^Scrolled down over "Service keys"/)
  })

  it("scroll and open drop the old line said with the highlight, not only the outline", async () => {
    const said: string[] = []
    const pointer: Presence = { moveTo() {}, say: (t) => said.push(t), clear() {}, park() {}, close() {} }
    const s = watched({ pointer: () => pointer })
    await s.call({ action: "point", target: "people" })
    await s.call({ action: "scroll", text: "down" })
    await s.call({ action: "point", target: "people" })
    await s.call({ action: "open", target: "https://example.com/" })
    expect(said).toEqual(["People", "", "People", ""])
  })

  it("a point straight after open waits for the page to load its words", async () => {
    let clock = 0
    let reads = 0
    const s = watched({
      now: () => clock,
      sleep: async (ms) => { clock += ms },
      // The page shows nothing for its first three reads, then loads.
      read: async () => (++reads > 3 ? TREE : { ...TREE, items: [] }),
    })
    await s.call({ action: "open", target: "https://example.com/" })
    const r = await s.call({ action: "point", target: "people" })
    expect(r.status).toBe(200)
    expect((r.body as any).ms.loadMs).toBe(2 * LOAD_POLL_MS)
    expect(s.state.openedAt).toBeNull()
  })

  it("the load wait ends: words that never show are refused", async () => {
    let clock = 0
    const s = watched({ now: () => clock, sleep: async (ms) => { clock += ms }, read: async () => ({ ...TREE, items: [] }) })
    await s.call({ action: "open", target: "https://example.com/" })
    const r = await s.call({ action: "point", target: "people" })
    expect(r.status).toBe(404)
    expect(clock).toBeGreaterThanOrEqual(OPEN_LOAD_MS)
  })

  it("no open before: a missing target is refused without waiting", async () => {
    let slept = 0
    const s = watched({ sleep: async () => { slept++ }, read: async () => ({ ...TREE, items: [] }) })
    const r = await s.call({ action: "point", target: "people" })
    expect(r.status).toBe(404)
    expect(slept).toBe(0)
  })

  it("one shared word is a different control: refused, not pointed at", async () => {
    const screen = { ...TREE, items: [{ id: 7, role: "AXStaticText", label: "Usage of every engine", rect: { x: 1, y: 2, width: 3, height: 4 } }] }
    const s = watched({ read: async () => screen })
    const r = await s.call({ action: "point", target: "Talk engine" })
    expect(r.status).toBe(404)
    expect(s.events).not.toContain("move 1,2")
  })

  it("points at the words, not an icon read into the line", async () => {
    const hit = { id: 9, role: "OCRText", label: "E Files changed", rect: { x: 0, y: 0, width: 150, height: 20 } }
    const s = watched({ read: async ({ ocr }) => (ocr ? { ...TREE, ocr: true, items: [hit] } : { ...TREE, items: [] }) })
    const r = await s.call({ action: "point", target: "Files changed" })
    expect((r.body as any).pointed.rect).toEqual({ x: 20, y: 0, width: 130, height: 20 })
  })

  it("a click on an OCR line checks the words asked for, not the whole line", async () => {
    const hit = { id: 9, role: "OCRText", label: "E Files changed", rect: { x: 0, y: 0, width: 150, height: 20 } }
    const s = setup({ allow: true, read: async ({ ocr }) => (ocr ? { ...TREE, ocr: true, items: [hit] } : { ...TREE, items: [] }) })
    const r = await s.call({ action: "click", target: "Files changed" })
    expect(r.status).toBe(200)
    expect(s.pressed).toEqual(["click Files changed"])
  })
})

describe("narrowToWords", () => {
  const rect = { x: 100, y: 5, width: 100, height: 10 }
  it("keeps a line that is just the words", () => {
    expect(narrowToWords("Files changed", rect, "files changed")).toBe(rect)
  })
  it("drops a count after the words", () => {
    expect(narrowToWords("Commits 12345", rect, "commits").width).toBeCloseTo(100 * 7 / 13)
  })
  it("keeps the rect when the words are not on the line", () => {
    expect(narrowToWords("Settings", rect, "Talk engine")).toBe(rect)
  })
  it("uses the words' own boxes when OCR gave them, whatever the font (#3475)", () => {
    const boxes = [
      { text: "Uses", rect: { x: 100, y: 5, width: 30, height: 10 } },
      { text: "Claude", rect: { x: 134, y: 5, width: 44, height: 10 } },
      { text: "voice.", rect: { x: 182, y: 6, width: 18, height: 10 } },
    ]
    expect(narrowToWords("Uses Claude voice.", rect, "Claude voice", boxes)).toEqual({ x: 134, y: 5, width: 66, height: 11 })
    // Not there in order: the characters' share, as before.
    expect(narrowToWords("Uses Claude voice.", rect, "voice Claude", boxes)).toBe(rect)
  })
  it("wordPlaces finds every place the words are written, and none for the whole line", () => {
    const at = (text: string, x: number) => ({ text, rect: { x, y: 0, width: 10, height: 10 } })
    expect(wordPlaces("voice", [at("Voice", 0), at("and", 20), at("voice", 40)])).toEqual([
      { x: 0, y: 0, width: 10, height: 10 }, { x: 40, y: 0, width: 10, height: 10 }])
    expect(wordPlaces("talk engine", [at("Talk", 0), at("engine", 20)])).toEqual([])
  })
  it("wordsOf gives the words as written on the line, or the whole line", () => {
    expect(wordsOf("E Files changed", "files changed")).toBe("Files changed")
    expect(wordsOf("Settings", "Talk engine")).toBe("Settings")
  })
})

describe("settleScreen", () => {
  it("waits the floor after a change, then until the screen is still", async () => {
    const slept: number[] = []
    const r = await settleScreen(200, undefined, {
      sleep: async (ms) => { slept.push(ms) },
      capture: (async () => ({ path: "/nonexistent/x.png", region: { x: 0, y: 0, width: 1, height: 1 }, bytes: 0, stable: true })) as any,
    })
    expect(slept).toEqual([300])
    expect(r).toEqual({ stable: true })
  })
  it("a change already seen: no floor, still for longer (#3894)", async () => {
    const slept: number[] = []
    const stillFor: number[] = []
    const watch = (stableMs: number) => settleScreen(0, { ...DEFAULT_SCREEN, stableMs }, {
      sleep: async (ms) => { slept.push(ms) },
      capture: (async (_t: unknown, _w: unknown, o: any) => {
        stillFor.push(o.settings.stableMs)
        return { path: "/nonexistent/x.png", region: { x: 0, y: 0, width: 1, height: 1 }, bytes: 0, stable: true }
      }) as any,
    }, true)
    expect(await watch(400)).toEqual({ stable: true })
    // A longer time set in Settings is kept.
    await watch(900)
    expect(slept).toEqual([])
    expect(stillFor).toEqual([600, 900])
  })
  it("a change already seen, but no way to watch: the floor is kept", async () => {
    const slept: number[] = []
    const r = await settleScreen(0, undefined, {
      sleep: async (ms) => { slept.push(ms) }, capture: (async () => { throw new Error("denied") }) as any,
    }, true)
    expect(r).toBeNull()
    expect(slept).toEqual([500])
  })
  it("no Screen Recording permission: null, the read goes ahead", async () => {
    const r = await settleScreen(5_000, undefined, { capture: (async () => { throw new Error("denied") }) as any })
    expect(r).toBeNull()
  })
})

describe("words inside a longer text (#3475)", () => {
  const line = {
    id: 9, role: "OCRText", label: "Talk engine uses Claude voice", rect: { x: 100, y: 400, width: 200, height: 16 },
    words: [
      { text: "Talk", rect: { x: 100, y: 400, width: 28, height: 16 } }, { text: "engine", rect: { x: 132, y: 400, width: 44, height: 16 } },
      { text: "uses", rect: { x: 180, y: 400, width: 30, height: 16 } }, { text: "Claude", rect: { x: 214, y: 400, width: 44, height: 16 } },
      { text: "voice", rect: { x: 262, y: 400, width: 38, height: 16 } },
    ],
  }
  const tab = { id: 2, role: "AXStaticText", label: "Voice", rect: { x: 10, y: 50, width: 40, height: 18 } }
  const prose = { id: 3, role: "AXStaticText", label: "Pick a voice for calls", rect: { x: 10, y: 90, width: 300, height: 18 }, found: [{ x: 50, y: 92, width: 36, height: 14 }] }
  const screen: ComputerScreen = { app: "AgentX", window: "Settings", ocr: true, items: [tab, prose, line] }

  it("look with target lists every place its words are written, each with its own rect", async () => {
    const s = setup({ read: async () => screen })
    const r = await s.call({ action: "look", target: "voice", ocr: true })
    expect((r.body as any).matches).toEqual([
      { id: 2, label: "Voice", rect: tab.rect },
      { id: 3, label: "Pick a voice for calls", rect: prose.found[0] },
      { id: 9, label: "Talk engine uses Claude voice", rect: { x: 262, y: 400, width: 38, height: 16 } },
    ])
    // Word boxes stay off the items: the look stays compact.
    expect((r.body as any).items[2]).not.toHaveProperty("words")
    expect((await s.call({ action: "look" })).body).not.toHaveProperty("matches")
  })

  it("a place read by both the tree and OCR is listed once", () => {
    const twice = { ...line, id: 10, label: "voice", rect: { x: 262, y: 401, width: 38, height: 15 }, words: undefined }
    expect(matchesOf("voice", [line, twice])).toHaveLength(1)
  })

  it("draw and point at words in a sentence go on the words, not the line", async () => {
    const shapes: any[] = []
    const s = setup({
      read: async () => screen,
      annotate: () => ({ alive: true, draw: async (sh: any[]) => { shapes.push(...sh); return { ids: ["m1"] } }, clear() {}, share() {} }) as any,
    })
    const r = await s.call({ action: "draw", target: "Claude voice", shapes: [{ kind: "focus" }] })
    // The words "Claude voice" (214..300), with the ring's 6 pt margin.
    expect(shapes[0].rect).toEqual({ x: 208, y: 394, width: 98, height: 28 })
    expect(r.status).toBe(200)
    const p = await s.call({ action: "point", target: "pick a voice for calls" })
    expect((p.body as any).pointed.rect).toEqual(prose.rect)
  })
})

describe("key bursts and honest clicks (Skydive 2048 run, 12-17)", () => {
  it("sends a sequence in one press, 60 ms apart by default, repeated when asked", async () => {
    const s = setup({ allow: true })
    const r = await s.call({ action: "key", sequence: ["up", "Right", "down", "left"] })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, pressed: 4, keys: ["up", "right", "down", "left"] })
    expect(s.pressed).toEqual(["keys up,right,down,left 60ms"])
    await s.call({ action: "key", sequence: "up, left", delayMs: 40, forSeconds: 10 })
    expect(s.pressed[1]).toBe("keys up,left 40ms for 10000")
  })

  it("checks every key of a burst like a single key, and caps it", async () => {
    const s = setup({ allow: true })
    expect((await s.call({ action: "key", sequence: ["up", "return"] })).status).toBe(409)
    expect((await s.call({ action: "key", sequence: ["up", "cmd+tab"] })).status).toBe(409)
    expect((await s.call({ action: "key", sequence: ["up", "hyper+k"] })).status).toBe(400)
    expect((await s.call({ action: "key", sequence: Array(51).fill("up") })).status).toBe(400)
    expect((await s.call({ action: "key", sequence: ["up"], forSeconds: 31 })).status).toBe(400)
    expect((await s.call({ action: "key", sequence: ["up"], delayMs: 5 })).status).toBe(400)
    expect((await s.call({ action: "key", sequence: [] })).status).toBe(400)
    expect(s.pressed).toEqual([])
  })

  it("says the keys had no effect when the window did not change", async () => {
    const s = setup({ allow: true, press: async () => ({ error: null, changed: false, pressed: 4 }) })
    const r = await s.call({ action: "key", sequence: ["up", "down"] })
    expect(r.body).toMatchObject({ ok: false })
    expect((r.body as any).error).toMatch(/^keys had no effect: nothing in the window changed after 4 keys/)
    const t = setup({ allow: true, press: async () => ({ error: null, changed: true, pressed: 70, stopped: true }) })
    expect(((await t.call({ action: "key", sequence: ["up"], forSeconds: 10 })).body as any).error).toMatch(/^keys stopped having an effect.* after 70 keys/)
  })

  it("a click that changed nothing is refused as not done (#3612 AC3)", async () => {
    const s = setup({ allow: true, press: async () => ({ error: null, changed: false }) })
    const r = await s.call({ action: "click", target: "People" })
    expect(r.status).toBe(409)
    expect(r.body).toMatchObject({ ok: false })
    expect((r.body as any).error).toMatch(/^Clicked "People", but nothing in the window changed, so it is not done/)
    const at = await s.call({ action: "click", rect: { x: 10, y: 10, width: 20, height: 20 } })
    expect((at.body as any).error).toMatch(/^Clicked at 20,20, but nothing in the window changed/)
    const t = setup({ allow: true, press: async () => ({ error: null, changed: true }) })
    expect((await t.call({ action: "click", target: "People" })).body).toMatchObject({ ok: true, effect: "changed" })
  })

  it("expectNoChange lets a click meant to change nothing through, said as no change", async () => {
    const s = setup({ allow: true, press: async () => ({ error: null, changed: false }) })
    const r = await s.call({ action: "click", target: "People", expectNoChange: true })
    expect(r.body).toMatchObject({ ok: true, clicked: { label: "People" }, effect: "no change" })
    const u = setup({ allow: true, press: async () => ({ error: null }) })
    expect((await u.call({ action: "click", target: "People" })).body).toMatchObject({ ok: true, effect: "unknown" })
  })

  it("one key is checked and answers its effect, never refused for no change", async () => {
    const steps: any[] = []
    const s = setup({ allow: true, press: async (st: any) => { steps.push(st); return { error: null, changed: false } } })
    const r = await s.call({ action: "key", keys: "cmd+c" })
    expect(steps[0]).toMatchObject({ action: "key", keys: "cmd+c", check: true })
    expect(r.body).toMatchObject({ ok: true, pressed: "cmd+c", effect: "no change" })
    expect((r.body as any).note).toMatch(/nothing in the window changed/)
    const t = setup({ allow: true, press: async () => ({ error: null, changed: true }) })
    const k = (await t.call({ action: "key", keys: "up" })).body
    expect(k).toMatchObject({ ok: true, effect: "changed" })
    expect(k).not.toHaveProperty("note")
  })
})

describe("hold, dictation, drag modifiers and scroll until (#3457)", () => {
  it("holds a key with the key checks, for 0.1 to 10 seconds", async () => {
    expect((await setup().call({ action: "hold", keys: "space" })).status).toBe(403)
    const s = setup({ allow: true })
    const r = await s.call({ action: "hold", keys: "Shift+A", seconds: 2 })
    expect(r.body).toMatchObject({ ok: true, held: { keys: "shift+a", seconds: 2 } })
    expect(describeComputer(r.body, r.status)).toMatch(/^Held shift\+a for 2 s/)
    expect((await s.call({ action: "hold", keys: "return" })).status).toBe(409)
    expect((await s.call({ action: "hold", keys: "cmd+tab" })).status).toBe(409)
    for (const seconds of [0, 11, "long"]) expect((await s.call({ action: "hold", keys: "space", seconds })).status).toBe(400)
    expect((await s.call({ action: "hold", keys: "hyper+k" })).status).toBe(400)
    expect(s.pressed).toEqual(["hold shift+a 2s"])
  })

  it("says a held key had no effect when the window did not change (#3410)", async () => {
    const s = setup({ allow: true, press: async () => ({ error: null, changed: false }) })
    const r = await s.call({ action: "hold", keys: "down", seconds: 2 })
    expect(r.body).toMatchObject({ ok: false })
    expect((r.body as any).error).toMatch(/^hold had no effect: nothing in the window changed while down was held for 2 s/)
    const t = setup({ allow: true, press: async () => ({ error: null, changed: null }) })
    expect((await t.call({ action: "hold", keys: "down" })).body).toMatchObject({ ok: true })
  })

  it("holds the mouse on a found target, checked as a click is", async () => {
    const s = setup({ allow: true })
    expect((await s.call({ action: "hold" })).status).toBe(400)
    const r = await s.call({ action: "hold", target: "people", button: "right", modifiers: "alt" })
    expect(r.body).toMatchObject({ ok: true, held: { label: "People", seconds: 1 } })
    expect(describeComputer(r.body, r.status)).toMatch(/^Held the mouse on "People" for 1 s/)
    expect((await s.call({ action: "hold", target: "Send" })).status).toBe(409)
    expect((await s.call({ action: "hold", target: "people", button: "side" })).status).toBe(400)
    expect(s.pressed).toEqual(["hold @100 alt right 1s"])
    expect(s.moves).toContain("move 100,200 highlight")
  })

  it("type with no target types where the cursor is; a new line needs a yes", async () => {
    const typed: string[] = []
    const text = { zoom: async () => ({ via: null }), selected: async () => ({ text: null, role: "" }), under: async () => null,
      typeHere: async (t: string) => { typed.push(t); return { error: null } } }
    expect((await setup({ allow: true }).call({ action: "type", text: "hi" })).status).toBe(501)
    expect((await setup({ text }).call({ action: "type", text: "hi" })).status).toBe(403)
    const s = setup({ allow: true, text })
    const r = await s.call({ action: "type", text: "hello there" })
    expect(r.body).toMatchObject({ ok: true, typed: { here: true, chars: 11 } })
    expect(describeComputer(r.body, r.status)).toMatch(/^Typed 11 characters where the cursor is/)
    expect((await s.call({ action: "type" })).status).toBe(400)
    expect((await s.call({ action: "type", text: "a\n" })).status).toBe(409)
    expect((await s.call({ action: "type", text: "a\n", confirmed: true })).status).toBe(200)
    expect(typed).toEqual(["hello there", "a\n"])
    const failing = setup({ allow: true, text: { ...text, typeHere: async () => ({ error: "not an editable field" }) } })
    expect((await failing.call({ action: "type", text: "x" })).status).toBe(502)
  })

  it("drag holds its modifiers the whole way", async () => {
    const dragged: string[] = []
    const desk = { drag: async (_f: unknown, _t: unknown, m?: string[]) => { dragged.push((m ?? []).join("+")); return { error: null } } } as any
    const s = setup({ allow: true, desk })
    const rects = { rect: { x: 1, y: 1, width: 10, height: 10 }, toRect: { x: 50, y: 50, width: 10, height: 10 }, confirmed: true }
    const r = await s.call({ action: "drag", ...rects, modifiers: "Option" })
    expect(r.body).toMatchObject({ ok: true, modifiers: ["alt"] })
    expect(describeComputer(r.body, r.status)).toContain("holding alt")
    await s.call({ action: "drag", ...rects })
    expect((await s.call({ action: "drag", ...rects, modifiers: "hyper" })).status).toBe(400)
    expect(dragged).toEqual(["alt", ""])
  })

  it("clicks at a bare point or rect with no words: a canvas (#3603)", async () => {
    const hits: string[] = []
    let under: { role: string; label: string; app: string; ancestors: string[] } | null = { role: "AXGroup", label: "", app: "Chili3D", ancestors: [] }
    const text = { zoom: async () => ({ via: null }), selected: async () => ({ text: null, role: "" }), typeHere: async () => ({ error: null }),
      under: async (p: { x: number; y: number }) => { hits.push(`${p.x},${p.y}`); return under } }
    expect((await setup({ text }).call({ action: "click", rect: { x: 700, y: 560 } })).status).toBe(403)
    const s = setup({ allow: true, text })
    const r = await s.call({ action: "click", rect: { x: 700, y: 560 } })
    expect(r.body).toMatchObject({ ok: true, clicked: { at: "700,560" } })
    expect(describeComputer(r.body, r.status)).toMatch(/^Clicked at 700,560/)
    const d = await s.call({ action: "click", x: 10, y: 20, clicks: 2, button: "right" })
    expect(describeComputer(d.body, d.status)).toMatch(/^Clicked \(right double\) at 10,20/)
    await s.call({ action: "click", rect: { x: 0, y: 0, width: 100, height: 40 } })
    expect(s.reads).toEqual([])
    expect(hits).toEqual(["700,560", "10,20", "50,20"])
    expect(s.pressed).toEqual(["click", "click right x2", "click"])
    // What is at the point still counts: Send needs the yes.
    under = { role: "AXButton", label: "Send", app: "Mail", ancestors: [] }
    expect((await s.call({ action: "click", x: 5, y: 5 })).status).toBe(409)
    expect((await s.call({ action: "click", x: 5, y: 5, confirmed: true })).status).toBe(200)
    expect((await s.call({ action: "click", x: "a", y: 5 })).status).toBe(400)
  })

  it("drags a mouse path: down, through each point, up, in one go (#3603)", async () => {
    const paths: string[] = []
    const desk = { drag: async () => ({ error: null }),
      path: async (pts: Array<{ x: number; y: number }>, m?: string[]) => { paths.push(pts.map((p) => `${p.x},${p.y}`).join(" ") + (m?.length ? ` ${m.join("+")}` : "")); return { error: null } } } as any
    expect((await setup({ allow: true, desk }).call({ action: "drag", points: [[1, 2], [3, 4]] })).status).toBe(409)
    const s = setup({ allow: true, desk })
    const r = await s.call({ action: "drag", points: [[100, 100], { x: 200, y: 100 }, [200, 200]], modifiers: "shift", confirmed: true })
    expect(r.body).toMatchObject({ ok: true, dragged: { points: 3 }, modifiers: ["shift"] })
    expect(describeComputer(r.body, r.status)).toMatch(/^Dragged from 99,99 2x2 to 199,199 2x2 through 3 points holding shift/)
    for (const points of [[[1, 2]], [[1, 2], ["x", 3]], "1,2"]) expect((await s.call({ action: "drag", points, confirmed: true })).status).toBe(400)
    expect(paths).toEqual(["100,100 200,100 200,200 shift"])
    expect(s.reads).toEqual([])
    // Bare points work for from and to too.
    const t = setup({ allow: true, desk })
    expect((await t.call({ action: "drag", x: 1, y: 1, toRect: { x: 9, y: 9 }, confirmed: true })).status).toBe(200)
    expect((await setup({ allow: true, desk: { drag: async () => ({ error: null }) } as any }).call({ action: "drag", points: [[1, 2], [3, 4]], confirmed: true })).status).toBe(501)
  })

  it("presses the mouse in parts: down, move, up, at bare points (#3457)", async () => {
    vi.useFakeTimers()
    try {
      const steps: string[] = []
      const mouse = async (step: string, at: { x: number; y: number }, button: string, m: string[]) => {
        steps.push(`${step} ${at.x},${at.y} ${button}${m.length ? ` ${m.join("+")}` : ""}`); return { error: null }
      }
      expect((await setup({ mouse }).call({ action: "down", x: 620, y: 480 })).status).toBe(403)
      expect((await setup({ allow: true }).call({ action: "down", x: 620, y: 480 })).status).toBe(501)
      const s = setup({ allow: true, mouse })
      expect((await s.call({ action: "down" })).status).toBe(400)
      expect((await s.call({ action: "down", x: 1, y: 1, button: "side" })).status).toBe(400)
      const d = await s.call({ action: "down", x: 620, y: 480 })
      expect(d.body).toMatchObject({ ok: true, mouse: { step: "down", at: "620,480", button: "left" } })
      expect(describeComputer(d.body, d.status)).toMatch(/^Pressed the left button at 620,480/)
      await s.call({ action: "move", x: 860, y: 620, modifiers: "shift" })
      expect(describeComputer((await s.call({ action: "up", rect: { x: 860, y: 620 } })).body, 200)).toMatch(/^Let go of the left button at 860,620/)
      expect(s.reads).toEqual([])
      // A button left down is let go by itself; a second down lets go of the first.
      await s.call({ action: "down", x: 5, y: 5, button: "middle" })
      await s.call({ action: "down", x: 7, y: 7 })
      await vi.advanceTimersByTimeAsync(MAX_DOWN_MS)
      expect(steps).toEqual(["down 620,480 left", "move 860,620 left shift", "up 860,620 left",
        "down 5,5 middle", "up 5,5 middle", "down 7,7 left", "up 7,7 left"])
    } finally { vi.useRealTimers() }
  })

  it("holds a key across clicks and drags, every mouse button, the full key map (#3457)", async () => {
    vi.useFakeTimers()
    try {
      const keySteps: string[] = []
      const keyStep = async (step: "down" | "up", keys: string) => { keySteps.push(`${step} ${keys}`); return { error: null } }
      const drags: string[] = []
      const desk = { drag: async (_f: unknown, _t: unknown, m?: string[], b?: string) => { drags.push(`${b} ${m?.join("+") ?? ""}`); return { error: null } } } as any
      const text = { zoom: async () => ({ via: null }), selected: async () => ({ text: null, role: "" }), typeHere: async () => ({ error: null }), under: async () => null }
      expect((await setup({ allow: true }).call({ action: "down", keys: "shift" })).status).toBe(501)
      const s = setup({ allow: true, keyStep, desk, text })
      expect((await s.call({ action: "up", keys: "shift" })).status).toBe(400)
      const d = await s.call({ action: "down", keys: "Shift" })
      expect(d.body).toMatchObject({ ok: true, keyStep: { step: "down", keys: "shift" } })
      expect(describeComputer(d.body, d.status)).toMatch(/^Holding shift/)
      // The held shift joins each click and drag; buttons past left and right.
      await s.call({ action: "click", x: 10, y: 10 })
      await s.call({ action: "click", x: 10, y: 10, button: "middle", modifiers: "cmd" })
      await s.call({ action: "click", x: 10, y: 10, button: "back" })
      await s.call({ action: "drag", x: 1, y: 1, toRect: { x: 9, y: 9 }, button: "right", confirmed: true })
      expect(s.pressed).toEqual(["click shift", "click cmd+shift middle", "click shift back"])
      expect(drags).toEqual(["right shift"])
      // Up with no point lets the key go; then clicks are plain again.
      expect(describeComputer((await s.call({ action: "up" })).body, 200)).toMatch(/^Let go of shift/)
      await s.call({ action: "click", x: 10, y: 10, button: "forward" })
      expect(s.pressed.at(-1)).toBe("click forward")
      expect((await s.call({ action: "drag", x: 1, y: 1, toRect: { x: 9, y: 9 }, button: "side", confirmed: true })).status).toBe(400)
      // A key left down is let go by itself; Enter down still needs the yes.
      await s.call({ action: "down", keys: "space" })
      await vi.advanceTimersByTimeAsync(MAX_DOWN_MS)
      expect((await s.call({ action: "down", keys: "return" })).status).toBe(409)
      expect(keySteps).toEqual(["down shift", "up shift", "down space", "up space"])
      // The keypad, the media row and lone modifiers reach the helper by name.
      for (const k of ["numpad 5", "Volume Up", "play", "caps lock", "cmd", "f19"]) await s.call({ action: "key", keys: k })
      expect(s.pressed.slice(-6)).toEqual(["key keypad5", "key volumeup", "key playpause", "key capslock", "key cmd", "key f19"])
    } finally { vi.useRealTimers() }
  })

  it("scroll until reads first, then a step at a time until the words show", async () => {
    let page = 0
    const pages = [["Intro"], ["Intro", "Setup"], ["Setup", "Pricing"]]
    const read = async () => ({ app: "Safari", window: "w", ocr: true,
      items: pages[Math.min(page, 2)].map((label, i) => ({ id: i, role: "OCRText", label, rect: { x: 10, y: 100 * i, width: 80, height: 20 } })) })
    const scrolled: string[] = []
    const s = setup({ read, scroll: async (t) => { scrolled.push(t); page++; return null } })
    const r = await s.call({ action: "scroll", text: "down 5", until: "pricing" })
    expect(r.body).toMatchObject({ ok: true, steps: 2, found: { label: "Pricing" } })
    expect(describeComputer(r.body, r.status)).toMatch(/^"Pricing" shows at .* after 2 scrolls down 5/)
    expect(scrolled).toEqual(["down 5", "down 5"])
    // Already in view: no scroll.
    expect((await s.call({ action: "scroll", until: "setup" })).body).toMatchObject({ steps: 0 })
    expect(scrolled).toHaveLength(2)
  })

  it("scroll until stops at the end of the page, or after its most steps", async () => {
    const still = setup({ scroll: async () => null })
    const r = await still.call({ action: "scroll", until: "Wallet" })
    expect(r.status).toBe(404)
    expect((r.body as any).error).toMatch(/stopped moving/)
    let n = 0
    const read = async () => ({ app: "Safari", window: "w", ocr: true, items: [{ id: 1, role: "OCRText", label: `row ${n}`, rect: { x: 0, y: 0, width: 9, height: 9 } }] })
    const moving = setup({ read, scroll: async () => { n++; return null } })
    const m = await moving.call({ action: "scroll", until: "Wallet" })
    expect(m.status).toBe(404)
    expect(n).toBe(12)
  })
})

describe("a yes to draft (#3819)", () => {
  const REFUSED = 'refusing to type: focus looks like a compose or send field (AXTextArea "Message Body"). Ask the person'
  const compose = (over: Parameters<typeof setup>[0] = {}) => {
    const drafts: unknown[] = []
    const answer = (draft: unknown) => { drafts.push(draft); return { error: draft ? null : REFUSED } }
    const s = setup({
      allow: true,
      read: async () => ({ ...TREE, items: [...TREE.items, { id: 5, role: "AXTextArea", label: "Message Body", rect: { x: 300, y: 300, width: 400, height: 200 } }] }),
      press: async (p) => (p.action === "type" ? answer(p.draft) : { error: null }),
      text: { zoom: async () => ({ via: null }), selected: async () => ({ text: null, role: "" }), under: async () => null, typeHere: async (_t, draft) => answer(draft) },
      ...over,
    })
    return { ...s, drafts }
  }

  for (const [where, body] of [["into a named field", { target: "Message Body" }], ["at the cursor", {}]] as const) {
    it(`${where}: reaches the helper only with confirmed`, async () => {
      const s = compose()
      const no = await s.call({ action: "type", text: "Hello", ...body })
      expect(no.status).toBe(502)
      expect(no.body).toMatchObject({ error: REFUSED })
      expect(no.body).not.toHaveProperty("effect")
      expect((await s.call({ action: "type", text: "Hello", ...body, confirmed: true })).body).toMatchObject({ ok: true })
      expect(s.drafts).toEqual([false, true])
    })
  }

  it("does not cover Send or Enter: each needs its own yes", async () => {
    const s = compose()
    await s.call({ action: "type", target: "Message Body", text: "Hello", confirmed: true })
    expect((await s.call({ action: "click", target: "Send" })).status).toBe(409)
    for (const keys of ["return", "cmd+return"]) expect((await s.call({ action: "key", keys })).status).toBe(409)
  })

  it("never presses Send by typing into it, also with a yes", async () => {
    const s = compose()
    const r = await s.call({ action: "type", target: "Send", text: "Hello", confirmed: true })
    expect(r.status).toBe(409)
    expect(s.drafts).toEqual([])
  })
})

describe("a Gmail draft goes in whole, or not at all (#3880)", () => {
  const FIELD = { role: "AXTextField", label: "Subject", app: "Chrome", ancestors: [] }
  const desk = (over: { under?: any; answer?: any; clock?: { t: number } } = {}) => {
    const into: unknown[] = []
    const state: ComputerState = {} as ComputerState
    const s = setup({
      allow: true, state, ...(over.clock ? { now: () => over.clock!.t } : {}),
      text: { zoom: async () => ({ via: null }), selected: async () => ({ text: null, role: "" }),
        under: async () => over.under === undefined ? FIELD : over.under,
        typeHere: async (_t, _d, at) => { into.push(at); return over.answer?.(into.length) ?? { error: null, field: "Subject" } } },
    })
    return { ...s, into, state }
  }
  const click = { action: "click", x: 700, y: 560 }

  it("opens a long link uncut, and shows it short", async () => {
    const link = `https://mail.example.com/?view=cm&body=${"word%0A".repeat(300)}`
    const s = setup()
    const r = await s.call({ action: "open", target: link })
    expect(s.pressed).toEqual([`open ${link}`])
    expect(describeComputer(r.body, r.status)).toContain(`the whole link, ${link.length} characters`)
  })

  it("refuses a target or text that is too long instead of cutting it", async () => {
    const s = desk()
    const t = await s.call({ action: "click", target: "a".repeat(301) })
    expect(t).toMatchObject({ status: 400, body: { error: expect.stringContaining("nothing was done") } })
    const x = await s.call({ action: "type", text: "a".repeat(2001) })
    expect(x).toMatchObject({ status: 400, body: { error: expect.stringContaining("nothing was typed") } })
    expect([s.into, s.pressed]).toEqual([[], []])
  })

  it("typing after a click on a field is checked against that field, once", async () => {
    const s = desk()
    const c = await s.call(click)
    expect(describeComputer(c.body, c.status)).toMatch(/^Clicked at 700,560, in the field "Subject"/)
    const r = await s.call({ action: "type", text: "hello there" })
    expect(describeComputer(r.body, r.status)).toMatch(/^Typed 11 characters where the cursor is, in "Subject"/)
    await s.call({ action: "type", text: "more" })
    expect(s.into).toEqual([{ x: 700, y: 560 }, undefined])
  })

  it("the owner's mouse moving in between changes nothing: the clicked place counts", async () => {
    const s = desk()
    await s.call(click)
    await s.call({ action: "point", rect: { x: 5, y: 5, width: 9, height: 9 } })
    await s.call({ action: "look" })
    await s.call({ action: "type", text: "hi" })
    expect(s.into).toEqual([{ x: 700, y: 560 }])
  })

  it("the cursor elsewhere: nothing typed, and a plain retry is checked again", async () => {
    const REFUSED = 'refusing to type: the cursor is in AXTextField "To", not in the field that was clicked, so nothing was typed.'
    const s = desk({ answer: () => ({ error: REFUSED }) })
    await s.call(click)
    for (let i = 0; i < 2; i++) {
      const r = await s.call({ action: "type", text: "hi" })
      expect(r.status).toBe(502)
      expect(r.body).toMatchObject({ error: REFUSED })
      expect(r.body).not.toHaveProperty("effect")
    }
    expect(s.into).toEqual([{ x: 700, y: 560 }, { x: 700, y: 560 }])
  })

  it("no check after a key, on a canvas, for another agent's click, or a minute later", async () => {
    const key = desk()
    await key.call(click); await key.call({ action: "key", keys: "tab" }); await key.call({ action: "type", text: "hi" })
    const canvas = desk({ under: { ...FIELD, role: "AXGroup" } })
    await canvas.call(click); await canvas.call({ action: "type", text: "hi" })
    const other = desk()
    await other.call(click); other.state.clicked!.agentId = "someone"; await other.call({ action: "type", text: "hi" })
    const clock = { t: 0 }, late = desk({ clock })
    await late.call(click); clock.t = 61_000; await late.call({ action: "type", text: "hi" })
    expect([key.into, canvas.into, other.into, late.into]).toEqual([[undefined], [undefined], [undefined], [undefined]])
  })

  it("an older helper that checked nothing says so", async () => {
    const s = desk({ answer: () => ({ error: null, unchecked: true }) })
    await s.call(click)
    expect((await s.call({ action: "type", text: "hi" })).body).toMatchObject({ ok: true, note: expect.stringContaining("agentx desktop install") })
  })

  it("line breaks reach the helper as written once the person said yes", async () => {
    const typed: string[] = []
    const s = setup({ allow: true, text: { zoom: async () => ({ via: null }), selected: async () => ({ text: null, role: "" }), under: async () => null,
      typeHere: async (t, draft) => { typed.push(`${draft}:${t}`); return { error: null, field: "Message Body" } } } })
    await s.call({ action: "type", text: "Hello,\n\nBye", confirmed: true })
    expect(typed).toEqual(["true:Hello,\n\nBye"])
  })

  it("look and a missing target say when the words could not be read", async () => {
    const s = setup({ allow: true, sleep: async () => {}, read: async ({ ocr }) => ({ ...TREE, ...(ocr ? { ocrLate: true } : {}) }) })
    const look = await s.call({ action: "look", ocr: true })
    expect(describeComputer(look.body, look.status)).toContain("could not be read in time")
    expect((await s.call({ action: "click", target: "Wallet" })).body).toMatchObject({ error: expect.stringContaining("could not be read in time") })
  })
})

describe("typed text is read back (#3612 case 5)", () => {
  const text = (field: () => Promise<string | null>, typed: string[] = []) => ({
    zoom: async () => ({ via: null }), selected: async () => ({ text: null, role: "" }), under: async () => null,
    typeHere: async (t: string) => { typed.push(t); return { error: null } }, field,
  })
  const sleep = async () => {}
  const withValue = (value?: string) => async (): Promise<ComputerScreen> =>
    ({ ...TREE, items: TREE.items.map((i) => (i.id === 2 && value !== undefined ? { ...i, value } : i)) })
  const into = { action: "type", target: "Search repositories", text: "agentx" }

  it("at the cursor: changed when the field shows it, on the second read too", async () => {
    const all = ["", "agen", "agentx"]
    const s = setup({ allow: true, sleep, text: text(async () => all.shift()!) })
    expect((await s.call({ action: "type", text: "agentx" })).body).toMatchObject({ ok: true, effect: "changed" })
  })

  it("at the cursor: not done when the field lacks it, typed once, its contents never logged", async () => {
    const typed: string[] = []
    const s = setup({ allow: true, sleep, text: text(async () => "private words", typed) })
    const r = await s.call({ action: "type", text: "agentx" })
    expect(r.status).not.toBe(200)
    expect(r.body).toMatchObject({ effect: "unknown", error: expect.stringContaining('The field reads "private words"') })
    expect(typed).toEqual(["agentx"])
    expect(s.log.join("\n")).not.toContain("private words")
  })

  it("says unknown, not done, when the field cannot be read", async () => {
    const s = setup({ allow: true, sleep, text: text(async () => null) })
    const r = await s.call({ action: "type", text: "agentx" })
    expect(r.body).toMatchObject({ ok: true, effect: "unknown", note: expect.stringContaining("look before") })
  })

  it("into a control: changed only when the words were not there before", async () => {
    const field = text(async () => "agentx")
    const run = async (value?: string) => (await setup({ allow: true, sleep, text: field, read: withValue(value) }).call(into)).body
    expect(await run("")).toMatchObject({ ok: true, effect: "changed" })
    expect(await run("agentx")).toMatchObject({ ok: true, effect: "unknown" })
    expect(await run()).toMatchObject({ ok: true, effect: "unknown" })
  })

  it("into a control: not done when the field lacks it", async () => {
    const s = setup({ allow: true, sleep, text: text(async () => "other"), read: withValue("") })
    expect((await s.call(into)).status).not.toBe(200)
    expect(s.pressed).toEqual(["type Search repositories agentx"])
  })

  it("look never hands out what a field holds", async () => {
    const r = await setup({ read: withValue("private words") }).call({ action: "look" })
    expect(JSON.stringify(r.body)).not.toContain("private words")
  })
})

describe("something in the way (#3612 case 7)", () => {
  const read = async (): Promise<ComputerScreen> => ({ ...TREE, dialog: "Save changes?" })
  it("a click that changed nothing names the open dialog and is not repeated", async () => {
    let presses = 0
    const s = setup({ allow: true, read, press: async () => { presses++; return { error: null, changed: false } } })
    const r = await s.call({ action: "click", target: "People" })
    expect(r.body).toMatchObject({ effect: "no change", error: expect.stringContaining('A dialog is open: "Save changes?"') })
    expect(presses).toBe(1)
  })

  it("so do a hold and a key burst", async () => {
    const s = setup({ allow: true, read, press: async () => ({ error: null, changed: false }) })
    for (const body of [{ action: "hold", keys: "right", seconds: 1 }, { action: "key", sequence: ["left", "up"] }]) {
      expect((await s.call(body)).body).toMatchObject({ error: expect.stringContaining('A dialog is open: "Save changes?"') })
    }
  })

  it("with no dialog, or a window that cannot be read, it still says nothing changed", async () => {
    let n = 0
    const s = setup({ allow: true, read: async () => { if (n++) throw new Error("no window"); return TREE }, press: async () => ({ error: null, changed: false }) })
    expect((await s.call({ action: "click", target: "People" })).body).toMatchObject({ effect: "no change", source: "tree", error: expect.stringContaining("Something may be in the way") })
  })
})

describe("a refused click (#3612 case 8)", () => {
  const REFUSED = "refusing to click: the control there is \"Banner\""
  const words = (label: string, x: number, y: number) => ({ id: 20, role: "OCRText", label, rect: { x, y, width: 60, height: 20 } })
  function refusing(ocr: ReturnType<typeof words> | null, o: { error?: string; dialog?: string; second?: string; target?: string } = {}) {
    const at: string[] = []
    const s = setup({
      allow: true,
      read: async ({ ocr: o2 }) => ({ ...TREE, dialog: o.dialog ?? null, ocr: o2, items: o2 && ocr ? [...TREE.items, ocr] : TREE.items }),
      press: async (p) => {
        if (p.action !== "click") return { error: null }
        at.push(`${p.role} ${p.rect.x},${p.rect.y}`)
        return at.length === 1 ? { error: o.error ?? REFUSED } : { error: o.second ?? null, changed: true, via: "pointer" }
      },
    })
    return { at, ...s, click: () => s.call({ action: "click", target: o.target ?? "People" }) }
  }

  it("tries the words on the window once, elsewhere, and says which way worked", async () => {
    const s = refusing(words("People", 100, 300))
    const r = await s.click()
    expect(r.body).toMatchObject({ ok: true, effect: "changed", source: "ocr", via: "pointer", clicked: { rect: { x: 100, y: 300 } } })
    expect(s.at).toEqual(["AXLink 100,200", "OCRText 100,300"])
    expect(describeComputer(r.body, 200)).toContain("clicked with the pointer")
  })

  it("never at the same place, nor when the words are not there", async () => {
    for (const w of [words("People", 101, 201), null]) {
      const s = refusing(w)
      const r = await s.click()
      expect(r.body).toMatchObject({ error: expect.stringContaining("Nothing was pressed") })
      expect(s.at).toHaveLength(1)
    }
  })

  it("never with a dialog open", async () => {
    const s = refusing(words("People", 100, 300), { dialog: "Save changes?" })
    expect((await s.click()).body).toMatchObject({ error: expect.stringContaining('A dialog is open: "Save changes?"') })
    expect(s.at).toHaveLength(1)
  })

  it("never after an error that may have come after the press", async () => {
    const s = refusing(words("People", 100, 300), { error: "the helper timed out" })
    expect((await s.click()).body).toMatchObject({ error: expect.stringContaining("timed out") })
    expect(s.at).toHaveLength(1)
  })

  it("never on words that need a yes first", async () => {
    const s = refusing(words("Delete People", 100, 300))
    expect((await s.click()).status).not.toBe(200)
    expect(s.at).toHaveLength(1)
  })

  it("gives both reasons when the words are refused too", async () => {
    const s = refusing(words("People", 100, 300), { second: "refusing to click: nothing there" })
    expect((await s.click()).body).toMatchObject({ error: expect.stringMatching(/Banner.*nothing there/) })
    expect(s.at).toHaveLength(2)
  })
})

describe("an icon with no name (#3806)", () => {
  const STAR = { name: "star", confidence: 0.93, rect: { x: 300, y: 50, width: 20, height: 20 } }
  const setupIcons = (icons: Array<typeof STAR>, over: { hit?: Record<string, unknown> | null; excluded?: string[]; app?: string } = {}) => {
    const asked: string[][] = []
    const steps: any[] = []
    const s = setup({
      allow: true,
      excludedApps: () => over.excluded ?? ["Vault"],
      icons: async (refuse) => { asked.push(refuse); return { app: over.app ?? "Safari", icons, error: null } },
      text: { under: async () => over.hit === null ? null : { role: "AXGroup", label: "", app: "Safari", ancestors: [], ...over.hit } } as any,
      press: async (step) => { steps.push(step); return { error: null } },
    })
    return { ...s, asked, steps }
  }

  it("is found by its picture, marked as a guess, and pressed at its place", async () => {
    const s = setupIcons([STAR])
    const r = await s.call({ action: "click", target: "the star" })
    expect(r.body).toMatchObject({ ok: true, source: "icon", clicked: { label: "star", guessed: 0.93, rect: STAR.rect } })
    // The helper checks what the app says is there, not the guessed name.
    expect(s.steps).toEqual([expect.objectContaining({ rect: STAR.rect, label: "", role: "AXGroup" })])
    expect(describeComputer(r.body, 200)).toContain("a guess from the icon's picture, 93% sure")
  })

  it("is never looked for when the control has a name, or the words mean no icon", async () => {
    const s = setupIcons([STAR])
    await s.call({ action: "click", target: "People" })
    await s.call({ action: "click", target: "Pinned repositories" })
    await s.call({ action: "click", target: "Archive all" })
    expect(s.asked).toEqual([])
  })

  it("asks instead of pressing when unsure or when two look alike", async () => {
    const other = { ...STAR, confidence: 0.6, rect: { x: 500, y: 50, width: 20, height: 20 } }
    for (const icons of [[other], [STAR, other]]) {
      const s = setupIcons(icons)
      const r = await s.call({ action: "click", target: "the star" })
      expect(r.status).not.toBe(200)
      expect((r.body as any).error).toMatch(/guesses, so nothing was pressed: ask the person/)
      expect(s.steps).toEqual([])
    }
    // The person chose one: that one, though it is the less sure.
    const s = setupIcons([STAR, other])
    expect((await s.call({ action: "click", target: "the star", rect: other.rect })).body).toMatchObject({ ok: true, clicked: { rect: other.rect } })
  })

  it("presses nothing it cannot check, that is covered, or that is text", async () => {
    for (const hit of [null, { app: "Notes" }, { role: "AXStaticText", label: "Total" }]) {
      const s = setupIcons([STAR], { hit })
      expect((await s.call({ action: "click", target: "the star" })).status).not.toBe(200)
      expect(s.steps).toEqual([])
    }
  })

  it("needs the same yes as a named control that sends, deletes or closes", async () => {
    const is = (name: string) => [{ ...STAR, name }]
    for (const [target, icons, hit] of [
      ["the paper plane", is("send"), {}], ["the trash can", is("trash"), {}], ["the star", is("star"), { role: "AXButton", label: "Send" }],
      ["the x", is("close"), {}], ["the star", is("star"), { role: "AXButton", label: "Close tab" }],
    ] as const) {
      const s = setupIcons(icons as any, { hit })
      expect((await s.call({ action: "click", target })).status, target).not.toBe(200)
      expect(s.steps, target).toEqual([])
    }
  })

  it("never reads a private app, and stops if one came to the front", async () => {
    const s = setupIcons([STAR], { app: "Vault" })
    const r = await s.call({ action: "click", target: "the star" })
    expect(s.asked[0]).toEqual(["Notes", "Messages", "Mail", "Vault"])
    expect(r.status).not.toBe(200)
    expect(s.steps).toEqual([])
  })

  it("a look lists what it may be, as a guess", async () => {
    const s = setupIcons([STAR])
    const r = await s.call({ action: "look", target: "the star", ocr: true })
    expect(r.body).toMatchObject({ matches: [], guesses: [{ label: "star", confidence: 0.93, rect: STAR.rect }] })
    expect(describeComputer(r.body, 200)).toContain("Guess from its picture: star icon, 93% sure")
  })
})
