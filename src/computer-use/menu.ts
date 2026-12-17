// App menus by name and undo (#3418).
//
// A menu path like "Image > Adjustments > Gradient Map" is walked through
// the front app's menu bar with System Events (Accessibility). A path that
// is not found lists what the menu does have, so the next call can fix it.

import { execFile } from "child_process"

/** "Image > Adjustments > Gradient Map" as its parts; also "→" and "›". */
export function parseMenuPath(v: unknown): string[] {
  return String(v ?? "").split(/\s*(?:>|→|›)\s*/).map((p) => p.trim()).filter(Boolean).slice(0, 6)
}

/** Menu items that end a window, tab or app, or throw something away:
 *  these need the person's yes before the agent picks them. */
const FINAL = /^(quit|close|delete|erase|empty trash|log out|shut down|restart|force quit|sign out)\b/i
export function menuRisk(path: string[]): string | null {
  const last = path[path.length - 1] ?? ""
  return FINAL.test(last) ? last : null
}

export interface MenuResult {
  /** The path as the app spells it, when clicked. */
  clicked?: string
  /** Where the walk stopped, and what that menu holds. */
  missing?: { at: string; items: string[] }
  /** The item exists but is greyed out. */
  disabled?: string
  error?: string
}

/** Case-insensitive match of a spoken name to a menu item, "…" ignored. */
export function pickItem(names: string[], want: string): string | null {
  const norm = (s: string) => s.toLowerCase().replace(/[……]|\.\.\./g, "").replace(/\s+/g, " ").trim()
  const w = norm(want)
  return names.find((n) => norm(n) === w) ?? null
}

const MENU_JS = `
function run(argv) {
  const path = JSON.parse(argv[0])
  const norm = (s) => String(s).toLowerCase().replace(/[\\u2026]|\\.\\.\\./g, '').replace(/\\s+/g, ' ').trim()
  const p = Application('System Events').processes.whose({ frontmost: true })[0]
  let level = p.menuBars[0].menuBarItems
  const seen = []
  for (let d = 0; d < path.length; d++) {
    const names = level.name().filter((n) => n !== null && n !== '')
    const k = level.name().findIndex((n) => n !== null && norm(n) === norm(path[d]))
    if (k < 0) return JSON.stringify({ missing: { at: seen.join(' > '), items: names } })
    const item = level[k]
    seen.push(level.name()[k])
    if (d === path.length - 1) {
      if (!item.enabled()) return JSON.stringify({ disabled: seen.join(' > ') })
      item.click()
      return JSON.stringify({ clicked: seen.join(' > ') })
    }
    level = item.menus[0].menuItems
  }
  return JSON.stringify({ error: 'empty path' })
}`

/** Run the path in the front app's menu bar. */
export function macMenu(path: string[]): Promise<MenuResult> {
  return new Promise((resolve) => {
    execFile("osascript", ["-l", "JavaScript", "-e", MENU_JS, JSON.stringify(path)], { timeout: 8_000 }, (err, stdout, stderr) => {
      if (err) return resolve({ error: String(stderr || err.message).trim().replace(/^.*execution error: /, "") })
      try { resolve(JSON.parse(String(stdout)) as MenuResult) } catch { resolve({ error: "the menu could not be read" }) }
    })
  })
}
