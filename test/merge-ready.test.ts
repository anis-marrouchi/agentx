import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { daemonConfigSchema } from "../src/daemon/config"
import { STANDARD_EVENT_NAMES } from "../src/events/standard"
import type { PolicyReview } from "../src/quality/merge-policy"
import {
  commentAgent, FileMergeReadyJournal, MERGE_READY_EVENT, MergeReadyCue, readVerdict,
  type MergeReadyRecord, type PublishedCue,
} from "../src/quality/merge-ready"

// Merge-ready cue (#2467 item 9): one pr.merge_ready event when a PR is
// Ready and its review passed on its head commit.

const REPO = "acme/api"
const SHA1 = "9fdd8901" + "a".repeat(32)
const SHA2 = "40ff0eec" + "b".repeat(32)
const MARK = "<!-- agentx:pm-agent -->"

function memJournal(start: MergeReadyRecord[] = []) {
  const rows = [...start]
  return { rows, append: (r: MergeReadyRecord) => { rows.push(r) }, load: () => [...rows] }
}

function setup(opts: { draft?: boolean; head?: string; reviews?: PolicyReview[]; journal?: ReturnType<typeof memJournal>; reviewers?: string[] } = {}) {
  const pr = { number: 7, headSha: opts.head ?? SHA1, authorLogin: "acme-agentx", draft: !!opts.draft, state: "open", labels: [], url: `https://github.com/${REPO}/pull/7` }
  const sent: PublishedCue[] = []
  const journal = opts.journal ?? memJournal()
  let now = Date.parse("2026-12-04T06:00:00Z")
  const cue = new MergeReadyCue({
    config: () => ({ enabled: true, reviewers: opts.reviewers ?? ["pm-agent"] }),
    github: { getPullRequest: async () => ({ ...pr }), getReviews: async () => opts.reviews ?? [] },
    isAgentLogin: (l) => l === "acme-agentx",
    publish: (c) => { sent.push(c) },
    journal,
    now: () => now,
  })
  return { cue, pr, sent, journal, tick: (ms: number) => { now += ms } }
}

const comment = (body: string, extra: Record<string, unknown> = {}) => ({ action: "created", repo: REPO, number: 7, body, isPullRequest: true, login: "acme-agentx", ...extra })

describe("readVerdict", () => {
  it("reads the PASS formats reviewers write", () => {
    for (const first of [
      "**Review (Hakim, pm-agent): PASS** at head `9fdd8901`. Refs #2467 item 7.",
      "**pm-agent (Hakim): PASS stands on head `9fdd8901`.**",
      "## Hakim review — PASS, pinned to `9fdd8901`",
    ]) expect(readVerdict(`${first}\n\nbody\n${MARK}`)).toEqual({ pass: true, shas: ["9fdd8901"] })
  })

  it("is not a pass when the opening says NOT READY, FAIL or a lower-case pass", () => {
    expect(readVerdict("**NOT READY**: tests do not PASS on `9fdd8901`").pass).toBe(false)
    expect(readVerdict("Review: FAIL on `9fdd8901`, PASS on the docs").pass).toBe(false)
    expect(readVerdict("this does pass on `9fdd8901`").pass).toBe(false)
  })

  it("reads only the first three lines", () => {
    expect(readVerdict("Notes\none\ntwo\nPASS on `9fdd8901`").pass).toBe(false)
  })

  it("finds the agent mark", () => {
    expect(commentAgent(`x\n${MARK}`)).toBe("pm-agent")
    expect(commentAgent("no mark")).toBeUndefined()
  })
})

describe("MergeReadyCue", () => {
  it("sends one cue for a reviewer's PASS on the head of a Ready PR", async () => {
    const { cue, sent, journal } = setup()
    expect(await cue.onComment(comment(`**Review: PASS** on head \`9fdd8901\`\n${MARK}`))).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0].name).toBe(MERGE_READY_EVENT)
    expect(sent[0].ref).toBe(`https://github.com/${REPO}/pull/7`)
    expect(sent[0].summary).toContain("passed by pm-agent on head 9fdd8901")
    expect(journal.rows[0]).toMatchObject({ kind: "ready", repo: REPO, pr: 7, sha: SHA1, by: "pm-agent" })
    // A second PASS on the same head (an edit, a repeat) sends nothing.
    expect(await cue.onComment(comment(`PASS stands on \`9fdd8901\`\n${MARK}`, { action: "edited" }))).toBe(false)
    expect(sent).toHaveLength(1)
  })

  it("ignores a PASS from an agent that is not a reviewer, with no mark, or on an issue", async () => {
    const { cue, sent } = setup()
    await cue.onComment(comment("PASS on `9fdd8901`\n<!-- agentx:devops-agent -->"))
    await cue.onComment(comment("PASS on `9fdd8901`"))
    await cue.onComment(comment(`PASS on \`9fdd8901\`\n${MARK}`, { isPullRequest: false }))
    await cue.onComment(comment(`PASS on \`9fdd8901\`\n${MARK}`, { action: "deleted" }))
    expect(sent).toHaveLength(0)
  })

  it("ignores a marked PASS on the head from a login that is not an AgentX account (spoofed mark)", async () => {
    const { cue, sent, journal } = setup()
    expect(await cue.onComment(comment(`**Review: PASS** on head \`9fdd8901\`\n${MARK}`, { login: "stranger" }))).toBe(false)
    expect(await cue.onComment(comment(`PASS on \`9fdd8901\`\n${MARK}`, { login: "" }))).toBe(false)
    expect(sent).toEqual([])
    expect(journal.rows).toEqual([])
  })

  it("needs the PASS to name the current head: an older head or none sends nothing", async () => {
    const { cue, sent } = setup({ head: SHA2 })
    await cue.onComment(comment(`PASS on head \`9fdd8901\`\n${MARK}`))
    await cue.onComment(comment(`PASS, looks good\n${MARK}`))
    expect(sent).toHaveLength(0)
  })

  it("keeps a PASS given on a draft and sends when it is marked Ready on that head", async () => {
    const s = setup({ draft: true })
    expect(await s.cue.onComment(comment(`PASS on \`9fdd8901\`\n${MARK}`))).toBe(false)
    s.pr.draft = false
    expect(await s.cue.onPullRequest({ action: "ready_for_review", repo: REPO, number: 7, headSha: SHA1 })).toBe(true)
    expect(s.sent).toHaveLength(1)
    // Ready on a different head: the old pass does not count.
    const t = setup({ draft: true })
    await t.cue.onComment(comment(`PASS on \`9fdd8901\`\n${MARK}`))
    expect(await t.cue.onPullRequest({ action: "ready_for_review", repo: REPO, number: 7, headSha: SHA2 })).toBe(false)
  })

  it("counts a person's GitHub approval of the head, not an agent's or an older head's", async () => {
    const approved = (login: string, commitId: string): PolicyReview => ({ login, state: "approved", commitId, association: "OWNER" })
    const a = setup({ reviews: [approved("anis", SHA1)], reviewers: [] })
    expect(await a.cue.onReview({ action: "submitted", repo: REPO, number: 7, state: "approved", login: "anis" })).toBe(true)
    expect(a.sent[0].summary).toContain("passed by anis")
    const b = setup({ reviews: [approved("anis", SHA2)] })
    expect(await b.cue.onReview({ action: "submitted", repo: REPO, number: 7, state: "approved", login: "anis" })).toBe(false)
    const c = setup({ reviews: [approved("acme-agentx", SHA1)] })
    expect(await c.cue.onReview({ action: "submitted", repo: REPO, number: 7, state: "approved", login: "acme-agentx" })).toBe(false)
  })

  it("measures minutes from the review pass to the merge", async () => {
    const { cue, journal, tick } = setup()
    await cue.onComment(comment(`PASS on \`9fdd8901\`\n${MARK}`))
    tick(42 * 60_000)
    expect(await cue.onPullRequest({ action: "closed", repo: REPO, number: 7, headSha: SHA1, merged: true })).toBe(true)
    expect(journal.rows[1]).toMatchObject({ kind: "merged", pr: 7, by: "pm-agent", passToMergeMinutes: 42 })
    // Closed without merging, or merged with no cue: nothing measured.
    const s = setup()
    expect(await s.cue.onPullRequest({ action: "closed", repo: REPO, number: 7, headSha: SHA1, merged: true })).toBe(false)
  })

  it("remembers sent cues across a restart through the journal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "merge-ready-"))
    try {
      const path = join(dir, "merge-ready.jsonl")
      const first = setup({ journal: undefined })
      const file = new FileMergeReadyJournal(path)
      const one = new MergeReadyCue({ ...(first.cue as any).deps, journal: file })
      await one.onComment(comment(`PASS on \`9fdd8901\`\n${MARK}`))
      const sent: PublishedCue[] = []
      const two = new MergeReadyCue({ ...(first.cue as any).deps, journal: new FileMergeReadyJournal(path), publish: (c: PublishedCue) => { sent.push(c) } })
      expect(await two.onComment(comment(`PASS again on \`9fdd8901\`\n${MARK}`))).toBe(false)
      expect(sent).toHaveLength(0)
      expect(await two.onPullRequest({ action: "closed", repo: REPO, number: 7, headSha: SHA1, merged: true })).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("does nothing while off", async () => {
    const s = setup()
    ;(s.cue as any).deps.config = () => ({ enabled: false, reviewers: ["pm-agent"] })
    expect(await s.cue.onComment(comment(`PASS on \`9fdd8901\`\n${MARK}`))).toBe(false)
  })
})

describe("config and standard names", () => {
  it("is on by default with no reviewers, and pr.merge_ready is a standard name", () => {
    const cfg = daemonConfigSchema.parse({ node: { id: "n1", name: "demo" }, agents: {} } as any)
    expect(cfg.quality.mergeReady).toEqual({ enabled: true, reviewers: [] })
    expect(STANDARD_EVENT_NAMES).toContain("pr.merge_ready")
  })
})
