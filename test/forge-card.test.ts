import { describe, expect, it } from "vitest"
import { checklistOf, fillCards, forgeCardReader, type ChangeCard, type ForgeCard, type IssueCard } from "../src/voice/forge-card"

const NOW = Date.parse("2027-01-02T10:00:00Z")
const TEXT = "What is left:\n- [x] One\n- [X] Two\n- [ ] Three\n```\n- [ ] not this one\n```"
const LAST = "2027-01-02T08:00:00Z"
const connectors = { github: { apiUrl: "https://api.github.com", token: "gh" }, gitlab: { url: "https://git.example.com", token: "gl" } } as any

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
    expect((await read(HUB, later) as IssueCard).moved.by).toBeUndefined()
  })

  it("refuses another site, a pull request under an issue address, and what is not there", async () => {
    for (const ref of ["https://elsewhere.example.com/acme/shop/-/issues/12", "https://github.com.example.com/acme/shop/issues/12", "nonsense", "https://github.com/acme/shop/pull/99", "https://git.example.com/acme/shop/-/merge_requests/99", "https://github.com/acme/shop/issues/99"]) {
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

const SHA = "a".repeat(40)
const PR = "https://api.github.com/repos/acme/shop/pulls/12"
const MR = "https://git.example.com/api/v4/projects/acme%2Fshop/merge_requests/12"
const runs = (...ends: Array<string | null>) => ends.map((conclusion, i) => ({ name: `check ${i}`, status: conclusion ? "completed" : "in_progress", conclusion, completed_at: LAST }))
const pull = (over: object = {}, ends: Array<string | null> = ["success", "skipped"], reviews: object[] = []): Record<string, unknown> => ({
  [PR]: { title: "Prices with tax", state: "open", html_url: "https://github.com/acme/shop/pull/12", updated_at: LAST, head: { sha: SHA }, changed_files: 3, additions: 40, deletions: 9, mergeable_state: "blocked", ...over },
  [`${PR}/reviews?per_page=100`]: reviews,
  [`https://api.github.com/repos/acme/shop/commits/${SHA}/check-runs?per_page=100&page=1`]: { check_runs: runs(...ends) },
  [`https://api.github.com/repos/acme/shop/commits/${SHA}/check-suites?per_page=100&page=1`]: { check_suites: [] },
  [`https://api.github.com/repos/acme/shop/commits/${SHA}/status?per_page=100&page=1`]: { statuses: [] },
})
const merge = (over: object = {}, jobs: string[] = ["success", "success"]): Record<string, unknown> => ({
  [MR]: { title: "Prices with tax", state: "opened", web_url: "https://git.example.com/acme/shop/-/merge_requests/12", updated_at: LAST, sha: SHA, changes_count: "3", detailed_merge_status: "mergeable", ...over },
  [`${MR}/pipelines?per_page=100&page=1`]: [{ id: 7, project_id: 1, sha: SHA, ref: "prices", status: jobs.includes("failed") ? "failed" : "success" }],
  [`https://git.example.com/api/v4/projects/1/repository/commits/${SHA}/statuses?pipeline_id=7&per_page=100&page=1`]: jobs.map((status, i) => ({ name: `job ${i}`, status, pipeline_id: 7 })),
})
const readPull = async (...a: Parameters<typeof pull>) => await read("https://github.com/acme/shop/pull/12", pull(...a)) as ChangeCard
const readMerge = async (...a: Parameters<typeof merge>) => await read("https://git.example.com/acme/shop/-/merge_requests/12", merge(...a)) as ChangeCard

describe("what the reviewer of the issue card asked about (#3982)", () => {
  it("counts a box in a quote in a quote, and in a list in a list", () => {
    expect(checklistOf("> > - [x] One\n- [ ] Two\n    - [x] Two and a half")).toEqual({ done: 2, total: 3 })
  })

  it("takes the issue's own time when GitLab has only lines it wrote itself", async () => {
    const pages = Object.fromEntries(Object.entries(gitlab).map(([url, page]) => [url, Array.isArray(page) ? page.map((n: any) => ({ ...n, system: true })) : page]))
    const card = await read(LAB, pages) as IssueCard
    expect(card.moved).toEqual({ at: Date.parse(LAST) })
  })
})

describe("the facts on the card of a pull or merge request (#3982)", () => {
  it("reads the same card from GitHub and from GitLab, which gives no lines", async () => {
    const hub = await readPull({ mergeable_state: "clean" }), lab = await readMerge()
    expect(hub).toEqual({
      what: "change", forge: "github", project: "acme/shop", number: 12, title: "Prices with tax", url: "https://github.com/acme/shop/pull/12", state: "open",
      files: 3, added: 40, removed: 9, checks: { passed: 2, failed: 0, running: 0 }, blocks: { why: "none" }, read: NOW,
    })
    const { added: _a, removed: _r, ...same } = hub
    expect(lab).toEqual({ ...same, forge: "gitlab", url: "https://git.example.com/acme/shop/-/merge_requests/12" })
  })

  it("says what blocks it on GitHub: changes asked for, then checks, then a review, then a rule", async () => {
    const review = (login: string, state: string) => ({ user: { login }, state })
    const asked = [review("sam", "CHANGES_REQUESTED"), review("sam", "COMMENTED")]
    expect((await readPull({}, ["failure"], asked)).blocks).toEqual({ why: "changes", by: "sam" })
    expect(await readPull({}, ["failure", "success", null], [...asked, review("sam", "APPROVED")])).toMatchObject({ checks: { passed: 1, failed: 1, running: 1 }, blocks: { why: "failed" } })
    expect((await readPull({}, ["success", null])).blocks).toEqual({ why: "running" })
    expect((await readPull({ requested_reviewers: [{ login: "robin" }] })).blocks).toEqual({ why: "review", by: "robin" })
    expect((await readPull()).blocks).toEqual({ why: "rules" })
    for (const [mergeable_state, why] of [["dirty", "conflicts"], ["behind", "behind"], ["draft", "draft"], ["unstable", "none"]]) expect((await readPull({ mergeable_state })).blocks).toEqual({ why })
  })

  it("says what blocks it on GitLab, in GitLab's own word", async () => {
    for (const [detailed_merge_status, why] of [["conflict", "conflicts"], ["not_approved", "review"], ["discussions_not_resolved", "threads"], ["checking", "unknown"], ["jira_association_missing", "rules"]]) expect((await readMerge({ detailed_merge_status })).blocks).toEqual({ why })
    expect((await readMerge({ detailed_merge_status: "ci_must_pass" }, ["failed"])).blocks).toEqual({ why: "failed" })
  })

  it("asks GitHub a second time when it has not worked out yet whether it can be merged", async () => {
    let asked = 0
    const pages = pull({ mergeable_state: "unknown" })
    const site = (async (url: any) => String(url) === PR && ++asked > 2 ? Response.json({ ...(pages[PR] as object), mergeable_state: "clean" }) : serve(pages)(url)) as typeof fetch
    expect(await forgeCardReader(connectors, site, () => NOW)("https://github.com/acme/shop/pull/12")).toMatchObject({ blocks: { why: "none" } })
  })

  it("a merged or closed one says when, and by whom if the site tells", async () => {
    expect(await readPull({ state: "closed", merged: true, merged_at: LAST, merged_by: { login: "sam" } })).toMatchObject({ state: "merged", ended: { at: Date.parse(LAST), by: "sam" }, blocks: { why: "none" } })
    expect((await readPull({ state: "closed", closed_at: LAST })).ended).toEqual({ at: Date.parse(LAST) })
    expect(await readMerge({ state: "merged", merged_at: LAST, merge_user: { name: "sam" } })).toMatchObject({ state: "merged", ended: { by: "sam" } })
    expect(await readMerge({ draft: true, changes_count: "1000+" })).toMatchObject({ state: "draft", files: 1000, over: true })
  })

  it("keeps the card when its checks cannot be read", async () => {
    const pages = pull()
    delete pages[`https://api.github.com/repos/acme/shop/commits/${SHA}/check-runs?per_page=100&page=1`]
    expect(await read("https://github.com/acme/shop/pull/12", pages)).toMatchObject({ title: "Prices with tax", checks: null, blocks: { why: "rules" } })
  })
})
