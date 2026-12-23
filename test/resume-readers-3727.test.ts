import { expect, it } from "vitest"
import { daemonConfigSchema } from "../src/daemon/config"
import { attachResumeBrief } from "../src/daemon/resume-wiring"
import { githubReader } from "../src/resume/github"
import { gitlabReader } from "../src/resume/gitlab"

// #3727: what the two forges are asked, and what is made of their answers.

type Answers = Record<string, { body: unknown; link?: string }>
function forge(answers: Answers) {
  const asked: { path: string; headers: any }[] = []
  const fetchImpl = (async (url: string, init: any) => {
    const path = String(url).replace(/^https:\/\/[^/]+(\/api\/v4)?/, "")
    asked.push({ path, headers: init.headers })
    const hit = answers[path]
    return new Response(JSON.stringify(hit?.body ?? {}), { status: hit ? 200 : 404, headers: hit?.link ? { link: hit.link } : {} })
  }) as unknown as typeof fetch
  return { asked, fetchImpl }
}
const NOTES = "notes?activity_filter=only_comments&sort=desc&order_by=created_at&per_page=100"
const AT = "/projects/acme%2Fpages/issues"
const mr = {
  iid: 5, state: "merged", title: "Page", author: { username: "coder" }, references: { full: "acme/website!5" },
  created_at: "2026-12-01T00:00:00Z", merged_at: "2026-12-02T00:00:00Z", web_url: "https://x/5", source_branch: "7-pages",
}
const GITLAB: Answers = {
  [`${AT}/7`]: { body: { iid: 7, project_id: 1, title: "Landing", web_url: "https://x/7" } },
  [`${AT}/7/${NOTES}`]: { body: [{ id: 3, body: "Hi", created_at: "2026-12-01T00:00:00Z", author: { username: "lead" } }, { id: 4, system: true, body: "changed" }] },
  [`${AT}/7/links`]: { body: [{ iid: 8, project_id: 1, title: "Picture", web_url: "https://x/8", user_notes_count: 0 }, { iid: 9, project_id: 2 }] },
  [`${AT}/7/related_merge_requests?per_page=100`]: { body: [mr] },
  [`${AT}/8/related_merge_requests?per_page=100`]: { body: [] },
}

it("GitLab: comments, merge requests of any repository, linked issues of this project only", async () => {
  const f = forge(GITLAB)
  const r = await gitlabReader("https://git.example.com/", () => "t", f.fetchImpl)("acme/pages", { number: 7, change: false }, true)
  expect(r.comments).toEqual([{ at: Date.parse("2026-12-01T00:00:00Z"), by: "lead", text: "Hi", url: "https://x/7#note_3" }])
  expect(r.changes).toMatchObject([{ ref: "acme/website!5", project: "acme/website", state: "merged", at: Date.parse("2026-12-02T00:00:00Z"), branch: "7-pages" }])
  expect(r.links).toMatchObject([{ number: 8, change: false }])
})

it("GitLab: a linked issue already described costs one call when it has no comments", async () => {
  const f = forge(GITLAB)
  const read = gitlabReader("https://git.example.com", () => "t", f.fetchImpl)
  const { links } = await read("acme/pages", { number: 7, change: false }, true)
  f.asked.length = 0
  expect(await read("acme/pages", links[0], false)).toMatchObject({ title: "Picture", url: "https://x/8", comments: [], links: [] })
  expect(f.asked.map((a) => a.path)).toEqual([`${AT}/8/related_merge_requests?per_page=100`])
})

it("GitLab: a refusal is an error that names its status, without the token", async () => {
  const read = gitlabReader("https://git.example.com", () => "s3cret", forge({}).fetchImpl)
  await expect(read("acme/pages", { number: 1, change: false }, false)).rejects.toThrow(/^GitLab answered 404$/)
})

it("GitHub: a long issue is read from its first and last pages", async () => {
  const base = "/repos/acme/app/issues/7"
  const said = (n: number) => ({ event: "commented", created_at: "2026-12-01T00:00:00Z", user: { login: "lead" }, body: `c${n}`, html_url: "u" })
  const ref = (number: number, more = {}) => ({ event: "cross-referenced", source: { issue: { number, title: "t", state: "open", created_at: "2026-12-01T00:00:00Z", user: { login: "x" }, repository: { full_name: "acme/app" }, ...more } } })
  const f = forge({
    [base]: { body: { number: 7, title: "A", html_url: "h" } },
    [`${base}/timeline?per_page=100`]: { body: [said(1)], link: `<https://api.github.com${base}/timeline?per_page=100&page=5>; rel="last"` },
    [`${base}/timeline?per_page=100&page=5`]: { body: [said(5), ref(9), ref(10, { pull_request: { merged_at: "2026-12-03T00:00:00Z" } })] },
    [`${base}/timeline?per_page=100&page=4`]: { body: [said(4)] },
  })
  const r = await githubReader(async () => "t", f.fetchImpl)("acme/app", { number: 7, change: false }, true)
  expect(r.comments.map((c) => c.text).sort()).toEqual(["c1", "c4", "c5"])
  expect(r.links).toEqual([{ number: 9, change: false }])
  expect(r.changes).toMatchObject([{ ref: "acme/app#10", state: "merged" }])
  expect(r.skipped).toBe("2 middle pages of its history, about 200 entries")
})

it("daemon: the asking agent's own token reads GitLab, a listed repository goes to GitHub alone, and the setting turns it off", async () => {
  const f = forge(GITLAB)
  const config: any = daemonConfigSchema.parse({
    node: { id: "test", name: "test" },
    agents: { dev: { name: "Dev", tier: "claude-code", workspace: "/tmp" } },
    channels: { gitlab: { enabled: true, host: "https://git.example.com", token: "shared", agentMappings: [{ agentId: "dev", token: "own" }] } },
    precedents: { repos: ["acme/app"] },
  })
  const service = attachResumeBrief({
    config: () => config, githubToken: async () => "gh", checkoutDirs: () => [], registry: { setResumeBrief: () => {} } as any, log: () => {}, fetchImpl: f.fetchImpl,
  })
  const input = (home: string) => ({ agentId: "dev", channel: "a2a", chatId: home, text: "go", home })
  expect(await service.brief(input("acme/pages#7"), false)).toContain("acme/website!5")
  expect(f.asked[0].headers["PRIVATE-TOKEN"]).toBe("own")
  f.asked.length = 0
  await service.brief(input("acme/app#7"), false)
  expect(f.asked.length).toBeGreaterThan(0)
  expect(f.asked.every((a) => a.path.startsWith("/repos/acme/app/"))).toBe(true)
  config.precedents.resume = false
  expect(await service.brief(input("acme/pages#7"), false)).toBeUndefined()
})
