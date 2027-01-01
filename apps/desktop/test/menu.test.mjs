// Run with `npm test` (compiles src/ to dist/ first).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import menu from "../dist/menu.js"

const settings = { openAtLogin: false, showOnLaunch: true, closeAction: "hide", orbVisible: true, globalKey: false, orbAgent: "", orbSounds: true, orbSide: true, welcomeDone: false }
const calls = []
const actions = {
  onToggleWindow: () => calls.push("toggle"),
  onToggleOrb: () => calls.push("orb"),
  onQuit: () => calls.push("quit"),
  onRestartApp: () => calls.push("restart app"),
  onDaemon: (a) => calls.push(a),
  onSetting: (c) => calls.push(c),
  onWelcome: () => calls.push("welcome"),
  onMute: (c) => calls.push(["mute", c]),
  onLumen: (c) => calls.push(["lumen", c]),
}
const state = (over) => ({ windowVisible: true, daemon: { running: true, pid: 9, service: "none" }, busy: null, settings, loginItemSupported: true, startRefusal: null, remote: false, orbVisible: true, talkLine: "Talk: hold the orb (global key off)", orbAgents: [], mutes: { mic: false, speaker: false }, ...over })
const items = (s) => menu.menuTemplate(s, actions).filter((i) => i.type !== "separator")
const byLabel = (s, prefix) => items(s).find((i) => i.label.startsWith(prefix))

test("all the controls are in the menu", () => {
  const labels = items(state()).map((i) => i.label)
  assert.deepEqual(labels, ["Hide AgentX", "Hide orb", "Talk: hold the orb (global key off)", "Orb talks to: no agent yet", "Global talk key", "Orb sounds", "Mute microphone", "Mute speaker", "Daemon: running", "Start", "Stop", "Restart…", "Open at login", "Show the window at launch", "Closing the window", "Restart AgentX", "Quit AgentX"])
  assert.equal(byLabel(state({ windowVisible: false }), "Show").label, "Show AgentX")
})

test("#3942: the side model's row is there only where the node has it on, and says what is read", () => {
  assert.equal(byLabel(state(), "Orb makes room"), undefined)
  const row = byLabel(state({ side: "what it reads" }), "Orb makes room")
  assert.equal(row.checked, true)
  assert.equal(row.toolTip, "what it reads")
  row.click({ checked: false })
  assert.deepEqual(calls.pop(), { orbSide: false })
})

test("#3512: Welcome… is there on macOS only, after the settings, and opens the welcome", () => {
  assert.equal(byLabel(state(), "Welcome"), undefined)
  const labels = items(state({ welcome: true })).map((i) => i.label)
  assert.deepEqual(labels.slice(labels.indexOf("Closing the window"), labels.indexOf("Closing the window") + 3), ["Closing the window", "Welcome…", "Restart AgentX"])
  calls.length = 0
  byLabel(state({ welcome: true }), "Welcome").click()
  assert.deepEqual(calls, ["welcome"])
})

test("orb toggle, talk line and global key follow the state (#2265)", () => {
  assert.equal(byLabel(state({ orbVisible: false }), "Show orb").label, "Show orb")
  const line = "Talk: press ⌥Space, press again to send (Wayland does not let apps see a key held down)"
  const talk = byLabel(state({ talkLine: line }), "Talk:")
  assert.deepEqual([talk.label, talk.enabled], [line, false])
  calls.length = 0
  byLabel(state(), "Hide orb").click()
  byLabel(state(), "Global talk key").click({ checked: true })
  assert.deepEqual(calls, ["orb", { globalKey: true }])
  assert.equal(byLabel(state({ settings: { ...settings, globalKey: true } }), "Global talk key").checked, true)
})

test("daemon buttons follow its status", () => {
  const on = state()
  assert.deepEqual([byLabel(on, "Start").enabled, byLabel(on, "Stop").enabled, byLabel(on, "Restart").enabled], [false, true, true])
  const off = state({ daemon: { running: false } })
  assert.equal(byLabel(off, "Daemon").label, "Daemon: stopped")
  assert.deepEqual([byLabel(off, "Start").enabled, byLabel(off, "Stop").enabled, byLabel(off, "Restart").enabled], [true, false, false])
  const kept = state({ daemon: { running: true, pid: 9, service: "launchd" } })
  assert.equal(byLabel(kept, "Daemon").label, "Daemon: running (kept by launchd)")
  assert.equal(byLabel(kept, "Stop").enabled, false)
  assert.equal(byLabel(kept, "Restart").enabled, true)
  const managed = state({ daemon: { running: false }, startRefusal: "kept by launchd tn.noqta.agentx" })
  assert.equal(byLabel(managed, "Start").label, "Start (kept by launchd tn.noqta.agentx)")
  assert.deepEqual([byLabel(managed, "Start").enabled, byLabel(managed, "Restart").enabled], [false, false])
  const noCfg = state({ daemon: { running: false }, startRefusal: "set AGENTX_CONFIG" })
  assert.equal(byLabel(noCfg, "Start").enabled, false)
  // Running: the plain label, whatever startRefusal says.
  assert.equal(byLabel(state({ startRefusal: "already running" }), "Start").label, "Start")
  const far = state({ remote: true, daemon: { running: true, pid: 9, service: "none", remote: true } })
  assert.deepEqual([byLabel(far, "Start").label, byLabel(far, "Stop").label, byLabel(far, "Restart").label], ["Start (on another machine)", "Stop (on another machine)", "Restart (on another machine)"])
  assert.deepEqual([byLabel(far, "Start").enabled, byLabel(far, "Stop").enabled, byLabel(far, "Restart").enabled], [false, false, false])
  const farDown = state({ remote: true, daemon: { running: false } })
  assert.equal(byLabel(farDown, "Daemon").label, "Daemon: stopped")
  assert.deepEqual([byLabel(farDown, "Start").enabled, byLabel(farDown, "Stop").enabled, byLabel(farDown, "Restart").enabled], [false, false, false])
  const busy = state({ busy: "restarting" })
  assert.equal(byLabel(busy, "Daemon").label, "Daemon: restarting…")
  assert.ok(["Start", "Stop", "Restart"].every((l) => byLabel(busy, l).enabled === false))
})

test("settings items show and change the saved values", () => {
  const s = state({ settings: { ...settings, openAtLogin: true, showOnLaunch: false, closeAction: "quit" } })
  assert.equal(byLabel(s, "Open at login").checked, true)
  assert.equal(byLabel(s, "Show the window").checked, false)
  const radios = byLabel(s, "Closing").submenu
  assert.deepEqual(radios.map((r) => [r.label, r.checked]), [["Hide to the tray", false], ["Quit the app", true]])
  calls.length = 0
  radios[0].click()
  byLabel(s, "Open at login").click({ checked: false })
  byLabel(s, "Quit").click()
  assert.deepEqual(calls, [{ closeAction: "hide" }, { openAtLogin: false }, "quit"])
  assert.equal(byLabel(state({ loginItemSupported: false }), "Open at login").enabled, false)
})

test("Orb talks to: the chosen agent, picked from the node's agents", () => {
  const agents = [{ id: "secretary", name: "Secretary" }, { id: "coder", name: "Coder" }]
  assert.equal(byLabel(state(), "Orb talks to: no agent yet").enabled, false)
  const item = byLabel(state({ orbAgents: agents, settings: { ...settings, orbAgent: "coder" } }), "Orb talks to: Coder")
  assert.deepEqual(item.submenu.map((x) => x.checked), [false, true])
  // A chosen agent that is gone: the node's first is used and shown.
  assert.ok(byLabel(state({ orbAgents: agents, settings: { ...settings, orbAgent: "gone" } }), "Orb talks to: Secretary"))
  assert.ok(byLabel(state({ orbAgents: agents, orbDefault: "coder" }), "Orb talks to: Coder"), "none chosen: the node's default")
  calls.length = 0
  byLabel(state({ orbAgents: agents }), "Orb talks to: Secretary").submenu[1].click()
  assert.deepEqual(calls, [{ orbAgent: "coder" }])
})

test("#2721: the orb's agent list is the tray's list, with the current one checked", () => {
  const agents = [{ id: "secretary", name: "Secretary" }, { id: "coder", name: "Coder" }, { id: "pm", name: "pm" }]
  const s = state({ orbAgents: agents, orbDefault: "coder" })
  const items = menu.orbAgentItems(s, actions)
  assert.deepEqual(items.map((x) => [x.label, x.type, x.checked]), [["Secretary (secretary)", "radio", false], ["Coder (coder)", "radio", true], ["pm", "radio", false]])
  assert.deepEqual(items.map((x) => x.label), byLabel(s, "Orb talks to").submenu.map((x) => x.label), "same list as the tray")
  assert.equal(menu.currentOrbAgent(s).id, "coder")
  calls.length = 0
  items[0].click()
  assert.deepEqual(calls, [{ orbAgent: "secretary" }], "the pick is the orbAgent setting: the next talk goes to it")
  assert.deepEqual(menu.orbAgentItems(state(), actions), [], "no agents yet: nothing to open")
})

test("the build line sits above Quit, shown only when given (#2605 follow-up)", () => {
  const items = menu.menuTemplate(state({ appBuild: "AgentX 0.322.0 · 1a2b3c4d" }), actions)
  const at = items.findIndex((i) => i.label === "AgentX 0.322.0 · 1a2b3c4d")
  assert.ok(at > 0)
  assert.equal(items[at].enabled, false)
  assert.equal(items[at + 1].label, "Quit AgentX")
  assert.equal(menu.menuTemplate(state({}), actions).some((i) => String(i.label).startsWith("AgentX 0.")), false)
})

test("#3108: Restart AgentX restarts the app only, whatever the daemon is doing", () => {
  for (const s of [state(), state({ busy: "restarting" }), state({ daemon: null }), state({ remote: true })]) {
    const item = items(s).find((i) => i.label === "Restart AgentX")
    assert.notEqual(item.enabled, false)
    calls.length = 0
    item.click()
    assert.deepEqual(calls, ["restart app"], "not a daemon action")
  }
  const all = menu.menuTemplate(state({ appBuild: "AgentX 0.322.0 · 1a2b3c4d" }), actions)
  const at = all.findIndex((i) => i.label === "Restart AgentX")
  assert.deepEqual([all[at + 1].label, all[at + 2].label], ["AgentX 0.322.0 · 1a2b3c4d", "Quit AgentX"])
})

test("#3108: the restart logs a line, then relaunches and exits; the app menu has it too", () => {
  const src = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n") // Windows checks out CRLF

  const body = src.slice(src.indexOf("function restartApp()"), src.indexOf("\n}\n", src.indexOf("function restartApp()")))
  const order = ["log(", "app.relaunch()", "app.exit(0)"].map((x) => body.indexOf(x))
  assert.ok(order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1])), "log, then relaunch, then exit")
  assert.equal(/daemon|spawn|exec/i.test(body.replace(/\/\/.*$/gm, "")), false, "the daemon is not touched")
  assert.match(src, /onRestartApp: restartApp/)
  const appMenu = src.slice(src.indexOf("function appMenu()"))
  assert.match(appMenu, /label: "Restart AgentX", click: restartApp/)
  assert.ok((appMenu.match(/\brestart,/g) || []).length === 2, "macOS app menu and the File menu")
})

test("the two mutes are separate, and say what is off", () => {
  const s = state({ mutes: { mic: true, speaker: false } })
  assert.deepEqual([byLabel(s, "Mute microphone").checked, byLabel(s, "Mute speaker").checked], [true, false])
  calls.length = 0
  byLabel(s, "Mute microphone").click({ checked: false })
  byLabel(s, "Mute speaker").click({ checked: true })
  assert.deepEqual(calls, [["mute", { mic: false }], ["mute", { speaker: true }]])
})

test("Lumen's rows show only when it is installed, and the opening choice only while answers go there", () => {
  const labels = (lumen) => items(state({ lumen })).map((i) => i.label).filter((l) => /Lumen|Open when/.test(l))
  assert.deepEqual(labels(undefined), [])
  assert.deepEqual(labels({ running: true, on: false, opens: false }), ["Open Lumen", "Answers in Lumen"])
  assert.deepEqual(labels({ running: true, on: true, opens: false }), ["Open Lumen", "Answers in Lumen", "Open when an agent speaks"])
  const on = state({ lumen: { running: true, on: true, opens: false } })
  assert.equal(byLabel(on, "Open when").checked, false, "off by default")
  assert.equal(byLabel(state({ lumen: { running: false, on: false, opens: false } }), "Answers in").enabled, false, "its settings are its own: only while it runs")
  calls.length = 0
  byLabel(on, "Open Lumen").click()
  byLabel(on, "Answers in").click({ checked: false })
  byLabel(on, "Open when").click({ checked: true })
  assert.deepEqual(calls, [["lumen", "open"], ["lumen", { on: false }], ["lumen", { opens: true }]])
})

test("the orb's right-click menu has the switches, also while no agent is known", () => {
  const labels = (s) => menu.orbMenu(s, actions).filter((i) => i.type !== "separator").map((i) => i.label)
  assert.deepEqual(labels(state()), ["No agent yet", "Mute microphone", "Mute speaker"])
  assert.deepEqual(labels(state({ orbAgents: [{ id: "coder", name: "Coder" }] })), ["Coder (coder)", "Mute microphone", "Mute speaker"])
})
