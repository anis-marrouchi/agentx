import Database from "better-sqlite3"
import { describe, expect, it, vi } from "vitest"
import { CodexTrialPRs, listCodexTrialPRs, readVerdict, revertedNumber, type CodexTrialDeps } from "../src/quality/codex-trial-pr"
import { githubRepoOf } from "../src/quality/codex-trial-github"

// #2891: label, gate and count the pull requests the Codex trial made.
const REPO = "acme/app"
const settings = { mode: "active" as const, agents: ["coder"], uiWords: ["ui"], uiPaths: ["**/*.css"], reviewer: "reviewer" }

function setup(over: { files?: string[]; checks?: { name: string; state: string }[]; reply?: string } = {}) {
  const pr = { headSha: "aaa", state: "open", title: "Fix the parser" }
  const statuses: string[] = []
  const labels: string[] = []
  const comments: string[] = []
  const redo = vi.fn()
  const review = vi.fn(async () => ({ content: over.reply ?? "Fine.\nVERDICT: APPROVE" }))
  const db = new Database(":memory:")
  let now = 0
  const deps: CodexTrialDeps = {
    settings: () => settings,
    db,
    review,
    log: () => {},
    now: () => now,
    sleep: async (ms) => { now += ms },
    github: {
      findOpenPR: async () => 7,
      getPullRequest: async () => ({ ...pr }),
      getChangedFiles: async () => over.files ?? ["src/parser.ts"],
      getDiff: async () => "diff",
      getChecks: async () => over.checks ?? [{ name: "test", state: "success" }],
      setStatus: async (_r, sha, state) => { statuses.push(`${sha}:${state}`) },
      addLabel: async (_r, _n, l) => { labels.push(l) },
      comment: async (_r, _n, body) => { comments.push(body) },
    },
  }
  const trial = new CodexTrialPRs(deps)
  const run = () => trial.onRun({ agentId: "coder", repo: REPO, branch: "fix/parser", redo })
  const event = (action: string, more: { merged?: boolean; number?: number; body?: string } = {}) =>
    trial.onPullRequest({ action, repo: REPO, number: 7, headSha: pr.headSha, merged: false, body: "", ...more })
  return { pr, statuses, labels, comments, redo, review, db, run, event }
}

const outcome = (db: Database.Database) => listCodexTrialPRs(db)[0]?.outcome

describe("codex trial pull requests", () => {
  it("is green only after CI passes and the reviewer approves", async () => {
    const t = setup()
    await t.run()
    expect(t.labels).toEqual(["codex-trial"])
    expect(t.statuses.at(-1)).toBe("aaa:success")
    expect(t.redo).not.toHaveBeenCalled()
  })

  it("is red without a review when CI fails", async () => {
    const t = setup({ checks: [{ name: "test", state: "failure" }] })
    await t.run()
    expect(t.statuses.at(-1)).toBe("aaa:failure")
    expect(t.review).not.toHaveBeenCalled()
  })

  it("stays pending when CI never reports", async () => {
    const t = setup({ checks: [] })
    await t.run()
    expect(t.statuses.at(-1)).toBe("aaa:pending")
    expect(t.review).not.toHaveBeenCalled()
  })

  it("stays pending when the review gives no verdict", async () => {
    const t = setup({ reply: "Looks fine to me" })
    await t.run()
    expect(t.statuses.at(-1)).toBe("aaa:pending")
  })

  it("blocks a diff with UI files and redoes it once", async () => {
    const t = setup({ files: ["src/hub.css"] })
    await t.run()
    await t.run()
    expect(t.labels).toContain("codex-ui-blocked")
    expect(t.statuses.at(-1)).toBe("aaa:failure")
    expect(t.redo).toHaveBeenCalledTimes(1)
    expect(t.redo.mock.calls[0][0]).toContain("UI")
    expect(outcome(t.db)).toBe("blocked")
  })

  it("gates the redone commit again and still counts the PR as blocked", async () => {
    const t = setup({ files: ["src/hub.css"] })
    await t.run()
    t.pr.headSha = "bbb"
    await t.event("synchronize")
    expect(t.statuses.at(-1)).toBe("bbb:success")
    await t.event("closed", { merged: true })
    expect(outcome(t.db)).toBe("blocked")
  })

  it("counts a merge with no later commit as merged-clean", async () => {
    const t = setup()
    await t.run()
    await t.event("closed", { merged: true })
    expect(outcome(t.db)).toBe("merged-clean")
  })

  it("counts a merge after changes were asked as fixed", async () => {
    const t = setup({ reply: "Bug.\nVERDICT: CHANGES" })
    await t.run()
    expect(t.statuses.at(-1)).toBe("aaa:failure")
    await t.event("closed", { merged: true })
    expect(outcome(t.db)).toBe("fixed")
  })

  it("counts a later merged revert", async () => {
    const t = setup()
    await t.run()
    await t.event("closed", { merged: true })
    await t.event("closed", { merged: true, number: 9, body: `Reverts ${REPO}#7` })
    expect(outcome(t.db)).toBe("reverted")
  })

  it("ignores pull requests the trial did not make", async () => {
    const t = setup()
    await t.event("synchronize")
    expect(t.statuses).toEqual([])
  })

  it("reads verdicts, reverts and remotes", () => {
    expect(readVerdict("VERDICT: APPROVE\nthen\nVERDICT: CHANGES")).toBe("changes")
    expect(readVerdict("I would say VERDICT: APPROVE")).toBeNull()
    expect(revertedNumber(REPO, "Reverts other/repo#7")).toBeNull()
    expect(githubRepoOf("git@github.com:acme/app.git")).toBe(REPO)
    expect(githubRepoOf("https://github.com/acme/app")).toBe(REPO)
    expect(githubRepoOf("https://gitlab.example.com/acme/app.git")).toBeNull()
  })
})
