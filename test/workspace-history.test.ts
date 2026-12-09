import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { EventEmitter } from "node:events"
import { commitWorkspace, commitMessage, attachWorkspaceHistory, runHeadline, MAX_FILE_BYTES } from "../src/agents/workspace-history"
import { JOB_STATE_ASK, JOB_STATE_RULE } from "../src/agents/run-state"
import { dispatchText } from "../src/requests/plans"

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()

describe("workspace history (#3072)", () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "ws-history-")) })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it("makes a repo with a .gitignore and commits the run with its ids", async () => {
    writeFileSync(join(root, "notes.md"), "hello")
    writeFileSync(join(root, ".env"), "SECRET=1")
    const r = await commitWorkspace(root, { agentId: "coder", runId: "01RUN", requestId: "req-01RUN", headline: "Build the page\nmore" })
    expect(r.kind, JSON.stringify(r)).toBe("committed")
    expect(existsSync(join(root, ".gitignore"))).toBe(true)
    const msg = git(root, "log", "-1", "--format=%B")
    expect(msg).toContain("agentx: coder — Build the page")
    expect(msg).toContain("Request: req-01RUN")
    expect(msg).toContain("Run: 01RUN")
    expect(git(root, "log", "-1", "--format=%an")).toBe("coder")
    const files = git(root, "ls-files")
    expect(files).toContain("notes.md")
    expect(files).not.toContain(".env")
  })

  it("keeps secrets out of a workspace that was a repo already", async () => {
    git(root, "init", "-q")
    writeFileSync(join(root, ".gitignore"), "node_modules/\n")
    writeFileSync(join(root, ".env"), "SECRET=1")
    writeFileSync(join(root, "db.sqlite"), "x")
    writeFileSync(join(root, "notes.md"), "hello")
    const r = await commitWorkspace(root, { agentId: "coder", runId: "r1" })
    expect(r.kind).toBe("committed")
    const files = git(root, "ls-files")
    expect(files).toContain("notes.md")
    expect(files).not.toContain(".env")
    expect(files).not.toContain("db.sqlite")
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe("node_modules/\n")
    await commitWorkspace(root, { agentId: "coder", runId: "r2" })
    const exclude = readFileSync(join(root, ".git", "info", "exclude"), "utf8")
    expect(exclude.split("# Written by AgentX").length).toBe(2)
  })

  it("leaves an existing repo with a remote alone", async () => {
    git(root, "init", "-q")
    git(root, "remote", "add", "origin", "https://example.com/site.git")
    writeFileSync(join(root, "notes.md"), "hello")
    const r = await commitWorkspace(root, { agentId: "marketing", runId: "r1" })
    expect(r).toEqual({ kind: "skipped", reason: "workspace repo has a remote" })
    expect(() => git(root, "rev-parse", "HEAD")).toThrow()
    const exclude = join(root, ".git", "info", "exclude")
    expect(existsSync(exclude) ? readFileSync(exclude, "utf8") : "").not.toContain("Written by AgentX")
  })

  it("makes no commit when nothing changed", async () => {
    writeFileSync(join(root, "a.txt"), "1")
    await commitWorkspace(root, { agentId: "coder", runId: "r1" })
    const r = await commitWorkspace(root, { agentId: "coder", runId: "r2" })
    expect(r.kind).toBe("unchanged")
    expect(git(root, "rev-list", "--count", "HEAD")).toBe("1")
  })

  it("commits edits and deletions of tracked files", async () => {
    writeFileSync(join(root, "a.txt"), "1")
    writeFileSync(join(root, "b.txt"), "1")
    await commitWorkspace(root, { agentId: "coder", runId: "r1" })
    writeFileSync(join(root, "a.txt"), "2")
    rmSync(join(root, "b.txt"))
    const r = await commitWorkspace(root, { agentId: "coder", runId: "r2" })
    expect(r).toMatchObject({ kind: "committed", files: 2 })
  })

  it("leaves out untracked files over 10 MB", async () => {
    writeFileSync(join(root, "small.txt"), "x")
    writeFileSync(join(root, "big.bin"), Buffer.alloc(MAX_FILE_BYTES + 1))
    const r = await commitWorkspace(root, { agentId: "coder" })
    expect(r).toMatchObject({ kind: "committed", skipped: ["big.bin"] })
    expect(git(root, "ls-files")).not.toContain("big.bin")
  })

  it("leaves a workspace inside another repo alone", async () => {
    git(root, "init", "-q")
    const ws = join(root, "agent")
    mkdirSync(ws)
    writeFileSync(join(ws, "a.txt"), "1")
    const r = await commitWorkspace(ws, { agentId: "coder" })
    expect(r.kind).toBe("skipped")
    expect(existsSync(join(ws, ".git"))).toBe(false)
  })

  it("keeps an existing .gitignore", async () => {
    writeFileSync(join(root, ".gitignore"), "mine/\n")
    await commitWorkspace(root, { agentId: "coder" })
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe("mine/\n")
  })

  it("commits at run end with the request headline, and not when off", async () => {
    const bus = new EventEmitter()
    let on = true
    const logs: string[] = []
    attachWorkspaceHistory({
      on: (e, fn) => bus.on(e, fn),
      enabled: () => on,
      workspaceOf: (id) => (id === "coder" ? root : undefined),
      requestOf: (runId) => (runId === "t1" ? { id: "req-t1", headline: "Fix the login" } : null),
      log: (m) => logs.push(m),
    })
    writeFileSync(join(root, "a.txt"), "1")
    bus.emit("task:started", { taskId: "t1", agentId: "coder", messagePreview: "please fix" })
    bus.emit("task:completed", { taskId: "t1", agentId: "coder" })
    await new Promise((r) => setTimeout(r, 1500))
    expect(git(root, "log", "-1", "--format=%s")).toBe("agentx: coder — Fix the login")

    on = false
    writeFileSync(join(root, "b.txt"), "1")
    bus.emit("task:completed", { taskId: "t2", agentId: "coder" })
    await new Promise((r) => setTimeout(r, 300))
    expect(git(root, "rev-list", "--count", "HEAD")).toBe("1")
  })

  it("names a run from what it was about, never the daemon's lines (#3098)", () => {
    const rule = JOB_STATE_RULE
    // The job-state rule before the ask: the ask's first line.
    expect(runHeadline({ asked: `${rule}Rebuild the landing hero\nwith the new logo` })).toBe("Rebuild the landing hero")
    // Notices digest and other daemon lines are skipped.
    expect(runHeadline({ asked: `${rule}[agentx:notices 2]\n- one\n\n[agentx:request-overdue id=r1]\nShip the fix` })).toBe("Ship the fix")
    // Only daemon lines: no headline, so the subject says "run".
    expect(runHeadline({ asked: `[agentx:delegation-result task=dlg-1 from=pm]\nok` })).toBeNull()
    // The answer to the job-state ask.
    expect(runHeadline({ asked: JOB_STATE_ASK })).toBe("job-state reply")
    expect(runHeadline({ asked: "anything", jobStateReply: true, request: "Fix login" })).toBe("job-state reply")
    // The request's headline, then the hand-off's.
    expect(runHeadline({ asked: `${rule}please`, request: "Fix the login", delegation: "Other" })).toBe("Fix the login")
    expect(runHeadline({ asked: `${rule}please do it`, delegation: "Compare hosting offers" })).toBe("Compare hosting offers")
    // A plan step: its name, over the request's headline.
    const step = dispatchText(
      { id: "req-9", text: "Launch the site", goal: null } as any,
      [{ idx: 1, name: "Write the copy", agentId: "pm", state: "running", doneWhen: "copy merged" } as any],
      { idx: 1, name: "Write the copy", agentId: "pm", state: "running", doneWhen: "copy merged" } as any,
    )
    expect(runHeadline({ asked: `${rule}${step}`, request: "Launch the site" })).toBe("Write the copy")
  })

  it("commits a delegated run with its hand-off headline, a plan step with its name", async () => {
    const bus = new EventEmitter()
    attachWorkspaceHistory({
      on: (e, fn) => bus.on(e, fn),
      enabled: () => true,
      workspaceOf: () => root,
      requestOf: (runId) => (runId === "s1" ? { id: "req-9", headline: "Launch the site" } : null),
      delegationHeadlineOf: (runId) => (runId === "d1" ? "Compare hosting offers" : null),
      log: () => {},
    })
    writeFileSync(join(root, "a.txt"), "1")
    bus.emit("task:started", { taskId: "d1", agentId: "coder", messagePreview: JOB_STATE_RULE.slice(0, 200), fullMessage: `${JOB_STATE_RULE}look at the offers` })
    bus.emit("task:completed", { taskId: "d1", agentId: "coder" })
    await new Promise((r) => setTimeout(r, 1500))
    expect(git(root, "log", "-1", "--format=%s")).toBe("agentx: coder — Compare hosting offers")

    const step = `[agentx:plan-step id=req-9 step=2]\nYou own step 2 of 3 in the plan for the owner's request req-9: "Write the copy".\n\nWhat the owner asked:\nLaunch`
    writeFileSync(join(root, "b.txt"), "1")
    bus.emit("task:started", { taskId: "s1", agentId: "coder", fullMessage: `${JOB_STATE_RULE}${step}` })
    bus.emit("task:completed", { taskId: "s1", agentId: "coder" })
    await new Promise((r) => setTimeout(r, 1500))
    const msg = git(root, "log", "-1", "--format=%B")
    expect(msg.split("\n")[0]).toBe("agentx: coder — Write the copy")
    expect(msg).toContain("Request: req-9")

    writeFileSync(join(root, "c.txt"), "1")
    bus.emit("task:started", { taskId: "j1", agentId: "coder", fullMessage: JOB_STATE_ASK, jobStateAsk: true })
    bus.emit("task:completed", { taskId: "j1", agentId: "coder" })
    await new Promise((r) => setTimeout(r, 1500))
    expect(git(root, "log", "-1", "--format=%s")).toBe("agentx: coder — job-state reply")
  })

  it("writes a plain message without a headline", () => {
    expect(commitMessage({ agentId: "pm", runId: "r9" })).toBe("agentx: pm run\n\nAgent: pm\nRun: r9\n")
  })
})
