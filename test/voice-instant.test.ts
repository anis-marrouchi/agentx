import { describe, it, expect } from "vitest"
import { mkdirSync, mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { careful, findApp, instantCommand } from "../src/voice/instant"
import { LiveTeach, type TeachDeps } from "../src/voice/live-teach"
import { NO_POINTER } from "../src/voice/presence"
import { Channel, type LineModel } from "../src/voice/talk-model"

const apps = (name: string) => (["Safari", "Messages", "Notes"].find((a) => a.toLowerCase() === (name === "سفاري" ? "safari" : name)) ?? null)

describe("instantCommand (#3382)", () => {
  it.each([
    ["scroll down", { kind: "scroll", text: "down 8" }],
    ["Scroll up 3, please.", { kind: "scroll", text: "up 3" }],
    ["descends", { kind: "scroll", text: "down 8" }],
    ["انزل", { kind: "scroll", text: "down 8" }],
    ["طلع لفوق", { kind: "scroll", text: "up 8" }],
    ["go back", { kind: "key", keys: "cmd+[" }],
    ["reviens s'il te plaît", { kind: "key", keys: "cmd+[" }],
    ["ارجع عافاك", { kind: "key", keys: "cmd+[" }],
    ["next tab", { kind: "key", keys: "ctrl+tab" }],
    ["onglet précédent", { kind: "key", keys: "ctrl+shift+tab" }],
    ["new tab", { kind: "key", keys: "cmd+t" }],
    ["refresh the page", { kind: "key", keys: "cmd+r" }],
    ["zoom in", { kind: "key", keys: "cmd+=" }],
    // #3597, live-aa1894bc: these ran as whole agent tasks.
    ["Zoom into this.", { kind: "key", keys: "cmd+=" }],
    ["Okay, let's give it a try. Zoom in.", { kind: "key", keys: "cmd+=" }],
    ["do a zoom in to the current page", { kind: "key", keys: "cmd+=" }],
    ["zoom out of this page", { kind: "key", keys: "cmd+-" }],
    ["Reset the zoom.", { kind: "key", keys: "cmd+0" }],
    ["Okay, just zoom, reset the zoom.", { kind: "key", keys: "cmd+0" }],
    ["back to normal size", { kind: "key", keys: "cmd+0" }],
    ["réinitialise le zoom", { kind: "key", keys: "cmd+0" }],
    ["First tab.", { kind: "key", keys: "cmd+1" }],
    ["go to the first tab", { kind: "key", keys: "cmd+1" }],
    ["Okay, switch tab to the very first one.", { kind: "key", keys: "cmd+1" }],
    ["Switch tab to the very first one, Google Analytics.", { kind: "key", keys: "cmd+1" }],
    ["premier onglet", { kind: "key", keys: "cmd+1" }],
    ["press left", { kind: "key", keys: "left" }],
    ["Press the up arrow key.", { kind: "key", keys: "up" }],
    ["swipe down", { kind: "key", keys: "down" }],
    ["right arrow", { kind: "key", keys: "right" }],
    ["move left", { kind: "key", keys: "left" }],
    ["left", { kind: "key", keys: "left" }],
    ["Down.", { kind: "key", keys: "down" }],
    ["up", { kind: "key", keys: "up" }],
    ["go right", { kind: "key", keys: "right" }],
    ["move down", { kind: "scroll", text: "down 8" }],
    ["move up", { kind: "scroll", text: "up 8" }],
    ["appuie sur la flèche de gauche", { kind: "key", keys: "left" }],
    ["open github.com", { kind: "open", target: "github.com" }],
    ["ouvre Safari", { kind: "app", name: "Safari" }],
    ["افتح سفاري", { kind: "app", name: "Safari" }],
    ["open the messages app", { kind: "app", name: "Messages" }],
    ["stop", { kind: "stop" }],
    // #3476 live-8837b613: Anis's own words.
    ["Now, I want you to just uh uh minimize the current window I have open in front of me.", { kind: "window", verb: "minimize" }],
    ["minimize this window", { kind: "window", verb: "minimize" }],
    ["Can you minimize it?", { kind: "window", verb: "minimize" }],
    ["réduis la fenêtre", { kind: "window", verb: "minimize" }],
    ["close this window", { kind: "window", verb: "close" }],
    ["could you close the current window", { kind: "window", verb: "close" }],
    ["ferme la fenêtre", { kind: "window", verb: "close" }],
    ["make it full screen", { kind: "window", verb: "fullscreen" }],
    ["full screen", { kind: "window", verb: "fullscreen" }],
    ["mets en plein écran", { kind: "window", verb: "fullscreen" }],
    ["could you scroll down", { kind: "scroll", text: "down 8" }],
    ["switch to Safari", { kind: "app", name: "Safari" }],
    // #3476 live-4713c99f: acknowledgements, "let's" and a hedge around it.
    ["Okay, great. Okay, let's minimize this window probably.", { kind: "window", verb: "minimize" }],
    ["Alright, close this window then.", { kind: "window", verb: "close" }],
    ["Yeah, go ahead and scroll down please.", { kind: "scroll", text: "down 8" }],
    ["right arrow", { kind: "key", keys: "right" }],
    ["arrête", { kind: "stop" }],
    ["بركة", { kind: "stop" }],
    // #3476 live-25cfd3e1: Anis's own words, the claim guard took each of them.
    ["Stop, stop, stop, stop, stop.", { kind: "stop" }],
    ["Okay, minimize also the Safari window.", { kind: "window", verb: "minimize", app: "Safari" }],
    ["close the Notes window", { kind: "window", verb: "close", app: "Notes" }],
    ["Fine, okay, scroll on the X down, scroll down. Slowly", { kind: "scroll", text: "down 3" }],
    ["Okay, scroll back on top, scroll back a little bit on top back.", { kind: "key", keys: "cmd+up" }],
    ["Scroll back.", { kind: "scroll", text: "up 8" }],
    ["scroll down a little bit", { kind: "scroll", text: "down 3" }],
    ["Minimize the window?", { kind: "window", verb: "minimize" }],
    // Type and click (#3476): typed words keep their case, as said.
    ["Type Hello World.", { kind: "type", text: "Hello World" }],
    ["Okay, can you type see you at 5 please", { kind: "type", text: "see you at 5" }],
    ["écris Bonjour", { kind: "type", text: "Bonjour" }],
    ["click Send", { kind: "click", target: "send" }],
    ["Can you click on the Reply button?", { kind: "click", target: "reply" }],
    ["press Sign in", { kind: "click", target: "sign in" }],
    ["clique sur Envoyer", { kind: "click", target: "envoyer" }],
    // #3597: page steps, maximize, keys by name, editing.
    ["Keep scrolling.", { kind: "scroll", text: "down 8" }],
    ["keep on scrolling down", { kind: "scroll", text: "down 8" }],
    ["continue scrolling up please", { kind: "scroll", text: "up 8" }],
    ["continue à défiler", { kind: "scroll", text: "down 8" }],
    ["scroll down slowly", { kind: "scroll", text: "down 3" }],
    ["Scroll up a bit, please.", { kind: "scroll", text: "up 3" }],
    ["scroll down a page", { kind: "scroll", text: "down 25" }],
    ["scroll up by one screen", { kind: "scroll", text: "up 25" }],
    ["scroll to the bottom", { kind: "key", keys: "cmd+down" }],
    ["scroll all the way up", { kind: "key", keys: "cmd+up" }],
    ["jump to the very top", { kind: "key", keys: "cmd+up" }],
    ["maximize the window", { kind: "window", verb: "maximize" }],
    ["Can you maximize it?", { kind: "window", verb: "maximize" }],
    ["press command shift 4", { kind: "key", keys: "cmd+shift+4" }],
    ["hit control plus c", { kind: "key", keys: "ctrl+c" }],
    ["press option tab", { kind: "key", keys: "alt+tab" }],
    ["press escape", { kind: "key", keys: "escape" }],
    ["press page down", { kind: "key", keys: "pagedown" }],
    ["select all", { kind: "key", keys: "cmd+a" }],
    ["copy", { kind: "key", keys: "cmd+c" }],
    ["copy that", { kind: "key", keys: "cmd+c" }],
    ["paste it here", { kind: "key", keys: "cmd+v" }],
    ["undo", { kind: "key", keys: "cmd+z" }],
    ["redo", { kind: "key", keys: "cmd+shift+z" }],
    ["Copy. Copy.", { kind: "key", keys: "cmd+c" }],
  ])("%s", (said, want) => {
    expect(instantCommand(said, apps)).toMatchObject(want)
  })

  it.each([
    "scroll down to the pricing table and click buy",
    "go back to the inbox and reply to Sam",
    "open the report I sent yesterday",
    "open Photoshop", // not installed
    "what is on my screen",
    "back up my files",
    "close everything",
    "close the tab and the window",
    "minimize the window and open Safari",
    "don't minimize this window",
    "Okay, great.",
    "type a reply to Sam saying I'm late",
    "type my address",
    "type hello in the search box",
    "type one two three four five six seven eight nine ten eleven twelve thirteen",
    "click here",
    "press enter",
    // #3597: keys that submit or delete stay with the planner, and two different keys too.
    "press command enter",
    "press command delete",
    "copy the file to my desktop",
    "Select all, copy.",
    "zoom in on the chart",
    "zoom in, then reset the zoom",
    "zoom",
    "reset the password",
    "let's give it a try",
    "close the first tab",
    "first tab, please summarize it",
    "open the first tab and read it to me",
    "click the second link and then scroll down",
    // #3476: clauses of different commands, or an app that is not installed.
    "scroll down, click Buy",
    "Scroll, scroll a little bit... back...",
    "Forget that, pause the video, can you just open that?",
    "close safari", // a named app closes only with "window"
    "minimize the Telegram window",
    "",
  ])("leaves a task to the planner: %s", (said) => {
    expect(instantCommand(said, apps)).toBeNull()
  })

  it("finds an installed app by name, any case, never by a path", () => {
    const dir = mkdtempSync(join(tmpdir(), "instant-apps-"))
    try {
      mkdirSync(join(dir, "AgentX.app"))
      mkdirSync(join(dir, "WhatsApp.app"))
      mkdirSync(join(dir, "Safari.app"))
      mkdirSync(join(dir, "Notes.app"))
      mkdirSync(join(dir, "Google Chrome.app"))
      mkdirSync(join(dir, "Google Chrome Canary.app"))
      mkdirSync(join(dir, "Adobe Photoshop 2025", "Adobe Photoshop 2025.app"), { recursive: true })
      // #3778: on a case-insensitive Mac disk, spoken lowercase must still return the real bundle name.
      expect(findApp("agentx", [dir])).toBe("AgentX")
      expect(findApp("whatsapp", [dir])).toBe("WhatsApp")
      expect(findApp("safari", [dir])).toBe("Safari")
      expect(findApp("Notes", [dir])).toBe("Notes")
      expect(findApp("واتساب", [dir])).toBe("WhatsApp")
      expect(findApp("adobe photoshop 2025", [dir])).toBe("Adobe Photoshop 2025")
      expect(findApp("photoshop", [dir])).toBeNull()
      expect(findApp("chrome", [dir])).toBeNull()
      expect(findApp("../Safari", [dir])).toBeNull()
      expect(findApp("Excel", [dir])).toBeNull()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it("#3778: open / go to / start requires the exact app name (any case, on-disk spelling); partial names go to the agent", () => {
    const installed = ["AgentX", "WhatsApp", "Font Book", "Time Machine", "Activity Monitor", "Google Chrome"]
    expect(instantCommand("go to the book", installed)).toBeNull()
    expect(instantCommand("open the time", installed)).toBeNull()
    expect(instantCommand("open the monitor", installed)).toBeNull()
    expect(instantCommand("start chrome", installed)).toBeNull()
    expect(instantCommand("open agentx", installed)).toMatchObject({ kind: "app", name: "AgentX", what: "open AgentX" })
    expect(instantCommand("start whatsapp", installed)).toMatchObject({ kind: "app", name: "WhatsApp", what: "open WhatsApp" })
    expect(instantCommand("go to font book", installed)).toMatchObject({ kind: "app", name: "Font Book", what: "open Font Book" })
    expect(instantCommand("open time machine", installed)).toMatchObject({ kind: "app", name: "Time Machine", what: "open Time Machine" })
  })

  it("#3778: named window commands (minimize, close, maximize, full screen) resolve case and keep ambiguous names for asking", () => {
    const installed = ["AgentX", "WhatsApp", "Safari", "Notes", "Google Chrome", "Google Chrome Canary", "1Password", "Keychain Access"]
    expect(instantCommand("minimize agentx", installed as any)).toMatchObject({ kind: "window", verb: "minimize", app: "AgentX", what: "minimize the AgentX window" })
    expect(instantCommand("minimize the whatsapp window", installed as any)).toMatchObject({ kind: "window", verb: "minimize", app: "WhatsApp", what: "minimize the WhatsApp window" })
    expect(instantCommand("close the whatsapp window", installed as any)).toMatchObject({ kind: "window", verb: "close", app: "WhatsApp", what: "close the WhatsApp window" })
    expect(instantCommand("maximize agentx", installed as any)).toMatchObject({ kind: "window", verb: "maximize", app: "AgentX", what: "maximize the AgentX window" })
    expect(instantCommand("maximize the whatsapp window", installed as any)).toMatchObject({ kind: "window", verb: "maximize", app: "WhatsApp", what: "maximize the WhatsApp window" })
    expect(instantCommand("full screen whatsapp", installed as any)).toMatchObject({ kind: "window", verb: "fullscreen", app: "WhatsApp", what: "make the WhatsApp window full screen" })
    expect(instantCommand("make agentx full screen", installed as any)).toMatchObject({ kind: "window", verb: "fullscreen", app: "AgentX", what: "make the AgentX window full screen" })
    expect(instantCommand("put the whatsapp window in full screen", installed as any)).toMatchObject({ kind: "window", verb: "fullscreen", app: "WhatsApp", what: "make the WhatsApp window full screen" })
    expect(instantCommand("mets whatsapp en plein écran", installed as any)).toMatchObject({ kind: "window", verb: "fullscreen", app: "WhatsApp", what: "make the WhatsApp window full screen" })
    expect(instantCommand("close whatsapp", installed as any)).toBeNull()
    const ambig = instantCommand("minimize chrome", installed as any)
    expect(ambig).toMatchObject({ kind: "window", verb: "minimize", app: "chrome", unclear: ["Google Chrome", "Google Chrome Canary"] })
    expect(careful(ambig!)).toBe(true)
  })

  it("#3778 live-80e62555: 'click minimize on <app>' is the window's button, not a click on those words", () => {
    const installed = ["AgentX", "WhatsApp", "Font Book", "Tor Browser", "Google Chrome", "Google Chrome Canary"]
    const win = (verb: string, app: string) => ({ kind: "window", verb, app, what: `${verb} the ${app} window` })
    const cases: Array<[string, object]> = [
      ["click Minimize on AgentX", win("minimize", "AgentX")],
      ["Click on minimize for WhatsApp.", win("minimize", "WhatsApp")],
      ["press the minimize button on the whatsapp window", win("minimize", "WhatsApp")],
      ["hit maximise of agentx", win("maximize", "AgentX")],
      ["press close on whatsapp", win("close", "WhatsApp")],
      ["click close on the WhatsApp window", win("close", "WhatsApp")],
      ["click minimize on the browser window", win("minimize", "browser")],
      ["minimize the browser window", win("minimize", "browser")],
      ["close the browser window", win("close", "browser")],
      ["click minimize on chrome", { kind: "window", verb: "minimize", app: "chrome", unclear: ["Google Chrome", "Google Chrome Canary"] }],
    ]
    for (const [said, want] of cases) expect(instantCommand(said, installed), said).toMatchObject(want)
    // No app for sure: still a click on the words, and partial names still open nothing.
    expect(instantCommand("click close on the book", installed)).toMatchObject({ kind: "click" })
    expect(instantCommand("click close on the dialog", installed)).toMatchObject({ kind: "click" })
    expect(instantCommand("click minimize", installed)).toMatchObject({ kind: "click", target: "minimize" })
    expect(instantCommand("open the browser", installed)).toBeNull()
    expect(instantCommand("close the browser", installed)).toBeNull()
    // A lesson stays in its own app.
    expect(instantCommand("minimize the browser window", () => null)).toBeNull()
  })

  it("#3778: the browser window is the default browser's, and an excluded browser is refused", async () => {
    const { PresenceHost } = await import("../src/daemon/voice-presence")
    const run = async (browser: string | null, excludedApps: string[] = []) => {
      const done: string[] = []
      const h = new PresenceHost(() => ({ a: { name: "A", presence: { allowActions: true } } }) as any, () => {}, {
        frontmostApp: async () => "AgentX",
        installedApps: () => ["Safari", "Google Chrome", "Tor Browser", "Brave Browser"],
        defaultBrowser: async () => browser,
        voiceSettings: () => ({ excludedApps }) as any,
        windowVerb: async (app, verb) => { done.push(`${verb} ${app}`); return null },
      })
      const r = await h.instant("a", { kind: "window", verb: "minimize", app: "browser", what: "minimize the browser window" })
      return { r, done }
    }
    expect(await run("Google Chrome")).toMatchObject({ r: { error: null, what: "minimize the Google Chrome window" }, done: ["minimize Google Chrome"] })
    expect(await run("Safari", ["Safari"])).toMatchObject({ r: { error: "Safari is an excluded app" }, done: [] })
    expect(await run(null)).toMatchObject({ r: { ask: expect.stringContaining("Which app") }, done: [] })
  })
})

class SlowModel implements LineModel {
  prompts: string[] = []
  constructor(private replies: string[]) {}
  reply(message: string, signal?: AbortSignal): AsyncIterable<string> {
    this.prompts.push(message)
    const text = this.replies.shift() ?? "TARGET: none\nACTION: done\nSAY: Done."
    const c = new Channel<string>()
    setTimeout(() => { c.push(text); c.end() }, 60)
    return c.read(signal)
  }
  close() {}
}

function lesson(mode: "act" | "teach" | "watch", actionsAllowed: boolean) {
  const acted: string[] = []
  const model = new SlowModel(["TARGET: none\nACTION: wait_for_user\nSAY: Look around.", "TARGET: none\nACTION: done\nSAY: Done."])
  const deps: TeachDeps = {
    readScreen: async () => ({ app: "Safari", window: "Start", candidates: [{ id: 1, role: "AXButton", label: "Back" }], rectOf: () => ({ x: 1, y: 1, width: 10, height: 10 }) }),
    presence: NO_POINTER,
    speech: { say: async () => true, cancel: () => {} } as any,
    model,
    act: async (s) => { acted.push(s.action === "key" ? `key ${s.keys}` : s.action === "scroll" ? `scroll ${s.text}` : s.action); return { error: null } },
  }
  const t = new LiveTeach({ goal: "look around", mode, speaker: { name: "Coder", voice: { provider: "system", elevenlabs: "roger", system: null, fallback: true } }, actionsAllowed, app: "Safari", waitMs: 200, pollMs: 10 }, deps)
  return { t, acted, model }
}

describe("LiveTeach: instant commands on a cut-in (#3382)", () => {
  it("runs a spoken key at once with no model call, in act mode with actions allowed", async () => {
    const s = lesson("act", true)
    const events: any[] = []
    s.t.on((e) => events.push(e))
    const run = s.t.run()
    await new Promise((r) => setTimeout(r, 20))
    const prompts = s.model.prompts.length
    s.t.door("next tab")
    await new Promise((r) => setTimeout(r, 5))
    expect(s.acted).toEqual(["key ctrl+tab"])
    expect(s.model.prompts.length).toBe(prompts) // the words never went to the planner
    expect(events.find((e) => e.type === "acted" && e.instant)?.instant).toBe("next tab")
    s.t.stop()
    await run
  })

  it("scrolls in teach mode, but presses no key there", async () => {
    const s = lesson("teach", false)
    const run = s.t.run()
    await new Promise((r) => setTimeout(r, 20))
    s.t.door("scroll down")
    s.t.door("next tab") // a key: left to the planner, which may only show it
    await new Promise((r) => setTimeout(r, 5))
    expect(s.acted).toEqual(["scroll down 8"])
    s.t.stop()
    await run
  })

  it("ends on a stop in French or Darija", async () => {
    for (const word of ["arrête", "بركة"]) {
      const s = lesson("act", true)
      const ends: string[] = []
      s.t.on((e) => { if (e.type === "end") ends.push(e.reason) })
      const run = s.t.run()
      s.t.door(word)
      await run
      expect(ends).toEqual(["stopped by the listener"])
    }
  })
})

describe("PresenceHost.instant (#3382)", () => {
  const host = async (allowActions: boolean, front: string | null = "Safari") => {
    const { PresenceHost } = await import("../src/daemon/voice-presence")
    const done: string[] = []
    const h = new PresenceHost(() => ({ a: { name: "A", presence: { allowActions } } }) as any, () => {}, {
      frontmostApp: async () => front,
      screen: { readScreen: async () => { throw new Error("unused") }, act: async (s) => { done.push(s.action === "key" ? `key ${s.keys}` : s.action); return { error: null } } },
      openApp: async (name) => { done.push(`app ${name}`); return { error: null } },
      windowVerb: async (app, verb) => { done.push(`${verb} ${app}`); return null },
      computer: async (_id, body) => {
        done.push(`${body.action} ${body.text ?? body.target}`)
        if (body.target === "play again") return { status: 409, body: { ok: false, error: 'Clicked "Play Again", but nothing in the window changed', effect: "no change" } }
        return body.target === "delete" ? { status: 409, body: { ok: false, error: '"Delete" commits something' } } : { status: 200, body: { ok: true } }
      },
    })
    return { h, done }
  }

  it("#3476 live-25cfd3e1: the window is the front app's, never the AgentX orb's; a named app's window is that app's", async () => {
    const { PresenceHost } = await import("../src/daemon/voice-presence")
    const run = async (front: string, behind: string | null) => {
      const done: string[] = [], logs: string[] = []
      const h = new PresenceHost(() => ({ a: { name: "A", presence: { allowActions: true } } }) as any, (m) => logs.push(m), {
        frontmostApp: async () => front,
        appBehind: async (skip) => { done.push(`behind ${skip}`); return behind },
        installedApps: () => ["AgentX", "Google Chrome", "Telegram"],
        windowVerb: async (app, verb) => { done.push(`${verb} ${app}`); return null },
      })
      return { h, done, logs }
    }
    const orb = await run("AgentX", "Google Chrome")
    expect(await orb.h.instant("a", { kind: "window", verb: "minimize", what: "minimize the window" })).toMatchObject({ error: null })
    expect(orb.done).toEqual(["behind AgentX", "minimize Google Chrome"])
    expect(orb.logs.join("\n")).toContain("AgentX is in front")
    const none = await run("AgentX", null)
    expect(await none.h.instant("a", { kind: "window", verb: "minimize", what: "minimize the window" })).toMatchObject({ error: expect.stringContaining("AgentX orb") })
    expect(none.done).toEqual(["behind AgentX"])
    const named = await run("AgentX", "Google Chrome")
    expect(await named.h.instant("a", { kind: "window", verb: "minimize", app: "Telegram", what: "minimize the Telegram window" })).toMatchObject({ error: null })
    expect(named.done).toEqual(["minimize Telegram"])
  })

  it("#3778: named window commands resolve through resolveApp, ask when unclear, and check excluded apps on the resolved name", async () => {
    const { PresenceHost } = await import("../src/daemon/voice-presence")
    const installed = ["AgentX", "WhatsApp", "Google Chrome", "Google Chrome Canary", "1Password", "Keychain Access"]
    const setup = (excludedApps?: string[]) => {
      const done: string[] = []
      const h = new PresenceHost(() => ({ a: { name: "A", presence: { allowActions: true } } }) as any, () => {}, {
        frontmostApp: async () => "AgentX",
        appBehind: async (skip) => { done.push(`behind ${skip}`); return "Safari" },
        installedApps: () => installed,
        ...(excludedApps ? { voiceSettings: () => ({ excludedApps }) as any } : {}),
        windowVerb: async (app, verb) => { done.push(`${verb} ${app}`); return null },
      })
      return { h, done }
    }
    // Lowercase "agentx" and "whatsapp" resolve to exact installed names across all 4 verbs.
    for (const verb of ["minimize", "close", "maximize", "fullscreen"] as const) {
      const s = setup()
      expect(await s.h.instant("a", { kind: "window", verb, app: "agentx", what: `${verb} the agentx window` })).toMatchObject({ error: null })
      expect(await s.h.instant("a", { kind: "window", verb, app: "whatsapp", what: `${verb} the whatsapp window` })).toMatchObject({ error: null })
      expect(s.done).toEqual([`${verb} AgentX`, `${verb} WhatsApp`])
    }
    // Unclear names ask which app is meant; never call windowVerb, never say "not running".
    const ambig = setup()
    const rAmbig = await ambig.h.instant("a", { kind: "window", verb: "minimize", app: "chrome", what: "minimize the chrome window" })
    expect(rAmbig?.error).toContain("Google Chrome")
    expect(rAmbig?.error).toContain("Google Chrome Canary")
    expect(rAmbig?.error?.toLowerCase()).not.toContain("not running")
    expect(ambig.done).toEqual([])
    const typo = setup()
    const rTypo = await typo.h.instant("a", { kind: "window", verb: "minimize", app: "whatsap", what: "minimize the whatsap window" })
    expect(rTypo?.error).toContain("WhatsApp")
    expect(rTypo?.error?.toLowerCase()).not.toContain("not running")
    expect(typo.done).toEqual([])
    const unknown = setup()
    const rUnknown = await unknown.h.instant("a", { kind: "window", verb: "minimize", app: "foobar", what: "minimize the foobar window" })
    expect(rUnknown?.error?.toLowerCase()).toContain("which app")
    expect(rUnknown?.error?.toLowerCase()).not.toContain("not running")
    expect(unknown.done).toEqual([])
    // Excluded-app check runs on the resolved name (lowercase and partial match).
    const exclDefault = setup()
    expect(await exclDefault.h.instant("a", { kind: "window", verb: "minimize", app: "1password", what: "minimize the 1password window" }))
      .toMatchObject({ error: "1Password is an excluded app" })
    expect(await exclDefault.h.instant("a", { kind: "window", verb: "minimize", app: "keychain", what: "minimize the keychain window" }))
      .toMatchObject({ error: "Keychain Access is an excluded app" })
    expect(exclDefault.done).toEqual([])
    const exclCustom = setup(["WhatsApp"])
    expect(await exclCustom.h.instant("a", { kind: "window", verb: "minimize", app: "whatsapp", what: "minimize the whatsapp window" }))
      .toMatchObject({ error: "WhatsApp is an excluded app" })
    expect(exclCustom.done).toEqual([])
  })

  it("closes a window only for an agent allowed to act (#3584 review)", async () => {
    const off = await host(false, "Notes")
    expect(await off.h.instant("a", { kind: "window", verb: "close", what: "close the window" })).toBeNull()
    expect(await off.h.instant("a", { kind: "window", verb: "fullscreen", what: "make the window full screen" })).toBeNull()
    expect(off.done).toEqual([])
  })

  it("clicks and types through the computer tool's checks, only for an agent allowed to act (#3476)", async () => {
    const off = await host(false)
    expect(await off.h.instant("a", { kind: "click", target: "send", what: "click send" })).toBeNull()
    expect(await off.h.instant("a", { kind: "type", text: "Hello", what: 'type "Hello"' })).toBeNull()
    expect(off.done).toEqual([])
    const on = await host(true)
    expect(await on.h.instant("a", { kind: "click", target: "send", what: "click send" })).toMatchObject({ error: null })
    expect(await on.h.instant("a", { kind: "type", text: "Hello", what: 'type "Hello"' })).toMatchObject({ error: null })
    // A refusal (a risky button, several matches) leaves the words to the agent's turn.
    expect(await on.h.instant("a", { kind: "click", target: "delete", what: "click delete" })).toBeNull()
    expect(on.done).toEqual(["click send", "type Hello", "click delete"])
  })

  // The real handleComputer, with only the screen and the hands faked.
  const checked = async (during: { read?: () => void; field?: () => void; press?: () => void; pressError?: string; typeError?: string; fieldReads?: string[] } = {}) => {
    const { PresenceHost } = await import("../src/daemon/voice-presence")
    const { handleComputer } = await import("../src/daemon/computer-api")
    const pressed: string[] = [], logs: string[] = [], bodies: Record<string, unknown>[] = [], errors: string[] = []
    const button = (id: number, label: string) => ({ id, role: "AXButton", label, rect: { x: 100, y: 100 * id, width: 80, height: 24 } })
    const deps = {
      isRunningTurn: () => true, allowActions: () => true, floorHeldByOther: () => null, pointer: () => NO_POINTER,
      read: async ({ ocr }: { ocr: boolean }) => {
        during.read?.()
        return { app: "Safari", window: "Form", ocr, items: ["Next page", "Submit", "Send", "Delete account", "Pay now"].map((l, i) => button(i + 1, l)) }
      },
      scroll: async () => null, open: async (t: string) => ({ opened: t, error: null }),
      press: async (s: { action: string; label?: string }) => { pressed.push(`${s.action} ${s.label}`); during.press?.(); return { error: during.pressError ?? (during.press ? "the helper was ended" : null) } },
      text: { field: async () => { during.field?.(); return during.fieldReads?.shift() ?? null }, typeHere: async (t: string) => { pressed.push(`type ${t}`); return { error: during.typeError ?? null } },
        zoom: async () => ({ via: null }), selected: async () => ({ text: null, role: "" }), under: async () => null },
      log: () => {},
    }
    const h = new PresenceHost(() => ({ a: { name: "A", presence: { allowActions: true } } }) as any, (m) => logs.push(m), {
      frontmostApp: async () => "Safari",
      computer: async (_id, body) => {
        bodies.push(body)
        const r = await handleComputer(deps as any, "POST", body)
        errors.push(String((r.body as { error?: string }).error ?? ""))
        return r
      },
    })
    const say = (words: string) => h.instant("a", instantCommand(words, () => null) as any)
    return { say, pressed, logs, bodies, errors }
  }

  it("#3756: spoken words reach the real computer checks: a plain click and typing are done", async () => {
    const t = await checked()
    expect(await t.say("click Next page")).toMatchObject({ error: null })
    expect(await t.say("type hello")).toMatchObject({ error: null })
    expect(t.pressed).toEqual(["click Next page", "type hello"])
  })

  it.each(["click Submit", "click Send", "click Delete account", "click Pay now"])("#3756: \"%s\" is not pressed at once: it needs a yes, so the agent's turn asks", async (words) => {
    const t = await checked()
    expect(await t.say(words)).toBeNull()
    expect(t.pressed).toEqual([])
    expect(t.errors[0]).toMatch(/commits something: ask the person/)
    // The voice never vouches for a yes itself.
    expect(t.bodies.every((b) => !("confirmed" in b))).toBe(true)
  })

  it("#3756: a stop while the screen is being read presses and types nothing, and is not handed on", async () => {
    const { heldInput } = await import("../src/daemon/held-input")
    const stop = () => { void heldInput.release("stop said") }
    const click = await checked({ read: stop })
    expect(await click.say("click Next page")).toMatchObject({ error: "stopped" })
    expect(click.pressed).toEqual([])
    const type = await checked({ field: stop })
    expect(await type.say("type hello")).toMatchObject({ error: "stopped" })
    expect(type.pressed).toEqual([])
    // Stopped mid-press: whatever the helper says, the agent does not press again.
    const mid = await checked({ press: stop })
    expect(await mid.say("click Next page")).toMatchObject({ error: "stopped" })
    expect(mid.pressed).toEqual(["click Next page"])
  })

  it("#3756: words that were typed but do not read back are never handed on to be typed twice", async () => {
    // The field reformats what it takes: "march 5" reads "03/05".
    const t = await checked({ fieldReads: ["", "03/05", "03/05"] })
    const r = await t.say("type march 5")
    expect(t.pressed).toEqual(["type march 5"])
    expect(r).toMatchObject({ error: expect.stringMatching(/may already be typed.*do not type it again/i) })
    // What the field holds stays out of what is said and logged.
    expect(JSON.stringify([r, t.logs])).not.toContain("03/05")
  })

  it.each([
    ["click Next page", { pressError: "the helper did not answer click within 15000 ms" }, /may already be clicked.*do not click it again/i],
    ["type hello", { typeError: "the helper stopped (signal SIGKILL) during type" }, /may already be typed.*do not type it again/i],
  ])("#3756: %s: an error that can come after the act is said, never handed on", async (words, during, said) => {
    const t = await checked(during)
    expect(await t.say(words)).toMatchObject({ error: expect.stringMatching(said) })
    expect(t.pressed).toHaveLength(1)
  })

  it("#3756: what the helper refused before acting is still left to the agent", async () => {
    const t = await checked({ typeError: "refusing to type: nothing has keyboard focus" })
    expect(await t.say("type hello")).toBeNull()
    const c = await checked({ pressError: "refusing to click: Safari shows AXButton \"Buy\" at the cursor" })
    expect(await c.say("click Next page")).toBeNull()
  })

  it("a click that changed nothing is said, never handed to the agent to press again (#3612)", async () => {
    const on = await host(true)
    expect(await on.h.instant("a", { kind: "click", target: "play again", what: "click play again" }))
      .toMatchObject({ error: "it was clicked, but nothing changed on screen" })
    expect(on.done).toEqual(["click play again"])
  })

  it("scrolls and opens addresses for any agent; keys and apps only for one allowed to act", async () => {
    const off = await host(false)
    expect(await off.h.instant("a", { kind: "scroll", text: "down 8", what: "scroll down" })).toMatchObject({ error: null })
    expect(await off.h.instant("a", { kind: "key", keys: "ctrl+tab", what: "next tab" })).toBeNull()
    expect(await off.h.instant("a", { kind: "app", name: "Safari", what: "open Safari" })).toBeNull()
    expect(off.done).toEqual(["scroll"])

    const on = await host(true)
    await on.h.instant("a", { kind: "key", keys: "ctrl+tab", what: "next tab" })
    await on.h.instant("a", { kind: "app", name: "Safari", what: "open Safari" })
    expect(on.done).toEqual(["key ctrl+tab", "app Safari"])
  })

  it("minimizes the window of the app in front, only for an agent allowed to act (#3476)", async () => {
    const off = await host(false)
    expect(await off.h.instant("a", { kind: "window", verb: "minimize", what: "minimize the window" })).toBeNull()
    expect(off.done).toEqual([])
    const on = await host(true, "Notes")
    expect(await on.h.instant("a", { kind: "window", verb: "minimize", what: "minimize the window" })).toMatchObject({ error: null })
    expect(await on.h.instant("a", { kind: "window", verb: "close", what: "close the window" })).toMatchObject({ error: null })
    expect(on.done).toEqual(["minimize Notes", "close Notes"])
  })

  it("never presses a key that leaves the app or closes a window", async () => {
    const on = await host(true)
    expect(await on.h.instant("a", { kind: "key", keys: "cmd+q", what: "quit" })).toBeNull()
    expect(await on.h.instant("a", { kind: "key", keys: "cmd+w", what: "close" })).toBeNull()
    expect(on.done).toEqual([])
  })

  it("a spoken send shortcut is not pressed at once; harmless keys are (#3714)", async () => {
    const on = await host(true, "Mail")
    const say = (words: string) => on.h.instant("a", instantCommand(words, () => null) as any)
    expect(await say("press command shift D")).toBeNull()
    expect(await say("press shift command D")).toBeNull()
    expect(on.done).toEqual([])
    expect(await say("press command shift 4")).toMatchObject({ error: null })
    expect(await say("press left")).toMatchObject({ error: null })
    expect(on.done).toEqual(["key cmd+shift+4", "key left"])
  })

  it("sizes and closes an up text panel for any agent, zoom words included (#3415)", async () => {
    const { PresenceHost } = await import("../src/daemon/voice-presence")
    const { PanelHost } = await import("../src/computer-use/panel")
    const drawn: number[] = []
    const panel = new PanelHost(() => ({ alive: true, draw: async (sh: any[]) => { drawn.push(sh[0].size); return { ids: ["p"] } }, clear() {}, share() {}, close() {} }) as any)
    const done: string[] = []
    const h = new PresenceHost(() => ({ a: { name: "A", presence: { allowActions: false } } }) as any, () => {}, {
      frontmostApp: async () => "Safari",
      screen: { readScreen: async () => { throw new Error("unused") }, act: async (s) => { done.push(s.action); return { error: null } } },
      panel: () => panel,
    })
    const bigger = { kind: "panel", step: "bigger", what: "make it bigger" } as const
    expect(await h.instant("a", bigger)).toBeNull()
    await panel.show({ text: "Hi", size: "L", at: "center", seconds: 30 })
    expect(await h.instant("a", bigger)).toMatchObject({ error: null, what: "make it bigger" })
    expect(await h.instant("a", { kind: "key", keys: "cmd+-", what: "zoom out" })).toMatchObject({ error: null, what: "make it smaller" })
    expect(drawn).toEqual([96, 140, 96])
    expect(await h.instant("a", { kind: "panel", step: "close", what: "close the panel" })).toMatchObject({ error: null })
    expect(panel.up).toBeNull()
    expect(done).toEqual([])
  })

  it("close it, hide it and clear the screen remove drawn marks as well as the panel with no model (#3776)", async () => {
    for (const phrase of ["close it", "hide it", "clear the screen", "wipe the board", "close the drawing", "efface l'écran", "امسح الشاشة"]) {
      expect(instantCommand(phrase, () => null), phrase).toMatchObject({ kind: "panel", step: "close" })
    }
    const { PresenceHost } = await import("../src/daemon/voice-presence")
    const { PanelHost } = await import("../src/computer-use/panel")
    let marksUp = true
    let clears = 0
    const annotator = {
      alive: true,
      runs: 1,
      get hasMarks() { return marksUp },
      draw: async () => ({ ids: ["agentx-panel"] }),
      clear() { clears++; marksUp = false },
      share() {},
      close() {},
    }
    const panel = new PanelHost(() => annotator)
    const h = new PresenceHost(() => ({ a: { name: "A", presence: { allowActions: false } } }) as any, () => {}, {
      frontmostApp: async () => "Safari",
      panel: () => panel,
      annotate: () => annotator,
    })

    // Only marks up (no panel): "clear the screen" clears them at once.
    expect(await h.instant("a", instantCommand("clear the screen", () => null) as any)).toMatchObject({ error: null, what: "clear the screen" })
    expect(clears).toBe(1)
    expect(marksUp).toBe(false)

    // Nothing up: returns null so normal conversation is untouched.
    expect(await h.instant("a", instantCommand("close it", () => null) as any)).toBeNull()

    // Both panel and marks up: "hide it" clears both in one call.
    marksUp = true
    await panel.show({ text: "Hi", size: "L", at: "center", seconds: 0 })
    expect(await h.instant("a", instantCommand("hide it", () => null) as any)).toMatchObject({ error: null })
    expect(clears).toBe(2)
    expect(panel.up).toBeNull()
    expect(marksUp).toBe(false)
  })

  it("closes a panel that is still being drawn, and keeps the later of two (#3765)", async () => {
    const { PanelHost } = await import("../src/computer-use/panel")
    const drawn: Array<() => void> = []
    let cleared = 0
    const panel = new PanelHost(() => ({ alive: true, runs: 1, draw: () => new Promise((r) => drawn.push(() => r({ ids: ["p"] }))), clear() { cleared++ }, share() {}, close() {} }) as any)
    const text = (t: string) => panel.show({ text: t, size: "M", at: "bottom", seconds: 0 })
    const first = text("one")
    expect(panel.close()).toBe(true)
    expect(cleared).toBe(1)
    drawn[0]()
    await first
    expect(panel.up).toBeNull()
    const both = [text("two"), text("three")]
    drawn[2](); drawn[1]()
    await Promise.all(both)
    expect(panel.up?.text).toBe("three")
  })

  it("does nothing when the app in front is unknown", async () => {
    const on = await host(true, null)
    for (const cmd of [
      { kind: "key", keys: "ctrl+tab", what: "next tab" }, { kind: "app", name: "Safari", what: "open Safari" },
      { kind: "scroll", text: "down 8", what: "scroll down" }, { kind: "open", target: "https://x.co", what: "open x.co" },
    ] as const) expect(await on.h.instant("a", cmd as any), cmd.kind).toMatchObject({ error: "the app in front could not be read" })
    expect(on.done).toEqual([])
  })
})

describe("key names are never read as a click target (#3457 per-item bench)", () => {
  it.each(["Press forward delete.", "Press command plus.", "Press and hold the mouse.", "Press shift.", "Press command left bracket."])("%s goes to the planner", (say) => {
    expect(instantCommand(say, () => null)).toBeNull()
  })
  it("a function key is a key, and a named control is still a click", () => {
    expect(instantCommand("Press F5.", () => null)).toMatchObject({ kind: "key", keys: "f5" })
    expect(instantCommand("Click the command palette.", () => null)).toMatchObject({ kind: "click", target: "command palette" })
  })
})
