import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createServer, type Server } from "http"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type { AddressInfo } from "net"
import Database from "better-sqlite3"

// A voice turn that runs tools says its first sentence while the tools run
// (voice.firstLine). Real daemon handlers and a real AgentRegistry; only the
// model process is faked. It does what the claude-code runtime does: text,
// then a tool call starts, then (later) the final answer after the tool.

const run = vi.hoisted(() => ({
  release: () => {},
  appends: [] as string[],
  messages: [] as string[],
  tools: true,
}))
vi.mock("../src/agents/runtime", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    executeTask: async (_def: any, task: any, _providers: any, onDelta: any, _history: any, _resume: any, onEvent: any) => {
      run.appends.push(String(task.systemPromptAppend ?? ""))
      run.messages.push(String(task.message ?? ""))
      if (!run.tools) return { content: "Two pull requests are open.", duration: 1 }
      onDelta?.("I'll check the open pull requests.", "I'll check the open pull requests.")
      onEvent?.({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", name: "Bash" } } })
      await new Promise<void>((r) => { run.release = r })
      onDelta?.("\n\nTwo are open.", "I'll check the open pull requests.\n\nTwo are open.")
      return { content: "Two are open.", duration: 1 }
    },
  }
})

import { AgentXDaemon } from "../src/daemon"
import { AgentRegistry } from "../src/agents/registry"
import { AssistantStore } from "../src/daemon/assistant-store"
import { daemonConfigSchema } from "../src/daemon/config"

let tmp: string
let db: Database.Database
let server: Server | undefined
const home = process.cwd()

beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), "agentx-first-line-")); process.chdir(tmp) })
beforeEach(() => { db = new Database(":memory:"); run.appends = []; run.messages = []; run.tools = true })
afterEach(async () => {
  run.release()
  if (server) { server.closeAllConnections?.(); await new Promise<void>((r) => server!.close(() => r())); server = undefined }
  db.close()
})
afterAll(() => { process.chdir(home); rmSync(tmp, { recursive: true, force: true }) })

async function serve(voice: Record<string, unknown> = {}) {
  const config = daemonConfigSchema.parse({
    jobState: { enabled: false },
    node: { id: "n", name: "n" },
    voice,
    agents: { helper: { name: "Helper", tier: "claude-code", workspace: tmp } },
  })
  const registry = new AgentRegistry(config, () => {})
  const store = new AssistantStore(db)
  const spoken: Array<{ text: string; kind?: string; agentId?: string }> = []
  const logs: string[] = []
  const voiceTalk = {
    floor: { view: () => ({ held: false }) },
    presence: { decide: async () => null, hide: () => {} },
    guide: { listening: false },
    speech: { enqueue: (u: any) => { spoken.push({ text: u.text, kind: u.kind, agentId: u.agentId }); return { item: {}, done: Promise.resolve(true) } } },
  }
  const voiceMesh = { target: (_s: string, r: string) => r, switchTo: () => null, isRemote: () => false, known: () => [] }
  const voiceIntros = { needsIntro: () => false, spoke: () => {} }
  const daemon = Object.assign(Object.create(AgentXDaemon.prototype), {
    config, log: (m: string) => logs.push(m), _assistant: store, registry, voiceTalk, voiceMesh, voiceIntros,
    sayAs: (t: string) => t, recordInboundDispatch: () => undefined,
  })
  server = createServer((req, res) => { void daemon.handleHttp(req, res) })
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()))
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, store, spoken, logs }
}

// The first request builds the registry and its stores: slower than the default second.
const WAIT = { timeout: 10_000 }
const widget = { "Content-Type": "application/json", "User-Agent": "AgentXVoice/1.0" }

describe("/ask from AgentX Voice: the first line is said while the tools run", () => {
  it("queues the first sentence at once, then answers without it, the written answer whole", async () => {
    const { base, spoken, logs } = await serve()
    const pending = fetch(base + "/ask", { method: "POST", headers: widget, body: JSON.stringify({ agent: "helper", message: "any open PRs?" }) })
    await vi.waitFor(() => expect(spoken).toEqual([{ text: "I'll check the open pull requests.", kind: "answer", agentId: "helper" }]), WAIT)
    // The caller's append reaches the agent (the registry used to replace it).
    expect(run.appends[0].includes("[VOICE MODE]")).toBe(true)
    expect(run.appends[0].includes("[VOICE FIRST LINE]")).toBe(true)
    expect(logs.some((l) => /^\[voice\] first line helper after \d+ms$/.test(l))).toBe(true)
    run.release()
    const r = await pending
    expect(r.status).toBe(200)
    const out = await r.json() as { text: string; full: string }
    expect(out.text).toBe("Two are open.")
    expect(out.full).toBe("I'll check the open pull requests.\n\nTwo are open.")
    expect(spoken).toHaveLength(1)
  })

  it("a turn without tools is said whole at the end, as before", async () => {
    run.tools = false
    const { base, spoken } = await serve()
    const r = await fetch(base + "/ask", { method: "POST", headers: widget, body: JSON.stringify({ agent: "helper", message: "any open PRs?" }) })
    expect((await r.json() as { text: string }).text).toBe("Two pull requests are open.")
    expect(spoken).toEqual([])
  })

  it("off with voice.firstLine false: no instruction, nothing said early", async () => {
    const { base, spoken } = await serve({ firstLine: false })
    const pending = fetch(base + "/ask", { method: "POST", headers: widget, body: JSON.stringify({ agent: "helper", message: "any open PRs?" }) })
    await vi.waitFor(() => expect(run.appends).toHaveLength(1), WAIT)
    run.release()
    const out = await (await pending).json() as { text: string; full: string }
    expect(run.appends[0].includes("[VOICE FIRST LINE]")).toBe(false)
    expect(spoken).toEqual([])
    expect(out.full).toBe("Two are open.")
  })

  it("not from the AgentX Voice app (Siri, a shortcut): nothing is said on this Mac", async () => {
    const { base, spoken } = await serve()
    const pending = fetch(base + "/ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agent: "helper", message: "any open PRs?" }) })
    await vi.waitFor(() => expect(run.appends).toHaveLength(1), WAIT)
    run.release()
    await pending
    expect(run.appends[0].includes("[VOICE FIRST LINE]")).toBe(false)
    expect(spoken).toEqual([])
  })
})

describe("POST /api/assistant spoken: the orb's pill shows the first line while the run works", () => {
  it("writes it on the pending answer, and the answer keeps it at the start", async () => {
    const { base, store } = await serve()
    const posted = await fetch(base + "/api/assistant", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agentId: "helper", message: "any open PRs?", spoken: true }),
    })
    const { threadId } = await posted.json() as { threadId: string }
    await vi.waitFor(() => {
      const last = store.messages(threadId).at(-1)!
      expect(last.status).toBe("pending")
      expect(last.content).toBe("I'll check the open pull requests.")
    }, WAIT)
    expect(run.messages[0].includes("[VOICE FIRST LINE]")).toBe(true)
    run.release()
    await vi.waitFor(() => {
      const last = store.messages(threadId).at(-1)!
      expect(last.status).toBe("done")
      expect(last.content).toBe("I'll check the open pull requests.\n\nTwo are open.")
    }, WAIT)
  })

  it("a typed message is left as it was", async () => {
    const { base, store } = await serve()
    const posted = await fetch(base + "/api/assistant", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agentId: "helper", message: "any open PRs?" }),
    })
    const { threadId } = await posted.json() as { threadId: string }
    await vi.waitFor(() => expect(run.messages).toHaveLength(1), WAIT)
    expect(run.messages[0].includes("[VOICE FIRST LINE]")).toBe(false)
    expect(store.messages(threadId).at(-1)!.content).toBe("")
    run.release()
    await vi.waitFor(() => expect(store.messages(threadId).at(-1)!.content).toBe("Two are open."), WAIT)
  })
})
