import { describe, expect, it, vi } from "vitest"
import { renderAppPage } from "../src/daemon/ui/pages/app"
import { APP_AGENTS_MANAGE_CSS, APP_AGENTS_MANAGE_SCRIPT, pickCssRules } from "../src/daemon/ui/pages/app-agents-manage.client"
import { APP_AGENTS_SCRIPT } from "../src/daemon/ui/pages/app-agents.client"
import {
  agmCreateErrors, agmCreateSteps, agmEditSteps, agmField, agmFieldProblem, agmFields, agmFirstError, agmFormOf, agmLimits, agmModelGroups, agmModelHelp, agmSlug, agmWorkspacePath,
} from "../src/agents/agent-form"
import { agmEsc, agmFormHtml, agmIcon, agmModelListHtml, agmRemoveHtml, agmTrapTarget, agmWorkspaceLine } from "../src/daemon/ui/pages/wall-agents"
import { haListHtml, type HaModel } from "../src/daemon/ui/pages/hub-agents"
import { injectFns } from "../src/daemon/ui/inject"

// The phone's Agents tab manages agents (#2144 PR 2): New agent, a "…" per
// row, the Hub's form in a Sheet, the Hub's plans on the phone's route.

const FNS = { agmField, agmFields, agmLimits, agmModelGroups, agmModelHelp, agmSlug, agmFieldProblem, agmCreateErrors, agmFirstError, agmCreateSteps, agmFormOf, agmEditSteps, agmWorkspacePath, agmEsc, agmIcon, agmWorkspaceLine, agmFormHtml, agmModelListHtml, agmRemoveHtml, agmTrapTarget }
const M = "/api/app/agents/manage"
const STATE = {
  exists: true,
  agents: [{ id: "lead", name: "Lead", tier: "claude-code", model: "", mentions: ["@lead"], workspace: "/w/lead", access: "private", systemPrompt: "" }],
  slack: { agentBinding: "" }, discord: { agentBinding: "" }, members: [{ ref: "agent:lead", title: "Team lead" }],
  holds: {}, folders: { base: "/d", home: "/h" },
}
type Reply = { status: number; body: unknown }

/** The manage script in a fake page: elements by id, the document's listeners, fetch. */
function phone(me: { agents: boolean }, route: (url: string, method: string, body: any) => Reply | undefined = () => undefined) {
  const els: Record<string, any> = {}
  const el = (id: string) => els[id] || (els[id] = { id, innerHTML: "", textContent: "", hidden: true, setAttribute() {}, focus() {}, remove() {}, querySelector: () => null })
  const on: Record<string, Array<(ev: any) => void>> = {}
  const document = {
    addEventListener: (t: string, f: (ev: any) => void) => { (on[t] ||= []).push(f) },
    getElementById: (id: string) => el(id),
    createElement: () => ({ id: "", innerHTML: "", querySelector: () => null }),
    body: { appendChild: (e: any) => { els[e.id] = e }, classList: { toggle() {} } },
    querySelector: () => null,
    activeElement: null,
  }
  const calls: Array<{ method: string; url: string; body?: any }> = []
  const fetch = vi.fn(async (url: string, init?: any) => {
    const method = init?.method ?? "GET", body = init?.body ? JSON.parse(init.body) : undefined
    calls.push({ method, url, body })
    const r = route(url, method, body) ?? (url === "/api/app/me" ? { status: 200, body: me } : url === M + "/agents" && method === "GET" ? { status: 200, body: STATE } : { status: 200, body: { ok: true } })
    return { ok: r.status < 400, status: r.status, json: async () => r.body }
  })
  const window: any = {}
  new Function("window", "document", "fetch", "globalThis", injectFns(FNS as Record<string, Function>) + APP_AGENTS_MANAGE_SCRIPT)(window, document, fetch, {})
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)) }
  const btn = (attrs: Record<string, string>) => ({ getAttribute: (k: string) => attrs[k] ?? null, setAttribute() {}, closest: () => null })
  const click = async (attrs: Record<string, string>) => {
    const b = btn(attrs)
    for (const f of on.click || []) f({ target: { closest: (sel: string) => sel === "[data-agm-p],[data-agm-act]" ? b : null } })
    await settle()
  }
  const type = (k: string, value: string) => { for (const f of on.input || []) f({ target: { type: "text", value, getAttribute: (a: string) => (a === "data-agm-f" ? k : null) } }) }
  const submit = async (attrs: Record<string, string>) => {
    const f = btn(attrs)
    for (const h of on.submit || []) h({ preventDefault() {}, target: { closest: () => f } })
    await settle()
  }
  return { agm: window.AXAgm, els, calls, settle, click, type, submit, layer: () => els["agm-phone"]?.innerHTML ?? "", head: () => els["agm-phone-head"].innerHTML as string }
}

describe("the phone page ships it", () => {
  const html = renderAppPage()
  it("with every function the script calls, before the Agents tab, and it parses", () => {
    const script = injectFns(FNS as Record<string, Function>) + APP_AGENTS_MANAGE_SCRIPT
    expect(html).toContain(script)
    expect(html.indexOf(APP_AGENTS_MANAGE_SCRIPT)).toBeLessThan(html.indexOf(APP_AGENTS_SCRIPT))
    expect(() => new Function(script)).not.toThrow()
    expect(html).toContain(APP_AGENTS_MANAGE_CSS)
  })
  it("borrows the Hub's buttons, dialog and folds, not copies", () => {
    expect(APP_AGENTS_MANAGE_CSS).toMatch(/^\.ax-btn \{/m)
    expect(APP_AGENTS_MANAGE_CSS).toMatch(/^\.ax-btn--danger \{/m)
    expect(APP_AGENTS_MANAGE_CSS).toMatch(/^\.wsd__box \{/m)
    expect(APP_AGENTS_MANAGE_CSS).toMatch(/^\.wsf input:not/m)
    expect(APP_AGENTS_MANAGE_CSS).toContain(".agm-sheet {")
    expect(pickCssRules("/* x */ .a { b: 1; }\n@media (x) { .a { c: 2; } }\n.b { d: 3; }", [".a"])).toBe(".a { b: 1; }")
  })
  it("draws the row's \"…\" alone on the phone: no Stop, which needs app:live", () => {
    const m = { rows: [{ id: "coder", name: "Coder", node: "mac", face: "C", state: "working", line: "x", ageMs: 1, unread: 0, runs: 1, taskId: "t" }], counts: { all: 1, working: 1, needs: 0, failed: 0, done: 0, idle: 0 } } as unknown as HaModel
    const out = haListHtml(m, "", { working: true, idle: true }, String, () => "1 min", { acts: "menu" })
    expect(out).toContain('data-ha-menu="coder"')
    expect(out).not.toContain("data-ha-stop")
    expect(haListHtml(m, "", { working: true }, String, () => "1 min", { acts: true })).toContain("data-ha-stop")
  })
})

describe("a phone without app:agents", () => {
  it("shows nothing to manage and reads nothing", async () => {
    const p = phone({ agents: false })
    expect(await p.agm.init({})).toBe(false)
    expect(p.agm.on()).toBe(false)
    expect(p.calls.map((c) => c.url)).toEqual(["/api/app/me"])
    await p.click({ "data-agm-p": "new" })
    expect(p.layer()).toBe("")
  })
})

describe("a phone with app:agents", () => {
  it("creates with the Hub's plan on the phone's route, restarts, then opens Chat with it", async () => {
    const openChat = vi.fn()
    const p = phone({ agents: true })
    expect(await p.agm.init({ openChat, refresh() {} })).toBe(true)
    expect(p.head()).toContain('data-agm-p="new"')
    await p.click({ "data-agm-p": "new" })
    expect(p.layer()).toContain('data-agm-form="new"')
    expect(p.layer()).not.toContain('data-agm-fold="channels"')
    p.type("name", "Sales"); p.type("role", "Sales lead"); p.type("workspace", "~/w/sales")
    await p.submit({ "data-agm-form": "new" })
    const plan = agmCreateSteps({ tier: "claude-code", name: "Sales", role: "Sales lead", workspace: "~/w/sales" }, { slack: "", discord: "" })
    const writes = p.calls.filter((c) => c.method !== "GET")
    expect(writes).toEqual(plan.steps.map((s) => ({ method: s.method, url: s.path.replace("/api/admin/wall/settings", M), body: s.body })))
    expect(writes[0].url).toBe(M + "/agents")
    expect(p.layer()).toBe("")
    expect(p.head()).toContain("Created Sales.")
    expect(p.head()).toContain('data-agm-p="restart"')
    await p.click({ "data-agm-p": "restart" })
    expect(p.calls.at(-1)).toMatchObject({ method: "POST", url: M + "/restart" })
    expect(p.head()).toContain("Waiting for Sales to start")
    p.agm.seen([{ id: "lead" }])
    expect(openChat).not.toHaveBeenCalled()
    p.agm.seen([{ id: "sales", name: "Sales" }])
    expect(openChat).toHaveBeenCalledWith({ id: "sales", name: "Sales" })
    expect(p.head()).toContain("Sales started. Say hello in Chat to test it.")
  })

  it("keeps the form and says the Hub's refusal", async () => {
    const p = phone({ agents: true }, (u, m) => (u === M + "/agents" && m === "POST" ? { status: 400, body: { error: 'Agent "lead" already exists.' } } : undefined))
    await p.agm.init({})
    await p.click({ "data-agm-p": "new" })
    p.type("name", "lead")
    await p.submit({ "data-agm-form": "new" })
    expect(p.els["agm-n-form"].textContent).toBe('Not saved the agent: Agent "lead" already exists.')
    expect(p.layer()).toContain('data-agm-form="new"')
  })

  it("edits, pauses and removes from the row's menu; asks before removing a busy agent", async () => {
    let busy = true
    const p = phone({ agents: true }, (u, m, b) => (u === M + "/agents" && m === "DELETE" && busy && !b.force ? { status: 409, body: { running: 2, error: "@lead has 2 tasks running." } } : undefined))
    await p.agm.init({ refresh() {} })
    let menu = ""
    const dots = { setAttribute() {}, insertAdjacentHTML: (_: string, h: string) => { menu = h } }
    p.agm.menu("lead", dots)
    expect(menu).toMatch(/data-agm-p="edit" data-id="lead".*data-agm-p="pause" data-id="lead".*<hr>.*class="is-danger" data-agm-p="ask" data-id="lead"/s)
    // An agent saved on another computer: managed there.
    menu = ""
    p.agm.menu("far", dots)
    expect(menu).toBe("")
    expect(p.head()).toContain("set up on another computer")
    await p.click({ "data-agm-p": "edit", "data-id": "lead" })
    expect(p.layer()).toContain('data-agm-form="edit" data-id="lead"')
    expect(p.layer()).toContain('value="Team lead"')
    p.type("model", "model-c")
    await p.submit({ "data-agm-form": "edit", "data-id": "lead" })
    expect(p.calls.filter((c) => c.method === "PATCH")).toEqual([{ method: "PATCH", url: M + "/agents", body: { id: "lead", patch: { model: "model-c" } } }])
    await p.click({ "data-agm-p": "pause", "data-id": "lead" })
    expect(p.calls.at(-2)).toEqual({ method: "POST", url: M + "/org/hold", body: { agent: "lead", paused: true } })
    await p.click({ "data-agm-p": "ask", "data-id": "lead" })
    expect(p.layer()).toContain('role="alertdialog"')
    expect(p.calls.some((c) => c.method === "DELETE")).toBe(false)
    await p.click({ "data-agm-act": "remove", "data-id": "lead" })
    expect(p.layer()).toContain("Lead has 2 tasks running.")
    busy = false
    await p.click({ "data-agm-act": "remove-now", "data-id": "lead" })
    expect(p.calls.filter((c) => c.method === "DELETE").at(-1)).toEqual({ method: "DELETE", url: M + "/agents", body: { id: "lead", force: true } })
    expect(p.head()).toContain("Removed Lead. Its workspace folder stays on disk.")
  })
})
