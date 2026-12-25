import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { spawn, type ChildProcess } from "child_process"
import { createServer, type Server } from "http"
import { mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join, resolve } from "path"
import { createInterface } from "readline"
import type { AddressInfo } from "net"
import { CALLER_ENV_KEYS, envForCaller } from "../src/mcp/caller"
import { handleMcpRpc, mcpRpcRefusal } from "../src/daemon/mcp-rpc-api"
import { _resetDaemonUrlForTesting } from "../src/mcp"
import { isMeshGatedPath } from "../src/daemon/mesh-auth"

// The same messages through the Node helper and through the daemon's
// /mcp/rpc must get the same answers (#3811). Both talk to one small daemon
// that says back who called, so a mixed-up caller shows in the answer.
// AGENTX_LIGHT_HELPER=<binary>: the built Rust helper is checked as well.

const NODE_HELPER = resolve("test/fixtures/mcp-stdio-server.ts")
const TSX = resolve("node_modules/.bin/tsx")
const cwd0 = process.cwd()
const CALLER = { AGENTX_AGENT_ID: "writer", AGENTX_TASK_ID: "t-1", AGENTX_CHANNEL: "telegram", AGENTX_CHAT_ID: "42", CLAUDE_CODE_SESSION_ID: "s-1" }

let dir: string
let server: Server
let port: number
const savedUrl = process.env.AGENTX_DAEMON_URL

const call = (id: number, name: string, args: Record<string, unknown> = {}) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })
const MESSAGES = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
  { jsonrpc: "2.0", id: 2, method: "tools/list" },
  { jsonrpc: "2.0", id: 3, method: "ping" },
  { jsonrpc: "2.0", id: 4, method: "no/such" },
  call(5, "agentx_health"),
  call(6, "agentx_crons"),
  call(7, "agentx_events"),
  call(8, "agentx_debug"),
  call(9, "agentx_job_state", { state: "done", proof: "é \"quoted\" \\ line\nbreak" }),
  call(10, "agentx_request", { action: "list" }),
  call(11, "agentx_org", { action: "view" }),
  call(12, "agentx_note", { text: "a note" }),
  call(13, "agentx_wiki_patch", {}),
  call(14, "agentx_nothing"),
  call(15, "agentx_detect_output_type", { task: "write a readme" }),
]

function answers(child: ChildProcess, messages: unknown[]): Promise<Record<string, unknown>> {
  return new Promise((ok, fail) => {
    const got: Record<string, unknown> = {}
    const timer = setTimeout(() => { child.kill(); fail(new Error(`only ${Object.keys(got).length} of ${messages.length} answered`)) }, 50_000)
    child.on("error", fail)
    child.on("exit", (code) => { clearTimeout(timer); fail(new Error(`the helper stopped (${code}) after ${Object.keys(got).length} answers`)) })
    createInterface({ input: child.stdout! }).on("line", (l) => {
      const m = JSON.parse(l)
      got[m.id] = m
      if (Object.keys(got).length === messages.length) { clearTimeout(timer); child.stdin!.end(); ok(got) }
    })
    for (const m of messages) child.stdin!.write(JSON.stringify(m) + "\n")
  })
}

const rpc = async (message: unknown, env: Record<string, string> = CALLER) => {
  const res = await fetch(`http://127.0.0.1:${port}/mcp/rpc`, { method: "POST", body: JSON.stringify({ cwd: process.cwd(), env, message: JSON.stringify(message) }) })
  return (await res.text()).trim().split("\n").map((l) => JSON.parse(l))
}

beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "light-helper-")))
  server = createServer(async (req, res) => {
    let raw = ""
    for await (const c of req) raw += c
    if (req.url === "/mcp/rpc") {
      const body = JSON.parse(raw)
      const no = mcpRpcRefusal(body, { enabled: true, local: true, cwd: process.cwd() })
      if (no) { res.writeHead(no.status).end(JSON.stringify({ error: no.error })); return }
      return handleMcpRpc(res, body, () => {})
    }
    res.writeHead(200, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ path: req.url, method: req.method, body: raw, task: req.headers["x-agentx-task"] ?? null }))
  })
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok))
  port = (server.address() as AddressInfo).port
  writeFileSync(join(dir, "agentx.json"), JSON.stringify({ node: { id: "n", name: "N", bind: `127.0.0.1:${port}` } }))
  delete process.env.AGENTX_DAEMON_URL
  process.chdir(dir)
  _resetDaemonUrlForTesting()
})

afterAll(async () => {
  process.chdir(cwd0)
  if (savedUrl !== undefined) process.env.AGENTX_DAEMON_URL = savedUrl
  _resetDaemonUrlForTesting()
  server.closeAllConnections()
  await new Promise((ok) => server.close(ok))
  rmSync(dir, { recursive: true, force: true })
})

describe("the light helper's calls (#3811)", () => {
  it("get the same answers as the Node helper", async () => {
    const env = { ...process.env, ...CALLER }
    const viaNode = answers(spawn(TSX, [NODE_HELPER, dir], { cwd: cwd0, env, stdio: ["pipe", "pipe", "ignore"] }), MESSAGES)
    const viaDaemon = Object.fromEntries((await Promise.all(MESSAGES.map((m) => rpc(m)))).map(([a]) => [a.id, a]))
    expect(viaDaemon).toEqual(await viaNode)
    // The comparison means something: the caller did reach the daemon.
    expect(JSON.stringify(viaDaemon[7])).toContain("writer")

    const bin = process.env.AGENTX_LIGHT_HELPER
    if (bin) {
      const child = spawn(resolve(cwd0, bin), ["--daemon", `127.0.0.1:${port}`, "--cwd", dir, "--", "false"], { env, stdio: ["pipe", "pipe", "inherit"] })
      expect(await answers(child, MESSAGES)).toEqual(viaDaemon)
    }
  }, 60_000)

  it("keep two callers at the same time apart", async () => {
    const ask = (agent: string) => rpc(call(1, "agentx_events"), { AGENTX_AGENT_ID: agent })
    const all = await Promise.all(["a1", "b2", "a1", "b2"].map(ask))
    all.forEach(([m], i) => expect(JSON.stringify(m)).toContain(i % 2 ? "b2" : "a1"))
  })

  it("send a tool's question first and take its answer from another call", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp/rpc`, { method: "POST", body: JSON.stringify({ cwd: dir, env: CALLER, message: JSON.stringify(call(1, "agentx_send", { text: "hi" })) }) })
    const reader = res.body!.getReader()
    const question = JSON.parse(new TextDecoder().decode((await reader.read()).value))
    expect(question.method).toBe("elicitation/create")
    await fetch(`http://127.0.0.1:${port}/mcp/rpc`, { method: "POST", body: JSON.stringify({ cwd: dir, env: CALLER, message: JSON.stringify({ jsonrpc: "2.0", id: question.id, result: { action: "decline" } }) }) }).then((r) => r.text())
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("Send cancelled.")
  })

  it("take only the caller's own values, and never the daemon's", () => {
    const env = envForCaller({ AGENTX_TASK_ID: "t", MESH_TOKEN: "sent", PATH: "/x" }, { AGENTX_AGENT_ID: "daemon", MESH_TOKEN: "own", PATH: "/bin" })
    expect(env).toEqual({ AGENTX_TASK_ID: "t", MESH_TOKEN: "own", PATH: "/bin" })
  })

  it("carry the same caller values from the Rust helper", () => {
    const list = readFileSync(join(cwd0, "apps/mcp-helper/src/main.rs"), "utf8").match(/CALLER_ENV_KEYS: [^=]*= \[([^\]]*)\]/)![1]
    expect([...list.matchAll(/"(\w+)"/g)].map((m) => m[1]).sort()).toEqual([...CALLER_ENV_KEYS].sort())
  })

  it("are refused when off, from another machine, or for another install", () => {
    const body = { cwd: "/a", env: {}, message: "{}" }
    const ctx = { enabled: true, local: true, cwd: "/a" }
    expect(mcpRpcRefusal(body, ctx)).toBeNull()
    expect(mcpRpcRefusal(body, { ...ctx, enabled: false })?.status).toBe(404)
    expect(mcpRpcRefusal(body, { ...ctx, local: false })?.status).toBe(403)
    expect(mcpRpcRefusal(body, { ...ctx, cwd: "/b" })?.status).toBe(409)
    expect(mcpRpcRefusal({ ...body, message: 1 }, ctx)?.status).toBe(400)
    expect(isMeshGatedPath("/mcp/rpc")).toBe(true)
  })
})
