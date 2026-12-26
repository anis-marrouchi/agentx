import { describe, it, expect } from "vitest"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { describeComputer, handleComputer, type AppDeps, type ComputerDeps, type DeskDeps } from "../src/daemon/computer-api"
import { macAppBehind, macAppVerb, macInstalledApps, macWindowVerb, resolveApp, resolveProfile } from "../src/computer-use/apps"
import type { Presence } from "../src/voice/presence"

const INSTALLED = ["Adobe Photoshop 2025", "ChatGPT", "DaVinci Resolve", "Freeform", "Google Chrome", "Google Chrome Canary", "Photo Booth", "Safari", "1Password"]

function setup(over: { allow?: boolean; apps?: AppDeps | null; fail?: string } = {}) {
  const ran: string[] = []
  const pointer: Presence = { moveTo() {}, say() {}, clear() {}, park() {}, close() {} }
  let clock = 0
  const apps: AppDeps = {
    installed: () => INSTALLED,
    profiles: () => [{ dir: "Default", name: "Personal" }, { dir: "Profile 2", name: "Work" }],
    run: async (app, verb, o) => { clock += 120; ran.push([verb, app, o.profile, o.target].filter(Boolean).join(" ")); return over.fail ?? null },
  }
  const deps: ComputerDeps = {
    isRunningTurn: (id, p) => id === "coder-agent" && p.taskId === "t1",
    allowActions: () => over.allow ?? true,
    floorHeldByOther: () => null,
    pointer: () => pointer,
    read: async () => ({ app: "Safari", window: "", ocr: false, items: [] }),
    scroll: async () => null,
    open: async (t) => ({ opened: t, error: null }),
    press: async () => ({ error: null }),
    log: () => {},
    now: () => clock,
    ...(over.apps === null ? {} : { apps: over.apps ?? apps }),
  }
  const call = (body: Record<string, unknown>) => handleComputer(deps, "POST", { agentId: "coder-agent", action: "app", ...body }, { taskId: "t1" })
  return { call, ran }
}

describe("resolveApp (#3413)", () => {
  it("an exact name in any case", () => {
    expect(resolveApp("freeform", INSTALLED)).toEqual({ app: "Freeform" })
  })
  it("the one app whose name holds the spoken words", () => {
    expect(resolveApp("photoshop", INSTALLED)).toEqual({ app: "Adobe Photoshop 2025" })
    expect(resolveApp("resolve", INSTALLED)).toEqual({ app: "DaVinci Resolve" })
  })
  it("several apps hold the words: the matches, never a guess", () => {
    expect(resolveApp("chrome", INSTALLED)).toEqual({ near: ["Google Chrome", "Google Chrome Canary"] })
  })
  it("a misheard name: close matches only", () => {
    expect(resolveApp("photoshap", INSTALLED)).toEqual({ near: ["Adobe Photoshop 2025"] })
    expect(resolveApp("excel", INSTALLED)).toEqual({ near: [] })
  })
  it("a Chrome profile by its shown name or folder", () => {
    const ps = [{ dir: "Default", name: "Personal" }, { dir: "Profile 2", name: "Work" }]
    expect(resolveProfile("work", ps)).toEqual({ dir: "Profile 2" })
    expect(resolveProfile("Default", ps)).toEqual({ dir: "Default" })
    expect(resolveProfile("school", ps)).toEqual({ names: ["Personal", "Work"] })
  })
  it("lists apps in the folders and one level of subfolders", () => {
    const d = mkdtempSync(join(tmpdir(), "apps-"))
    try {
      mkdirSync(join(d, "Freeform.app"))
      mkdirSync(join(d, "Adobe Photoshop 2025", "Adobe Photoshop 2025.app"), { recursive: true })
      writeFileSync(join(d, "notes.txt"), "")
      expect(macInstalledApps([d, join(d, "missing")])).toEqual(["Adobe Photoshop 2025", "Freeform"])
    } finally { rmSync(d, { recursive: true, force: true }) }
  })
})

describe("POST /computer action app (#3413)", () => {
  it("opens an app by name and reports its ms", async () => {
    const s = setup()
    const r = await s.call({ app: "photoshop" })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, app: "Adobe Photoshop 2025", did: "open", ms: { appMs: 120 } })
    expect(s.ran).toEqual(["open Adobe Photoshop 2025"])
    expect(describeComputer(r.body, 200)).toMatch(/^Adobe Photoshop 2025: opened \(resolve 0 ms, app 120 ms, total 120 ms\)\.$/)
  })

  it("focus, minimize, restore, fullscreen and hide by name", async () => {
    const s = setup()
    for (const d of ["focus", "minimize", "restore", "fullscreen", "hide"]) expect((await s.call({ app: "Freeform", do: d })).status).toBe(200)
    expect(s.ran).toEqual(["focus Freeform", "minimize Freeform", "restore Freeform", "fullscreen Freeform", "hide Freeform"])
  })

  it("minimize answers what the app verb read back, with no window list around it (#3476)", async () => {
    const win = (minimized: boolean) => ({ app: "Freeform", index: 1, title: "Board", rect: { x: 0, y: 0, width: 800, height: 600 }, minimized })
    const titles: (string | undefined)[] = []
    const apps: AppDeps = {
      installed: () => INSTALLED,
      profiles: () => [],
      run: async (_a, _v, o) => { titles.push(o.title); return null },
    }
    const deps = (desk: Partial<DeskDeps>): ComputerDeps => ({
      isRunningTurn: () => true, allowActions: () => true, floorHeldByOther: () => null,
      pointer: () => ({ moveTo() {}, say() {}, clear() {}, park() {}, close() {} }),
      read: async () => ({ app: "Safari", window: "", ocr: false, items: [] }),
      scroll: async () => null, open: async (t) => ({ opened: t, error: null }), press: async () => ({ error: null }),
      log: () => {}, apps, desk: desk as DeskDeps,
    })
    const call = (d: ComputerDeps, body: Record<string, unknown>) =>
      handleComputer(d, "POST", { agentId: "coder-agent", action: "app", app: "Freeform", do: "minimize", ...body }, { taskId: "t1" })

    let lists = 0
    const leaves = deps({ windows: async () => { lists++; return [win(false), win(false)] } })
    const r = await call(leaves, { title: "Board" })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ ok: true, did: "minimize", title: "Board" })
    expect(titles).toEqual(["Board"])
    expect(lists).toBe(0)

    expect((await call(leaves, { do: "open", title: "Board" })).status).toBe(400)
  })

  it("close is done only after the named window is seen gone; two matches asks which one (#3779)", async () => {
    const mkWin = (index: number, title: string, minimized = false) => ({
      app: "Google Chrome", index, title, rect: { x: 0, y: 0, width: 1000, height: 700 }, minimized,
    })
    const ran: Array<{ app: string; verb: string; title?: string }> = []
    const makeDeps = (windowsSeq: Array<Array<ReturnType<typeof mkWin>>>): ComputerDeps => {
      let step = 0
      return {
        isRunningTurn: () => true,
        allowActions: () => true,
        floorHeldByOther: () => null,
        pointer: () => ({ moveTo() {}, say() {}, clear() {}, park() {}, close() {} }),
        read: async () => ({ app: "Google Chrome", window: "", ocr: false, items: [] }),
        scroll: async () => null,
        open: async (t) => ({ opened: t, error: null }),
        press: async () => ({ error: null }),
        log: () => {},
        apps: {
          installed: () => INSTALLED,
          profiles: () => [],
          run: async (app, verb, o) => { ran.push({ app, verb, title: o.title }); return null },
        },
        desk: {
          windows: async () => windowsSeq[Math.min(step++, windowsSeq.length - 1)]!,
        } as unknown as DeskDeps,
      }
    }
    const close = (d: ComputerDeps, body: Record<string, unknown>) =>
      handleComputer(d, "POST", { agentId: "coder-agent", action: "app", app: "Google Chrome", do: "close", ...body }, { taskId: "t1" })

    // Two matching "to do" windows: refuses (409) and asks which one; nothing closed!
    const two = makeDeps([[
      mkWin(1, "Todo Walkthrough — saved page"),
      mkWin(2, "Todo App — 127.0.0.1:3000"),
    ]])
    const ambig = await close(two, { title: "Todo" })
    expect(ambig.status).toBe(409)
    expect((ambig.body as any).error).toContain("Todo Walkthrough — saved page")
    expect((ambig.body as any).error).toContain("Todo App — 127.0.0.1:3000")
    expect((ambig.body as any).error).toMatch(/Ask the person which one/)
    expect(ran).toEqual([])

    // App claimed close succeeded, but the named window is STILL open: refused (502)!
    const staysOpen = makeDeps([
      [mkWin(1, "Todo Walkthrough — saved page"), mkWin(2, "Todo App — 127.0.0.1:3000")],
      [mkWin(1, "Todo Walkthrough — saved page"), mkWin(2, "Todo App — 127.0.0.1:3000")],
    ])
    const stillThere = await close(staysOpen, { title: "127.0.0.1:3000" })
    expect(stillThere.status).toBe(502)
    expect((stillThere.body as any).error).toBe('Google Chrome was not closed: its window "Todo App — 127.0.0.1:3000" is still open.')

    // Named window is actually seen gone after close: succeeds (200)!
    ran.length = 0
    const closesCleanly = makeDeps([
      [mkWin(1, "Todo Walkthrough — saved page"), mkWin(2, "Todo App — 127.0.0.1:3000")],
      [mkWin(1, "Todo Walkthrough — saved page")],
    ])
    const ok = await close(closesCleanly, { title: "127.0.0.1:3000" })
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ ok: true, app: "Google Chrome", did: "close", closed: "Todo App — 127.0.0.1:3000" })
    expect(describeComputer(ok.body, 200)).toMatch(/^Google Chrome: closed/)
    expect(ran).toEqual([{ app: "Google Chrome", verb: "close", title: "127.0.0.1:3000" }])

    // Exact title picks uniquely even when another window contains it as a substring.
    ran.length = 0
    const exactMatch = makeDeps([
      [mkWin(1, "Todo"), mkWin(2, "Todo Walkthrough")],
      [mkWin(1, "Todo Walkthrough")],
    ])
    const exactOk = await close(exactMatch, { title: "Todo" })
    expect(exactOk.status).toBe(200)
    expect(exactOk.body).toMatchObject({ ok: true, closed: "Todo" })

    // No matching open window: 404.
    const missing = makeDeps([[mkWin(1, "Other Window")]])
    expect((await close(missing, { title: "Todo" })).status).toBe(404)
  })

  it("an unknown or unsure name is refused with its close matches, nothing done", async () => {
    const s = setup()
    const r = await s.call({ app: "chrome" })
    expect(r.status).toBe(404)
    expect((r.body as any).error).toMatch(/Close matches: Google Chrome, Google Chrome Canary/)
    expect((await s.call({ app: "excel" })).status).toBe(404)
    expect(s.ran).toEqual([])
  })

  it("needs allowed actions", async () => {
    const s = setup({ allow: false })
    expect((await s.call({ app: "Freeform" })).status).toBe(403)
    expect(s.ran).toEqual([])
  })

  it("quit needs the owner's yes", async () => {
    const s = setup()
    const r = await s.call({ app: "Freeform", do: "quit" })
    expect(r.status).toBe(409)
    expect((r.body as any).error).toMatch(/confirmed: true/)
    expect((await s.call({ app: "Freeform", do: "quit", confirmed: true })).status).toBe(200)
    expect(s.ran).toEqual(["quit Freeform"])
  })

  it("opens a file or address in the named app", async () => {
    const s = setup()
    const d = mkdtempSync(join(tmpdir(), "open-in-"))
    try {
      const f = join(d, "photo.png")
      writeFileSync(f, "")
      const r = await s.call({ app: "photoshop", target: f })
      expect(r.status).toBe(200)
      expect(s.ran[0]).toMatch(/^open Adobe Photoshop 2025 .*photo\.png$/)
      expect((await s.call({ app: "Safari", target: "example.com" })).body).toMatchObject({ opened: "https://example.com/" })
      expect((await s.call({ app: "Safari", target: "javascript:alert(1)" })).status).toBe(400)
      expect((await s.call({ app: "Freeform", do: "hide", target: f })).status).toBe(400)
    } finally { rmSync(d, { recursive: true, force: true }) }
  })

  it("Chrome in a named profile; other apps have none", async () => {
    const s = setup()
    const r = await s.call({ app: "Google Chrome", profile: "work", target: "example.com" })
    expect(r.status).toBe(200)
    expect(s.ran).toEqual(["open Google Chrome Profile 2 https://example.com/"])
    expect(describeComputer(r.body, 200)).toMatch(/in profile work/)
    expect((await s.call({ app: "Google Chrome", profile: "school" })).body).toMatchObject({ error: expect.stringMatching(/Its profiles: Personal, Work/) })
    expect((await s.call({ app: "Safari", profile: "work" })).status).toBe(400)
  })

  it("an excluded app is left alone", async () => {
    const s = setup()
    expect((await s.call({ app: "1Password" })).status).toBe(403)
    expect(s.ran).toEqual([])
  })

  it("a failed run says why; no app support says so", async () => {
    expect((await setup({ fail: "Freeform has no window open." }).call({ app: "Freeform", do: "minimize" })).body)
      .toMatchObject({ ok: false, error: "Freeform was not minimized: Freeform has no window open." })
    expect((await setup({ apps: null }).call({ app: "Freeform" })).status).toBe(501)
    expect((await setup().call({ app: "Freeform", do: "explode" })).status).toBe(400)
  })
})

it("macAppBehind asks the warm helper; no app behind is null (#3633)", async () => {
  const sent: string[][] = []
  const says = (behind: string) => async (argv: string[]) => { sent.push(argv); return { error: null, out: { ok: true, app: "AgentX", behind } } }
  expect(await macAppBehind("AgentX", says("Google Chrome"))).toBe("Google Chrome")
  expect(await macAppBehind("AgentX", says(""))).toBeNull()
  expect(sent[0]).toEqual(["front", "--skip", "AgentX"])
})

describe("macAppVerb takes the warm helper", () => {
  it("minimize and full screen go to the helper, and its refusal is the answer", async () => {
    const sent: string[] = []
    const windowVerb = async (app: string, verb: string) => { sent.push(`${verb} ${app}`); return verb === "fullscreen" ? "no" : null }
    expect(await macAppVerb("AgentX", "minimize", {}, windowVerb)).toBeNull()
    expect(await macAppVerb("AgentX", "fullscreen", {}, windowVerb)).toBe("no")
    expect(sent).toEqual(["minimize AgentX", "fullscreen AgentX"])
  })

  it("a title does not go to the helper, which takes only the front window", async () => {
    const sent: string[] = []
    await macAppVerb("No Such App 3597", "minimize", { title: "Board" }, async (app) => { sent.push(app); return null })
    expect(sent).toEqual([])
  })
})

describe("macWindowVerb through the warm helper (#3597)", () => {
  function helper(error: string | null) {
    const sent: string[][] = []
    return { sent, h: { path: "/helper", call: async (argv: string[]) => { sent.push(argv); return { error, out: {} } } } }
  }

  it("sends the verb and app to the helper; done is null", async () => {
    const { sent, h } = helper(null)
    expect(await macWindowVerb("Google Chrome", "minimize", h)).toBeNull()
    expect(sent).toEqual([["window", "minimize", "--app", "Google Chrome"]])
  })

  it("the helper's refusal is the answer, with no second try", async () => {
    const { sent, h } = helper('its window "AgentX orb" cannot be minimized.')
    expect(await macWindowVerb("AgentX", "minimize", h)).toBe('its window "AgentX orb" cannot be minimized.')
    expect(sent).toHaveLength(1)
  })

  it("an older helper without the verb goes to osascript", async () => {
    for (const old of ['unknown verb "window" — expected read, screens', 'serve answers key, click and point; run "window" on its own']) {
      const { h } = helper(old)
      expect(await macWindowVerb("No Such App 3597", "maximize", h)).not.toBe(old)
    }
  })
})
