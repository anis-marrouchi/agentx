import { describe, expect, it, vi } from "vitest"
import { renderAppPage } from "../src/daemon/ui/pages/app"
import { APP_IDEAS_SCRIPT } from "../src/daemon/ui/pages/app-ideas.client"

// The phone's Ideas page (#2156 PR 2): opened from More, listed only for a
// phone with app:ideas, the same inbox through /api/app/ideas.

type Reply = { status: number; body: unknown }

/** The script in a fake page: the panel, its More entry, fetch. */
function phone(me: Record<string, unknown>, route: (url: string, method: string, body: any) => Reply | undefined = () => undefined) {
  const box: any = { className: "", innerHTML: "", on: {} as Record<string, (ev: any) => void>, addEventListener(t: string, f: any) { this.on[t] = f }, querySelector: () => null }
  const loader = { replaceWith: vi.fn() }
  const panel = { hidden: false, querySelector: (s: string) => (s === ".ax-af-loader" ? loader : null), appendChild: vi.fn() }
  const entry = { hidden: true }
  const listeners: Record<string, Array<() => void>> = {}
  const document = {
    getElementById: (id: string) => (id === "panel-ideas" ? panel : null),
    querySelector: (s: string) => (s === '[data-more-scope="ideas"]' ? entry : null),
    createElement: () => box,
    addEventListener: (t: string, f: () => void) => { (listeners[t] ||= []).push(f) },
    activeElement: null,
  }
  const calls: Array<{ method: string; url: string; body?: any }> = []
  const fetch = vi.fn(async (url: string, init?: any) => {
    const method = init?.method ?? "GET", body = init?.body ? JSON.parse(init.body) : undefined
    calls.push({ method, url, body })
    const r: Reply = url === "/api/app/me" ? { status: 200, body: me } : route(url, method, body) ?? { status: 200, body: { ideas: [], revision: 0 } }
    return { ok: r.status < 400, status: r.status, json: async () => r.body }
  })
  new Function("document", "fetch", APP_IDEAS_SCRIPT)(document, fetch)
  const settle = () => new Promise((r) => setTimeout(r, 0))
  return { box, entry, loader, calls, settle, panel }
}

const at = new Date().toISOString()

describe("the phone page ships it", () => {
  it("as a More page listed only once the phone may use it, and the script parses", () => {
    const html = renderAppPage()
    expect(html).toContain('id="panel-ideas"')
    expect(html).toMatch(/<li data-more-scope="ideas" hidden><a href="#ideas" data-more="ideas">/)
    expect(html).toContain(APP_IDEAS_SCRIPT)
    expect(() => new Function(APP_IDEAS_SCRIPT)).not.toThrow()
  })
})

describe("a phone without app:ideas", () => {
  it("keeps Ideas out of More, reads nothing, and says how to allow it", async () => {
    const p = phone({ id: "tok_phone", ideas: false })
    await p.settle(); await p.settle()
    expect(p.entry.hidden).toBe(true)
    expect(p.calls.map((c) => c.url)).toEqual(["/api/app/me"])
    expect(p.box.innerHTML).toContain("agentx app ideas tok_phone on")
  })
})

describe("a phone with app:ideas", () => {
  it("lists the open ideas with Start, then starts one with the agent, project and Done when", async () => {
    const ideas = [
      { id: "idea_aaaaaaaa1", text: "Weekly summary <b>", createdAt: at, updatedAt: at, state: "open" },
      { id: "idea_aaaaaaaa2", text: "Old one", createdAt: at, updatedAt: at, state: "dropped" },
    ]
    const p = phone({ id: "tok_phone", ideas: true }, (url, method) => {
      if (url === "/api/app/ideas" && method === "GET") return { status: 200, body: { ideas, revision: 2 } }
      if (url === "/api/app/ideas/choices") return { status: 200, body: { agents: [{ id: "coder", name: "Coder" }], projects: ["example/shop"] } }
      if (url.endsWith("/start")) return { status: 200, body: { ok: true, idea: { ...ideas[0], state: "done", request: "wp-1", agent: "coder" }, request: "wp-1", existing: false } }
      return undefined
    })
    await p.settle(); await p.settle()
    expect(p.entry.hidden).toBe(false)
    expect(p.loader.replaceWith).toHaveBeenCalledWith(p.box)
    expect(p.box.innerHTML).toContain('placeholder="Drop an idea, Enter saves"')
    expect(p.box.innerHTML).toContain("Weekly summary &lt;b&gt;")
    expect(p.box.innerHTML).toContain('data-idp-go="idea_aaaaaaaa1"')
    // The dropped one is folded, with its count.
    expect(p.box.innerHTML).toContain("Started, done and dropped <span>1</span>")
    expect(p.box.innerHTML).not.toContain("Old one")
    // Start opens in the row with the choices.
    const button = (attr: string, value: string) => ({ hasAttribute: (a: string) => a === attr, getAttribute: (a: string) => (a === attr ? value : null) })
    p.box.on.click({ target: { closest: () => button("data-idp-go", "idea_aaaaaaaa1") } })
    await p.settle(); await p.settle()
    expect(p.box.innerHTML).toContain('data-idp-start="idea_aaaaaaaa1"')
    expect(p.box.innerHTML).toContain('<option value="example/shop">')
    const form = {
      hasAttribute: () => false, getAttribute: (a: string) => (a === "data-idp-start" ? "idea_aaaaaaaa1" : null),
      elements: { agent: { value: "coder" }, project: { value: "example/shop" }, doneWhen: { value: " the page is live " } },
    }
    p.box.on.submit({ preventDefault() {}, target: form })
    await p.settle(); await p.settle()
    expect(p.calls.find((c) => c.url.endsWith("/start"))).toMatchObject({ method: "POST", url: "/api/app/ideas/idea_aaaaaaaa1/start", body: { agent: "coder", project: "example/shop", doneWhen: "the page is live" } })
    expect(p.box.innerHTML).toContain("Started. Coder picks it up within a minute")
  })
})
