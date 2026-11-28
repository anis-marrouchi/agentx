// Draws the AgentX tray menu before (#2330's parent, tray.ts) and after (menuTemplate on main) as HTML.
import { writeFileSync } from "fs"
import { menuTemplate } from "/tmp/ds-tray/src/menu.ts"

type Item = { label?: string; type?: string; enabled?: boolean; checked?: boolean; submenu?: unknown; sublabel?: string }
const noop = () => {}
const before: Item[] = [{ label: "Open AgentX" }, { label: "Reload" }, { type: "separator" }, { label: "Quit AgentX" }]
const after = menuTemplate(
  {
    windowVisible: false,
    daemon: { running: true, pid: 1, service: "launchd tn.noqta.agentx" } as never,
    busy: null,
    settings: { openAtLogin: true, showOnLaunch: false, closeAction: "hide", orbVisible: true, globalKey: true, orbAgent: "dev-session" } as never,
    loginItemSupported: true,
    startRefusal: null,
    remote: false,
    orbVisible: true,
    talkLine: "Talk: hold ⌥Space, release to send",
    orbAgents: [{ id: "dev-session", name: "Dev Session" }, { id: "pm-agent", name: "Hakim" }],
    orbDefault: "dev-session",
  },
  { onToggleWindow: noop, onToggleOrb: noop, onQuit: noop, onDaemon: noop, onSetting: noop },
) as Item[]

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;")
function menu(items: Item[]): string {
  return items
    .map((i) => {
      if (i.type === "separator") return `<div class="sep"></div>`
      const mark = i.type === "checkbox" || i.type === "radio" ? (i.checked ? "✓" : "") : ""
      const off = i.enabled === false ? " off" : ""
      const sub = i.submenu ? `<span class="chev">›</span>` : ""
      const subl = i.sublabel ? `<div class="subl">${esc(i.sublabel)}</div>` : ""
      return `<div class="it${off}"><span class="mk">${mark}</span><span class="lb">${esc(i.label ?? "")}${subl}</span>${sub}</div>`
    })
    .join("")
}
function page(title: string, items: Item[], dark: boolean): string {
  return `<!doctype html><meta charset="utf-8"><style>
body{margin:0;padding:24px;background:${dark ? "#1e1e1e" : "#e8e8ea"};font:13px -apple-system,BlinkMacSystemFont,"Helvetica Neue",sans-serif;color:${dark ? "#f2f2f2" : "#1d1d1f"}}
.cap{font-size:12px;opacity:.65;margin-bottom:10px}
.m{display:inline-block;min-width:280px;padding:5px;border-radius:9px;background:${dark ? "rgba(44,44,46,.97)" : "rgba(246,246,246,.97)"};box-shadow:0 0 0 .5px ${dark ? "rgba(255,255,255,.18)" : "rgba(0,0,0,.18)"},0 10px 30px rgba(0,0,0,.25)}
.it{display:flex;align-items:flex-start;padding:3px 10px 3px 4px;border-radius:5px;line-height:18px}
.it.off{opacity:.4}.mk{width:18px;text-align:center;flex:none}.lb{flex:1}.chev{flex:none;padding-left:16px}
.subl{font-size:11px;opacity:.7}.sep{height:1px;margin:5px 10px;background:${dark ? "rgba(255,255,255,.14)" : "rgba(0,0,0,.12)"}}
</style><div class="cap">${esc(title)}</div><div class="m">${menu(items)}</div>`
}
const out = "/tmp/ds-tray-out"
for (const dark of [false, true]) {
  const t = dark ? "dark" : "light"
  writeFileSync(`${out}/tray-before-${t}.html`, page("AgentX tray menu, before #2330 (tray.ts at 4eaa4d26^). Drawn from the menu code, not a screen capture.", before, dark))
  writeFileSync(`${out}/tray-after-${t}.html`, page("AgentX tray menu, after #2330 + #2357 (menuTemplate, main 11ca1860; Mac: daemon kept by launchd). Drawn from the menu code, not a screen capture.", after, dark))
}
console.log(after.map((i) => i.label ?? "—").join(" | "))
