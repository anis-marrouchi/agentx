import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { autoMemoryBlock, autoMemoryPath, claudeMdBlock, withClaudeMdFiles } from "../src/agents/claude-md-chain"
import { buildBootstrapContext } from "../src/agents/bootstrap"
import { agentConfigSchema } from "../src/daemon/config"
import {
  THIN_MEMORY_MAX_LINES,
  THIN_WIKI_LINE,
  thinInstructionFiles,
  thinMemoryText,
  thinWords,
} from "../src/agents/thin-start"

describe("thinInstructionFiles (noqta#981)", () => {
  it("sends a section with the same heading once, the first copy", () => {
    const out = thinInstructionFiles([
      ["/u/CLAUDE.md", "# Global\nintro\n\n## Clean up before reporting done\nstop servers\n"],
      ["/ws/CLAUDE.md", "# DevOps\n\n## Clean Up Before Reporting Done\nstop servers, again\n\n## Deploy\nsteps\n"],
    ])
    expect(out[0][1]).toContain("stop servers")
    expect(out[1][1]).not.toContain("again")
    expect(out[1][1]).toContain("## Deploy\nsteps")
  })

  it("sends the same text under another heading once", () => {
    const out = thinInstructionFiles([
      ["/a.md", "## Switching\nnever bootout the daemon\n"],
      ["/b.md", "intro\n\n## Switching\nnever bootout the daemon\n"],
    ])
    expect(out.map(([p]) => p)).toEqual(["/a.md", "/b.md"])
    expect(out[1][1]).toBe("intro\n")
  })

  it("leaves out agent lists and tool inventories", () => {
    const [[, text]] = thinInstructionFiles([
      ["/ws/CLAUDE.md", "# Agent\n\n## Agent Roster\n| a | b |\n\n## Tools Available\nssh\n\n## Safety Rules\nask Anis\n"],
    ])
    expect(text).not.toContain("Roster")
    expect(text).not.toContain("ssh")
    expect(text).toContain("## Safety Rules\nask Anis")
  })

  it("drops a file left with nothing, and keeps a heading inside a code fence as text", () => {
    const out = thinInstructionFiles([
      ["/a.md", "## Rules\none\n"],
      ["/b.md", "## Rules\none\n"],
      ["/c.md", "## Example\n```\n## Rules\n```\n"],
    ])
    expect(out.map(([p]) => p)).toEqual(["/a.md", "/c.md"])
    expect(out[1][1]).toContain("```\n## Rules\n```")
  })
})

describe("thinMemoryText (noqta#981)", () => {
  const index = [
    "# Memory",
    "- [mirage deploy](a.md) — mirage studio deploy runbook server",
    "- [hasanah rollout](b.md) — hasanah staging production rollout",
    "- [mirage typing](c.md) — mirage studio typing tracker deploy server live",
    "not an index line mirage studio deploy server",
  ].join("\n")

  it("keeps only index lines sharing three words with the message, best first", () => {
    const text = thinMemoryText(index, "Please deploy the mirage studio change to the server", "/m/MEMORY.md")
    const lines = text.split("\n")
    expect(lines[0]).toBe("Memory lines that match this message (full index: /m/MEMORY.md):")
    expect(lines.slice(1)).toEqual([
      "- [mirage deploy](a.md) — mirage studio deploy runbook server",
      "- [mirage typing](c.md) — mirage studio typing tracker deploy server live",
    ])
  })

  it("names the file when no line matches", () => {
    expect(thinMemoryText(index, "what is the weather", "/m/MEMORY.md"))
      .toBe("Memory index: /m/MEMORY.md (read it when the job needs past context).")
  })

  it("sends at most six lines", () => {
    const many = Array.from({ length: 10 }, (_, i) => `- [n${i}](n${i}.md) — alpha bravo charlie delta`).join("\n")
    const text = thinMemoryText(many, "alpha bravo charlie delta", "/m")
    expect(text.split("\n").length - 1).toBe(THIN_MEMORY_MAX_LINES)
  })

  it("ignores short and common words", () => {
    expect([...thinWords("This is the deploy of mirage")]).toEqual(["deploy", "mirage"])
  })
})

describe("thin start through the CLAUDE.md chain", () => {
  let root: string, home: string, ws: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "thin-start-"))
    home = join(root, "home")
    ws = join(root, "ws")
    mkdirSync(join(home, ".claude"), { recursive: true })
    mkdirSync(ws, { recursive: true })
    writeFileSync(join(home, ".claude", "CLAUDE.md"), "# Global\n\n## Clean up\nstop servers\n")
    writeFileSync(join(ws, "CLAUDE.md"), "# Agent\n\n@AGENTS.md\n\n## Clean up\nstop servers\n")
    writeFileSync(join(ws, "AGENTS.md"), "# Team\n\n## Agent Roster\nlist\n\n## Work\ndo it\n")
    const mem = autoMemoryPath(ws, home)
    mkdirSync(join(mem, ".."), { recursive: true })
    writeFileSync(mem, "- [mirage deploy](a.md) — mirage studio deploy server\n- [other](b.md) — unrelated note here\n")
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it("full start is unchanged", () => {
    const full = claudeMdBlock(ws, ["user", "project", "local"], home)
    expect(full.match(/## Clean up/g)?.length).toBe(2)
    expect(full).toContain("Agent Roster")
    expect(autoMemoryBlock(ws, home)).toContain("unrelated note here")
  })

  it("thin start sends each section once and the matching memory lines", () => {
    const task = { cwd: ws, ownClaudeMd: true, systemPromptAppend: "SP" }
    const own = withClaudeMdFiles(task, undefined, ["user", "project", "local"], home, 6000, "deploy mirage studio to the server")
    const sys = own.task.systemPromptAppend ?? ""
    expect(sys.match(/## Clean up/g)?.length).toBe(1)
    expect(sys).not.toContain("Agent Roster")
    expect(sys).toContain("## Work\ndo it")
    expect(sys.endsWith("SP")).toBe(true)
    expect(own.autoMemory).toContain("mirage studio deploy server")
    expect(own.autoMemory).not.toContain("unrelated note here")
    expect(own.autoMemory.startsWith("<system-reminder>")).toBe(true)
  })

  it("full start through withClaudeMdFiles still carries the whole tail", () => {
    const own = withClaudeMdFiles({ cwd: ws, ownClaudeMd: true }, undefined, ["user", "project", "local"], home)
    expect(own.autoMemory).toContain("unrelated note here")
  })
})

describe("thin start bootstrap and config", () => {
  const files = { identity: "I am X", soul: "calm", user: "Anis" }

  it("keeps SOUL.md and leaves out IDENTITY.md and USER.md", () => {
    expect(buildBootstrapContext(files)).toContain("[Identity]")
    const thin = buildBootstrapContext(files, { thin: true })
    expect(thin).toBe("[Personality & Boundaries]\ncalm")
  })

  it("the wiki line is one line", () => {
    expect(THIN_WIKI_LINE.includes("\n")).toBe(false)
    expect(THIN_WIKI_LINE).toContain("agentx_wiki_query")
  })

  it("startPrompt defaults to full and accepts thin", () => {
    const base = { name: "A", workspace: "/tmp" }
    expect(agentConfigSchema.parse(base).startPrompt).toBe("full")
    expect(agentConfigSchema.parse({ ...base, startPrompt: "thin" }).startPrompt).toBe("thin")
    expect(() => agentConfigSchema.parse({ ...base, startPrompt: "tiny" })).toThrow()
  })
})
