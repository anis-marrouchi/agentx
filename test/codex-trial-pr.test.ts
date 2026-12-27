import Database from "better-sqlite3"
import { describe, expect, it, vi } from "vitest"
import { CodexTrialPRs, listCodexTrialPRs, MAX_RUN_MS, readVerdict, revertedNumber, type CodexTrialDeps } from "../src/quality/codex-trial-pr"
import { githubRepoOf } from "../src/quality/codex-trial-github"
import { MergeReadyCue, type PublishedCue } from "../src/quality/merge-ready"

// #2891: label, gate and count the pull requests the Codex trial made.
const REPO = "acme/app"
const settings = { mode: "active" as const, agents: ["coder"], uiWords: ["ui"], uiPaths: ["**/*.css"], reviewer: "reviewer" }

function setup(over: { files?: string[]; checks?: { name: string; state: string }[]; reply?: string; mode?: "off" | "shadow" | "active"; reviewer?: string } = {}) {
  const pr = { headSha: "aaa", state: "open", title: "Fix the parser" }
  const statuses: string[] = []
  const labels: string[] = []
  const comments: string[] = []
  const redo = vi.fn()
  const reply = { text: over.reply ?? "Fine.\nVERDICT: APPROVE" }
  const review = vi.fn(async () => ({ content: reply.text }))
  const onGreen = vi.fn()
  const db = new Database(":memory:")
  let now = 0
  const deps: CodexTrialDeps = {
    settings: () => ({ ...settings, mode: over.mode ?? settings.mode, reviewer: over.reviewer ?? settings.reviewer }),
    db,
    onGreen,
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
  return { pr, statuses, labels, comments, redo, review, reply, onGreen, db, trial, run, event, advance: (ms: number) => { now += ms } }
}

const outcome = (db: Database.Database) => listCodexTrialPRs(db)[0]?.outcome

describe("codex trial pull requests", () => {
  it("stays pending when no reviewer is set, and asks nobody (#3882)", async () => {
    const t = setup({ reviewer: "" })
    await t.run()
    expect(t.statuses.at(-1)).toBe("aaa:pending")
    expect(t.review).not.toHaveBeenCalled()
  })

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

  it("passes the gate on pull requests the trial did not make, so it can be required", async () => {
    const t = setup()
    await t.event("opened")
    await t.event("synchronize")
    expect(t.statuses).toEqual(["aaa:success", "aaa:success"])
    expect(t.review).not.toHaveBeenCalled()
    expect(t.trial.heldReason(REPO, 7, "aaa")).toBeUndefined()
    await t.event("closed", { merged: true })
    expect(t.statuses).toHaveLength(2)
  })

  it("does not pass a PR opened during a Codex run; claims it when the run ends", async () => {
    const t = setup()
    t.trial.runStarted("run-1")
    await t.event("opened")
    expect(t.statuses).toEqual(["aaa:pending"])
    expect(t.trial.heldReason(REPO, 7, "aaa")).toContain("in progress")
    // The run's end claims the PR: it is gated, not passed.
    await t.trial.onRun({ id: "run-1", agentId: "coder", repo: REPO, branch: "fix/parser", redo: t.redo })
    expect(t.statuses.at(-1)).toBe("aaa:success") // CI passed and the reviewer approved
    expect(t.review).toHaveBeenCalledTimes(1)
    expect(t.labels).toEqual(["codex-trial"])
    expect(listCodexTrialPRs(t.db)).toHaveLength(1)
  })

  it("passes the other PRs held during a run once it ends", async () => {
    const t = setup()
    t.trial.runStarted("run-1")
    t.trial.runStarted("run-2")
    await t.event("opened")
    expect(t.statuses).toEqual(["aaa:pending"])
    await t.trial.runEnded("run-1")
    expect(t.statuses).toEqual(["aaa:pending"])
    await t.trial.runEnded("run-2")
    expect(t.statuses).toEqual(["aaa:pending", "aaa:success"])
    expect(t.trial.heldReason(REPO, 7, "aaa")).toBeUndefined()
    expect(listCodexTrialPRs(t.db)).toEqual([])
  })

  it("stops holding PRs for a run that never ended", async () => {
    const t = setup()
    t.trial.runStarted("lost")
    await t.event("opened")
    expect(t.statuses).toEqual(["aaa:pending"])
    t.advance(MAX_RUN_MS)
    await t.event("synchronize")
    expect(t.statuses.at(-1)).toBe("aaa:success")
  })

  it("posts nothing on other pull requests unless the trial is active", async () => {
    for (const mode of ["off", "shadow"] as const) {
      const t = setup({ mode })
      await t.event("opened")
      expect(t.statuses).toEqual([])
    }
  })

  it("holds a trial PR until its gate is green on the head", async () => {
    const t = setup({ reply: "Bug.\nVERDICT: CHANGES" })
    await t.run()
    expect(t.trial.heldReason(REPO, 7, "aaa")).toContain("agentx/codex-gate")
    expect(t.onGreen).not.toHaveBeenCalled()
    t.reply.text = "VERDICT: APPROVE"
    t.pr.headSha = "bbb"
    await t.event("synchronize")
    expect(t.statuses.at(-1)).toBe("bbb:success")
    expect(t.trial.heldReason(REPO, 7, "bbb")).toBeUndefined()
    expect(t.onGreen).toHaveBeenCalledWith(REPO, 7, "bbb")
    // A later push is held again until its own review.
    expect(t.trial.heldReason(REPO, 7, "ccc")).toBeDefined()
  })

  it("is not mergeable through the merge-ready cue while the gate is red or pending", async () => {
    const t = setup({ checks: [{ name: "test", state: "failure" }] })
    await t.run()
    expect(t.statuses.at(-1)).toBe("aaa:failure")
    const sent: PublishedCue[] = []
    const head = { number: 7, headSha: "aaa", authorLogin: "acme-agentx", draft: false, state: "open", labels: ["codex-trial"] }
    const cue = new MergeReadyCue({
      config: () => ({ enabled: true, reviewers: ["pm-agent"] }),
      github: { getPullRequest: async () => ({ ...head }), getReviews: async () => [] },
      isAgentLogin: (l) => l === "acme-agentx",
      publish: (c) => { sent.push(c) },
      journal: { append: () => {}, load: () => [] },
      held: (repo, n, sha) => t.trial.heldReason(repo, n, sha),
    })
    const pass = { action: "created", repo: REPO, number: 7, body: "PASS on `aaa0000`\n<!-- agentx:pm-agent -->", login: "acme-agentx", isPullRequest: true }
    head.headSha = "aaa0000"
    expect(await cue.onComment(pass)).toBe(false)
    expect(sent).toEqual([])
    // The gate goes green on that head: the kept pass now sends the cue.
    t.trial["set"](REPO, 7, "green_sha", "aaa0000")
    expect(await cue.release(REPO, 7)).toBe(true)
    expect(sent).toHaveLength(1)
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
