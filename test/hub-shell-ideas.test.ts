// Ideas in the React simple shell (#2156, PR 2): the menu item and the
// presets that list it, the link back from a task, the pane's states
// (empty, list, gone, error), and the Start dialog's body.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"
import { SHELL_IDEAS, menuNav, type ShellMenu } from "../src/hub/shell"
import { parseHash } from "../src/hub/router"
import { shellPane } from "../src/hub/tasks"
import { DONE_WHEN_MAX, ideaGroups, ideaLine, ideaLinkHash, ideasHref, ideaTaskHref, openIdeas, startBody, type Idea, type IdeasReply } from "../src/hub/ideas"
import { IDEAS_HELP, IdeaCapture, IdeasBody, IdeasPane, type IdeaActions } from "../src/hub/pages/ShellIdeas"
import { TooltipProvider } from "../src/hub/ui"
import { WALL_NAV_GROUPS, hubMenuCatalog, renderWallPage } from "../src/daemon/ui/pages/wall"
import { IDEA_GONE } from "../src/daemon/hub-ideas"

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(TooltipProvider, null, el)))
const at = "2026-12-01T10:00:00.000Z"
const idea = (id: string, o: Partial<Idea> = {}): Idea => ({ id, text: `Idea ${id}`, createdAt: at, updatedAt: at, state: "open", ...o })
const reply = (ideas: Idea[]): IdeasReply => ({ ideas, revision: 4 })
const actions: IdeaActions = { onStart: () => {}, onSave: async () => true, onState: () => {} }

describe("Ideas in the menu", () => {
  it("opens in the shell's centre, with the idea it names", () => {
    expect(SHELL_IDEAS).toMatchObject({ id: "ideas", label: "Ideas", icon: "lightbulb" })
    const p = parseHash(SHELL_IDEAS.href!)
    expect(p.get("page")).toBe("home")
    expect(shellPane(p).pane).toBe("ideas")
    expect(shellPane(parseHash(ideasHref("idea_abc12345")))).toMatchObject({ pane: "ideas", open: "idea_abc12345" })
  })
  it("is a Work page of the catalog, with a count, for the owner only", () => {
    const work = WALL_NAV_GROUPS.find((g) => g.label === "Work")!
    expect(work.items.find((i) => i.key === "ideas")).toMatchObject({ count: "nav-n-ideas", icon: "ideas", ownerOnly: true })
    expect(hubMenuCatalog().find((g) => g.label === "Work")!.items.map((i) => i.key)).toContain("ideas")
    expect(renderWallPage({ owner: true })).toContain('data-nav="ideas"')
    expect(renderWallPage({ owner: false })).not.toContain('data-nav="ideas"')
  })
  it("shows as its own item in a saved menu, never for another viewer", () => {
    const m: ShellMenu = { saved: true, catalog: hubMenuCatalog(), menu: { items: [{ id: "m_aaaaaa", kind: "page", page: "ideas" }] } }
    expect(menuNav(m, true).main.find((i) => i.id === "ideas")).toMatchObject({ href: "#page=home&pane=ideas", icon: "lightbulb" })
    const guest = menuNav(m, false)
    expect([...guest.main, ...guest.hidden].map((i) => i.id)).not.toContain("ideas")
  })
})

describe("a task's link back to its idea", () => {
  it("opens Ideas on that idea, for a viewer the shell is drawn for", () => {
    expect(ideaLinkHash("#idea=idea_abc12345", ["home"])).toBe("#page=home&pane=ideas&open=idea_abc12345")
    expect(ideaLinkHash("#idea=idea_abc12345", [])).toBeNull()
    expect(ideaLinkHash("#status=open", ["home"])).toBeNull()
  })
  it("and an idea links to its task", () => {
    expect(ideaTaskHref("wp-1-abc")).toBe("#page=task&id=wp-1-abc")
  })
})

describe("the pane's parts", () => {
  it("counts and groups the open ideas first", () => {
    const ideas = [idea("a"), idea("b", { state: "done", request: "wp-1", agent: "coder" }), idea("c", { state: "dropped" })]
    expect(ideaGroups(ideas).open.map((i) => i.id)).toEqual(["a"])
    expect(ideaGroups(ideas).closed.map((i) => i.id)).toEqual(["b", "c"])
    expect(openIdeas(reply(ideas))).toBe(1)
    expect(openIdeas(undefined)).toBe(0)
  })
  it("says what became of an idea in words", () => {
    expect(ideaLine(idea("a"))).toBe("")
    expect(ideaLine(idea("a", { request: "wp-1" }))).toContain("Press Start again")
    expect(ideaLine(idea("a", { state: "done", request: "wp-1", agent: "coder", project: "example/shop" }), () => "Coder")).toBe("Started with Coder in example/shop")
    expect(ideaLine(idea("a", { state: "dropped" }))).toBe("Dropped")
  })
  it("builds Start's body: an agent, and Done when at most 300 characters", () => {
    expect(startBody({ agent: "", project: "", doneWhen: "" })).toMatchObject({ field: "agent" })
    expect(startBody({ agent: "coder", project: "", doneWhen: "x".repeat(DONE_WHEN_MAX + 1) })).toMatchObject({ field: "doneWhen" })
    expect(startBody({ agent: " coder ", project: "", doneWhen: "" })).toEqual({ body: { agent: "coder" } })
    expect(startBody({ agent: "coder", project: "example/shop", doneWhen: " the page is live " })).toEqual({ body: { agent: "coder", project: "example/shop", doneWhen: "the page is live" } })
  })
})

describe("the Ideas pane", () => {
  it("has one capture line: Enter saves", () => {
    const out = html(createElement(IdeaCapture, { onAdd: async () => {} }))
    expect(out).toContain('placeholder="Drop an idea, Enter saves"')
    expect(out).toContain('aria-label="New idea"')
  })
  it("empty: says what the inbox is for", () => {
    const out = html(createElement(IdeasBody, { reply: reply([]), actions }))
    expect(out).toContain("No ideas yet")
    expect(out).toContain(IDEAS_HELP.slice(0, 30))
  })
  it("lists open ideas with Start, and folds the rest with their count", () => {
    const out = html(createElement(IdeasBody, { reply: reply([idea("a"), idea("b", { state: "done", request: "wp-1" })]), actions }))
    expect(out).toContain('data-idea="a"')
    expect(out).toContain('data-ideas="start"')
    expect(out).toContain("Started, done and dropped")
    expect(out).not.toContain('data-idea="b"')
    const shown = html(createElement(IdeasBody, { reply: reply([idea("a"), idea("b", { state: "done", request: "wp-1" })]), actions, showClosed: true }))
    expect(shown).toContain('data-idea="b"')
    expect(shown).toContain('href="#page=task&amp;id=wp-1"')
  })
  it("opens on the idea a task links to, folded or not", () => {
    const out = html(createElement(IdeasBody, { reply: reply([idea("a"), idea("b", { state: "done", request: "wp-1" })]), actions, open: "b" }))
    expect(out).toContain('data-idea="b"')
    expect(out).toMatch(/data-idea="b"[^>]*data-focus="true"/)
  })
  it("says an unknown idea is no longer in the inbox, not an error", () => {
    const out = html(createElement(IdeasBody, { reply: reply([idea("a")]), actions, open: "idea_gone0000" }))
    expect(out).toContain(IDEA_GONE)
    expect(out).toContain('role="status"')
    expect(out).not.toContain("Could not read")
  })
  it("error: says so with Try again", () => {
    const out = html(createElement(IdeasBody, { error: "offline", actions }))
    expect(out).toContain("Could not read the ideas")
    expect(out).toContain("Try again")
  })
  it("draws its own header (the shell's centre), loading first", () => {
    const out = html(createElement(IdeasPane, { open: null }))
    expect(out).toContain('data-shell="ideas"')
    expect(out).toContain("<h1")
    expect(out).toContain('data-ideas="capture"')
  })
})
