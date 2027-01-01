import { describe, expect, it } from "vitest"
import { createGate, runScenario, stepsFor, type SceneApi } from "../docs/.vitepress/theme/sim/player"
import type { AppBridge, Scenario, Step } from "../docs/.vitepress/theme/sim/types"

function fakes(opts: { rect?: { x: number; y: number; w: number; h: number } | null; origin?: { x: number; y: number; scale?: number }; chatPoint?: { x: number; y: number } | null } = {}) {
  const log: string[] = []
  const scene: SceneApi = {
    caption: (t) => { log.push(`caption:${t}`) },
    terminalOpen: async (t) => { log.push(`terminal.open:${t ?? ""}`) },
    terminalType: async (t, out) => { log.push(`terminal.type:${t}:${out.length}`) },
    terminalClose: async () => { log.push("terminal.close") },
    appOpen: async () => { log.push("scene.appOpen") },
    focus: (w) => { log.push(`focus:${w}`) },
    windowOpen: async (w, page) => { log.push(`window.open:${w}:${page ?? ""}`) },
    windowClose: async (w) => { log.push(`window.close:${w}`) },
    moveCursorTo: async (x, y) => { log.push(`cursor:${x},${y}`) },
    clickPulse: async () => { log.push("pulse") },
    appOrigin: () => opts.origin ?? { x: 0, y: 0 },
    chatOpen: async (chats) => { log.push(`chat.open:${chats.map((c) => c.id).join(",")}`) },
    chatSelect: async (id) => { log.push(`chat.select:${id}`) },
    chatSend: async (t) => { log.push(`chat.send:${t}`) },
    chatReceive: async (id, t) => { log.push(`chat.receive:${id}:${t}`) },
    orb: async () => {},
    chatPoint: (spot) => {
      log.push(`chat.point:${typeof spot === "string" ? spot : spot.chat}`)
      return opts.chatPoint === undefined ? { x: 5, y: 6 } : opts.chatPoint
    },
  }
  const app: AppBridge = {
    load: async (h) => { log.push(`load:${h}`) },
    go: async (h) => { log.push(`go:${h}`) },
    rect: async (t) => { log.push(`rect:${t}`); return opts.rect === undefined ? { x: 0, y: 0, w: 10, h: 10 } : opts.rect },
    click: async (t) => { log.push(`click:${t}`) },
    type: async (t, text) => { log.push(`type:${t}:${text}`) },
    push: async (e) => { log.push(`push:${e.kind}`) },
    theme: () => {},
  }
  return { log, scene, app }
}

const scenario = (steps: Step[]): Scenario => ({ id: "t", title: "T", blurb: "", seed: { agents: [] }, steps })

describe("docs sim player", () => {
  it("opens and closes the Files and Browser windows on a computer, not on a phone (#2665)", async () => {
    const steps: Step[] = [
      { do: "window.open", window: "files", page: "reports/sales-week-48.md" },
      { do: "window.open", window: "browser", page: "issue" },
      { do: "window.close", window: "files" },
      { do: "caption", text: "end" },
    ]
    const pc = fakes()
    expect(await runScenario(scenario(steps), pc.scene, pc.app, { signal: new AbortController().signal })).toBe("done")
    expect(pc.log).toEqual(["window.open:files:reports/sales-week-48.md", "window.open:browser:issue", "window.close:files", "caption:end"])
    expect(stepsFor(scenario(steps), "phone").map((st) => st.do)).toEqual(["caption"])
  })

  it("runs the steps in order", async () => {
    const { log, scene, app } = fakes()
    const steps: number[] = []
    const r = await runScenario(scenario([
      { do: "caption", text: "Hi" },
      { do: "terminal.open", title: "zsh" },
      { do: "terminal.type", text: "agentx up", output: ["a", "b"] },
      { do: "app.open", hash: "#page=home" },
      { do: "app.go", hash: "#page=tasks" },
      { do: "app.push", event: { kind: "agent", agent: "coder", status: "working" } },
      { do: "focus", window: "terminal" },
      { do: "terminal.close" },
    ]), scene, app, { signal: new AbortController().signal, onStep: (i) => steps.push(i) })
    expect(r).toBe("done")
    expect(steps).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    expect(log).toEqual([
      "caption:Hi", "terminal.open:zsh", "terminal.type:agentx up:2",
      "scene.appOpen", "load:#page=home", "focus:app", "go:#page=tasks",
      "push:agent", "focus:terminal", "terminal.close",
    ])
  })

  it("moves the pointer to the target's centre in scene px, then clicks", async () => {
    const { log, scene, app } = fakes({ rect: { x: 100, y: 40, w: 60, h: 20 }, origin: { x: 200, y: 50, scale: 0.5 } })
    await runScenario(scenario([
      { do: "app.click", target: "text:Send" },
      { do: "app.type", target: "placeholder:Message", text: "hello" },
    ]), scene, app, { signal: new AbortController().signal })
    // x = 200 + (100 + 30) * 0.5 = 265, y = 50 + (40 + 10) * 0.5 = 75
    expect(log).toEqual([
      "focus:app", "rect:text:Send", "cursor:265,75", "pulse", "click:text:Send",
      "focus:app", "rect:placeholder:Message", "cursor:265,75", "pulse", "type:placeholder:Message:hello",
    ])
  })

  it("still clicks when the target has no rect, without moving the pointer", async () => {
    const { log, scene, app } = fakes({ rect: null })
    await runScenario(scenario([{ do: "app.click", target: "text:Gone" }]), scene, app, { signal: new AbortController().signal })
    expect(log).toEqual(["focus:app", "rect:text:Gone", "click:text:Gone"])
  })

  it("stops mid-run when aborted", async () => {
    const { log, scene, app } = fakes()
    const ac = new AbortController()
    const p = runScenario(scenario([
      { do: "caption", text: "one" },
      { do: "wait", ms: 10_000 },
      { do: "caption", text: "two" },
    ]), scene, app, { signal: ac.signal })
    await new Promise((r) => setTimeout(r, 20))
    ac.abort()
    expect(await p).toBe("aborted")
    expect(log).toEqual(["caption:one"])
  })

  it("does not wait on a hung bridge call after abort", async () => {
    const { scene, app } = fakes()
    app.load = () => new Promise(() => {})
    const ac = new AbortController()
    const p = runScenario(scenario([{ do: "app.open", hash: "#x" }]), scene, app, { signal: ac.signal })
    setTimeout(() => ac.abort(), 10)
    expect(await p).toBe("aborted")
  })

  it("holds at the gate while paused", async () => {
    const { log, scene, app } = fakes()
    const gate = createGate()
    gate.pause()
    const p = runScenario(scenario([{ do: "caption", text: "one" }]), scene, app, { signal: new AbortController().signal, gate: gate.wait })
    await new Promise((r) => setTimeout(r, 20))
    expect(log).toEqual([])
    gate.resume()
    expect(await p).toBe("done")
    expect(log).toEqual(["caption:one"])
  })

  it("plays the steps for this screen: `on` matches, and no terminal on a phone", () => {
    const s = { id: "x", title: "x", blurb: "x", seed: { agents: [] }, steps: [
      { do: "caption", text: "both" },
      { do: "caption", text: "pc", on: "computer" },
      { do: "caption", text: "ph", on: "phone" },
      { do: "terminal.open" },
    ] } as Scenario
    const words = (form: "computer" | "phone") => stepsFor(s, form).map((st) => (st.do === "caption" ? st.text : st.do))
    expect(words("computer")).toEqual(["both", "pc", "terminal.open"])
    expect(words("phone")).toEqual(["both", "ph"])
    expect(stepsFor(s)).toEqual(stepsFor(s, "computer"))
  })

  it("drives the chat window: the pointer goes to the chat, Start or the box, then it acts (#2664)", async () => {
    const { log, scene, app } = fakes()
    const r = await runScenario(scenario([
      { do: "chat.open", chats: [{ id: "bf", name: "BotFather", bot: true }] },
      { do: "chat.select", chat: "bf" },
      { do: "chat.start" },
      { do: "chat.send", text: "/newbot" },
      { do: "chat.receive", chat: "bf", text: "A name?" },
      { do: "focus", window: "chat" },
    ]), scene, app, { signal: new AbortController().signal })
    expect(r).toBe("done")
    expect(log).toEqual([
      "chat.open:bf",
      "focus:chat", "chat.point:bf", "cursor:5,6", "pulse", "chat.select:bf",
      "focus:chat", "chat.point:start", "cursor:5,6", "pulse", "chat.send:/start",
      "focus:chat", "chat.point:composer", "cursor:5,6", "pulse", "chat.send:/newbot",
      "chat.receive:bf:A name?",
      "focus:chat",
    ])
  })

  it("stops with the spot's name when it is not in the chat window", async () => {
    const { scene, app } = fakes({ chatPoint: null })
    await expect(runScenario(scenario([{ do: "chat.start" }]), scene, app, { signal: new AbortController().signal }))
      .rejects.toThrow("not in the chat window: start")
  })

  it("passes `after` on to the app, to type inside a file", async () => {
    const { scene, app } = fakes()
    const seen: unknown[] = []
    app.type = async (t, text, _ms, after) => { seen.push([t, text, after]) }
    await runScenario(scenario([{ do: "app.type", target: "label:agentx.json", text: ",x", after: "\"group\": \"all\"" }]), scene, app, { signal: new AbortController().signal })
    expect(seen).toEqual([["label:agentx.json", ",x", "\"group\": \"all\""]])
  })

  it("plays the chat steps on a phone too", () => {
    const s = scenario([{ do: "chat.open", chats: [] }, { do: "terminal.open" }, { do: "chat.send", text: "hi" }])
    expect(stepsFor(s, "phone").map((st) => st.do)).toEqual(["chat.open", "chat.send"])
  })
})

describe("docs sim player: the orb (#2664)", () => {
  it("hands an orb step to the scene with only the orb's own fields", async () => {
    const { scene, app } = fakes()
    const seen: unknown[] = []
    scene.orb = async (cmd) => { seen.push(cmd) }
    const r = await runScenario(
      scenario([{ do: "orb", show: true }, { do: "orb", state: "speaking", size: "picture", say: "Hi", draw: "rain" }]),
      scene, app, { signal: new AbortController().signal },
    )
    expect(r).toBe("done")
    expect(seen).toEqual([{ show: true }, { state: "speaking", size: "picture", say: "Hi", draw: "rain" }])
  })
})
