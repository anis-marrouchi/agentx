import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { EventEmitter } from "node:events"
import { commitWorkspace, commitMessage, attachWorkspaceHistory, MAX_FILE_BYTES } from "../src/agents/workspace-history"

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

  it("writes a plain message without a headline", () => {
    expect(commitMessage({ agentId: "pm", runId: "r9" })).toBe("agentx: pm run\n\nAgent: pm\nRun: r9\n")
  })
})
