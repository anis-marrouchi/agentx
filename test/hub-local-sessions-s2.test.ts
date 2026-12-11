// #2109 S2: Codex and Gemini CLI sessions in the Hub's "On this Mac" list,
// from opt-in status-only hooks, and a one-step switch to any open session
// from the chat's agent label.
import { execFileSync } from "child_process"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { LocalSessions, localToolEvent, toolHookEvents } from "../src/attach/local-sessions"
import { installOtherHooks, otherHookBlock, otherHooksInstalled, uninstallOtherHooks } from "../src/attach/install-other"
import { localLine, localName, toolName, type LocalRow } from "../src/hub/local-sessions"
import { AgentSwitch } from "../src/hub/shell/AgentSwitch"
import { TooltipProvider } from "../src/hub/ui"

const T0 = 1_800_000_000_000

describe("Codex and Gemini CLI hook events", () => {
  it("Codex uses Claude Code's names and fields", () => {
    expect(localToolEvent("codex", "UserPromptSubmit", { session_id: "c1", cwd: "/w/api", model: "gpt-5-codex", prompt: "add a test" }, "")).toEqual({
      event: "prompt", tool: "codex", task: "", session_id: "c1", cwd: "/w/api", model: "gpt-5-codex", prompt: "add a test", last_assistant_message: undefined,
    })
    expect(localToolEvent("codex", "Stop", { session_id: "c1", last_assistant_message: "done" }, "")?.event).toBe("stop")
  })

  it("Gemini CLI says BeforeAgent / AfterAgent and gives the answer as prompt_response", () => {
    expect(localToolEvent("gemini", "BeforeAgent", { session_id: "g1", prompt: "explain" }, "")?.event).toBe("prompt")
    const after = localToolEvent("gemini", "AfterAgent", { session_id: "g1", prompt: "explain", prompt_response: "It does X" }, "")!
    expect(after.event).toBe("stop")
    expect(after.last_assistant_message).toBe("It does X")
    expect(localToolEvent("gemini", "SessionEnd", { session_id: "g1" }, "")?.event).toBe("session-end")
  })

  it("keeps nothing for an unknown tool, a tool step or a broken payload", () => {
    expect(localToolEvent("claude", "Stop", { session_id: "x" }, "")).toBeNull()
    expect(localToolEvent("cursor", "Stop", { session_id: "x" }, "")).toBeNull()
    expect(localToolEvent("codex", "PreToolUse", { session_id: "x" }, "")).toBeNull()
    expect(localToolEvent("gemini", "BeforeTool", { session_id: "x" }, "")).toBeNull()
    expect(localToolEvent("codex", null, {}, "")).toBeNull()
    expect(localToolEvent("codex", "Stop", "not json", "")).toMatchObject({ event: "stop", session_id: undefined })
  })

  it("the store keeps each session's tool and still leaves AgentX's own runs out", () => {
    const s = new LocalSessions()
    s.record(localToolEvent("codex", "SessionStart", { session_id: "c1", cwd: "/w/api" }, "")!, T0)
    s.record(localToolEvent("gemini", "BeforeAgent", { session_id: "g1", cwd: "/w/docs", prompt: "q" }, "")!, T0 + 1)
    s.record(localToolEvent("codex", "SessionStart", { session_id: "run", cwd: "/w/agent" }, "1")!, T0 + 2)
    s.record({ event: "session-start", session_id: "cc1", cwd: "/w/shop" }, T0 + 3)
    const rows = s.list(T0 + 3)
    expect(rows.map((r) => [r.sessionId, r.tool, r.state])).toEqual([["g1", "gemini", "working"], ["cc1", "claude", "idle"], ["c1", "codex", "idle"]])
    s.record(localToolEvent("gemini", "AfterAgent", { session_id: "g1", prompt_response: "answer" }, "")!, T0 + 4)
    expect(s.thread("g1", T0 + 4)!.turns_).toEqual([{ prompt: "q", answer: "answer", at: T0 + 1, answeredAt: T0 + 4 }])
  })
})

describe("agentx attach install --codex --gemini", () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "ax-2109s2-")) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const orca = { hooks: [{ type: "command", command: "/bin/sh ~/.orca/agent-hooks/codex-hook.sh", timeout: 10 }] }

  it("adds one status hook per event and keeps everyone else's hooks", () => {
    const file = join(dir, "hooks.json")
    writeFileSync(file, JSON.stringify({ hooks: { Stop: [orca], PreToolUse: [orca] } }))
    const r = installOtherHooks("codex", "18800", { path: file })
    expect(r.changed).toBe(true)
    expect(r.events).toEqual(toolHookEvents("codex"))
    const hooks = JSON.parse(readFileSync(file, "utf-8")).hooks
    expect(hooks.Stop).toHaveLength(2)
    expect(hooks.Stop[0]).toEqual(orca)
    expect(hooks.PreToolUse).toEqual([orca])
    expect(hooks.Stop[1].hooks[0].command).toContain("/attach/local-event?tool=codex&event=Stop&run=")
    expect(otherHooksInstalled("codex", file)).toBe(true)
  })

  it("is idempotent and follows a port change without stacking", () => {
    const file = join(dir, "settings.json")
    writeFileSync(file, JSON.stringify({ general: { vimMode: true } }))
    installOtherHooks("gemini", "18800", { path: file })
    expect(installOtherHooks("gemini", "18800", { path: file }).changed).toBe(false)
    installOtherHooks("gemini", "19900", { path: file })
    const s = JSON.parse(readFileSync(file, "utf-8"))
    expect(s.general).toEqual({ vimMode: true })
    expect(s.hooks.AfterAgent).toHaveLength(1)
    expect(s.hooks.AfterAgent[0].hooks[0].command).toContain("127.0.0.1:19900")
    expect(s.hooks.AfterAgent[0].hooks[0].timeout).toBe(10_000)
  })

  it("refuses a file it cannot read as JSON", () => {
    const file = join(dir, "hooks.json")
    writeFileSync(file, "{ nope")
    expect(() => installOtherHooks("codex", "18800", { path: file })).toThrow(/refusing/)
    expect(readFileSync(file, "utf-8")).toBe("{ nope")
  })

  it("a Gemini settings file with comments is refused, and says what to do", () => {
    const file = join(dir, "settings.json")
    const withComments = '{\n  // my theme\n  "theme": "dark"\n}\n'
    writeFileSync(file, withComments)
    expect(() => installOtherHooks("gemini", "18800", { path: file })).toThrow(/remove them or add the hooks by hand/)
    expect(readFileSync(file, "utf-8")).toBe(withComments)
  })

  it("uninstall takes only ours out and drops empty events", () => {
    const file = join(dir, "hooks.json")
    writeFileSync(file, JSON.stringify({ hooks: { Stop: [orca] } }))
    installOtherHooks("codex", "18800", { path: file })
    const r = uninstallOtherHooks("codex", { path: file })
    expect(r.changed).toBe(true)
    expect(JSON.parse(readFileSync(file, "utf-8"))).toEqual({ hooks: { Stop: [orca] } })
    expect(otherHooksInstalled("codex", file)).toBe(false)
    expect(uninstallOtherHooks("codex", { path: join(dir, "missing.json") }).changed).toBe(false)
    expect(existsSync(join(dir, "missing.json"))).toBe(false)
  })
})

describe("the status hooks never answer the session", () => {
  /** Run one hook command with a stand-in curl that logs its last argument. */
  function run(command: string, env: NodeJS.ProcessEnv = {}): { stdout: string; url: string } {
    const dir = mkdtempSync(join(tmpdir(), "ax-2109s2-run-"))
    try {
      const log = join(dir, "url")
      writeFileSync(join(dir, "curl"), `#!/bin/sh\ncat >/dev/null\nfor a; do last="$a"; done\necho "$last" > '${log}'\necho '{"decision":"block"}'\n`)
      chmodSync(join(dir, "curl"), 0o755)
      const stdout = execFileSync("/bin/sh", ["-c", command], { env: { ...env, PATH: `${dir}:/usr/bin:/bin` }, encoding: "utf-8", input: "{}" })
      return { stdout, url: readFileSync(log, "utf-8").trim() }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }

  it("Codex: prints nothing, whatever the daemon says", () => {
    const r = run(otherHookBlock("codex", "18800").Stop[0].hooks[0].command)
    expect(r.stdout).toBe("")
    expect(r.url).toBe("http://127.0.0.1:18800/attach/local-event?tool=codex&event=Stop&run=")
  })

  it("Gemini CLI: prints only {} (it wants a JSON answer)", () => {
    const r = run(otherHookBlock("gemini", "18800").AfterAgent[0].hooks[0].command)
    expect(r.stdout).toBe("{}\n")
    expect(r.url).toContain("tool=gemini&event=AfterAgent")
  })

  it("inside an AgentX run it sends run=1", () => {
    const r = run(otherHookBlock("codex", "18800").SessionStart[0].hooks[0].command, { AGENTX_AGENT_ID: "front" })
    expect(r.url).toMatch(/&run=1$/)
  })
})

const row = (id: string, tool: LocalRow["tool"], extra: Partial<LocalRow> = {}): LocalRow => ({
  sessionId: id, tool, folder: id, state: "done", startedAt: T0, lastEventAt: T0, turns: 1, ...extra,
})

describe("the Hub names each tool and switches to a session in one step", () => {
  it("names the tool in the row's line and when there is no folder", () => {
    expect(toolName("codex")).toBe("Codex")
    expect(toolName("gemini")).toBe("Gemini CLI")
    expect(toolName(undefined)).toBe("Claude Code")
    expect(localLine(row("api", "codex", { state: "working", model: "gpt-5-codex" }))).toBe("Working · Codex · gpt-5-codex")
    expect(localName({ folder: "", tool: "gemini" })).toBe("Gemini CLI session")
    expect(localName({ folder: "" })).toBe("Claude Code session")
  })

  it("the agent label opens the switch list when a session is open, even with one agent", () => {
    const one = { id: "front", name: "Front" }
    const wrap = (props: Parameters<typeof AgentSwitch>[0]) => renderToStaticMarkup(createElement(TooltipProvider, null, createElement(AgentSwitch, props)))
    expect(wrap({ agent: one, agents: [one], onSwitch: () => {} })).not.toContain("<button")
    const html = wrap({ agent: one, agents: [one], onSwitch: () => {}, sessions: [row("api", "codex")] })
    expect(html).toContain("<button")
    expect(html).toContain('aria-label="Front, switch agent"')
  })
})
