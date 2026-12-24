// #3805: how each test app is started, put in its start state and asked
// what it shows. Test pages and files only, in a temporary folder.

import { execFile } from "child_process"
import { mkdirSync, realpathSync, writeFileSync } from "fs"
import { dirname, join } from "path"
import { fileURLToPath } from "url"
import { promisify } from "util"
import { HELPER } from "../../src/computer-use/screen"
import { Tab, sleep, until } from "./cdp"
import type { AppId, AppState } from "./commands"

const run = promisify(execFile)
const HERE = dirname(fileURLToPath(import.meta.url))
export async function osa(script: string): Promise<string> {
  const { stdout } = await run("osascript", ["-e", script], { timeout: 10_000 })
  return stdout.trim()
}
const quote = (s: string) => `"${s.replace(/(["\\])/g, "\\$1")}"`

export interface Session {
  /** Bring the app to the front, in the named start state. */
  reset(start: string): Promise<void>
  state(): Promise<AppState>
  /** Null when the test's own window is in front, else what is. */
  notInFront(): Promise<string | null>
  arm(): Promise<void>
  /** When the app got the press (Date.now()), or null when it cannot say. */
  pressedAt(): Promise<number | null>
  stop(): Promise<void>
}

const frontPid = async () => Number(await osa(`tell application "System Events" to get unix id of first process whose frontmost is true`))
const frontName = () => osa(`tell application "System Events" to get name of first process whose frontmost is true`)

abstract class CdpSession implements Session {
  constructor(protected tab: Tab) {}
  abstract clean(start: string): Promise<void>
  abstract state(): Promise<AppState>
  async reset(start: string) {
    await this.clean(start)
    await this.tab.watch()
    if (await this.notInFront()) {
      await osa(`tell application "System Events" to set frontmost of (first process whose unix id is ${this.tab.proc.pid}) to true`)
      await until("the test window in front", 5_000, async () => !(await this.notInFront()))
    }
  }
  async notInFront() { return await frontPid() === this.tab.proc.pid ? null : await frontName() }
  async arm() { await this.tab.armed() }
  pressedAt() { return this.tab.pressedAt() }
  stop() { return this.tab.close() }
}

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
const chromeArgs = (dir: string, extra: string[]) => [
  `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "--disable-sync", "--window-position=40,60", "--window-size=1200,760", ...extra,
]

class ChromePage extends CdpSession {
  static async start(dir: string, extra: string[]) {
    return new ChromePage(await Tab.launch(CHROME, [...chromeArgs(join(dir, "chrome"), extra), `file://${join(HERE, "page.html")}`], /page\.html/))
  }
  async clean() { await this.tab.eval("window.reset(), scrollTo(0, 0)") }
  async state() { return { pressed: await this.tab.eval<string>("window.pressed") } }
}

const shape = (id: string, type: "rectangle" | "text", x: number, y: number, extra: object = {}) => ({
  id, type, x, y, width: 180, height: 80, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid",
  strokeWidth: 2, strokeStyle: "solid", roughness: 0, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1, version: 1,
  versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, ...extra,
})
/** A named box: the words are drawn on the canvas, so only pixels carry them. */
const box = (id: string, text: string, x: number, y: number) => [
  shape(id, "rectangle", x, y, { groupIds: [`g-${id}`] }),
  shape(`${id}-text`, "text", x + 40, y + 27, {
    groupIds: [`g-${id}`], width: 100, height: 25, text, originalText: text, fontSize: 20, fontFamily: 2,
    textAlign: "left", verticalAlign: "top", containerId: null, lineHeight: 1.25, autoResize: true,
  }),
]
const BOARD = [
  ...box("billing", "Billing", 250, 180), ...box("warehouse", "Warehouse", 560, 180),
  ...box("orders-a", "Orders", 250, 380), ...box("orders-b", "Orders", 560, 380),
]

class Canvas extends CdpSession {
  static async start(dir: string, extra: string[]) {
    const tab = await Tab.launch(CHROME, [...chromeArgs(join(dir, "canvas"), extra), "https://excalidraw.com/"], /excalidraw\.com/)
    return new Canvas(tab)
  }
  async clean() {
    // Set after the page's own last save, or it writes over the board.
    await this.tab.send("Page.enable")
    const seed = `localStorage.setItem("excalidraw", ${JSON.stringify(JSON.stringify(BOARD))}); localStorage.removeItem("excalidraw-state")`
    const { identifier } = await this.tab.send("Page.addScriptToEvaluateOnNewDocument", { source: `if (location.host === "excalidraw.com") { ${seed} }` })
    await this.tab.send("Page.reload")
    await sleep(300)
    await until("the canvas", 20_000, () => this.tab.eval<boolean>(`!!document.querySelector('[data-testid="toolbar-rectangle"]') && !!localStorage["excalidraw-state"]`))
    await this.tab.send("Page.removeScriptToEvaluateOnNewDocument", { identifier })
    await sleep(300)
  }
  async state() {
    // The app saves its state a moment after each change.
    await sleep(500)
    return this.tab.eval<AppState>(`(() => {
      const s = JSON.parse(localStorage["excalidraw-state"] || "{}")
      const picked = Object.keys(s.selectedElementIds || {}).filter((k) => s.selectedElementIds[k]).map((k) => k.replace(/-text$/, ""))
      return {
        tool: (s.activeTool || {}).type || "", selected: [...new Set(picked)].join(","),
        menu: document.querySelector('[data-testid="main-menu-trigger"]').getAttribute("aria-expanded") === "true" || document.querySelector('[data-testid="dropdown-menu"]') ? "open" : "",
        map: s.minimapEnabled ? "on" : "", items: String(JSON.parse(localStorage.excalidraw || "[]").filter((e) => !e.isDeleted).length),
      }
    })()`)
  }
}

class VsCode extends CdpSession {
  static async start(dir: string) {
    const root = join(dir, "shop")
    for (const d of ["server", "client"]) { mkdirSync(join(root, d), { recursive: true }); writeFileSync(join(root, d, "index.ts"), `export const side = "${d}"\n`) }
    writeFileSync(join(root, "notes.md"), "# Notes\n")
    writeFileSync(join(root, "readme.md"), "# Shop\n")
    const user = join(dir, "code")
    mkdirSync(join(user, "User"), { recursive: true })
    writeFileSync(join(user, "User", "settings.json"), JSON.stringify({
      "telemetry.telemetryLevel": "off", "update.mode": "none", "extensions.autoUpdate": false, "extensions.autoCheckUpdates": false,
      "workbench.startupEditor": "none", "workbench.tips.enabled": false, "security.workspace.trust.enabled": false,
      "chat.disableAIFeatures": true, "git.openRepositoryInParentFolders": "never", "window.newWindowDimensions": "default",
    }))
    const tab = await Tab.launch("/Applications/Visual Studio Code.app/Contents/MacOS/Code", [
      `--user-data-dir=${user}`, `--extensions-dir=${join(dir, "ext")}`, "--skip-welcome", "--skip-release-notes", "--disable-workspace-trust", "--new-window", root,
    ], /workbench/)
    const s = new VsCode(tab)
    await until("the VS Code file list", 30_000, () => tab.eval<boolean>(`document.querySelectorAll(".explorer-folders-view .monaco-list-row").length >= 4`))
    // Both folders open, so two rows read index.ts.
    for (const d of ["client", "server"]) {
      await tab.eval(`(() => { const r = [...document.querySelectorAll(".explorer-folders-view .monaco-list-row")].find((e) => e.textContent.trim() === ${JSON.stringify(d)});
        if (r.getAttribute("aria-expanded") !== "true") for (const t of ["mousedown", "mouseup", "click"]) r.querySelector(".monaco-icon-label").dispatchEvent(new MouseEvent(t, { bubbles: true, view: window })) })()`)
      await sleep(400)
    }
    await until("both folders open", 5_000, () => tab.eval<boolean>(`[...document.querySelectorAll(".explorer-folders-view .monaco-list-row")].filter((e) => e.textContent.trim() === "index.ts").length === 2`))
    return s
  }
  private combo(key: string, code: string, vk: number, shift = false) { return this.tab.key(key, code, vk, 4 | (shift ? 8 : 0)) }
  async clean() {
    if ((await this.state()).panel) await this.combo("j", "KeyJ", 74)
    if ((await this.state()).view !== "Explorer") await this.combo("E", "KeyE", 69, true)
    for (let i = 0; i < 4 && (await this.state()).tab; i++) { await this.combo("w", "KeyW", 87); await sleep(150) }
    const s = await until("VS Code's start state", 5_000, async () => { const now = await this.state(); return !now.tab && !now.panel && now.view === "Explorer" ? now : null })
    if (!s) throw new Error("VS Code is not in its start state")
  }
  async state() {
    await sleep(250)
    return this.tab.eval<AppState>(`(() => {
      const shown = (e) => !!e && e.getBoundingClientRect().height > 0
      const name = (e) => (e?.getAttribute("aria-label") || "").replace(/ \\(.*$/, "").replace(/ - .*$/, "")
      const side = document.querySelector(".part.sidebar"), panel = document.querySelector(".part.panel"), tab = document.querySelector(".tab.active")
      const file = tab?.getAttribute("data-resource-name") || ""
      const from = /[\\/](server|client)[\\/]/.exec(tab?.querySelector("[title]")?.title || tab?.title || tab?.getAttribute("aria-label") || "")?.[1]
        || /(server|client)/.exec(tab?.textContent || "")?.[1] || (file === "index.ts" ? [...document.querySelectorAll(".breadcrumbs-control .monaco-icon-label")][0]?.textContent : "")
      return {
        view: shown(side) ? name(document.querySelector(".part.activitybar .action-item.checked .action-label")) : "",
        tab: file && from ? file + " (" + from + ")" : file,
        panel: shown(panel) ? name(document.querySelector(".part.panel .composite-bar .action-item.checked .action-label")) || "open" : "",
      }
    })()`)
  }
}

abstract class ScriptSession implements Session {
  abstract reset(start: string): Promise<void>
  abstract state(): Promise<AppState>
  abstract notInFront(): Promise<string | null>
  abstract stop(): Promise<void>
  async arm() {}
  async pressedAt() { return null }
}

class Finder extends ScriptSession {
  private constructor(private root: string, private id: string) { super() }
  static async start(dir: string) {
    const root = join(realpathSync(dir), "bench files")
    mkdirSync(root)
    const files: Record<string, number> = { "invoice-march.txt": 900, "holiday-plan.txt": 400, "report.txt": 1500, "report copy.txt": 2500, "budget.csv": 300, "budget.txt": 700 }
    for (const [f, size] of Object.entries(files)) writeFileSync(join(root, f), "x".repeat(size))
    const id = await osa(`tell application "Finder"
      set w to make new Finder window to (POSIX file ${quote(root)} as alias)
      set bounds of w to {80, 90, 1080, 690}
      return id of w
    end tell`)
    return new Finder(root, id)
  }
  private get w() { return `Finder window id ${this.id}` }
  async reset() {
    await osa(`tell application "Finder"
      set target of ${this.w} to (POSIX file ${quote(this.root)} as alias)
      set current view of ${this.w} to list view
      set sort column of list view options of ${this.w} to column id name column of list view options of ${this.w}
      set index of ${this.w} to 1
      select ${this.w}
      set selection to {}
      activate
    end tell`)
    await until("the test folder in front", 5_000, async () => !(await this.notInFront()))
    await sleep(400)
  }
  async state() {
    await sleep(300)
    const out = await osa(`tell application "Finder"
      set names to ""
      repeat with f in (get selection)
        set names to names & name of f & ","
      end repeat
      set s to "" & (name of sort column of list view options of ${this.w})
      return names & "|" & (current view of ${this.w} as text) & "|" & s & "|" & (name of (target of ${this.w} as alias))
    end tell`)
    const [selected, view, sort, folder] = out.split("|")
    return { selected: selected.replace(/,$/, ""), view, sort, folder }
  }
  async notInFront() {
    if (await frontName() !== "Finder") return await frontName()
    return await osa(`tell application "Finder" to get id of front Finder window`) === this.id ? null : "another Finder window"
  }
  async stop() { await osa(`tell application "Finder" to close ${this.w}`).catch(() => {}) }
}

/** Only panes made of links to other panes: a wrong press changes no setting. */
const PANES: Record<string, { url: string; title: string }> = {
  general: { url: "x-apple.systempreferences:com.apple.systempreferences.GeneralSettings", title: "General" },
  accessibility: { url: "x-apple.systempreferences:com.apple.Accessibility-Settings.extension", title: "Accessibility" },
}

class Settings extends ScriptSession {
  private constructor(private wasOpen: boolean) { super() }
  static async start() {
    return new Settings(await osa(`tell application "System Events" to exists process "System Settings"`) === "true")
  }
  // Read with the helper: System Events gives no window name on macOS 27,
  // and talking to System Settings itself makes macOS ask for permission.
  private async title(): Promise<string> {
    const { stdout } = await run(HELPER, ["read", "--max", "50"], { timeout: 10_000, maxBuffer: 8 * 1024 * 1024 })
    const read = JSON.parse(stdout) as { app: string; window?: string | null; elements: { role: string; value?: string | null }[] }
    if (read.app !== "System Settings") return ""
    // General leaves the window title empty; its name is the first text.
    // Battery adds its charge after a dash.
    const name = read.window || read.elements.find((e) => e.role === "AXStaticText" && e.value)?.value || ""
    return name.split(" – ")[0]
  }
  async reset(start: string) {
    // General first: "back" then has one place to go.
    for (const p of start === "general" ? [PANES.general] : [PANES.general, PANES[start]]) {
      await run("open", [p.url])
      await until(`System Settings, ${p.title}`, 10_000, async () => await this.title() === p.title)
      await sleep(500)
    }
    await until("System Settings in front", 5_000, async () => !(await this.notInFront()))
  }
  async state() { await sleep(700); return { pane: await this.title() } }
  async notInFront() { const n = await frontName(); return n === "System Settings" ? null : n }
  async stop() { if (!this.wasOpen) await run("pkill", ["-x", "System Settings"]).catch(() => {}) }
}

/** `extra`: more Chrome flags, for a check without a window. */
export function start(app: AppId, dir: string, extra: string[] = []): Promise<Session> {
  switch (app) {
    case "chrome": return ChromePage.start(dir, extra)
    case "canvas": return Canvas.start(dir, extra)
    case "vscode": return VsCode.start(dir)
    case "finder": return Finder.start(dir)
    case "settings": return Settings.start()
  }
}
