import { describe, it, expect } from "vitest"
import { LiveTeach, closesByKeys, leavesApp, parsePlan, type ScreenView, type TeachDeps, type TeachMode } from "../src/voice/live-teach"
import { END_HINT, bubbleText, dropClickBeforeType, findControl, firstStepEnd, gameOver, stepEffect, teachSystemPrompt, type Plan } from "../src/voice/live-teach-plan"
import { dialogIn } from "../src/computer-use/candidates"
import { CLOCKS, formatActionClocks, readActionClocks, type ActionClocks } from "../src/voice/action-clocks"
import { presenceLook, type Presence } from "../src/voice/presence"
import { Channel, type LineModel } from "../src/voice/talk-model"
import { asksToAct, asksToBeShown, toPresence, type PresenceModeAnswers } from "../src/decisions/seats/presence-mode"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A tiny app: a "New" button; pressing it opens a document window. */
function fakeApp() {
  let docOpen = false
  const view = (): ScreenView => ({
    app: "Notes", window: docOpen ? "Untitled" : "Welcome",
    candidates: docOpen
      ? [{ id: 1, role: "AXButton", label: "New" }, { id: 2, role: "AXTextArea", label: "Body" }]
      : [{ id: 1, role: "AXButton", label: "New" }],
    rectOf: (id) => ({ x: 10 * id, y: 20, width: 60, height: 24 }),
  })
  return { view, open: () => { docOpen = true } }
}

class PlanModel implements LineModel {
  prompts: string[] = []
  closed = false
  constructor(private replies: string[], private delay = 2) {}
  reply(message: string, signal?: AbortSignal): AsyncIterable<string> {
    this.prompts.push(message)
    const text = this.replies.shift() ?? "TARGET: none\nACTION: done\nSAY: That's it."
    const c = new Channel<string>()
    setTimeout(() => { c.push(text); c.end() }, this.delay)
    return c.read(signal)
  }
  close() { this.closed = true }
}

function setup(mode: TeachMode, replies: string[], opts: { actionsAllowed?: boolean; userActsAfter?: number; speakMs?: number; planMs?: number; stuckOn?: string; readMsWhileWaiting?: number } = {}) {
  const app = fakeApp()
  const log: string[] = []
  const presence: Presence = {
    moveTo: (r, o) => log.push(`move ${r.x} ${o?.highlight ? "highlight" : "point"}`),
    say: (t) => { if (t) log.push(`bubble ${t}`) },
    clear: () => log.push("clear"), park: () => log.push("park"), close: () => log.push("close"),
    onDismiss: (fn) => { dismiss = fn },
    waiting: (s) => { waitingNow = s > 0; log.push(`wait ${s}`) },
    onSkip: (fn) => { skip = fn },
    guard: (on) => log.push(`guard esc=${on.esc} mouse=${on.mouse}`),
    onStop: (fn) => { gesture = fn },
  }
  let gesture: (by: "esc" | "mouse") => void = () => {}
  let dismiss = () => {}
  let skip = () => {}
  let waitingNow = false
  const said: string[] = []
  let stopped = 0
  const speech = {
    busy: false,
    say: async (u: { text: string }) => { said.push(u.text); if (u.text === opts.stuckOn) await new Promise(() => {}); await sleep(opts.speakMs ?? 5); return true },
    // A lesson silences only its own lines in the shared queue.
    cancel: (kind: string) => { if (kind === "lesson") stopped++ },
  } as any
  const acted: string[] = []
  const model = new PlanModel(replies, opts.planMs)
  const deps: TeachDeps = {
    readScreen: async () => { if (waitingNow && opts.readMsWhileWaiting) await sleep(opts.readMsWhileWaiting); return app.view() },
    presence, speech, model,
    act: async (s) => {
      acted.push(s.action === "key" ? `key ${s.keys}` : s.action === "open" ? `open ${s.target}` : s.action === "scroll" ? `scroll ${s.text}${s.rect ? ` @${s.rect.x}` : ""}` : `${s.action} ${s.label}`)
      app.open()
      return { error: null }
    },
  }
  if (opts.userActsAfter !== undefined) setTimeout(app.open, opts.userActsAfter)
  const t = new LiveTeach({
    goal: "start a new note", mode, speaker: { name: "Coder", voice: { provider: "system", elevenlabs: "roger", system: null, fallback: true } },
    actionsAllowed: !!opts.actionsAllowed, waitMs: 300, pollMs: 10, holdMs: 100,
  }, deps)
  return { t, log, said, acted, model, get stopped() { return stopped }, dismiss: () => dismiss(), skip: () => skip(), gesture: (by: "esc" | "mouse") => gesture(by) }
}

const STEP1 = "TARGET: 1\nACTION: click\nSAY: Click New to start a note."
const DONE = "TARGET: 2\nACTION: done\nSAY: There's your note."

describe("parsePlan", () => {
  it("reads the four fields and refuses ids that are not on screen", () => {
    expect(parsePlan("TARGET: 7\nACTION: Highlight\nTEXT: none\nSAY: **Look** here.", new Set([7])))
      .toEqual({ target: 7, action: "highlight", text: null, say: "Look here." })
    expect(parsePlan("TARGET: none\nACTION: key\nTEXT: shift+.\nSAY: Turn it.", new Set([7])))
      .toEqual({ target: null, action: "key", text: "shift+.", say: "Turn it." })
    expect(parsePlan("TARGET: 99\nACTION: jump\nSAY: Hmm.", new Set([7])))
      .toEqual({ target: null, action: "wait_for_user", text: null, say: "Hmm." })
  })

  it("reads scroll and open (#2955)", () => {
    expect(parsePlan("TARGET: none\nACTION: scroll\nTEXT: down 5\nSAY: Further down.", new Set([7])))
      .toEqual({ target: null, action: "scroll", text: "down 5", say: "Further down." })
    expect(parsePlan("TARGET: none\nACTION: Open\nTEXT: github.com\nSAY: Opening it.", new Set([7])).action).toBe("open")
    expect(teachSystemPrompt("p", "Anis")).toContain("ACTION: point | highlight | click | type | key | scroll | open | wait_for_user | done")
  })

  it("reads an empty TEXT line as no text, not as the line after it", () => {
    expect(parsePlan("TARGET: 7\nACTION: type\nTEXT: \nSAY: Type the name in that box.", new Set([7])))
      .toEqual({ target: 7, action: "type", text: null, say: "Type the name in that box." })
    expect(parsePlan("TARGET: none\nACTION: key\nTEXT:\nSAY: Press it.", new Set([7])))
      .toEqual({ target: null, action: "key", text: null, say: "Press it." })
    expect(parsePlan("TARGET: 7\r\nACTION: click\r\nTEXT:\r\nSAY: Click that.", new Set([7])))
      .toEqual({ target: 7, action: "click", text: null, say: "Click that." })
  })

  it("says the line under a SAY left alone on its line, without the label", () => {
    expect(parsePlan("TARGET: 7\nACTION: type\nTEXT: abc\nSAY:\nType it.", new Set([7])))
      .toEqual({ target: 7, action: "type", text: "abc", say: "Type it." })
  })
})

describe("bubbleText", () => {
  it("says what is pointed at, why, and how to end it (#1493)", () => {
    expect(bubbleText("Rectangle", "show me how to draw a box")).toBe(
      "Here: “Rectangle”\nYou asked: show me how to draw a box\nSay “stop” or press × to end")
    expect(bubbleText("Export as PNG with a transparent background and a margin", "export")).toMatch(/^Here: “Export as PNG with a transparen…”\n/)
    expect(bubbleText("", "export")).toMatch(/^Here: this control\n/)
    // No target: the why and the way out are still on screen.
    expect(bubbleText(null, "  show me\n how to export this ")).toBe(`You asked: show me how to export this\n${END_HINT}`)
    expect(bubbleText(null, "x".repeat(100)).split("\n")[0]).toHaveLength("You asked: ".length + 60)
  })
})

describe("teachSystemPrompt", () => {
  it("asks for short, friend-at-the-keyboard lines and keeps the reply format", () => {
    const p = teachSystemPrompt("You are Coder.", "Anis")
    expect(p).toContain("under thirty words")
    expect(p).toContain("Never end with a yes/no question")
    expect(p).toContain("If Anis asks a question")
    expect(p).toMatch(/^SAY: <what you say>$/m)
  })
})

describe("LiveTeach", () => {
  it("teach: shows and says the step with its own cursor, waits for the user, never clicks", async () => {
    const s = setup("teach", [STEP1, DONE], { userActsAfter: 40 })
    await s.t.run()
    expect(s.acted).toEqual([])
    expect(s.log).toContain("move 10 highlight")
    // The bubble names the target and the reason; the voice carries the sentence.
    const step = `bubble Here: “New”\nYou asked: start a new note\n${END_HINT}`
    expect(s.log).toContain(step)
    expect(s.log.some((l) => l.includes("Click New to start a note."))).toBe(false)
    // After the user does the step, the cursor goes back to their pointer,
    // and the tag still says what the lesson is for.
    expect(s.log.indexOf("park")).toBeGreaterThan(s.log.indexOf(step))
    expect(s.log[s.log.indexOf("park") - 1]).toBe(`bubble You asked: start a new note\n${END_HINT}`)
    expect(s.said).toEqual(["Click New to start a note.", "There's your note."])
    // The second plan saw the new screen and knew the user had done the step.
    expect(s.model.prompts[1]).toContain('window "Untitled"')
    expect(s.model.prompts[1]).toContain("the user did something; the screen changed.")
    expect(s.t.state).toBe("ended")
    expect(s.log.at(-1)).toBe("close")
  })

  it("act: clicks for real only when actions are allowed", async () => {
    const allowed = setup("act", [STEP1, DONE], { actionsAllowed: true })
    await allowed.t.run()
    expect(allowed.acted).toEqual(["click New"])
    expect(allowed.model.prompts[1]).toContain('you clicked "New"')

    const denied = setup("act", [STEP1, DONE], { actionsAllowed: false, userActsAfter: 40 })
    await denied.t.run()
    expect(denied.acted).toEqual([])
    expect(denied.log).toContain("move 10 highlight")
  })

  describe("act: a request that only asks for information (#3841)", () => {
    const SHOW = "TARGET: 1\nACTION: point\nSAY: It is empty."
    const waits = (s: { log: string[] }) => s.log.filter((l) => l.startsWith("wait ") && l !== "wait 0")
    const ends = (t: LiveTeach) => { const r: string[] = []; t.on((e) => { if (e.type === "end") r.push(e.reason) }); return r }

    it("ends after an answer given by pointing, without waiting for the listener", async () => {
      const s = setup("act", [SHOW, "TARGET: none\nACTION: done\nTEXT: none\nSAY:"], { actionsAllowed: true })
      const end = ends(s.t)
      await s.t.run()
      expect([s.said, waits(s), end]).toEqual([["It is empty."], [], ["goal reached"]])
      expect(s.model.prompts[0]).toContain("put the answer in SAY with ACTION done")
      expect(s.model.prompts[1]).toContain('you said "It is empty." about "New"')
    })

    it("ends when the planner only points again", async () => {
      const s = setup("act", [SHOW, SHOW, SHOW], { actionsAllowed: true })
      const end = ends(s.t)
      await s.t.run()
      expect([s.model.prompts.length, waits(s), end]).toEqual([2, [], ["answered"]])
    })

    it("goes on with a task that points on the way", async () => {
      const s = setup("act", [SHOW, STEP1, SHOW, DONE], { actionsAllowed: true })
      const end = ends(s.t)
      await s.t.run()
      expect([s.acted, waits(s), end]).toEqual([["click New"], [], ["goal reached"]])
    })

    it("still waits after a question, and when it may not act", async () => {
      const asks = setup("act", ["TARGET: 1\nACTION: point\nSAY: This one?", DONE], { actionsAllowed: true })
      await asks.t.run()
      expect(waits(asks)).toHaveLength(1)
      const denied = setup("act", [SHOW, DONE])
      await denied.t.run()
      expect(waits(denied)).toHaveLength(1)
    })
  })

  it("act: clicks first, then says the line, and the next line waits for it to end", async () => {
    const s = setup("act", [STEP1, DONE], { actionsAllowed: true, speakMs: 80 })
    const order: string[] = []
    const deps = (s.t as any).deps as TeachDeps
    const speak = deps.speech.say.bind(deps.speech)
    deps.speech.say = async (u: any) => { order.push(`start ${u.text}`); const r = await speak(u); order.push(`end ${u.text}`); return r }
    const act = deps.act
    deps.act = async (a) => { order.push("click"); return act(a) }
    await s.t.run()
    // The lesson ends at its last action; its closing line plays on.
    await (s.t as any).speaking
    expect(order).toEqual([
      "click", "start Click New to start a note.", "end Click New to start a note.",
      "start There's your note.", "end There's your note.",
    ])
  })

  it("act: does not wait for the last line before the next action, and drops a line a later step overtook (#3382)", async () => {
    const STEP2 = "TARGET: 1\nACTION: click\nSAY: And once more."
    const s = setup("act", [STEP1, STEP2, DONE], { actionsAllowed: true, speakMs: 300 })
    const order: string[] = []
    const deps = (s.t as any).deps as TeachDeps
    const speak = deps.speech.say.bind(deps.speech)
    deps.speech.say = async (u: any) => { order.push(`say ${u.text}`); return speak(u) }
    const act = deps.act
    deps.act = async (a) => { order.push("click"); return act(a) }
    await s.t.run()
    // Both clicks happen while the first line is still being said; the
    // second line, overtaken by the end of the lesson's steps, is dropped.
    expect(order.slice(0, 3)).toEqual(["click", "say Click New to start a note.", "click"])
    expect(order).not.toContain("say And once more.")
  })

  it("key: presses a shortcut in act mode, and only there", async () => {
    const ROTATE = "TARGET: none\nACTION: key\nTEXT: shift+.\nSAY: Shift and period turns it a little."
    const allowed = setup("act", [ROTATE, DONE], { actionsAllowed: true })
    await allowed.t.run()
    expect(allowed.acted).toEqual(["key shift+."])
    expect(allowed.model.prompts[1]).toContain("you pressed shift+.")

    const teach = setup("teach", [ROTATE, DONE], { userActsAfter: 40 })
    await teach.t.run()
    expect(teach.acted).toEqual([])
    expect(teach.said[0]).toBe("Shift and period turns it a little.")
  })

  it("scroll and open (#2955): done by the lesson in teach and act mode, actions allowed or not", async () => {
    const SCROLL = "TARGET: 1\nACTION: scroll\nTEXT: down 5\nSAY: The settings are further down."
    const OPEN = "TARGET: none\nACTION: open\nTEXT: github.com\nSAY: Opening GitHub."
    const teach = setup("teach", [SCROLL, OPEN, DONE])
    await teach.t.run()
    expect(teach.acted).toEqual(["scroll down 5 @10", "open github.com"])
    expect(teach.model.prompts[1]).toContain("you scrolled down 5.")
    expect(teach.model.prompts[2]).toContain("you opened github.com")

    const act = setup("act", [SCROLL, DONE], { actionsAllowed: false })
    await act.t.run()
    expect(act.acted).toEqual(["scroll down 5 @10"])
  })

  it("scroll and open: never while the listener drives (watch), and never without TEXT", async () => {
    const watch = setup("watch", ["TARGET: 1\nACTION: scroll\nTEXT: down\nSAY: Scroll down there.", DONE], { userActsAfter: 40 })
    await watch.t.run()
    expect(watch.acted).toEqual([])
    expect(watch.log).toContain("move 10 highlight")

    const bare = setup("teach", ["TARGET: none\nACTION: open\nTEXT: none\nSAY: Open it.", DONE], { userActsAfter: 40 })
    await bare.t.run()
    expect(bare.acted).toEqual([])
  })

  it("after open, the lesson follows the app that came to the front", async () => {
    const s = setup("teach", ["TARGET: none\nACTION: open\nTEXT: github.com\nSAY: Opening GitHub.", DONE])
    let front = "Notes"
    const deps = (s.t as any).deps as TeachDeps
    const read = deps.readScreen
    deps.readScreen = async () => ({ ...(await read()), app: front })
    const act = deps.act
    deps.act = async (a) => { if (a.action === "open") front = "Safari"; return act(a) }
    await s.t.run()
    expect(s.model.prompts[1]).toContain("App: Safari")
    expect(s.said.some((l) => l.startsWith("Bring"))).toBe(false)
  })

  it("the door cuts in: speech stops and the next plan answers the user first", async () => {
    const s = setup("teach", [STEP1, "TARGET: none\nACTION: wait_for_user\nSAY: It's the plus-shaped button.", DONE], { speakMs: 200 })
    const run = s.t.run()
    await sleep(40)
    s.t.door("which one is New?")
    await run
    expect(s.stopped).toBeGreaterThan(0)
    expect(s.model.prompts[1]).toContain('the user said: "which one is New?"')
    expect(s.model.prompts[1]).toContain("were cut off")
  })

  it("a flickering screen (a spinner, a list still loading) is not the listener doing the step", async () => {
    const s = setup("teach", ["TARGET: 1\nACTION: highlight\nSAY: Click New.", DONE])
    let n = 0
    const events: any[] = []
    ;(s.t as any).deps.readScreen = async () => ({
      app: "Notes", window: "Welcome", rectOf: () => ({ x: 1, y: 1, width: 1, height: 1 }),
      candidates: [{ id: 1, role: "AXButton", label: "New" }, { id: 2, role: "AXBusyIndicator", label: `${n++ % 2}` }],
    })
    s.t.on((e) => events.push(e))
    await s.t.run()
    expect(events.find((e) => e.type === "changed")).toEqual({ type: "changed", n: 1, changed: false })
  })

  it("act mode never presses a key that leaves the app: it says so and stops", async () => {
    const s = setup("act", ["TARGET: none\nACTION: key\nTEXT: cmd+space\nSAY: Let me find tldraw.", DONE], { actionsAllowed: true })
    const ends: string[] = []
    s.t.on((e) => { if (e.type === "end") ends.push(e.reason) })
    await s.t.run()
    expect(s.acted).toEqual([])
    expect(s.said).toEqual(["That would take me out of Notes, so I'll stop here."])
    expect(ends).toEqual(["cmd+space would leave Notes"])
  })

  it("leavesApp: Spotlight, launchers, the app switcher, hide, quit, Spaces", () => {
    for (const k of ["cmd+space", "Command + Space", "alt+space", "ctrl+space", "cmd+tab", "cmd+shift+tab", "cmd+h", "cmd+q", "cmd+m", "ctrl+up", "ctrl+right", "fn+h", "FN + Q"]) expect(leavesApp(k), k).toBe(true)
    for (const k of ["shift+.", "cmd+d", "cmd+f", "space", "escape", "r", "cmd+z"]) expect(leavesApp(k), k).toBe(false)
  })

  it.each(["cmd+w", "cmd+shift+w", "Command + Option + W"])("act mode never closes a tab or window from the keyboard unless the goal asks: %s", async (keys) => {
    const s = setup("act", [`TARGET: none\nACTION: key\nTEXT: ${keys}\nSAY: Let me tidy up.`, DONE], { actionsAllowed: true })
    const ends: string[] = []
    s.t.on((e) => { if (e.type === "end") ends.push(e.reason) })
    await s.t.run()
    expect(s.acted).toEqual([])
    expect(s.said).toEqual(["That would close a tab or window you didn't ask to close, so I'll stop here."])
    expect(ends).toEqual([`${keys} would close a tab or window`])
  })

  it("act mode presses cmd+w when the goal asks to close the tab", async () => {
    const s = setup("act", ["TARGET: none\nACTION: key\nTEXT: cmd+w\nSAY: Closing the tab.", DONE], { actionsAllowed: true })
    ;(s.t as any).opts.goal = "close this tab"
    await s.t.run()
    expect(s.said).not.toContain("That would close a tab or window you didn't ask to close, so I'll stop here.")
    expect(s.acted).toEqual(["key cmd+w"])
  })

  it("closesByKeys: cmd+w with or without shift or option, nothing else", () => {
    for (const k of ["cmd+w", "cmd+shift+w", "cmd+alt+w", "⌘+W"]) expect(closesByKeys(k), k).toBe(true)
    for (const k of ["w", "shift+w", "ctrl+w", "cmd+e", "cmd+q"]) expect(closesByKeys(k), k).toBe(false)
  })

  it("never plans or acts while another app has focus", async () => {
    const s = setup("act", [STEP1, DONE], { actionsAllowed: true })
    let front = "Google Chrome"
    ;(s.t as any).opts.app = "Notes"
    const inner = (s.t as any).deps.readScreen
    ;(s.t as any).deps.readScreen = async () => ({ ...(await inner()), app: front })
    setTimeout(() => { front = "Notes" }, 60)
    await s.t.run()
    expect(s.said[0]).toBe("Bring Notes to the front and I'll carry on.")
    // The first plan only happened once Notes was in front.
    expect(s.model.prompts[0]).toContain("App: Notes")
    expect(s.acted).toEqual(["click New"])
  })

  it("shows the planner the fuller name, and clicks by the app's own label", async () => {
    // #1094: a browser's own controls are now in the read. The planner must
    // see them marked, or "the search box" picks Chrome's address bar; the
    // click must still be checked against the label the screen carries.
    const s = setup("act", [STEP1, DONE], { actionsAllowed: true })
    const inner = (s.t as any).deps.readScreen
    ;(s.t as any).deps.readScreen = async () => {
      const v = await inner()
      return { ...v, candidates: v.candidates.map((c: any) => c.id === 1 ? { ...c, shown: "outside the page: New" } : c) }
    }
    await s.t.run()
    expect(s.model.prompts[0]).toContain('"outside the page: New"')
    expect(s.acted).toEqual(["click New"])
  })

  it.each(["click", "type"])("act: never %ss a control that closes something the goal never asked to close", async (action) => {
    // Typing clicks the target first, so it is held back as well.
    const s = setup("act", [`TARGET: 1\nACTION: ${action}\nTEXT: hi\nSAY: Use New.`, DONE], { actionsAllowed: true, userActsAfter: 40 })
    const inner = (s.t as any).deps.readScreen
    ;(s.t as any).deps.readScreen = async () => {
      const v = await inner()
      return { ...v, candidates: v.candidates.map((c: any) => c.id === 1 ? { ...c, closes: true } : c) }
    }
    await s.t.run()
    expect(s.acted).toEqual([])
    expect(s.log).toContain("move 10 highlight")
  })

  it("stop ends the lesson and removes the presence", async () => {
    const s = setup("watch", [STEP1], { speakMs: 100 })
    const run = s.t.run()
    await sleep(20)
    s.t.door("stop")
    await run
    expect(s.t.state).toBe("ended")
    expect(s.model.closed).toBe(true)
    expect(s.log.at(-1)).toBe("close")
  })

  it("the \u00d7 on the name tag ends the lesson like saying stop (#1493)", async () => {
    const s = setup("watch", [STEP1], { speakMs: 100 })
    const events: any[] = []
    s.t.on((e) => events.push(e))
    const run = s.t.run()
    await sleep(20)
    s.dismiss()
    await run
    expect(s.t.state).toBe("ended")
    expect(events.at(-1)).toEqual({ type: "end", reason: "dismissed on screen" })
    expect(s.log.at(-1)).toBe("close")
  })

  it("Esc twice ends any lesson; the mouse is guarded only when the agent acts (#3382)", async () => {
    const teach = setup("teach", [STEP1, DONE])
    expect(teach.log[0]).toBe("guard esc=true mouse=false")
    const act = setup("act", [STEP1, DONE], { actionsAllowed: true, planMs: 200 })
    expect(act.log[0]).toBe("guard esc=true mouse=true")
    const events: any[] = []
    act.t.on((e) => events.push(e))
    const run = act.t.run()
    await sleep(20)
    act.gesture("mouse")
    await run
    expect(events.at(-1)).toEqual({ type: "end", reason: "the listener took the mouse" })
    expect(act.acted).toEqual([])
    expect(act.log).toContain("guard esc=false mouse=false")
    teach.gesture("esc")
    expect(teach.t.state).toBe("ended")
  })

  it("a step that waits shows Skip with its seconds, and takes them away after (#1591)", async () => {
    const WAIT = "TARGET: 1\nACTION: point\nSAY: New is up here."
    const s = setup("teach", [WAIT, DONE], { userActsAfter: 100 })
    await s.t.run()
    const shown = s.log.indexOf("wait 0.3")
    expect(shown).toBeGreaterThan(s.log.indexOf("move 10 point"))
    expect(s.log.indexOf("wait 0", shown)).toBeLessThan(s.log.indexOf("park"))
  })

  it("Skip ends the wait and moves on, without counting the step as undone (#1591)", async () => {
    const WAIT = "TARGET: 1\nACTION: point\nSAY: New is up here."
    const s = setup("teach", [WAIT, WAIT, WAIT])
    const events: any[] = []
    s.t.on((e) => events.push(e))
    const run = s.t.run()
    // Skip the first two waits as soon as they show; the third runs out.
    for (const n of [1, 2]) {
      while (s.log.filter((l) => l === "wait 0.3").length < n) await sleep(2)
      s.skip()
    }
    await run
    expect(events.filter((e) => e.type === "changed").map((e) => !!e.skipped)).toEqual([true, true, false])
    expect(s.model.prompts[1]).toContain("pressed Skip")
    // Two skips and one wait that ran out: not yet two undone in a row.
    expect(s.t.step).toBe(4)
  })

  it("Skip outside a wait does nothing: the line plays out and the next wait is not skipped (#1591)", async () => {
    const WAIT = "TARGET: 1\nACTION: point\nSAY: New is up here."
    const s = setup("teach", [WAIT, DONE], { speakMs: 100, userActsAfter: 250 })
    const events: any[] = []
    s.t.on((e) => events.push(e))
    const run = s.t.run()
    while (!s.said.includes("New is up here.")) await sleep(2)
    s.skip()
    // A Skip that woke the lesson would cut the line short and start the wait now.
    await sleep(50)
    expect(s.log).not.toContain("wait 0.3")
    await run
    expect(s.log).toContain("wait 0.3")
    expect(events.filter((e) => e.type === "changed")).toEqual([{ type: "changed", n: 1, changed: true }])
  })

  it("Skip pressed while the last read of the wait runs late still counts as Skip (#1591)", async () => {
    const WAIT = "TARGET: 1\nACTION: point\nSAY: New is up here."
    // Each read during the wait outlasts the 300 ms wait itself.
    const s = setup("teach", [WAIT, DONE], { readMsWhileWaiting: 400 })
    const events: any[] = []
    s.t.on((e) => events.push(e))
    const run = s.t.run()
    while (!s.log.includes("wait 0.3")) await sleep(2)
    await sleep(50)
    s.skip()
    await run
    expect(events.filter((e) => e.type === "changed").map((e) => !!e.skipped)).toEqual([true])
    expect(s.model.prompts[1]).toContain("pressed Skip")
  })

  it("ends itself when the listener leaves two steps in a row undone (#1493)", async () => {
    const WAIT = "TARGET: 1\nACTION: point\nSAY: New is up here."
    const s = setup("teach", [WAIT, WAIT, WAIT, WAIT])
    const events: any[] = []
    s.t.on((e) => events.push(e))
    await s.t.run()
    expect(s.t.step).toBe(2)
    expect(s.said.at(-1)).toBe("I'll leave it there. Ask me to show you again whenever you like.")
    expect(events.at(-1)).toEqual({ type: "end", reason: "the listener did not follow the steps" })
    expect(s.log.at(-1)).toBe("close")
  })

  it("a stuck closing line does not hold the lesson open after it ends (#1493)", async () => {
    const WAIT = "TARGET: 1\nACTION: point\nSAY: New is up here."
    const LINE = "I'll leave it there. Ask me to show you again whenever you like."
    const s = setup("teach", [WAIT, WAIT, WAIT, WAIT], { stuckOn: LINE })
    const run = s.t.run()
    while (s.said.at(-1) !== LINE) await sleep(5)
    s.dismiss()
    await run
    expect(s.t.state).toBe("ended")
  })

  it("a stuck closing line does not hold the lesson open: stop still ends it (#1493)", async () => {
    const WAIT = "TARGET: 1\nACTION: point\nSAY: New is up here."
    const LINE = "I'll leave it there. Ask me to show you again whenever you like."
    const s = setup("teach", [WAIT, WAIT, WAIT], { stuckOn: LINE })
    const events: any[] = []
    s.t.on((e) => events.push(e))
    const run = s.t.run()
    while (s.said.at(-1) !== LINE) await sleep(5)
    s.t.door("stop")
    await run
    expect(s.t.state).toBe("ended")
    expect(events.at(-1)).toEqual({ type: "end", reason: "stopped by the listener" })
  })

  it("a step the listener does resets the count of undone ones", async () => {
    const WAIT = "TARGET: 1\nACTION: point\nSAY: New is up here."
    // Step 1 undone, step 2 done (the window opens), step 3 undone: still going.
    const s = setup("teach", [WAIT, WAIT, WAIT, DONE], { userActsAfter: 450 })
    await s.t.run()
    expect(s.said.at(-1)).toBe("There's your note.")
  })

  it("a hush holds the lesson; words that follow are answered by the next step", async () => {
    const s = setup("teach", [STEP1, "TARGET: none\nACTION: wait_for_user\nSAY: It's the plus-shaped button.", DONE], { speakMs: 200 })
    const run = s.t.run()
    await sleep(40)
    s.t.hush()
    expect(s.t.state).toBe("held")
    await sleep(40)
    // Nothing is planned or said while the listener speaks.
    expect(s.model.prompts).toHaveLength(1)
    s.t.door("it's not having any effect")
    expect(s.t.state).toBe("running")
    await run
    expect(s.model.prompts[1]).toContain(`the user said: "it's not having any effect"`)
    expect(s.said).toContain("It's the plus-shaped button.")
  })

  it("a hush no words follow ends the lesson", async () => {
    const s = setup("teach", [STEP1, DONE], { speakMs: 200 })
    const events: any[] = []
    s.t.on((e) => events.push(e))
    const run = s.t.run()
    await sleep(40)
    s.t.hush()
    await run
    expect(events.at(-1)).toEqual({ type: "end", reason: "no words after the hush" })
    expect(s.model.prompts).toHaveLength(1)
    expect(s.log.at(-1)).toBe("close")
  })

  it.each(["Okay, stop now.", "please stop", "stop it"])("a spoken stop with filler ends the lesson in code: %s", async (words) => {
    // The lesson ends at its last action, so the stop comes right after the first one.
    const s = setup("act", [STEP1, "TARGET: 1\nACTION: click\nSAY: I'll click New now.", DONE], { speakMs: 200, planMs: 20, actionsAllowed: true })
    const events: any[] = []
    s.t.on((e) => events.push(e))
    const run = s.t.run()
    while (!s.acted.length) await sleep(1)
    s.t.hush()
    s.t.door(words)
    await run
    expect(events.find((e) => e.type === "end")).toEqual({ type: "end", reason: "stopped by the listener" })
    // The planner never saw the words, so nothing was clicked after them:
    // the clicks are those made before the stop (acting does not wait for
    // the spoken line, so step 2's may be among them).
    const clicks = s.acted.length
    expect(s.model.prompts.join("\n")).not.toContain("said:")
    expect(clicks).toBeGreaterThanOrEqual(1)
    expect(s.acted.every((a) => a === "click New")).toBe(true)
  })

  it("a question that contains the word is not a stop: it reaches the planner", async () => {
    const s = setup("teach", [STEP1, DONE], { speakMs: 200 })
    const run = s.t.run()
    await sleep(40)
    s.t.hush()
    s.t.door("how do I stop the recording in this app")
    expect(s.t.state).toBe("running")
    await run
    expect(s.model.prompts[1]).toContain(`said: "how do I stop the recording in this app"`)
  })

  it("tells the planner that a stop or a wait is never a click", () => {
    expect(teachSystemPrompt("You are Cx.", "Anis")).toContain("If Anis asks to stop or to wait, ACTION is done or wait_for_user: never click, type or key.")
  })

  it("shows it is looking from the start, and times the screen read and the plan of a step", async () => {
    // A 30 ms plan, checked against 20: a timer can fire a little early on
    // the event loop's clock, so a 2 ms plan sometimes measured 1 in CI.
    const s = setup("teach", [STEP1, DONE], { userActsAfter: 40, planMs: 30 })
    const events: any[] = []
    s.t.on((e) => events.push(e))
    await s.t.run()
    expect(s.log[1]).toBe(`bubble Looking at the screen…\nYou asked: start a new note\n${END_HINT}`)
    const step = events.find((e) => e.type === "step")
    expect(step.readMs).toBeGreaterThanOrEqual(0)
    expect(step.planMs).toBeGreaterThanOrEqual(20)
  })
})

describe("LiveTeach: the screen changes between planning and acting", () => {
  type Btn = { role: string; label: string; x: number }
  /** A screen whose app, window and controls the test changes at will. */
  function screen() {
    const st = { app: "Notes", window: "Welcome", controls: [{ role: "AXButton", label: "New", x: 10 }] as Btn[], reads: 0 }
    const read = async (): Promise<ScreenView> => {
      st.reads++
      const controls = st.controls.map((c, i) => ({ ...c, id: i + 1 }))
      return {
        app: st.app, window: st.window,
        candidates: controls.map(({ id, role, label }) => ({ id, role, label })),
        rectOf: (id) => { const c = controls.find((x) => x.id === id); return c ? { x: c.x, y: 20, width: 60, height: 24 } : null },
      }
    }
    return { st, read }
  }

  /** Runs `change` once the planner has read the screen: the model's
   *  thinking time is when the listener switches windows. */
  function lesson(mode: TeachMode, replies: string[], change: (n: number) => void, opts: { maxReplans?: number } = {}) {
    const s = setup(mode, replies, { actionsAllowed: true })
    const scr = screen()
    const events: any[] = []
    const rects: number[] = []
    const deps = (s.t as any).deps as TeachDeps
    deps.readScreen = scr.read
    deps.act = async (a) => { rects.push(a.rect.x); return { error: null } }
    const reply = s.model.reply.bind(s.model)
    let n = 0
    s.model.reply = (m, sig) => { change(n++); return reply(m, sig) }
    ;(s.t as any).opts.maxReplans = opts.maxReplans
    s.t.on((e) => events.push(e))
    return { ...s, scr, events, rects }
  }

  const HIGHLIGHT = "TARGET: 1\nACTION: highlight\nSAY: That's New."
  const END = "TARGET: none\nACTION: done\nSAY: Done."

  it("a window change throws the plan away and plans again; the stale spot is never shown", async () => {
    const s = lesson("teach", [HIGHLIGHT, HIGHLIGHT, END], (n) => {
      if (n === 0) { s.scr.st.window = "Settings"; s.scr.st.controls = [{ role: "AXButton", label: "New", x: 200 }] }
    })
    await s.t.run()
    const replans = s.events.filter((e) => e.type === "replanned")
    expect(replans).toHaveLength(1)
    expect(replans[0].reason).toContain('"Welcome" to "Settings"')
    expect(s.log.filter((l) => l.startsWith("move"))).toEqual(["move 200 highlight"])
    expect(s.model.prompts[1]).toContain('window "Settings"')
    expect(s.model.prompts[1]).toContain("The screen changed before you acted")
  })

  it("the pointer moving or a tooltip appearing is not a change", async () => {
    const s = lesson("teach", [HIGHLIGHT, END], (n) => {
      if (n === 0) s.scr.st.controls = [{ role: "AXHelpTag", label: "Create a note", x: 400 }, ...s.scr.st.controls]
    })
    await s.t.run()
    expect(s.events.filter((e) => e.type === "replanned")).toEqual([])
    // New's id changed from 1 to 2 with the tooltip; it is still New that is shown.
    expect(s.log.filter((l) => l.startsWith("move"))).toEqual(["move 10 highlight"])
  })

  it("a target that only moved is shown and clicked where it is now", async () => {
    const s = lesson("act", [STEP1, END], (n) => { if (n === 0) s.scr.st.controls[0].x = 50 })
    await s.t.run()
    expect(s.events.filter((e) => e.type === "replanned")).toEqual([])
    expect(s.log).toContain("move 50 highlight")
    expect(s.rects).toEqual([50])
  })

  it("a target that is gone means planning again", async () => {
    const s = lesson("teach", [HIGHLIGHT, END], (n) => { if (n === 0) s.scr.st.controls = [{ role: "AXButton", label: "Open", x: 10 }] })
    await s.t.run()
    expect(s.events.find((e) => e.type === "replanned")?.reason).toBe('"New" is no longer on screen')
    expect(s.log.filter((l) => l.startsWith("move"))).toEqual([])
  })

  it("act: clicks before the line is said, so a window the line would outlast cannot change under it (#3382)", async () => {
    const s = lesson("act", [STEP1, END], () => {})
    const speak = (s.t as any).deps.speech.say
    ;(s.t as any).deps.speech.say = async (u: any) => { s.scr.st.window = "Other"; return speak(u) }
    await s.t.run()
    expect(s.rects).toEqual([10])
  })

  it("gives up after too many replans in a row instead of looping", async () => {
    const s = lesson("act", Array(10).fill(STEP1), (n) => { s.scr.st.window = `Window ${n}` }, { maxReplans: 2 })
    await s.t.run()
    expect(s.events.filter((e) => e.type === "replanned")).toHaveLength(3)
    expect(s.events.at(-1)).toEqual({ type: "end", reason: "the screen kept changing" })
    expect(s.rects).toEqual([])
    expect(s.log.filter((l) => l.startsWith("move"))).toEqual([])
  })
})

/** Every step reports that it changed the window: a batch goes on only then (#3612). */
function seenToChange(t: LiveTeach): void {
  const deps = (t as any).deps as TeachDeps
  const act = deps.act
  deps.act = async (a) => ({ ...await act(a), changed: true })
}

describe("LiveTeach: several steps from one plan (#3382)", () => {
  const step = (action: string, target: string, say = "Doing it.") => `TARGET: ${target}\nACTION: ${action}\nSAY: ${say}\n`

  it("runs each step of one plan without planning again", async () => {
    const s = setup("act", [step("click", "1") + step("key", "none").replace("SAY", "TEXT: tab\nSAY")], { actionsAllowed: true })
    // The fake app's window changes on the first act, so keep it still.
    const view = fakeApp().view()
    ;(s.t as any).deps.readScreen = async () => view
    seenToChange(s.t)
    await s.t.run()
    expect(s.acted).toEqual(["click New", "key tab"])
    expect(s.model.prompts).toHaveLength(2) // the batch, then "done"
  })

  it("drops the rest when the window changes, and plans again", async () => {
    const s = setup("act", [step("click", "1") + step("click", "1")], { actionsAllowed: true })
    await s.t.run()
    expect(s.acted).toEqual(["click New"])
    expect(s.model.prompts[1]).toContain("Your remaining steps no longer fit")
  })

  it("never takes a done planned before the screen was seen", async () => {
    const s = setup("act", [step("click", "1") + step("done", "none", "All set.")], { actionsAllowed: true })
    const view = fakeApp().view()
    ;(s.t as any).deps.readScreen = async () => view
    await s.t.run()
    expect(s.said).not.toContain("All set.")
    expect(s.model.prompts).toHaveLength(2)
  })

  it("takes only the first step when teaching", async () => {
    const s = setup("teach", [step("click", "1") + step("click", "1")])
    await s.t.run()
    expect(s.acted).toEqual([])
    expect(s.model.prompts.length).toBeGreaterThan(1)
  })

  it("ends a step at its SAY line", () => {
    expect(firstStepEnd("TARGET: 1\nACTION: click\nSAY: Clic")).toBe(0)
    expect(firstStepEnd("TARGET: 1\nSAY:\n")).toBe(0)
    expect(firstStepEnd("SAY: Hi.\nTARGET: 2")).toBe(9)
  })
})

describe("LiveTeach: one instruction, many steps, each checked before the next (#3612)", () => {
  const key = (k: string) => `TARGET: none\nACTION: key\nTEXT: ${k}\nSAY: ${k}.\n`

  /** A board whose score goes up on every key but `dead`. */
  function game(replies: string[], opts: { dead?: string; maxSteps?: number; error?: string } = {}) {
    const s = setup("act", replies, { actionsAllowed: true })
    const t = s.t as any
    let score = 0
    const seq: string[] = []
    t.deps.readScreen = async (): Promise<ScreenView> => {
      if (seq.at(-1) !== "look") seq.push("look")
      return { app: "Browser", window: "2048", candidates: [{ id: 1, role: "AXStaticText", label: `Score ${score}` }], rectOf: () => null }
    }
    t.deps.act = async (a: any) => {
      seq.push(`${a.keys}${a.check ? " checked" : ""}`)
      if (opts.error) return { error: opts.error }
      if (a.keys === opts.dead) return { error: null, changed: false }
      score += 4
      return { error: null, changed: true }
    }
    t.opts.maxSteps = opts.maxSteps
    const events: any[] = []
    s.t.on((e) => events.push(e))
    const effects = () => events.filter((e) => e.type === "effect").map((e) => e.effect)
    return { ...s, seq, events, effects, end: () => events.find((e) => e.type === "end")?.reason }
  }

  it("looks at the screen between every two moves, past twelve steps, and tells the planner what changed", async () => {
    const s = game(Array(15).fill(key("left")))
    await s.t.run()
    expect(s.seq).toEqual(["look", ...Array(15).fill(["left checked", "look"]).flat()])
    expect(s.effects()).toEqual(Array(15).fill("changed"))
    expect(s.model.prompts[1]).toContain('you pressed left. The screen changed (now: "Score 4"; gone: "Score 0")')
    expect(s.end()).toBe("goal reached")
  })

  it("a move that changed nothing drops the rest of its plan and is planned again", async () => {
    const s = game([key("up") + key("left"), key("right")], { dead: "up" })
    await s.t.run()
    expect(s.seq.filter((x) => x !== "look")).toEqual(["up checked", "right checked"])
    expect(s.effects()).toEqual(["no change", "changed"])
    expect(s.model.prompts[1]).toContain("Nothing on screen changed: it did not work")
  })

  it("stops and says so after three tries that changed nothing, or failed", async () => {
    for (const o of [{ dead: "up" }, { error: "not trusted" }]) {
      const s = game(Array(10).fill(key("up")), o)
      await s.t.run()
      await (s.t as any).speaking
      expect(s.seq.filter((x) => x !== "look")).toHaveLength(3)
      expect(s.said.at(-1)).toContain("my last 3 tries changed nothing")
      expect(s.end()).toBe("its own steps changed nothing")
    }
  })

  it("says the task is not finished when it runs out of steps", async () => {
    const s = game(Array(10).fill(key("left")), { maxSteps: 4 })
    await s.t.run()
    await (s.t as any).speaking
    expect(s.said.at(-1)).toBe("That's 4 steps and it isn't finished, so I'll stop here.")
    expect(s.end()).toBe("step limit")
  })

  it("a done on the last allowed step is done, not the limit", async () => {
    const s = game([key("left"), DONE], { maxSteps: 2 })
    await s.t.run()
    expect(s.end()).toBe("goal reached")
  })

  it("stop between two moves sends no other", async () => {
    const s = game(Array(10).fill(key("left")))
    s.t.on((e) => { if (e.type === "effect" && e.n === 2) s.t.door("stop") })
    await s.t.run()
    expect(s.seq.filter((x) => x !== "look")).toHaveLength(2)
  })

  /** The game above, with a moving ad, and `after(moves)` laid over each read. */
  function board(replies: string[], after: (moves: number) => Partial<ScreenView> & { text?: string }) {
    const s = game(replies)
    const deps = (s.t as any).deps
    const read = deps.readScreen
    let ad = 0
    deps.readScreen = async (): Promise<ScreenView> => {
      const v = await read()
      const { text, ...over } = after(s.seq.filter((x) => x !== "look").length)
      const extra = [`Ad ${ad++}`, ...(text ? [text] : [])].map((label, i) => ({ id: i + 2, role: "AXStaticText", label }))
      return { ...v, candidates: [...v.candidates, ...extra], ...over }
    }
    return { ...s, moves: () => s.seq.filter((x) => x !== "look").length }
  }
  const lefts = (n: number) => Array(n).fill(key("left"))

  it("a step whose effect is unknown drops the rest of its plan too", async () => {
    const s = game([key("up") + key("left"), key("right")])
    const act = (s.t as any).deps.act
    ;(s.t as any).deps.act = async (a: any) => {
      if (a.keys !== "up") return act(a)
      s.seq.push("up checked")
      return { error: null, changed: null }
    }
    await s.t.run()
    expect(s.seq.filter((x) => x !== "look")).toEqual(["up checked", "right checked"])
    expect(s.effects()).toEqual(["unknown", "changed"])
  })

  it("stops at Game over while an ad keeps moving, and says so", async () => {
    const s = board([key("left") + key("left") + key("left"), ...lefts(5)], (m) => m >= 2 ? { text: "Game over!" } : {})
    await s.t.run()
    await (s.t as any).speaking
    expect(s.moves()).toBe(2)
    expect(s.end()).toBe("game over")
    expect(s.said.at(-1)).toBe("The game is over, so I'll stop here.")
  }, 20_000)

  it("stops at a Game over that is not among the capped candidates", async () => {
    const s = board(lefts(5), (m) => m >= 1 ? { texts: ["Game over!"] } : {})
    await s.t.run()
    expect([s.moves(), s.end()]).toEqual([1, "game over"])
  }, 20_000)

  it("a Game over left from the last game does not stop a new one", async () => {
    const s = board([key("n"), key("left"), DONE], (m) => m === 0 || m >= 2 ? { text: "Game over!" } : {})
    await s.t.run()
    // Gone after the first move, so the one after the second is this game's.
    expect([s.moves(), s.end()]).toEqual([2, "game over"])
  }, 20_000)

  it("Game over scrolled into view is not the end of a game", async () => {
    const s = board(["TARGET: none\nACTION: scroll\nTEXT: down 5\nSAY: Down.\n", DONE], () => ({}))
    const deps = (s.t as any).deps
    const read = deps.readScreen
    let scrolled = false
    deps.act = async () => { scrolled = true; return { error: null } }
    deps.readScreen = async () => ({ ...await read(), texts: scrolled ? ["Game over"] : [] })
    await s.t.run()
    expect(s.end()).toBe("goal reached")
  }, 20_000)

  it("a dialog that comes up stops the moves; no answer ends the task", async () => {
    const s = board([key("left") + key("left"), ...lefts(5)], (m) => m >= 1 ? { dialog: "Save changes?" } : {})
    await s.t.run()
    expect(s.moves()).toBe(1)
    expect(s.said).toContain("“Save changes?” came up. Shall I go on?")
    expect(s.said.at(-1)).toBe("Okay, I'll stop here.")
    expect(s.end()).toBe("a dialog came up")
  }, 20_000)

  it("a dialog that comes up while the next move is planned stops that move", async () => {
    let up = false
    const s = board(lefts(5), () => up ? { dialog: "Save changes?" } : {})
    const reply = s.model.reply.bind(s.model)
    s.model.reply = (m, sig) => { if (s.model.prompts.length === 1) up = true; return reply(m, sig) }
    await s.t.run()
    expect([s.moves(), s.end()]).toEqual([1, "a dialog came up"])
  }, 20_000)

  it("goes on after a yes, and does not ask again about the same dialog", async () => {
    const s = board([...lefts(3), DONE], (m) => m >= 1 ? { dialog: "Save as" } : {})
    s.t.on((e) => { if (e.type === "step" && e.say.includes("Shall I go on?")) setTimeout(() => s.t.door("yes"), 60) })
    await s.t.run()
    expect(s.said.filter((l) => l.includes("Shall I go on?"))).toHaveLength(1)
    expect([s.moves(), s.end()]).toEqual([3, "goal reached"])
  }, 20_000)

  it("a dialog open from the start is what the task is about", async () => {
    const s = board([...lefts(2), DONE], () => ({ dialog: "Save as" }))
    await s.t.run()
    expect([s.moves(), s.end()]).toEqual([2, "goal reached"])
  }, 20_000)

  it("gameOver: the game's own line, not a text that mentions it", () => {
    const v = (label: string): ScreenView => ({ app: "A", window: null, candidates: [{ id: 1, role: "AXStaticText", label }], rectOf: () => null })
    for (const l of ["Game over!", "GAME OVER - Score 128", "You lose", "Partie terminée", "انتهت اللعبة"]) expect(gameOver(v(l)), l).toBe(l)
    for (const l of ["Score 4", "New game", "When no tile can move any more the game is over and you lose the points of that round."]) expect(gameOver(v(l)), l).toBeNull()
  })

  it("dialogIn: a sheet, an alert and a web page's dialog, by title or first words", () => {
    const el = (id: number, parent: number, role: string, label = "", subrole: string | null = null) =>
      ({ id, parent, role, label, subrole, enabled: true, x: 0, y: 0, width: 9, height: 9 })
    const win = el(0, -1, "AXWindow", "Notes", "AXStandardWindow")
    expect(dialogIn([win, el(1, 0, "AXButton", "New")])).toBeNull()
    expect(dialogIn([win, el(1, 0, "AXStaticText", "Behind"), el(2, 0, "AXSheet"), el(3, 2, "AXGroup"), el(4, 3, "AXStaticText", "Save changes?")])).toBe("Save changes?")
    expect(dialogIn([el(0, -1, "AXWindow", "Delete file", "AXDialog")])).toBe("Delete file")
    expect(dialogIn([win, el(1, 0, "AXGroup", "", "AXApplicationAlertDialog")])).toBe("A dialog")
  })

  it("stepEffect: sure only when the window was compared; a copy or a tab shows nothing", () => {
    expect(stepEffect(true, false, "left")).toBe("changed")
    expect(stepEffect(false, true, "left")).toBe("changed")
    expect(stepEffect(false, false, "left")).toBe("no change")
    expect(stepEffect(null, false, "left")).toBe("unknown")
    expect(stepEffect(false, false, "cmd+c")).toBe("unknown")
    expect(stepEffect(false, false, "shift+tab")).toBe("unknown")
  })
})

describe("findControl", () => {
  const view = (cs: Array<[string, string, number]>): ScreenView => ({
    app: "A", window: null,
    candidates: cs.map(([role, label], i) => ({ id: i + 1, role, label })),
    rectOf: (id) => (cs[id - 1] ? { x: cs[id - 1][2], y: 0, width: 1, height: 1 } : null),
  })
  it("finds a control again by role and label, the nearest one when several match", () => {
    const before = view([["AXButton", "Delete", 10], ["AXButton", "Delete", 300]])
    const after = view([["AXStaticText", "Hint", 0], ["AXButton", "Delete", 290], ["AXButton", "Delete", 20]])
    expect(findControl(before, 1, after)).toBe(3)
    expect(findControl(before, 2, after)).toBe(2)
    expect(findControl(before, 1, view([["AXLink", "Delete", 10]]))).toBeNull()
  })
})

describe("presence look and mode policy", () => {
  it("derives a stable colour and initial, and honours config", () => {
    expect(presenceLook("coder-agent", { name: "Coder" })).toEqual(presenceLook("coder-agent", { name: "Coder" }))
    expect(presenceLook("coder-agent", { name: "Coder" }).initial).toBe("C")
    expect(presenceLook("x", { name: "X", presence: { color: "#112233", initial: "q", allowActions: true } } as any))
      .toMatchObject({ color: "#112233", initial: "Q", allowActions: true })
  })

  const answers = (mode: string, conf: number, next = "click", persist = 0.8) => ({
    mode: { type: "choice", choice: mode, confidence: conf, probabilities: { [mode]: conf } },
    persist: { type: "noul", noul: persist },
    nextAction: { type: "choice", choice: next, confidence: 0.9, probabilities: { [next]: 0.9 } },
  }) as unknown as PresenceModeAnswers

  it("falls back to talk when unsure or undecided, and never acts without permission", () => {
    expect(toPresence(null, true, "")).toMatchObject({ mode: "talk", override: "no-decision" })
    expect(toPresence(answers("teach", 0.4), true, "teach me")).toMatchObject({ mode: "talk", override: "low-confidence", probability: 0.4 })
    expect(toPresence(answers("act", 0.9), true, "click Save")).toMatchObject({ mode: "act", nextAction: "click", persist: true })
    expect(toPresence(answers("quiet", 0.9, "point", 0.9), true, "")).toMatchObject({ mode: "quiet", persist: false, nextAction: "speak" })
  })

  it("an instruction the agent may not act on is answered, never turned into a lesson", () => {
    expect(toPresence(answers("act", 0.9), false, "Go merge and deploy 40"))
      .toMatchObject({ mode: "talk", nextAction: "speak", chose: "act", override: "actions-not-allowed" })
  })

  it("work for the agent is its turn, not a screen session (#3405)", () => {
    for (const request of [
      "okay i see this issue on my clipboard please do me a favor and complete it implement it and ask dev",
      "okay see this thing on my clipboard let's finish that ask for pull request merge then deploy it",
      "I think you got it wrong. Just this issue, it's my clipboard. This needs to be implemented fully",
    ]) {
      expect(asksToAct(request), request).toBe(false)
      expect(toPresence(answers("act", 0.96, "wait_for_user"), true, request), request)
        .toMatchObject({ mode: "talk", nextAction: "speak", chose: "act", override: "not-asked-to-act" })
    }
    for (const request of ["click Sign in", "fill in the name field", "scroll down", "merge it on my screen", "open the PR in this tab"])
      expect(toPresence(answers("act", 0.9), true, request), request).toMatchObject({ mode: "act" })
  })

  it("a question or a go-ahead is the agent's turn, never a screen session (#3525)", () => {
    for (const request of [
      "I don't know if this is possible between the agent while it's working, sending back or streaming whatever the agent is doing back to the talking agent.",
      "Yes, please. Go ahead. Please, go ahead. Yes, we need this. This is really urgent.",
      "Okay, like I've told you we need this to be done the quickest possible.\nRun two agents, three agents",
      "do it",
    ]) {
      expect(asksToAct(request), request).toBe(false)
      expect(toPresence(answers("act", 0.9), true, request), request)
        .toMatchObject({ mode: "talk", nextAction: "speak", chose: "act", override: "not-asked-to-act" })
    }
    for (const request of ["show me the chart on screen", "show me on screen", "open the Settings menu", "draw a cat"])
      expect(toPresence(answers("act", 0.9, "click"), true, request), request).toMatchObject({ mode: "act" })
  })

  it("a screen command acts even when it names a work word (#3459)", () => {
    for (const request of [
      "click the Update button",
      "click Merge",
      "click the Deploy button",
      "open the Issues tab",
      "scroll to the status column",
      "type test in the search field",
      "okay, click the Release button",
    ]) {
      expect(asksToAct(request), request).toBe(true)
      expect(toPresence(answers("act", 0.9, "click"), true, request), request).toMatchObject({ mode: "act", nextAction: "click" })
    }
    for (const request of ["fix the click handler issue", "what type of test is failing", "open a pull request for the tab redesign", "draft the press release"])
      expect(asksToAct(request), request).toBe(false)
  })

  it("a lesson or coaching only when the listener asked to be shown", () => {
    for (const request of ["finish the Reddit drafts right now", "Go merge and deploy 40", "what's on my calendar"])
      expect(toPresence(answers("teach", 0.9), false, request)).toMatchObject({ mode: "talk", nextAction: "speak", override: "not-asked-to-show" })
    for (const request of ["show me how to export this", "where is the export button", "teach me Numbers", "montre-moi comment faire"])
      expect(toPresence(answers("teach", 0.9, "highlight"), false, request)).toMatchObject({ mode: "teach", nextAction: "highlight" })
    expect(toPresence(answers("watch", 0.9, "point"), false, "watch me do it")).toMatchObject({ mode: "watch" })
  })

  // #1493: status and voice questions that once opened a lesson.
  const TALK_ONLY = [
    "where are we on the HeyGen test",
    "how do things look today",
    "how do we stand on the Hasanah release?",
    "where are we with the invoices",
    "where's the tab redesign PR",
    "where is the menu fix deploy",
    "how is the screen recording going",
    "how can we get more clients this month",
    "how to price the new offer",
    "give me the status step by step",
    "what lesson did we learn from the outage",
    "is the tutorial video done",
    "show me the numbers for this week",
    "how do I open the drafts?",
    "où en est le projet Hasanah",
    "comment ça avance aujourd'hui",
    "explique-moi le statut du déploiement",
    // DevOps's 38-phrase run on #1494/#1495: each of these opened a lesson on one head.
    "show me how things look today",
    "show me how the release is going",
    "show me where we are on the release",
    "walk me through where we are on #1493",
    "walk me through the status",
    "can you walk us through what happened yesterday",
    "show me how we're doing on invoices",
    "teach me about the project status",
    "coach me on the client call",
    "guide me through the client status",
    "how can we fix the release",
    "how do I know if the deploy worked",
    "where do we go from here",
    "watch me merge PR 40",
    // Only the wider status words keep these in talk.
    "walk me through where we stand on hiring",
    "walk me through how it's looking this week",
    "guide-moi sur l'avancement",
    "apprends-moi où on en est",
    "montre-moi où on en est",
    "explique-moi comment ça avance",
    // \b does not see "ç" as a letter, so this needs its own boundary.
    "montre-moi comment ça avance",
    "comment on fait pour le déploiement",
  ]
  const SHOW = [
    "show me how to export this",
    "Show me where the export button is",
    "show me on screen how to add a column",
    "teach me how to make a pivot table in Numbers",
    "walk me through exporting a PDF",
    "guide me through the setup",
    "coach me while I fill this form",
    "watch me do it and tell me what I miss",
    "where is the export button",
    "where’s the share icon",
    "how do I turn on dark mode in this app",
    "how do I add a row from the toolbar",
    "montre-moi comment exporter ce fichier",
    "apprends-moi à faire un tableau",
    "où est le bouton partager",
  ]

  it("status and voice questions stay in talk mode, whatever the seat chose (#1493)", () => {
    for (const request of TALK_ONLY) {
      expect(asksToBeShown(request), request).toBe(false)
      for (const mode of ["teach", "watch"])
        expect(toPresence(answers(mode, 0.95, "point"), false, request), request).toMatchObject({ mode: "talk", nextAction: "speak", override: "not-asked-to-show" })
    }
  })

  it("a clear ask to be shown on screen still opens a lesson (#1493)", () => {
    for (const request of SHOW) {
      expect(asksToBeShown(request), request).toBe(true)
      expect(toPresence(answers("teach", 0.9, "highlight"), false, request), request).toMatchObject({ mode: "teach" })
    }
  })
})

describe("action clocks (#3382)", () => {
  it("logs six clocks for an action, with no typed text or control name", async () => {
    const h = setup("act", [STEP1, DONE], { actionsAllowed: true })
    const rows: ActionClocks[] = []
    h.t.on((e) => { if (e.type === "timing") rows.push(e.row) })
    await h.t.run()
    expect(rows).toHaveLength(1)
    const [row] = rows
    for (const clock of CLOCKS.filter((c) => c !== "transport")) expect(row[clock], clock).toBeGreaterThanOrEqual(0)
    expect(row.transport).toBeNull()
    expect(row).toMatchObject({ n: 1, action: "click", app: "Notes", failed: false, asked: 0 })
    expect(JSON.stringify(row)).not.toContain('"New"')
    expect(readActionClocks(JSON.stringify(row) + "\n{cut")).toEqual(rows)
    expect(formatActionClocks(rows)).toContain("median")
  })
})

describe("screen-done check (#3382)", () => {
  const run = async (answer: boolean) => {
    const h = setup("act", [STEP1, DONE], { actionsAllowed: true })
    const asked: string[] = []
    ;(h.t as any).deps.done = async (input: { goal: string }) => { asked.push(input.goal); return answer }
    const said: string[] = []
    h.t.on((e) => { if (e.type === "step") said.push(e.action) })
    await h.t.run()
    return { asked, said, planned: ((h.t as any).deps.model as PlanModel).prompts.length }
  }

  it("ends the task after an action when the screen shows it is met", async () => {
    const { asked, said, planned } = await run(true)
    expect(asked).toHaveLength(1)
    expect(said).toEqual(["click", "done"])
    expect(planned).toBe(1)
  })

  it("asks the planner as before when it does not", async () => {
    const { asked, said, planned } = await run(false)
    expect(asked).toHaveLength(1)
    expect(said).toEqual(["click", "done"])
    expect(planned).toBe(2)
  })
})

describe("screen-done check after a batch (#3382)", () => {
  it("says Done. after the line playing, drops the rest of the queue and does not wait for it", async () => {
    const step = (target: string, say: string, keys = "") => `TARGET: ${target}\nACTION: ${keys ? "key" : "click"}\n${keys ? `TEXT: ${keys}\n` : ""}SAY: ${say}\n`
    const s = setup("act", [step("1", "First line.") + step("none", "Second line.", "tab")], { actionsAllowed: true, speakMs: 40 })
    const view = fakeApp().view()
    ;(s.t as any).deps.readScreen = async () => view
    ;(s.t as any).deps.done = async () => true
    seenToChange(s.t)
    await s.t.run()
    expect(s.acted).toEqual(["click New", "key tab"])
    expect(s.said).toEqual(["First line."])
    await (s.t as any).speaking
    expect(s.said).toEqual(["First line.", "Done."])
  })
})

describe("no click right before typing into the same field (#3382)", () => {
  const roles: Record<number, string> = { 1: "AXButton", 2: "AXTextArea", 3: "AXTextField" }
  const p = (action: Plan["action"], target: number | null, text: string | null = null): Plan => ({ action, target, text, say: "" })
  async function pass(plans: Plan[]) {
    async function* src() { for (const x of plans) yield x }
    const out: Plan[] = []
    for await (const x of dropClickBeforeType(src(), (id) => roles[id])) out.push(x)
    return out.map((x) => `${x.action} ${x.target ?? ""}`.trim())
  }

  it("drops a field click followed by typing there, keeps the rest", async () => {
    expect(await pass([p("click", 2), p("type", 2, "hi"), p("click", 3), p("type", 3, "yo"), p("click", 1)]))
      .toEqual(["type 2", "type 3", "click 1"])
  })

  it("keeps a field click followed by something else, or by nothing", async () => {
    expect(await pass([p("click", 2), p("type", 3, "x")])).toEqual(["click 2", "type 3"])
    expect(await pass([p("click", 2), p("key", null, "cmd+a")])).toEqual(["click 2", "key"])
    expect(await pass([p("click", 2)])).toEqual(["click 2"])
  })

  it("never holds a button click", async () => {
    expect(await pass([p("click", 1), p("type", 1, "x")])).toEqual(["click 1", "type 1"])
  })

  it("a lesson that acts types without the click first", async () => {
    const s = setup("act", [STEP1, "TARGET: 2\nACTION: click\nSAY: Into the body.\nTARGET: 2\nACTION: type\nTEXT: hello\nSAY: Typing it.\n"], { actionsAllowed: true })
    await s.t.run()
    expect(s.acted).toEqual(["click New", "type Body"])
  })
})

describe("the settle's last read is the next look (#3382)", () => {
  const step = (action: string, target: string) => `TARGET: ${target}\nACTION: ${action}\n${action === "key" ? "TEXT: tab\n" : ""}SAY: Doing it.\n`

  it("the next step of a plan acts on the settle's read, without reading again", async () => {
    const s = setup("act", [step("click", "1") + step("key", "none")], { actionsAllowed: true })
    const view = fakeApp().view()
    const seq: string[] = []
    const deps = (s.t as any).deps as TeachDeps
    deps.readScreen = async () => { seq.push("read"); return view }
    seenToChange(s.t)
    const act = deps.act
    deps.act = async (a) => { seq.push(a.action); return act(a) }
    await s.t.run()
    // First look, recheck, click, two settle reads, tab, two settle reads.
    expect(seq.slice(0, 8)).toEqual(["read", "read", "click", "read", "read", "key", "read", "read"])
  })

  it("is read again when the settle's read is older than one poll, or used already", async () => {
    const s = setup("act", [], { actionsAllowed: true })
    const t = s.t as any
    let reads = 0
    t.deps.readScreen = async () => { reads++; return fakeApp().view() }
    const view = fakeApp().view()
    t.settled = { view, at: performance.now() - 1_000 }
    await t.look()
    expect(reads).toBe(1)
    t.settled = { view, at: performance.now() }
    expect(await t.look()).toBe(view)
    await t.look()
    expect(reads).toBe(2)
  })
})
