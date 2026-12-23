// #3092: Waiting on you holds clear duplicates and had no search. A search
// box, chips by kind (with "Closed as superseded – Agree?"), Agree with all
// of them after one confirm, and /hub#page=requests&id=<id> opening one card.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  agreeCall, collapseSame, notFinished, requestLinkHash, waitingChips, waitingFilter, waitingFind, waitingSuperseded, waitingWhy, wizardSteps,
  type WaitingItem,
} from "../src/hub/waiting"
import { supersededAsk } from "../src/requests/owner-check"
import type { RequestRecord } from "../src/requests/store"
import { BulkAgree, WaitingBody, WaitingDetail } from "../src/hub/pages/ShellWaiting"
import { send } from "../src/hub/pages/NeedsWizard"
import { TooltipProvider } from "../src/hub/ui"

const html = (el: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(TooltipProvider, null, el)))

// The question is the server's own words, so the chip follows any change to it.
const askOf = (id: string, link: string) => supersededAsk({ id, agentId: "coder", text: "Fix the login page", state: "declined" } as RequestRecord, link).question
const sup = (n: number): WaitingItem => ({ key: `request:req-s${n}`, kind: "request", title: `Old login fix ${n}`, ask: askOf(`req-s${n}`, `https://example.com/pull/${n}`), agent: "coder" })
const items: WaitingItem[] = [
  { key: "card:c1", kind: "card", title: "Merge the invoices PR?", ask: "CI is green.", agent: "builder" },
  { key: "card:c2", kind: "card", title: "Send the newsletter?", agent: "writer" },
  { key: "schedule:s1", kind: "schedule", title: "Start the weekly backup check", agent: "devops" },
  { key: "request:req-n1", kind: "request", title: "Rename the docs folder", ask: "Not finished. Ask coder to pick it up again?", agent: "coder" },
  sup(1), sup(2), sup(3),
]

describe("chips and search (#3092)", () => {
  it("a request closed as superseded is told by the server's question", () => {
    expect(askOf("req-x", "https://example.com/pull/9")).toMatch(/^Closed as superseded by https:\/\/example.com\/pull\/9\. Agree\?$/)
    expect(waitingSuperseded(sup(1))).toBe(true)
    expect(waitingSuperseded(items[3])).toBe(false)
    expect(waitingSuperseded({ kind: "card", ask: sup(1).ask })).toBe(false)
  })
  it("All, the kinds most first, the superseded ones last under their own chip; counts add up", () => {
    const chips = waitingChips(items)
    expect(chips.map((c) => [c.label, c.n])).toEqual([
      ["All", 7], ["Decision", 2], ["Request", 1], ["Schedule", 1], ["Closed as superseded – Agree?", 3],
    ])
    expect(chips.slice(1).reduce((n, c) => n + c.n, 0)).toBe(7)
    expect(waitingChips(items.slice(0, 3)).some((c) => c.id === "superseded")).toBe(false)
  })
  it("a chip keeps its kind; the search matches every word, any case, the agent's name too", () => {
    expect(waitingFilter(items, "superseded", "").map((i) => i.key)).toEqual(["request:req-s1", "request:req-s2", "request:req-s3"])
    expect(waitingFilter(items, "request", "").map((i) => i.key)).toEqual(["request:req-n1"])
    expect(waitingFilter(items, "", "LOGIN fix 2").map((i) => i.key)).toEqual(["request:req-s2"])
    expect(waitingFilter(items, "", "pull/3").map((i) => i.key)).toEqual(["request:req-s3"])
    expect(waitingFilter(items, "", "ci green").map((i) => i.key)).toEqual(["card:c1"])
    const nameOf = (id: string) => (id === "writer" ? "Nadia Writer" : id)
    expect(waitingFilter(items, "", "nadia", nameOf).map((i) => i.key)).toEqual(["card:c2"])
    expect(waitingFilter(items, "card", "backup")).toEqual([])
    expect(waitingFilter(items, "", "   ")).toHaveLength(7)
  })
  it("the pane draws the search, the chips with counts, and the bulk Agree for the superseded shown", () => {
    const out = html(createElement(WaitingBody, { list: { items, later: 0, errors: [] } }))
    expect(out).toContain('data-waiting="search"')
    expect(out).toContain('aria-label="Search what waits"')
    expect(out).toContain('data-chip="all"')
    expect(out).toMatch(/data-chip="superseded"[^>]*>Closed as superseded – Agree\?<span[^>]*>3<\/span>/)
    expect(out).toContain("Agree with all 3")
    // The one request still to do is folded under Not finished (#3275).
    for (const i of items.filter((x) => x.key !== "request:req-n1")) expect(out).toContain(`data-waiting-item="${i.key}"`)
    expect(out).toContain('data-waiting="requests"')
    expect(out).toContain("1 request your agents stopped before they were done")
  })
  it("a search or a chip opens Not finished, so a match in it shows", () => {
    for (const p of [{ search: "docs folder" }, { chip: "request" }]) {
      expect(html(createElement(WaitingBody, { list: { items, later: 0, errors: [] }, ...p }))).toContain('data-waiting-item="request:req-n1"')
    }
    expect(html(createElement(WaitingBody, { list: { items, later: 0, errors: [] } }))).not.toContain('data-waiting-item="request:req-n1"')
  })
  it("filtered: only what matches, the bulk Agree counts only those; no match has Show all", () => {
    const out = html(createElement(WaitingBody, { list: { items, later: 0, errors: [] }, chip: "superseded", search: "fix 1" }))
    expect(out).toContain('data-waiting-item="request:req-s1"')
    expect(out).not.toContain('data-waiting-item="request:req-s2"')
    expect(out).not.toContain('data-waiting-item="card:c1"')
    // One is not "all 1".
    expect(out).toMatch(/data-waiting="bulk-agree"[^>]*>Agree<\/button>/)
    const none = html(createElement(WaitingBody, { list: { items, later: 0, errors: [] }, search: "nothing like this" }))
    expect(none).toContain("Nothing matches")
    expect(none).toContain("Show all")
    expect(none).not.toContain('data-waiting="bulk"')
    // Without a superseded item shown, no bulk bar.
    expect(html(createElement(WaitingBody, { list: { items, later: 0, errors: [] }, chip: "card" }))).not.toContain('data-waiting="bulk"')
    expect(html(createElement(BulkAgree, { items: [] }))).toBe("")
  })
})

describe("Agree closes the request (#3092)", () => {
  afterEach(() => vi.unstubAllGlobals())
  it("one item: Agree, close it; disagree on its task; no pick-up or later", () => {
    const out = html(createElement(WaitingDetail, { item: sup(1) }))
    expect(out).toContain('data-answer-act="agree"')
    expect(out).toContain("Agree, close it")
    expect(out).toContain("Disagree: reply on the task")
    expect(out).not.toContain('data-answer-act="yes"')
    expect(out).not.toContain('data-answer-act="later"')
  })
  it("sent as the owner's close, not the decide call (which refuses a request waiting on the owner)", async () => {
    expect(agreeCall(sup(2))).toEqual({ path: "/api/admin/wall/request/close", body: { id: "req-s2", action: "drop", reason: "The owner agreed it was superseded." } })
    const calls: Array<{ url: string; body: unknown }> = []
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) })
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
    expect((await send(sup(2), "no", null)).error).toBeUndefined()
    await send(items[3], "no", null)
    expect(calls).toEqual([
      { url: "/api/admin/wall/request/close", body: { id: "req-s2", action: "drop", reason: "The owner agreed it was superseded." } },
      { url: "/api/admin/wall/decide", body: { key: "request:req-n1", action: "no" } },
    ])
  })
  it("a superseded request never folds with one still to do, so agreeing cannot close that one (#3275)", () => {
    const todo: WaitingItem = { ...items[3], key: "request:req-n2", title: sup(1).title }
    expect(collapseSame([sup(1), todo]).map((e) => [e.item.key, e.copies.length])).toEqual([["request:req-s1", 0], ["request:req-n2", 0]])
    expect(notFinished(sup(1))).toBe(false)
    expect(notFinished(todo)).toBe(true)
    expect(wizardSteps([sup(1), sup(2), todo]).every((s) => s.kind === "one")).toBe(true)
  })
  it("asked twice: one Agree closes both, each through the owner's close", async () => {
    const twin = { ...sup(2), title: sup(1).title }
    expect(collapseSame([sup(1), twin])).toEqual([{ item: sup(1), copies: [twin] }])
    const urls: string[] = []
    vi.stubGlobal("fetch", async (url: string) => { urls.push(url); return new Response(JSON.stringify({ ok: true }), { status: 200 }) })
    await send(sup(1), "no", null, [twin])
    expect(urls).toEqual(["/api/admin/wall/request/close", "/api/admin/wall/request/close"])
  })
  it("why it waits says it was replaced, not stopped before it was done", () => {
    expect(waitingWhy(sup(1))).toContain("newer work replaced it")
    expect(waitingWhy(items[3])).toContain("stopped before it was done")
  })
  it("a refused close comes back as not sent, with the reason", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "req-s3 is already closed" }), { status: 409 }))
    expect((await send(sup(3), "no", null)).error).toBe("req-s3 is already closed")
  })
})

describe("/hub#page=requests&id=<id> (#3092)", () => {
  it("opens that item in Waiting on you, when the shell is drawn", () => {
    expect(requestLinkHash("#page=requests&id=req-s2", ["home"])).toBe("#page=home&pane=waiting&open=req-s2")
    expect(requestLinkHash("page=requests&id=card%3Ac1", ["home"])).toBe("#page=home&pane=waiting&open=card%3Ac1")
    expect(requestLinkHash("#page=requests", ["home"])).toBe("#page=home&pane=waiting")
    expect(requestLinkHash("#page=requests&id=req-s2", [])).toBeNull()
    expect(requestLinkHash("#page=home&pane=waiting", ["home"])).toBeNull()
  })
  it("finds it by key or by the id after its kind", () => {
    expect(waitingFind(items, "req-s2")?.key).toBe("request:req-s2")
    expect(waitingFind(items, "request:req-s2")?.key).toBe("request:req-s2")
    expect(waitingFind(items, "c1")?.key).toBe("card:c1")
    expect(waitingFind(items, "req-gone")).toBeUndefined()
    expect(waitingFind(items, null)).toBeUndefined()
  })
})
