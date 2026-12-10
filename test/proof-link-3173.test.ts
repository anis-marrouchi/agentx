import { describe, it, expect } from "vitest"
import type { ForgeItem, ForgeReader } from "../src/requests/checkers/issue"
import { checkProofLink, claimedRef, claimedState, forgeLinkOf, pageMustHold } from "../src/requests/proof-link"

// #3173: good proof the link check flagged "did not check out" in warn
// mode. Each case is a real link from the 30 flagged closes (2026-11-26 to
// 12-05), with its own claim words cut down. No network.

const GITLAB = "https://gitlab.noqta.tn"

const reader = (items: Record<string, ForgeItem>): ForgeReader & { calls: string[] } => {
  const calls: string[] = []
  const f = (async (provider, ref) => {
    const key = `${provider}:${ref.project}${ref.mr && provider === "gitlab" ? "!" : "#"}${ref.number}`
    calls.push(key)
    return items[key] ?? { error: "not found (or not visible to the connector)" }
  }) as ForgeReader & { calls: string[] }
  f.calls = calls
  return f
}

/** A page fetch that answers from a table and records what it was asked. */
function pages(routes: Record<string, () => Response>) {
  const asked: string[] = []
  const fetch = (async (url: string) => {
    asked.push(String(url))
    const route = routes[String(url)]
    if (!route) throw new Error(`no route for ${url}`)
    return route()
  }) as unknown as typeof fetch
  return { fetch, asked }
}
const ok = (body = "<html></html>") => () => new Response(body, { status: 200 })

describe("GitLab work_items links are issues (#3173)", () => {
  it("reads /-/work_items/N as issue N, with or without a note anchor", () => {
    expect(forgeLinkOf(new URL(`${GITLAB}/mtgl/mtgl-system-v2/-/work_items/1272#note_163503`), GITLAB)).toEqual({ kind: "item", provider: "gitlab", ref: "mtgl/mtgl-system-v2#1272", mr: false })
    expect(forgeLinkOf(new URL(`${GITLAB}/noqta/wa-crm-pipeline/-/work_items/80`), GITLAB)).toEqual({ kind: "item", provider: "gitlab", ref: "noqta/wa-crm-pipeline#80", mr: false })
  })

  it("verifies a work_items note link through the API, not the page (row 3)", async () => {
    const forge = reader({ "gitlab:noqta/wa-crm-pipeline#80": { state: "open", url: `${GITLAB}/noqta/wa-crm-pipeline/-/issues/80` } })
    const page = pages({})
    const r = await checkProofLink(`${GITLAB}/noqta/wa-crm-pipeline/-/work_items/80#note_166719`, "MR !254 is up for review", { forge, gitlabUrl: GITLAB, fetch: page.fetch })
    expect(r).toEqual({ state: "verified", detail: `${GITLAB}/noqta/wa-crm-pipeline/-/issues/80 is open` })
    expect(page.asked).toEqual([])
  })
})

describe("an open issue given as proof is not a false claim (#3173)", () => {
  const forge = reader({
    "gitlab:noqta/wa-crm-pipeline#87": { state: "open", url: `${GITLAB}/noqta/wa-crm-pipeline/-/issues/87` },
    "github:anis-marrouchi/agentx#2101": { state: "open", url: "https://github.com/anis-marrouchi/agentx/issues/2101" },
    "github:acme/app#13": { state: "open", url: "https://github.com/acme/app/pull/13" },
    "gitlab:g/app!4": { state: "open", url: `${GITLAB}/g/app/-/merge_requests/4` },
  })
  const ctx = { forge, gitlabUrl: GITLAB }

  it("issues are held to no state; pull and merge requests still are", () => {
    expect(claimedState("!249 merged 495bba05, deployed", false)).toBeNull()
    expect(claimedState("fixed and closed", false)).toBeNull()
    expect(claimedState("PR merged", true)).toBe("merged")
    expect(claimedState("fixed", true)).toBe("closed")
  })

  it("verifies the open issue a close named with 'merged' in its words (row 16)", async () => {
    const r = await checkProofLink(`${GITLAB}/noqta/wa-crm-pipeline/-/issues/87#note_164498`, "!249 merged 495bba05 09:58:57Z, deployed 09:59:09Z", ctx)
    expect(r).toEqual({ state: "verified", detail: `${GITLAB}/noqta/wa-crm-pipeline/-/issues/87 is open` })
  })

  it("verifies an open GitHub issue a close called fixed (row 28)", async () => {
    expect((await checkProofLink("https://github.com/anis-marrouchi/agentx/issues/2101", "all plan PRs merged; fixed", ctx)).state).toBe("verified")
  })

  it("still refuses a pull or merge request that is not merged when the words say merged", async () => {
    expect(await checkProofLink("https://github.com/acme/app/pull/13", "merged", ctx)).toEqual({ state: "failed", detail: "https://github.com/acme/app/pull/13 is open", firm: true })
    expect((await checkProofLink(`${GITLAB}/g/app/-/merge_requests/4`, "MR merged", ctx)).firm).toBe(true)
  })
})

describe("a plain page is asked for a commit only on a version endpoint (#3173)", () => {
  it("pageMustHold: only a sha, only on /health, /version or /status, and not when the link names it", () => {
    const u = (s: string) => new URL(s)
    expect(pageMustHold(u("http://127.0.0.1:18800/health"), "8c0ca3a1")).toBe("8c0ca3a1")
    expect(pageMustHold(u("https://app.example.com/api/version.json"), "8c0ca3a1")).toBe("8c0ca3a1")
    expect(pageMustHold(u("http://127.0.0.1:18800/health"), "#2514")).toBeNull()
    expect(pageMustHold(u("https://github.com/anis-marrouchi/agentx/releases/tag/v0.365.0"), "22e0af05")).toBeNull()
    expect(pageMustHold(u("https://gitlab.noqta.tn/marrouchi/muqtana/-/pipelines/11830"), "da0180fcc29c")).toBeNull()
    expect(pageMustHold(u("https://example.com/build-8c0ca3a1/version"), "8c0ca3a1")).toBeNull()
    expect(pageMustHold(u("https://example.com/health"), null)).toBeNull()
  })

  it("verifies release pages, downloads, images, pipelines and docs that answer (rows 1, 5, 7, 6, 22)", async () => {
    const links = [
      "https://gitlab.noqta.tn/marrouchi/muqtana/-/pipelines/11830",
      "https://github.com/anis-marrouchi/agentx/releases/tag/v0.365.0",
      "https://github.com/anis-marrouchi/agentx/releases/download/v0.364.1/AgentX-0.364.1-2d5a019a.apk",
      "https://raw.githubusercontent.com/anis-marrouchi/agentx/0c06845bab3a1a20fbecce96bd8e9c4f1ef5cf99/s/task-live-1440-light.png",
      "https://agentx-docs.pages.dev/try",
    ]
    const page = pages(Object.fromEntries(links.map((l) => [l, ok()])))
    for (const link of links) {
      const r = await checkProofLink(link, { said: "released 22e0af05 with #2777", about: "Ship #2514" }, { fetch: page.fetch })
      expect(r.state, link).toBe("verified")
    }
  })

  it("does not take the end of a chat id or a message id for a commit (rows 14, 19)", async () => {
    expect(claimedRef("DevOps's live-check reply (dlg-mx1yx9zy-aac080fd) was read")).toBeNull()
    expect(claimedRef("wacli id 3EB04D154B997821882930")).toBeNull()
    expect(claimedRef("Mac /health 0.300.1 8c0ca3a1")).toBe("8c0ca3a1")
    const page = pages({ "http://127.0.0.1:18800/health": ok('{"version":"0.331.1","commit":"c5b2c4fe"}') })
    const r = await checkProofLink("http://127.0.0.1:18800/health", "Mac /health reads 0.331.1; reply dlg-mx1yx9zy-aac080fd passed", { fetch: page.fetch })
    expect(r.state).toBe("verified")
  })

  it("still flags a version endpoint without the commit, and a 404 stays firm (rows 25, 29)", async () => {
    const page = pages({
      "http://127.0.0.1:18800/health": ok('{"version":"0.400.1","commit":"1111aaa"}'),
      "https://github.com/hasanah-lab/hasanah-v1/tree/development": () => new Response("Not Found", { status: 404 }),
      "http://127.0.0.1:18800/a2a/tasks/dlg-mwxvwfdf-a63c9da2": () => new Response("", { status: 404 }),
    })
    const health = await checkProofLink("http://127.0.0.1:18800/health", "deployed 8c0ca3a1", { fetch: page.fetch })
    expect(health.state).toBe("failed")
    expect(health.firm).toBeUndefined()
    for (const gone of ["https://github.com/hasanah-lab/hasanah-v1/tree/development", "http://127.0.0.1:18800/a2a/tasks/dlg-mwxvwfdf-a63c9da2"]) {
      expect(await checkProofLink(gone, "done", { fetch: page.fetch }), gone).toMatchObject({ state: "failed", firm: true })
    }
  })
})
