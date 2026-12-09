// Approved pieces stay on every path (#2616). The mic was lost on the Task
// page by a merge (#2532) because nothing checked it. These tests read the
// register (docs/design/screens.md) and fail when a box you write to an
// agent in loses the mic, or a new box comes without it.
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { MicButton, appendWords, type Recorder } from "../src/hub/shell/Mic"

const root = new URL("..", import.meta.url).pathname
const read = (p: string) => readFileSync(join(root, p), "utf8")
const register = read("docs/design/screens.md")

/** The "Boxes you write to an agent in" table: file and form marker. */
function boxes(): { name: string; file: string; marker: string }[] {
  const at = register.indexOf("## Boxes you write to an agent in")
  const end = register.indexOf("\n## ", at + 1)
  const out: { name: string; file: string; marker: string }[] = []
  for (const line of register.slice(at, end).split("\n")) {
    const m = /^\|\s*([^|`]+?)\s*\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|/.exec(line)
    if (m) out.push({ name: m[1], file: m[2], marker: m[3] })
  }
  return out
}

/** The source of the <form …> … </form> that carries the marker. */
function formWith(src: string, marker: string): string {
  const i = src.indexOf(marker)
  if (i < 0) return ""
  const start = src.lastIndexOf("<form", i)
  const end = src.indexOf("</form>", i)
  return start < 0 || end < 0 ? "" : src.slice(start, end)
}

const MIC = /<(MicButton|BoxMic)\b/

describe("every box you write to an agent in has the mic", () => {
  const list = boxes()
  it("the register lists the boxes", () => {
    // The Task page's comment and run steer are the shared composer (#2101 R18).
    expect(list.map((b) => b.file)).toEqual([
      "src/hub/shell/Composer.tsx",
      "src/hub/feed/FeedPage.tsx",
      "src/hub/pages/ShellLocalSession.tsx",
    ])
  })
  it("the Task page writes in the shared composer, not a box of its own (#2101 R18)", () => {
    for (const f of ["src/hub/task/TaskPage.tsx", "src/hub/task/TaskRuns.tsx"]) expect(read(f)).not.toMatch(/<textarea/)
    expect(read("src/hub/task/TaskPage.tsx")).toMatch(/<Composer\b/)
  })
  for (const b of list) {
    it(`${b.name}: the mic is in its form`, () => {
      const form = formWith(read(b.file), b.marker)
      expect(form, `no <form> with ${b.marker} in ${b.file}`).not.toBe("")
      expect(form).toContain("<textarea")
      expect(form, `${b.name} lost the mic`).toMatch(MIC)
      expect(read(b.file)).toMatch(/from "(\.\/|\.\.\/shell\/)Mic"/)
    })
  }
  it("a new box with a textarea outside Settings is in the register", () => {
    const files: string[] = []
    const walk = (d: string) => {
      for (const n of readdirSync(join(root, d))) {
        const p = d + "/" + n
        if (statSync(join(root, p)).isDirectory()) { if (n !== "settings") walk(p) }
        else if (p.endsWith(".tsx")) files.push(p)
      }
    }
    walk("src/hub")
    // Not a box to an agent: the workflow's inputs as JSON; an idea's words
    // edited in the owner's inbox (#2156), which reach an agent only by Start.
    const notToAgent = new Set(["src/hub/pages/ShellWorkflows.tsx", "src/hub/pages/ShellIdeas.tsx"])
    const listed = new Set(list.map((b) => b.file))
    const unlisted = files.filter((f) => !listed.has(f) && !notToAgent.has(f) && /<form[\s\S]*?<textarea/.test(read(f)))
    expect(unlisted, "add the box to docs/design/screens.md with the mic").toEqual([])
  })
})

describe("the mic button", () => {
  const rec = (over: Partial<Recorder> = {}): Recorder => ({
    canRecord: true, recording: false, lastUrl: "", start() {}, stop() {}, toggle() {}, play() {}, ...over,
  })
  it("draws the round mic when the browser can record", () => {
    const html = renderToStaticMarkup(createElement(MicButton, { recorder: rec() }))
    expect(html).toContain('aria-label="Record a voice message"')
    expect(html).toContain("data-mic")
    expect(html).toContain('aria-pressed="false"')
  })
  it("shows recording, and draws nothing where the browser cannot record", () => {
    expect(renderToStaticMarkup(createElement(MicButton, { recorder: rec({ recording: true }) }))).toContain('aria-pressed="true"')
    expect(renderToStaticMarkup(createElement(MicButton, { recorder: rec({ canRecord: false }) }))).toBe("")
  })
  it("spoken words join what is in the box", () => {
    expect(appendWords("", "hello")).toBe("hello")
    expect(appendWords("check this ", "and that")).toBe("check this and that")
  })
})

describe("one side menu", () => {
  it("old pages draw the React side menu into the old menu's slot", () => {
    const frame = read("src/hub/shell/HubMenuFrame.tsx")
    expect(frame).toMatch(/import \{ SideMenu, SideRail \} from "\.\/SideMenu"/)
    expect(read("src/hub/App.tsx")).toContain("HubMenuFrame")
    // The old menu's rows step aside, so no page shows two menus (#2602).
    expect(read("src/daemon/ui/pages/wall.ts")).toContain("is-react-menu")
  })
  it("on a phone the closed menu stays hidden: no id rule sets the old menu's display", () => {
    // `.ax-wall.is-react-menu #wall-nav { display: flex }` beat the phone's
    // `.ax-wall:not(.is-sheet) .ax-wall__nav { display: none }` and drew the
    // menu over the Task page and the feed (#2616).
    const css = read("src/hub/styles.css")
    for (const rule of css.match(/[^{}]*#wall-nav\s*\{[^}]*\}/g) ?? []) {
      expect(rule, rule.trim()).not.toMatch(/\{[^}]*(^|[;\s{])display\s*:/)
    }
    expect(read("src/daemon/ui/pages/hub-nav.ts")).toContain(".ax-wall:not(.is-sheet) .ax-wall__nav { display: none; }")
  })
})
