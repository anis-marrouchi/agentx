import { beforeEach, describe, expect, it } from "vitest"
import Database from "better-sqlite3"
import { readFileSync } from "fs"
import { resolve } from "path"
import { RequestStore } from "../src/requests/store"
import { AREAS, areasOfPaths, areasOfText } from "../src/precedents/areas"
import { attachAndLog, attachFor, MAX_CARDS, MAX_RULES } from "../src/precedents/brief"
import { prCard, requestCard, ruleCards, type MergedPr } from "../src/precedents/cards"
import { citedRules, countsSince, exportFiles, isFailingVerdict } from "../src/precedents/export"
import type { PrecedentGitHub } from "../src/precedents/github"
import { PrecedentService, type PrecedentSettings } from "../src/precedents/service"
import { PrecedentStore } from "../src/precedents/store"

const REPO = "acme/app"
const DAY = 86_400_000
const NOW = Date.parse("2026-11-28T12:00:00Z")

// The files the swap-hold fix changed (a real merged PR's list).
const SWAP_HOLD_FILES = [
  "apps/mac-voice/Sources/AgentXVoice/AgentClient.swift", "docs/jobs/session-queue.md",
  "src/admission/queue.ts", "src/admission/wait-notice.ts", "src/daemon/index.ts", "src/daemon/voice-requests-api.ts",
  "test/admission-queue.test.ts",
]
const swapHold: MergedPr = { repo: REPO, number: 1884, title: "fix: owner turns pass the swap hold", url: `https://github.com/${REPO}/pull/1884`, mergedAt: NOW - 13 * DAY, files: SWAP_HOLD_FILES }
const hubPr: MergedPr = { repo: REPO, number: 2563, title: "feat(hub): job headlines", url: `https://github.com/${REPO}/pull/2563`, mergedAt: NOW - DAY, files: ["src/jobs/headline.ts", "src/daemon/ui/pages/wall-jobledger.ts"] }

const WARM_SESSION_BRIEF = `Perf: Agent messages – one warm session per agent per topic
A message to an agent goes to its open session for the same issue or topic when one exists; otherwise a new session opens.
The price comparison (resume vs fresh start) stays in code: the resume gate.`
const UNRELATED_BRIEF = `Hub: Projects page – show request counts per project
The Projects page lists each project with its open requests and a sidebar filter. Styling follows the Hub tokens.`

const settings = (over: Partial<PrecedentSettings> = {}): PrecedentSettings => ({ enabled: true, repos: [REPO], seedDays: 30, briefs: true, ...over })

let db: Database.Database
let store: PrecedentStore
beforeEach(() => {
  db = new Database(":memory:")
  store = new PrecedentStore(db)
})

describe("areas", () => {
  it("tags a PR by the files it changed, not by docs or tests", () => {
    expect(areasOfPaths(SWAP_HOLD_FILES)).toEqual(expect.arrayContaining(["sessions", "voice"]))
    expect(areasOfPaths(["docs/guide.md", "test/x.test.ts"])).toEqual([])
  })

  it("needs a named path or two words of an area in free text", () => {
    expect(areasOfText("look at src/admission/queue.ts")).toContain("sessions")
    expect(areasOfText("one session")).not.toContain("sessions")
    expect(areasOfText(WARM_SESSION_BRIEF)).toContain("sessions")
    expect(areasOfText(UNRELATED_BRIEF)).not.toContain("sessions")
  })
})

describe("cards", () => {
  it("are written once per kind and ref", () => {
    expect(store.add(prCard(swapHold))).toBe(true)
    expect(store.add(prCard(swapHold))).toBe(false)
    expect(store.count()).toBe(1)
  })

  it("say the outcome of a closed request (C3)", () => {
    const requests = new RequestStore(new Database(":memory:"))
    for (const [id, state] of [["r1", "done"], ["r2", "declined"], ["r3", "dropped"]] as const) {
      requests.addCandidate({ id, runId: `t-${id}`, channel: "telegram", chatId: "c", sender: "owner", agentId: "coder", text: `Fix the swap hold ${id}`, now: NOW })
      requests.progress(id, NOW + 1)
      requests.close(id, state, state === "done" ? "https://example.com/pull/1" : "not needed any more", NOW + 2, null, "owner")
    }
    const lines = ["r1", "r2", "r3"].map((id) => requestCard(requests.get(id)!)!.decision)
    expect(lines[0]).toMatch(/^Done: Fix the swap hold r1/)
    expect(lines[1]).toMatch(/^Declined: .*\(not needed any more\)/)
    expect(lines[2]).toMatch(/^Dropped: /)
  })

  it("reads the founding rules of the repo's CLAUDE.md", () => {
    const md = readFileSync(resolve(__dirname, "../CLAUDE.md"), "utf8")
    const rules = ruleCards(md, REPO, "https://example.com/CLAUDE.md", NOW)
    const heads = rules.map((r) => r.decision)
    expect(heads.some((h) => h.startsWith("Impact Sweep Rule (Rule A"))).toBe(true)
    expect(heads.some((h) => h.startsWith("Progressive Disclosure Rule (Rule B"))).toBe(true)
    expect(heads.some((h) => h.startsWith("Orca Design Rule"))).toBe(true)
    expect(heads.some((h) => h.startsWith("Documentation Rule"))).toBe(true)
    expect(rules.find((r) => r.decision.includes("Rule B"))!.at).toBe(Date.parse("2026-11-25T00:00:00Z"))
    // Lettered rules hold for every area of the product.
    expect(rules.find((r) => r.decision.includes("Rule A"))!.areas).toEqual(AREAS.map((a) => a.id))
  })
})

describe("the repo copy (C1)", () => {
  it("holds merged PRs and rules, never request cards", () => {
    store.add(prCard(swapHold))
    store.add({ kind: "request", ref: "req-1", link: "request:req-1", decision: "Done: invoice for a client", areas: [], paths: [], project: null, at: NOW })
    store.add({ kind: "rule", ref: `rule:${REPO}:rule-b`, link: "https://example.com", decision: "Rule B: simple by default", areas: ["hub"], paths: [], project: REPO, at: NOW })
    const text = [...exportFiles(store.all()).values()].join("\n")
    expect(text).toContain("owner turns pass the swap hold")
    expect(text).toContain("Rule B")
    expect(text).not.toContain("invoice")
    expect(text).not.toContain("req-1")
  })
})

describe("cards attached to a brief", () => {
  beforeEach(() => {
    store.add(prCard(swapHold))
    store.add(prCard(hubPr))
    const md = readFileSync(resolve(__dirname, "../CLAUDE.md"), "utf8")
    for (const c of ruleCards(md, REPO, "https://example.com/CLAUDE.md", NOW)) store.add(c)
    store.setOpenIssue({ repo: REPO, number: 2010, title: "one warm session per agent per topic", areas: ["sessions"], link: `https://github.com/${REPO}/issues/2010` })
    store.setOpenIssue({ repo: REPO, number: 2100, title: "admission queue waits too long for a resume", areas: ["sessions"], link: `https://github.com/${REPO}/issues/2100` })
  })

  it("attaches the swap-hold card to the warm-session brief and links the open work, not itself", () => {
    const a = attachFor(store, { ref: "github:x", text: WARM_SESSION_BRIEF, project: REPO, self: `${REPO}#2010` })
    expect(a.cards.map((c) => c.ref)).toContain(`${REPO}#1884`)
    expect(a.issues.map((i) => i.number)).toEqual([2100])
  })

  it("replays a brief with only the cards written before a time", () => {
    const a = attachFor(store, { ref: "r", text: WARM_SESSION_BRIEF, project: REPO, before: swapHold.mergedAt })
    expect(a.cards.map((c) => c.ref)).not.toContain(`${REPO}#1884`)
    const b = attachFor(store, { ref: "r", text: WARM_SESSION_BRIEF, project: REPO, before: swapHold.mergedAt + 1 })
    expect(b.cards.map((c) => c.ref)).toContain(`${REPO}#1884`)
  })

  it("does not attach it to an unrelated brief (C4)", () => {
    const a = attachFor(store, { ref: "github:y", text: UNRELATED_BRIEF, project: REPO })
    expect(a.cards.map((c) => c.ref)).not.toContain(`${REPO}#1884`)
  })

  it("gives rule cards only to briefs of their project, inside the cap (C4)", () => {
    for (let i = 0; i < 8; i++) store.add(prCard({ ...swapHold, number: 3000 + i, mergedAt: NOW - i * DAY }))
    const own = attachFor(store, { ref: "a", text: WARM_SESSION_BRIEF, project: REPO })
    expect(own.cards.length).toBeLessThanOrEqual(MAX_CARDS)
    expect(own.cards.filter((c) => c.kind === "rule").length).toBeLessThanOrEqual(MAX_RULES)
    const other = attachFor(store, { ref: "b", text: WARM_SESSION_BRIEF, project: "other/repo" })
    expect(other.cards.filter((c) => c.kind === "rule")).toEqual([])
    const none = attachFor(store, { ref: "c", text: WARM_SESSION_BRIEF, project: null })
    expect(none.cards.filter((c) => c.kind === "rule")).toEqual([])
  })

  it("logs what was attached, and a brief that names a closed item", () => {
    attachAndLog(store, { ref: "a2a:x", text: `${WARM_SESSION_BRIEF}\nLike #1884 again?`, project: REPO }, NOW)
    const rows = store.attaches(0)
    expect(rows).toHaveLength(1)
    expect(rows[0].namedClosed).toBe(1)
    expect(countsSince(store, NOW - DAY).closedReminders).toBe(1)
    expect(countsSince(store, NOW - DAY, NOW).closedReminders).toBe(0)
  })
})

function fakeGitHub(prs: MergedPr[], md = "## Progressive Disclosure Rule (Rule B, Owner 2026-11-25)\n\nSimple by default; more on demand.\n- Each screen shows only what most people need.\n"): PrecedentGitHub {
  return {
    mergedPr: async (_repo, n) => prs.find((p) => p.number === n) ?? null,
    mergedSince: async (_repo, since) => prs.filter((p) => p.mergedAt >= since),
    openIssues: async () => [],
    issue: async () => ({ title: "", body: "", url: "" }),
    file: async () => ({ text: md, url: "https://example.com/CLAUDE.md" }),
  }
}

describe("the daemon side", () => {
  it("seeds an empty store from the last days and the rules", async () => {
    const old = { ...hubPr, number: 1, mergedAt: NOW - 40 * DAY }
    const svc = new PrecedentService({ store, github: fakeGitHub([swapHold, hubPr, old]), closedRequests: () => [], settings: () => settings(), log: () => {}, now: () => NOW })
    const done = await svc.sweep()
    expect(done).toMatchObject({ prs: 2, rules: 1 })
    expect(store.has("pr", `${REPO}#1`)).toBe(false)
  })

  it("writes a merge it missed while down on the next sweep (C2)", async () => {
    const missed = { ...hubPr, number: 2700, mergedAt: NOW + DAY }
    const gh = fakeGitHub([swapHold, hubPr])
    const svc = new PrecedentService({ store, github: gh, closedRequests: () => [], settings: () => settings(), log: () => {}, now: () => NOW })
    await svc.sweep()
    gh.mergedSince = async (_r, since) => [swapHold, hubPr, missed].filter((p) => p.mergedAt >= since)
    expect((await svc.sweep()).prs).toBe(1)
    expect(store.has("pr", `${REPO}#2700`)).toBe(true)
  })

  it("writes a card on a merge event, and none on a close without merge or another repo", async () => {
    const svc = new PrecedentService({ store, github: fakeGitHub([swapHold]), closedRequests: () => [], settings: () => settings(), log: () => {}, now: () => NOW })
    await svc.onPullRequest({ action: "closed", repo: REPO, number: 1884, merged: false })
    await svc.onPullRequest({ action: "closed", repo: "other/repo", number: 1884, merged: true })
    expect(store.count()).toBe(0)
    await svc.onPullRequest({ action: "closed", repo: REPO, number: 1884, merged: true })
    expect(store.has("pr", `${REPO}#1884`)).toBe(true)
  })

  it("writes a card on every request close through the store hook", () => {
    const requests = new RequestStore(db)
    const svc = new PrecedentService({ store, github: null, closedRequests: null, settings: () => settings(), log: () => {}, now: () => NOW })
    requests.onClosed((r) => svc.onRequestClosed(r))
    requests.addCandidate({ id: "q1", runId: "t-q1", channel: "telegram", chatId: "c", sender: "owner", agentId: "coder", text: "Drop the old export", now: NOW })
    requests.progress("q1", NOW + 1)
    requests.close("q1", "dropped", "owner changed plans", NOW + 2, null, "owner")
    expect(store.all({ kinds: ["request"] })[0].decision).toMatch(/^Dropped: Drop the old export/)
  })

  it("gives no block to a schedule's run", () => {
    store.add(prCard(swapHold))
    const svc = new PrecedentService({ store, github: null, closedRequests: null, settings: () => settings(), log: () => {}, now: () => NOW })
    expect(svc.brief({ channel: "cron", chatId: "cron:x", text: WARM_SESSION_BRIEF })).toBeUndefined()
    expect(svc.brief({ channel: "github", chatId: `${REPO}:issue:2010`, text: WARM_SESSION_BRIEF })).toContain("swap hold")
  })

  it("goes by the hand-off's home, not by a project its words mention (#3727)", () => {
    store.add(prCard(swapHold))
    const svc = new PrecedentService({ store, github: null, closedRequests: null, settings: () => settings(), log: () => {}, now: () => NOW })
    const text = `Finish ${REPO}#7 first, then take this one.\n${WARM_SESSION_BRIEF}`
    const brief = (home?: string) => svc.brief({ channel: "a2a", chatId: "a2a:pm:dev:dlg-1", text, home })
    // Another project's work gets none of this one's cards.
    expect(brief("client/shop#1")).toBeUndefined()
    expect(brief("https://git.example.com/client/shop/-/merge_requests/4")).toBeUndefined()
    // A link that cannot be read is unclear: no cards, no guess from the words.
    expect(brief("https://git.example.com/client/shop/-/work_items/47")).toBeUndefined()
    expect(store.attaches(0)).toHaveLength(0)
  })

  it("gives cards by a home of a listed project, in any case, and by the words with no such home", () => {
    const repo = "Acme/App"
    store.add({ ...prCard(swapHold), project: repo })
    const svc = new PrecedentService({ store, github: null, closedRequests: null, settings: () => settings({ repos: [repo] }), log: () => {}, now: () => NOW })
    const brief = (text: string, home?: string) => svc.brief({ channel: "a2a", chatId: "a2a:pm:dev:dlg-1", text, home })
    expect(brief(`Unlike client/shop#1.\n${WARM_SESSION_BRIEF}`, "https://github.com/Acme/App/issues/12")).toContain("swap hold")
    expect(brief(`About ${repo}#12.\n${WARM_SESSION_BRIEF}`)).toContain("swap hold")
    expect(brief(`About ${repo}#12.\n${WARM_SESSION_BRIEF}`, "req-1")).toContain("swap hold")
  })

  it("gives no block to a brief with no project or a project not listed (review B1)", () => {
    store.add(prCard(swapHold))
    store.add({ kind: "request", ref: "req-c", link: "request:req-c", decision: "Done: warm session hold for client A", areas: ["sessions"], paths: [], project: null, at: NOW })
    store.add({ kind: "request", ref: "req-d", link: "request:req-d", decision: "Done: warm session hold for client B", areas: ["sessions"], paths: [], project: "client/app", at: NOW })
    const svc = new PrecedentService({ store, github: null, closedRequests: null, settings: () => settings(), log: () => {}, now: () => NOW })
    // A client WhatsApp chat: no project.
    expect(svc.brief({ channel: "whatsapp", chatId: "216xxxx@c.us", text: WARM_SESSION_BRIEF })).toBeUndefined()
    // A client project not in precedents.repos.
    expect(svc.brief({ channel: "gitlab", chatId: "client/app:issue:5", text: WARM_SESSION_BRIEF })).toBeUndefined()
    expect(store.attaches(0)).toHaveLength(0)
    // attachFor itself: no project, no cards; a project sees only its own request cards.
    expect(attachFor(store, { ref: "w", text: WARM_SESSION_BRIEF, project: null }).cards).toEqual([])
    const client = attachFor(store, { ref: "g", text: WARM_SESSION_BRIEF, project: "client/app" })
    expect(client.cards.map((c) => c.ref)).toEqual(["req-d"])
    const own = attachFor(store, { ref: "a", text: WARM_SESSION_BRIEF, project: REPO })
    expect(own.cards.map((c) => c.ref)).not.toContain("req-c")
    expect(own.cards.map((c) => c.ref)).not.toContain("req-d")
  })
})

describe("counts", () => {
  it("counts a fix in an area changed in the two weeks before, and failing reviews that cite a rule", () => {
    store.add(prCard(swapHold))
    store.add(prCard({ ...swapHold, number: 1900, title: "fix: swap hold lets a second turn in", mergedAt: NOW - 5 * DAY }))
    store.add(prCard({ ...hubPr, title: "fix: headline wraps", mergedAt: NOW - 2 * DAY }))
    expect(countsSince(store, NOW - 7 * DAY).regressions).toBe(1)
    expect(countsSince(store, NOW - 7 * DAY, NOW - 5 * DAY).regressions).toBe(0)
    expect(countsSince(store, NOW - 7 * DAY, NOW - 5 * DAY + 1).regressions).toBe(1)
    expect(isFailingVerdict("Verdict: **CHANGES** — breaks Rule B")).toBe(true)
    expect(isFailingVerdict("PASS, follows Rule B")).toBe(false)
    expect(citedRules("no Impacted list (Rule A); Orca spacing")).toEqual(["Rule A", "Orca"])
  })
})
