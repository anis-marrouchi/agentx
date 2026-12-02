import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import {
  autoMemoryBlock,
  autoMemoryPath,
  CLAUDE_MDS_OFF_ENV,
  claudeMdBlock,
  claudeMdFiles,
  AUTO_MEMORY_MAX_CHARS,
  AUTO_MEMORY_MAX_LINES,
  withClaudeMdFiles,
  withOwnClaudeMd,
} from "../src/agents/claude-md-chain"

// Layout copied from coder-agent's workspace; the expected text is the
// shape of message 1 block 0 in a Claude Code 2.1.329 session file.
const HEADER = "<system-reminder>\nCodebase and user instructions are shown below. Be sure to adhere to these instructions. IMPORTANT: These instructions OVERRIDE any default behavior and you MUST follow them exactly as written.\n"
const sec = (p: string, c: string) => `\nContents of ${p} (project instructions, checked into the codebase):\n\n${c}`

let root: string
let home: string
let ws: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "claude-md-chain-"))
  home = join(root, "home")
  ws = join(root, "ws")
  mkdirSync(join(home, ".claude"), { recursive: true })
  mkdirSync(join(ws, ".claude", "rules"), { recursive: true })
  writeFileSync(join(home, ".claude", "CLAUDE.md"), "# Global\nUse `@human` in backticks.\n")
  writeFileSync(join(ws, "CLAUDE.md"), "# Workspace\n\n@AGENTS.md\n\n## After\n")
  writeFileSync(join(ws, "AGENTS.md"), "# Agents\n```\n@NOT-AN-IMPORT.md\n```\n")
  writeFileSync(join(ws, ".claude", "rules", "b-heavy.md"), "# Heavy\n")
  writeFileSync(join(ws, ".claude", "rules", "a-quality.md"), "# Quality\n")
  writeFileSync(join(ws, ".claude", "rules", "c-ts-only.md"), "---\npaths: src/**/*.ts\n---\n# TS\n")
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

describe("claudeMdBlock (#2000)", () => {
  it("renders the files in Claude Code's order and format", () => {
    expect(claudeMdBlock(ws, ["user", "project", "local"], home)).toBe(
      HEADER
        + sec(join(home, ".claude", "CLAUDE.md"), "# Global\nUse `@human` in backticks.\n")
        + sec(join(ws, "CLAUDE.md"), "# Workspace\n\n@AGENTS.md\n\n## After\n")
        + sec(join(ws, "AGENTS.md"), "# Agents\n```\n@NOT-AN-IMPORT.md\n```\n")
        + sec(join(ws, ".claude", "rules", "a-quality.md"), "# Quality\n")
        + sec(join(ws, ".claude", "rules", "b-heavy.md"), "# Heavy\n")
        + "\n</system-reminder>",
    )
  })

  it("follows the setting sources: no user file for a lean start", () => {
    const paths = claudeMdFiles(ws, ["project", "local"], home).map(([p]) => p)
    expect(paths).not.toContain(join(home, ".claude", "CLAUDE.md"))
    expect(paths[0]).toBe(join(ws, "CLAUDE.md"))
  })

  it("reads parent directories and CLAUDE.local.md", () => {
    writeFileSync(join(root, "CLAUDE.md"), "parent\n")
    writeFileSync(join(ws, "CLAUDE.local.md"), "local\n")
    const paths = claudeMdFiles(ws, ["project", "local"], home).map(([p]) => p)
    expect(paths.indexOf(join(root, "CLAUDE.md"))).toBeLessThan(paths.indexOf(join(ws, "CLAUDE.md")))
    expect(paths).toContain(join(ws, "CLAUDE.local.md"))
    expect(claudeMdFiles(ws, ["project"], home).map(([p]) => p)).not.toContain(join(ws, "CLAUDE.local.md"))
  })

  it("is byte-identical for two starts with the same files", () => {
    expect(claudeMdBlock(ws, ["user", "project", "local"], home)).toBe(claudeMdBlock(ws, ["user", "project", "local"], home))
  })

  it("is empty when there are no files", () => {
    expect(claudeMdBlock(join(root, "none"), ["project"], join(root, "nohome"))).toBe("")
  })
})

describe("autoMemoryBlock (#2000)", () => {
  it("reads MEMORY.md from Claude Code's project directory", () => {
    const path = autoMemoryPath("/Users/me/Developer/coder-workspace", home)
    expect(path).toBe(join(home, ".claude", "projects", "-Users-me-Developer-coder-workspace", "memory", "MEMORY.md"))
    const memDir = join(home, ".claude", "projects", ws.replace(/[^a-zA-Z0-9]/g, "-"), "memory")
    mkdirSync(memDir, { recursive: true })
    writeFileSync(join(memDir, "MEMORY.md"), "- [Note](note.md) — hook\n")
    expect(autoMemoryBlock(ws, home)).toBe(
      `<system-reminder>\nContents of ${join(memDir, "MEMORY.md")} (user's auto-memory, persists across conversations):\n\n- [Note](note.md) — hook\n</system-reminder>`,
    )
  })

  it("keeps Claude Code's 200-line cap", () => {
    const memDir = join(home, ".claude", "projects", ws.replace(/[^a-zA-Z0-9]/g, "-"), "memory")
    mkdirSync(memDir, { recursive: true })
    const lines = Array.from({ length: AUTO_MEMORY_MAX_LINES + 5 }, (_, i) => `- line ${i + 1}`)
    writeFileSync(join(memDir, "MEMORY.md"), lines.join("\n") + "\n")
    const block = autoMemoryBlock(ws, home)
    expect(block).toContain(`- line ${AUTO_MEMORY_MAX_LINES}\n</system-reminder>`)
    expect(block).not.toContain(`- line ${AUTO_MEMORY_MAX_LINES + 1}`)
  })

  it("is empty without MEMORY.md", () => {
    expect(autoMemoryBlock(ws, home)).toBe("")
  })

  it("caps only the rendered block, keeping the newest notes and naming the file and the notes folder for the rest (#2891)", () => {
    const memDir = join(home, ".claude", "projects", ws.replace(/[^a-zA-Z0-9]/g, "-"), "memory")
    mkdirSync(memDir, { recursive: true })
    const lines = Array.from({ length: 150 }, (_, i) => `- [Note ${i + 1}](note_${i + 1}.md) — what the agent learned about topic ${i + 1}`)
    writeFileSync(join(memDir, "MEMORY.md"), lines.join("\n") + "\n")
    const block = autoMemoryBlock(ws, home, 4000)
    const body = block.slice(block.indexOf("_("), block.lastIndexOf("</system-reminder>"))
    expect(body.length).toBeLessThanOrEqual(4001)
    expect(block).toContain("- [Note 150](note_150.md)")
    expect(block).not.toContain("- [Note 1](")
    expect(block).toMatch(new RegExp(`_\\(\\d+ earlier notes not shown here\\. Read ${join(memDir, "MEMORY.md").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} for the full index; the notes are in `))
    // The default cap is 6,000 characters.
    expect(AUTO_MEMORY_MAX_CHARS).toBe(6000)
    const byDefault = autoMemoryBlock(ws, home)
    expect(byDefault).toContain("- [Note 150](")
    expect(byDefault).not.toContain("- [Note 1](")
    expect(byDefault.slice(byDefault.indexOf("_("), byDefault.lastIndexOf("</system-reminder>")).length).toBeLessThanOrEqual(6001)
    // 0: the 200-line render, uncut.
    expect(autoMemoryBlock(ws, home, 0)).toContain("- [Note 1](")
  })

  it("a MEMORY.md under the cap is rendered whole, with no cut line", () => {
    const memDir = join(home, ".claude", "projects", ws.replace(/[^a-zA-Z0-9]/g, "-"), "memory")
    mkdirSync(memDir, { recursive: true })
    writeFileSync(join(memDir, "MEMORY.md"), "- [A](a.md) — a\n- [B](b.md) — b\n")
    const block = autoMemoryBlock(ws, home)
    expect(block).toContain("- [A](a.md) — a\n- [B](b.md) — b")
    expect(block).not.toContain("not shown here")
  })
})

describe("withOwnClaudeMd", () => {
  it("turns Claude Code's own loading off only when asked", () => {
    expect(withOwnClaudeMd({}, true)[CLAUDE_MDS_OFF_ENV]).toBe("1")
    expect(withOwnClaudeMd({}, undefined)[CLAUDE_MDS_OFF_ENV]).toBeUndefined()
  })
})

describe("withClaudeMdFiles (#2000 B1)", () => {
  const sources: Array<"user" | "project" | "local"> = ["user", "project", "local"]

  it("a worktree start renders the repo's files and no workspace-only file", () => {
    const wt = join(root, "repo-worktree")
    mkdirSync(wt, { recursive: true })
    writeFileSync(join(wt, "CLAUDE.md"), "# Repo rules\n")
    const memDir = join(home, ".claude", "projects", wt.replace(/[^a-zA-Z0-9]/g, "-"), "memory")
    mkdirSync(memDir, { recursive: true })
    writeFileSync(join(memDir, "MEMORY.md"), "- repo memory\n")
    const { task, autoMemory } = withClaudeMdFiles({ cwd: wt, ownClaudeMd: true, systemPromptAppend: "agent prompt" }, ws, sources, home)
    expect(task.systemPromptAppend).toContain(join(wt, "CLAUDE.md"))
    expect(task.systemPromptAppend).not.toContain(join(ws, "CLAUDE.md"))
    expect(task.systemPromptAppend).not.toContain(join(ws, ".claude", "rules"))
    expect(task.systemPromptAppend?.startsWith(HEADER)).toBe(true)
    expect(task.systemPromptAppend?.endsWith("\n\nagent prompt")).toBe(true)
    expect(autoMemory).toContain("- repo memory")
  })

  it("a start without a worktree uses the workspace", () => {
    const { task } = withClaudeMdFiles({ ownClaudeMd: true }, ws, sources, home)
    expect(task.systemPromptAppend).toBe(claudeMdBlock(ws, sources, home))
  })

  it("leaves other tasks as they are", () => {
    const input = { cwd: ws, systemPromptAppend: "agent prompt" }
    const out = withClaudeMdFiles(input, ws, sources, home)
    expect(out.task).toBe(input)
    expect(out.autoMemory).toBe("")
  })
})

describe("claudeMdFiles under the home folder (#2891)", () => {
  it("does not load the home folder's files as project files", () => {
    const inHome = join(home, "work", "proj")
    mkdirSync(inHome, { recursive: true })
    writeFileSync(join(home, "CLAUDE.md"), "# Home root\n")
    writeFileSync(join(inHome, "CLAUDE.md"), "# Proj\n")
    const paths = claudeMdFiles(inHome, ["project", "local"], home).map(([p]) => p)
    expect(paths).toContain(join(inHome, "CLAUDE.md"))
    expect(paths).not.toContain(join(home, "CLAUDE.md"))
    expect(paths).not.toContain(join(home, ".claude", "CLAUDE.md"))
  })

  it("still loads the user file when the user source is on", () => {
    const inHome = join(home, "work")
    mkdirSync(inHome, { recursive: true })
    const paths = claudeMdFiles(inHome, ["user", "project"], home).map(([p]) => p)
    expect(paths.filter((p) => p === join(home, ".claude", "CLAUDE.md"))).toHaveLength(1)
  })
})
