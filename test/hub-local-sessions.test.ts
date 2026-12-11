// #2109 S1: the Hub's "On this Mac" group. The Claude Code sessions a person
// opened on this machine, from the attach hooks, listed under the agents
// with a state, and one session's prompts and answers, read only.
import { execFileSync } from "child_process"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"
import { LocalSessions, LOCAL_HOOK_EVENTS } from "../src/attach/local-sessions"
import { installAttachHooks } from "../src/attach/install"
import { persistentCallerEnv } from "../src/agents/claude-process-factory"
import { withCallerEnv } from "../src/agents/runtime"
import { localSessionsTarget, readLocalSessions } from "../src/daemon/hub-local-sessions-api"
import { localHref, localLine, localName, localRows, shortModel, type LocalRow, type LocalThread } from "../src/hub/local-sessions"
import { shellPane } from "../src/hub/tasks"
import { LocalSessionsGroup } from "../src/hub/shell/LocalSessions"
import { LocalSessionPane } from "../src/hub/pages/ShellLocalSession"
import { SideMenu } from "../src/hub/shell/SideMenu"
import { resolveHubLayout } from "../src/hub/layout"
import { TooltipProvider } from "../src/hub/ui"

const T0 = 1_800_000_000_000

describe("the daemon's store of open sessions", () => {
  it("a prompt makes it working, the Stop answer makes it done, with the turn kept", () => {
    const s = new LocalSessions()
    s.record({ event: "session-start", session_id: "a", cwd: "/Users/me/code/shop", model: "claude-opus-4-5" }, T0)
    expect(s.list(T0)[0]).toMatchObject({ sessionId: "a", folder: "shop", state: "idle", turns: 0 })
    s.record({ event: "prompt", session_id: "a", prompt: "fix the login" }, T0 + 1000)
    expect(s.list(T0 + 1000)[0].state).toBe("working")
    s.record({ event: "stop", session_id: "a", last_assistant_message: "Fixed in auth.ts" }, T0 + 5000)
    const t = s.thread("a", T0 + 5000)!
    expect(t.state).toBe("done")
    expect(t.cwd).toBe("/Users/me/code/shop")
    expect(t.turns_).toEqual([{ prompt: "fix the login", answer: "Fixed in auth.ts", at: T0 + 1000, answeredAt: T0 + 5000 }])
  })

  it("the list carries no prompt or answer text", () => {
    const s = new LocalSessions()
    s.record({ event: "prompt", session_id: "a", cwd: "/x/secret-project", prompt: "the password is hunter2" }, T0)
    s.record({ event: "stop", session_id: "a", last_assistant_message: "noted hunter2" }, T0)
    expect(JSON.stringify(s.list(T0))).not.toContain("hunter2")
  })

  it("leaves AgentX's own runs out (run=1 from the hook)", () => {
    const s = new LocalSessions()
    s.record({ event: "session-start", session_id: "run", cwd: "/w/agent", task: "1" }, T0)
    s.record({ event: "prompt", session_id: "run", prompt: "x", task: "1" }, T0)
    s.record({ event: "session-start", session_id: "me", cwd: "/w/mine", task: "" }, T0)
    expect(s.list(T0).map((r) => r.sessionId)).toEqual(["me"])
  })

  it("SessionEnd removes it, and 12 h without a hook event does too", () => {
    const s = new LocalSessions()
    s.record({ event: "session-start", session_id: "a" }, T0)
    s.record({ event: "session-start", session_id: "b" }, T0)
    s.record({ event: "session-end", session_id: "a" }, T0 + 1)
    expect(s.list(T0 + 1).map((r) => r.sessionId)).toEqual(["b"])
    expect(s.list(T0 + 12 * 3600_000 + 2)).toEqual([])
    expect(s.thread("b", T0 + 12 * 3600_000 + 2)).toBeUndefined()
  })

  it("orders working, then done, then idle, newest first in each", () => {
    const s = new LocalSessions()
    s.record({ event: "session-start", session_id: "idle" }, T0 + 9)
    s.record({ event: "prompt", session_id: "done-old", prompt: "a" }, T0)
    s.record({ event: "stop", session_id: "done-old", last_assistant_message: "b" }, T0 + 1)
    s.record({ event: "prompt", session_id: "done-new", prompt: "a" }, T0 + 2)
    s.record({ event: "stop", session_id: "done-new", last_assistant_message: "b" }, T0 + 3)
    s.record({ event: "prompt", session_id: "work", prompt: "a" }, T0 + 4)
    expect(s.list(T0 + 10).map((r) => r.sessionId)).toEqual(["work", "done-new", "done-old", "idle"])
  })

  it("keeps the newest turns, clips long text and caps how many sessions it holds", () => {
    const s = new LocalSessions({ maxTurns: 2, maxChars: 10, maxSessions: 2 })
    for (const p of ["one", "two", "three"]) s.record({ event: "prompt", session_id: "a", prompt: p }, T0)
    s.record({ event: "stop", session_id: "a", last_assistant_message: "x".repeat(25) }, T0)
    const t = s.thread("a", T0)!
    expect(t.turns_.map((x) => x.prompt)).toEqual(["two", "three"])
    expect(t.turns_[1].answer).toBe("x".repeat(10) + "\n…[cut 15 chars]")
    s.record({ event: "session-start", session_id: "b" }, T0 + 1)
    s.record({ event: "session-start", session_id: "c" }, T0 + 2)
    expect(s.list(T0 + 2).map((r) => r.sessionId).sort()).toEqual(["b", "c"])
  })

  it("ignores events without a session id and a second Stop for the same turn", () => {
    const s = new LocalSessions()
    s.record({ event: "prompt", prompt: "x" }, T0)
    expect(s.list(T0)).toEqual([])
    s.record({ event: "prompt", session_id: "a", prompt: "q" }, T0)
    s.record({ event: "stop", session_id: "a", last_assistant_message: "first" }, T0)
    s.record({ event: "stop", session_id: "a", last_assistant_message: "second" }, T0)
    expect(s.thread("a", T0)!.turns_[0].answer).toBe("first")
  })

  it("maps the four attach hook routes to their events", () => {
    expect(LOCAL_HOOK_EVENTS["/attach/prompt"]).toBe("prompt")
    expect(LOCAL_HOOK_EVENTS["/attach/stop"]).toBe("stop")
    expect(LOCAL_HOOK_EVENTS["/attach/bind"]).toBeUndefined()
  })
})

describe("the attach hooks say when they fire inside an AgentX run", () => {
  /** The URL each attach hook calls when its command runs under `env`, with
   *  a stand-in curl that prints its last argument. */
  function hookUrls(env: NodeJS.ProcessEnv): string[] {
    const dir = mkdtempSync(join(tmpdir(), "ax-2109-"))
    try {
      const file = join(dir, "settings.json")
      installAttachHooks("18800", { path: file, withGuard: false })
      const hooks = JSON.parse(readFileSync(file, "utf-8")).hooks
      writeFileSync(join(dir, "curl"), '#!/bin/sh\nfor a; do last="$a"; done\necho "$last"\n')
      chmodSync(join(dir, "curl"), 0o755)
      return ["SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"].map((ev) => {
        const command: string = hooks[ev][0].hooks[0].command
        return execFileSync("/bin/sh", ["-c", command.replace(/ 2>\/dev\/null \|\| true$/, "")], {
          env: { ...env, PATH: `${dir}:/usr/bin:/bin` }, encoding: "utf-8",
          // No stdin: the stand-in curl does not read it, so a written payload could EPIPE.
          stdio: ["ignore", "pipe", "pipe"],
        }).trim()
      })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }

  it("a person's own terminal sends run empty", () => {
    for (const url of hookUrls({})) expect(url).toMatch(/\?run=$/)
  })

  it("a spawned turn (task id set) sends run", () => {
    const env = withCallerEnv({}, { agentId: "front", runningTaskId: "task-1" } as any)
    for (const url of hookUrls(env)) expect(url).toMatch(/\?run=1+$/)
  })

  it("a warm persistent process (no task id, agent id set) sends run too", () => {
    const env = persistentCallerEnv({ AGENTX_TASK_ID: "old" }, { agentId: "front", channel: "telegram", chatId: "chat-1" })
    expect(env.AGENTX_TASK_ID).toBeUndefined()
    for (const url of hookUrls(env)) expect(url).toMatch(/\?run=1+$/)
  })
})

describe("the dashboard route", () => {
  it("maps the Hub paths to the daemon's, and refuses odd ids and writes", () => {
    expect(localSessionsTarget("GET", "/api/admin/hub/local-sessions")).toBe("/attach/local")
    expect(localSessionsTarget("GET", "/api/admin/hub/local-sessions/0f1e-2d3c")).toBe("/attach/local/0f1e-2d3c")
    expect(localSessionsTarget("GET", "/api/admin/hub/local-sessions/..%2Fx")).toBeNull()
    expect(localSessionsTarget("POST", "/api/admin/hub/local-sessions")).toBeNull()
    expect(localSessionsTarget("GET", "/api/admin/hub/agents")).toBeNull()
  })
  it("passes the daemon's answer on, and says 502 when it does not answer", async () => {
    const ok = (async () => new Response(JSON.stringify({ sessions: [] }), { status: 200 })) as unknown as typeof fetch
    expect(await readLocalSessions("http://127.0.0.1:18800/", "/attach/local", ok)).toEqual({ status: 200, body: { sessions: [] } })
    const down = (async () => { throw new Error("ECONNREFUSED") }) as unknown as typeof fetch
    expect((await readLocalSessions("http://127.0.0.1:18800", "/attach/local", down)).status).toBe(502)
  })
})

const row = (id: string, state: LocalRow["state"], extra: Partial<LocalRow> = {}): LocalRow => ({
  sessionId: id, tool: "claude", folder: id, state, startedAt: T0, lastEventAt: Date.now(), turns: 1, ...extra,
})
function wrap(el: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(TooltipProvider, null, el)))
}

describe("the Hub side", () => {
  it("reads rows, names, lines and links", () => {
    expect(localRows({ sessions: [row("a", "done")] }).length).toBe(1)
    expect(localRows(null)).toEqual([])
    expect(localRows({ sessions: "x" as any })).toEqual([])
    expect(localName({ folder: "" })).toBe("Claude Code session")
    expect(localLine(row("a", "working", { model: "claude-opus-4-5-20251101" }))).toBe("Working · Claude Code · opus-4-5")
    expect(shortModel("gpt-5")).toBe("gpt-5")
    expect(localHref("a b")).toBe("#page=home&pane=mac&open=a%20b")
    expect(shellPane(new URLSearchParams("page=home&pane=mac&open=abc"))).toMatchObject({ pane: "mac", open: "abc" })
  })

  it("the group lists the sessions as links to their thread, and hides with none", () => {
    const html = wrap(createElement(LocalSessionsGroup, { rows: [row("shop", "working"), row("blog", "done")], current: "blog" }))
    expect(html).toContain('data-shell-group="local"')
    expect(html).toContain("On this Mac")
    expect(html).toContain('href="#page=home&amp;pane=mac&amp;open=shop"')
    expect(html).toMatch(/data-shell-local="blog"[^>]*aria-current="page"/)
    const five = ["a", "b", "c", "d", "e"].map((id) => row(id, "done"))
    const capped = wrap(createElement(LocalSessionsGroup, { rows: five, current: "e" }))
    expect(capped.match(/data-shell-local=/g)?.length).toBe(4)
    expect(capped).toContain("Show all (5)")
    expect(wrap(createElement(LocalSessionsGroup, { rows: [] }))).toBe("")
    expect(wrap(createElement(LocalSessionsGroup, { rows: undefined }))).toBe("")
    expect(wrap(createElement(LocalSessionsGroup, { rows: [row("shop", "idle")], needle: "zzz" }))).toBe("")
  })

  it("the side menu draws the group between the agents and Workspace", () => {
    const html = wrap(createElement(SideMenu, {
      view: resolveHubLayout({ layout: "simple" }), owner: true, model: { rows: [], counts: { all: 0, working: 0, needs: 0, failed: 0, done: 0, idle: 0 } },
      local: () => createElement(LocalSessionsGroup, { rows: [row("shop", "done")] }),
    }))
    const agents = html.indexOf('data-shell-item="agents"'), local = html.indexOf('data-shell-group="local"'), ws = html.indexOf('data-shell-group="workspace"')
    expect(agents).toBeGreaterThan(-1)
    expect(local).toBeGreaterThan(agents)
    expect(ws === -1 || ws > local).toBe(true)
  })

  // S3 (#2109): a Claude Code session gets a box whose message waits for
  // /inbox there; a Codex or Gemini CLI one stays view only.
  it("a Claude Code thread has a box that says the message waits for /inbox", () => {
    const client = new QueryClient()
    const t: LocalThread = { ...row("shop", "done"), cwd: "/Users/me/shop", turns_: [{ prompt: "fix it", answer: "Done.", at: T0, answeredAt: T0 + 1 }] }
    client.setQueryData(["hub-local-session", "shop"], t)
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(TooltipProvider, null, createElement(LocalSessionPane, { id: "shop" }))))
    expect(html).not.toContain('data-shell="view-only"')
    expect(html).toContain('data-shell="local-box"')
    expect(html).toContain("/inbox")
    expect(html).toContain("fix it")
    expect(html).toContain("/Users/me/shop")
  })

  it("a Codex thread is view only: no writing box, and it says so", () => {
    const client = new QueryClient()
    const t: LocalThread = { ...row("shop", "done", { tool: "codex" }), cwd: "/Users/me/shop", turns_: [{ prompt: "fix it", answer: "Done.", at: T0, answeredAt: T0 + 1 }] }
    client.setQueryData(["hub-local-session", "shop"], t)
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(TooltipProvider, null, createElement(LocalSessionPane, { id: "shop" }))))
    expect(html).toContain('data-shell="view-only"')
    expect(html).not.toMatch(/<textarea|<form/)
  })
})
