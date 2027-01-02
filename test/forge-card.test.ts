import { describe, expect, it } from "vitest"
import { checklistOf, fillCards, forgeCardReader, type ForgeCard } from "../src/voice/forge-card"

const NOW = Date.parse("2027-01-02T10:00:00Z")
const TEXT = "What is left:\n- [x] One\n- [X] Two\n- [ ] Three\n```\n- [ ] not this one\n```"
const LAST = "2027-01-02T08:00:00Z"
const connectors = { github: { token: "gh" }, gitlab: { url: "https://git.example.com", token: "gl" } } as any

const github: Record<string, unknown> = {
  "https://api.github.com/repos/acme/shop/issues/12": { title: "Show prices  with tax", state: "open", html_url: "https://github.com/acme/shop/issues/12", updated_at: LAST, body: TEXT, comments: 3, assignees: [{ login: "robin" }] },
  "https://api.github.com/repos/acme/shop/issues/12/comments?per_page=1&page=3": [{ created_at: LAST, user: { login: "sam" } }],
}
const gitlab: Record<string, unknown> = {
  "https://git.example.com/api/v4/projects/acme%2Fshop/issues/12": { title: "Show prices with tax", state: "opened", web_url: "https://git.example.com/acme/shop/-/issues/12", updated_at: LAST, description: TEXT, user_notes_count: 3, assignees: [{ name: "robin", username: "r" }] },
  "https://git.example.com/api/v4/projects/acme%2Fshop/issues/12/notes?per_page=20&sort=desc&order_by=created_at": [{ system: true, created_at: LAST, author: { name: "bot" } }, { system: false, created_at: LAST, author: { name: "sam" } }],
}
const serve = (pages: Record<string, unknown>) => (async (url: any) => {
  const body = pages[String(url)]
  return new Response(JSON.stringify(body ?? { message: "Not Found" }), { status: body ? 200 : 404 })
}) as typeof fetch
const HUB = "https://github.com/acme/shop/issues/12"
const LAB = "https://git.example.com/acme/shop/-/issues/12"
const read = (ref: string, pages: Record<string, unknown> = { ...github, ...gitlab }) => forgeCardReader(connectors, serve(pages), () => NOW)(ref)

describe("the facts on an issue card (#3982)", () => {
  it("reads the same card from GitHub and from GitLab", async () => {
    const hub = await read(HUB) as ForgeCard, lab = await read(LAB) as ForgeCard
    expect(hub).toEqual({
      what: "issue", forge: "github", project: "acme/shop", number: 12, title: "Show prices with tax", url: HUB, state: "open",
      owners: ["robin"], done: 2, total: 3, moved: { at: Date.parse(LAST), by: "sam" }, read: NOW,
    })
    expect(lab).toEqual({ ...hub, forge: "gitlab", url: LAB })
  })

  it("a change after the newest comment is the last move, with no name", async () => {
    const issue = "https://api.github.com/repos/acme/shop/issues/12"
    const later = { ...github, [issue]: { ...(github[issue] as object), updated_at: "2027-01-02T09:30:00Z" } }
    expect(await read(HUB, later)).toMatchObject({ moved: { at: Date.parse("2027-01-02T09:30:00Z") } })
    expect((await read(HUB, later) as ForgeCard).moved.by).toBeUndefined()
  })

  it("refuses another site, a pull or merge request and an issue that is not there", async () => {
    for (const ref of ["https://elsewhere.example.com/acme/shop/-/issues/12", "https://github.com.example.com/acme/shop/issues/12", "nonsense", "https://github.com/acme/shop/pull/12", "https://git.example.com/acme/shop/-/merge_requests/12", "https://github.com/acme/shop/issues/99"]) {
      expect(await read(ref), ref).toHaveProperty("error")
    }
    const issue = "https://api.github.com/repos/acme/shop/issues/12"
    expect(await read(HUB, { [issue]: { ...(github[issue] as object), pull_request: {} } })).toHaveProperty("error")
  })

  it("counts the boxes of a checklist, not those in a block of code", () => {
    expect(checklistOf(TEXT)).toEqual({ done: 2, total: 3 })
    expect(checklistOf(null)).toEqual({ done: 0, total: 0 })
    expect(checklistOf("1. [x] a\n  * [ ] b\nsee [x] c")).toEqual({ done: 1, total: 2 })
  })

  it("fills a card with its site and time, and leaves out only the one it cannot read", async () => {
    const card = (ref: string) => ({ kind: "card", ref, items: [{ row: "title", at: "issue" }] }) as any
    const steps = { kind: "steps", items: [{ t: "Boil", at: "boil" }] } as any
    const r = await fillCards([steps, card(HUB), card("https://github.com/acme/shop/issues/99")], (ref) => read(ref))
    expect(r.draw).toHaveLength(2)
    expect(r.draw[0]).toBe(steps)
    expect(r.draw[1]).toMatchObject({ card: { title: "Show prices with tax" }, source: expect.stringMatching(/^github\.com · \d\d:\d\d$/) })
    expect(r.refused).toHaveLength(1)
  })

  it("does not wait for a card that is not read in time, nor fail on a reader that breaks", async () => {
    const card = { kind: "card", ref: HUB, items: [{ row: "title", at: "issue" }] } as any
    expect(await fillCards([card], () => new Promise(() => {}), 10)).toEqual({ draw: [], refused: ["card: not read in time"] })
    expect(await fillCards([card], async () => { throw new Error("no network") })).toEqual({ draw: [], refused: ["card: no network"] })
  })
})
