import { describe, it, expect } from "vitest"
import { LiveTeach, type ScreenView, type TeachDeps } from "../src/voice/live-teach"
import { isExcludedApp, isSpokenYes, riskyClick, riskyKey } from "../src/voice/safety"
import { handleComputer, type ComputerDeps } from "../src/daemon/computer-api"
import { Channel, type LineModel } from "../src/voice/talk-model"
import type { Presence } from "../src/voice/presence"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe("what needs a yes", () => {
  it("knows send, delete, pay and post by name, in English, French and Arabic", () => {
    for (const [label, kind] of [
      ["Send", "send"], ["Envoyer", "send"], ["إرسال", "send"], ["Delete message", "delete"], ["Supprimer", "delete"],
      ["حذف", "delete"], ["Pay now", "pay"], ["Payer", "pay"], ["الدفع", "pay"], ["Publish", "post"], ["Publier", "post"], ["نشر", "post"],
    ]) expect(riskyClick(label, "AXButton"), label).toBe(kind)
    for (const label of ["New", "Search", "Sender name", "Posts", "Open", "رجوع"]) expect(riskyClick(label, "AXButton"), label).toBeNull()
    expect(riskyClick("Search posts to send", "AXTextField")).toBeNull()
  })

  it("asks before Return, except in a search or address field", () => {
    expect(riskyKey("return")).toBe("send")
    expect(riskyKey("return", "Message")).toBe("send")
    expect(riskyKey("return", "Address and Search")).toBeNull()
    expect(riskyKey("return", "Address and search bar")).toBeNull()
    expect(riskyKey("return", "search Smart Search Field")).toBeNull()
    expect(riskyKey("return", "URL")).toBeNull()
    // Form fields named like an address still submit on Return.
    expect(riskyKey("return", "Email address")).toBe("send")
    expect(riskyKey("return", "Shipping address")).toBe("send")
    expect(riskyKey("return", "Location")).toBe("send")
    expect(riskyKey("return", "Adresse e-mail")).toBe("send")
    expect(riskyKey("return", "عنوان البريد")).toBe("send")
    expect(riskyKey("cmd+return", "Search")).toBe("send")
    expect(riskyKey("delete")).toBe("delete")
    expect(riskyKey("backspace", "Body")).toBeNull()
    expect(riskyKey("cmd+delete", "Body")).toBe("delete")
    expect(riskyKey("cmd+shift+d")).toBe("send")
    expect(riskyKey("tab")).toBeNull()
  })

  it("takes only a plain yes", () => {
    for (const t of ["Yes.", "yeah, go ahead", "ok send it", "Oui, vas-y", "نعم", "ايه ابعث", "yes please"]) expect(isSpokenYes(t), t).toBe(true)
    for (const t of ["no", "ok", "yes but not yet", "don't send it", "what does yes do", "لا", ""]) expect(isSpokenYes(t), t).toBe(false)
  })

  it("matches excluded apps by name", () => {
    expect(isExcludedApp("1Password 7")).toBe(true)
    expect(isExcludedApp("Notes")).toBe(false)
    expect(isExcludedApp("Mail", ["mail"])).toBe(true)
  })
})

class Plans implements LineModel {
  prompts: string[] = []
  constructor(private replies: string[]) {}
  reply(message: string, signal?: AbortSignal): AsyncIterable<string> {
    this.prompts.push(message)
    const c = new Channel<string>()
    const text = this.replies.shift() ?? "TARGET: none\nACTION: done\nSAY: Done."
    setTimeout(() => { c.push(text); c.end() }, 2)
    return c.read(signal)
  }
  close() {}
}

function lesson(opts: { label?: string; role?: string; app?: string; excludedApps?: string[]; risky?: boolean; reply?: string; replies?: string[]; speakMs?: number; cutOff?: boolean } = {}) {
  const acted: string[] = []
  const said: string[] = []
  const ends: string[] = []
  const view: ScreenView = {
    app: opts.app ?? "Mail", window: "Draft",
    candidates: [{ id: 1, role: opts.role ?? "AXButton", label: opts.label ?? "Send" }],
    rectOf: () => ({ x: 1, y: 2, width: 30, height: 10 }),
  }
  const presence: Presence = { moveTo() {}, say() {}, clear() {}, park() {}, close() {} }
  const model = new Plans(opts.replies ?? [opts.reply ?? "TARGET: 1\nACTION: click\nSAY: Pressing it."])
  const deps: TeachDeps = {
    readScreen: async () => view,
    presence, model,
    speech: { busy: false, say: async (u: { text: string }) => { said.push(u.text); await sleep(opts.speakMs ?? 0); return !(opts.cutOff && u.text.includes("Yes?")) }, cancel() {} } as any,
    act: async (s) => { acted.push(s.action === "key" ? `key ${s.keys}` : s.action); return { error: null } },
    risky: async () => !!opts.risky,
  }
  const t = new LiveTeach({
    goal: "send the draft", mode: "act", actionsAllowed: true, waitMs: 400, pollMs: 5, excludedApps: opts.excludedApps,
    speaker: { name: "Coder", voice: { provider: "system", elevenlabs: "roger", system: null, fallback: true } },
  }, deps)
  t.on((e) => { if (e.type === "end") ends.push(e.reason) })
  const run = t.run()
  const asked = async () => { while (!said.some((s) => s.includes("Yes?"))) await sleep(5) }
  return { t, run, acted, said, ends, model, asked }
}

describe("the gate in a live lesson (#3382)", () => {
  it("presses Send only after a spoken yes, also after a hush", async () => {
    const s = lesson()
    await s.asked()
    await sleep(20)
    expect(s.acted).toEqual([])
    s.t.hush()
    s.t.door("Yes.")
    await s.run
    expect(s.acted).toEqual(["click"])
    expect(s.said).toContain("“Send” would send. Yes?")
  })

  it("one yes heard after the question performs one send, and the step's own line is not said first", async () => {
    const s = lesson({ speakMs: 30, reply: "TARGET: 1\nACTION: click\nSAY: Sending it now." })
    await s.asked()
    await sleep(60) // the question has played
    s.t.door("Yes.")
    await s.run
    expect(s.acted).toEqual(["click"])
    expect(s.said.filter((l) => l.includes("Yes?"))).toHaveLength(1)
    expect(s.said).not.toContain("Sending it now.")
    expect(s.model.prompts).toHaveLength(2) // the plan, then done: not the same click again
  })

  it("does not take a yes said before the question was spoken", async () => {
    const s = lesson({ speakMs: 50 })
    await s.asked() // the question is still being spoken
    s.t.door("Yes.")
    await s.run
    expect(s.acted).toEqual([])
    expect(s.model.prompts[1]).toContain("did not say yes")
  })

  it("does not take a yes when the question was cut off or not played", async () => {
    const s = lesson({ cutOff: true })
    await s.asked()
    await sleep(20)
    s.t.door("Yes.")
    await s.run
    expect(s.acted).toEqual([])
    expect(s.said).toContain("Okay, I won't.")
  })

  it("presses nothing on silence", async () => {
    const s = lesson()
    await s.run
    expect(s.acted).toEqual([])
    expect(s.ends).toEqual(["not confirmed"])
  })

  it("takes anything else as a no and lets the next plan answer it", async () => {
    const s = lesson()
    await s.asked()
    s.t.door("no, show me the subject first")
    await s.run
    expect(s.acted).toEqual([])
    expect(s.model.prompts[1]).toContain("did not say yes")
    expect(s.model.prompts[1]).toContain("show me the subject first")
  })

  it("presses nothing when stopped while asking", async () => {
    const s = lesson()
    await s.asked()
    s.t.door("stop")
    await s.run
    expect(s.acted).toEqual([])
  })

  it("asks before Return", async () => {
    const s = lesson({ reply: "TARGET: none\nACTION: key\nTEXT: return\nSAY: Sending." })
    await s.run
    expect(s.acted).toEqual([])
    expect(s.said.join()).toContain("would send")
  })

  it("asks before a send shortcut spoken during the lesson, and presses it after the yes (#3714)", async () => {
    const s = lesson({ replies: [
      "TARGET: none\nACTION: wait_for_user\nSAY: Have a look.",
      "TARGET: none\nACTION: key\nTEXT: cmd+shift+d\nSAY: Sending.",
    ] })
    while (!s.said.includes("Have a look.")) await sleep(5)
    s.t.door("press command shift D")
    await s.asked()
    await sleep(20)
    expect(s.acted).toEqual([])
    s.t.door("Yes.")
    await s.run
    expect(s.acted).toEqual(["key cmd+shift+d"])
  })

  it("asks before Return after typing in a form field named like an address", async () => {
    const typeThenReturn = (label: string, role: string) => lesson({ label, role, replies: [
      "TARGET: 1\nACTION: type\nTEXT: a@b.co\nSAY: Typing it.",
      "TARGET: none\nACTION: key\nTEXT: return\nSAY: Next.",
    ] })
    const form = typeThenReturn("Email address", "AXTextField")
    await form.run
    expect(form.acted).toEqual(["type"])
    expect(form.said.join()).toContain("would send")
    const search = typeThenReturn("Search", "AXSearchField")
    await search.run
    expect(search.acted).toEqual(["type", "key return"])
  })

  it("lets the seat add a question, and asks nothing otherwise", async () => {
    const plain = lesson({ label: "Next" })
    await plain.run
    expect(plain.acted).toEqual(["click"])
    const flagged = lesson({ label: "Next", risky: true })
    await flagged.run
    expect(flagged.acted).toEqual([])
    expect(flagged.said.join()).toContain("may not be undone")
  })

  it("plans and does nothing in an excluded app", async () => {
    const s = lesson({ app: "1Password" })
    await s.run
    expect(s.model.prompts).toEqual([])
    expect(s.acted).toEqual([])
    expect(s.ends).toEqual(["1Password is an excluded app"])
  })
})

describe("excluded apps on the computer tool", () => {
  it("refuses to read or act", async () => {
    const touched: string[] = []
    const deps = {
      isRunningTurn: () => true, allowActions: () => true, floorHeldByOther: () => null, log() {},
      frontApp: async () => "Passwords",
      read: async () => { touched.push("read"); throw new Error("unused") },
      press: async () => { touched.push("press"); return { error: null } },
    } as unknown as ComputerDeps
    for (const body of [{ action: "look" }, { action: "key", keys: "tab" }, { action: "click", target: "Copy" }]) {
      expect((await handleComputer(deps, "POST", { agentId: "a", ...body })).status).toBe(403)
    }
    expect(touched).toEqual([])
  })

  const computer = (fronts: (string | null)[], touched: string[]) => ({
    isRunningTurn: () => true, allowActions: () => true, floorHeldByOther: () => null, log() {},
    frontApp: async () => fronts.length > 1 ? fronts.shift()! : fronts[0],
    open: async (t: string) => { touched.push(`open ${t}`); return { opened: t, error: null } },
    press: async () => { touched.push("press"); return { error: null } },
    scroll: async () => { touched.push("scroll"); return null },
    pointer: () => { touched.push("point"); return { moveTo() {}, say() {}, clear() {} } },
    read: async () => { touched.push("read"); return { app: "Mail", window: "", ocr: false, items: [] } },
  }) as unknown as ComputerDeps

  it("does not open an excluded app", async () => {
    const touched: string[] = []
    const r = await handleComputer(computer(["Finder"], touched), "POST", { agentId: "a", action: "open", target: "/Applications/1Password.app" })
    expect(r.status).toBe(403)
    expect(touched).toEqual([])
  })

  it("says no when a link brings an excluded app forward", async () => {
    const touched: string[] = []
    const r = await handleComputer(computer(["Finder", "1Password 7"], touched), "POST", { agentId: "a", action: "open", target: "onepassword://search" })
    expect(r.status).toBe(403)
    expect((r.body as any).error).toContain("1Password 7")
  })

  it("does nothing unread when the front app is unknown", async () => {
    const touched: string[] = []
    const deps = computer([null], touched)
    const rect = { x: 1, y: 2, width: 3, height: 4 }
    for (const body of [{ action: "key", keys: "tab" }, { action: "open", target: "https://x.co" }, { action: "point", rect }, { action: "scroll", rect }, { action: "scroll" }]) {
      expect((await handleComputer(deps, "POST", { agentId: "a", ...body })).status, body.action).toBe(409)
    }
    expect(touched).toEqual([])
    // A look still reads the window, and the read checks the app.
    expect((await handleComputer(deps, "POST", { agentId: "a", action: "look" })).status).toBe(200)
  })
})
