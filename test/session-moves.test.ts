import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { dirname, join } from "path"

// Moving an idle chat's session to another node (#3261 PR 1).

const seen = vi.hoisted(() => ({ ran: 0 }))
vi.mock("../src/agents/runtime", async (importOriginal) => {
  const real: any = await importOriginal()
  return { ...real, executeTask: () => { seen.ran++; return Promise.resolve({ content: "ran here", duration: 1 }) } }
})

import { listMoves, moveOf, moveSession, readLease, receiveSession, recordMove, releaseSession, stageSession, transcriptPath, type MoveDeps, type PeerPost, type ReceiveDeps, type SessionParcel } from "../src/agents/session-moves"
import { AgentRegistry } from "../src/agents/registry"
import { daemonConfigSchema } from "../src/daemon/config"
import { getEventBus } from "../src/events/bus"
import { isControlPost, isOwnerOnlyPost } from "../src/daemon/mesh-auth"
import { formatAgentLookup, movedView } from "../src/a2a/lookup"

const ID = "0f8b7c1e-2222-4333-8444-555566667777"
const LINES = '{"type":"user"}\n{"type":"assistant"}\n'
const ASK = { agent: "coder", channel: "github", chatId: "acme/api#9", to: "server" }

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "agentx-moves-")) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

/** One node: its own root, Claude folder and workspace. */
function node(name: string) {
  const root = join(dir, name), claude = join(root, "claude"), workspace = join(root, "ws")
  mkdirSync(workspace, { recursive: true })
  const agent = () => ({ tier: "claude-code", workspace })
  const adopted: unknown[][] = []
  const receive: ReceiveDeps = {
    root, self: name, agent, claudeDir: () => claude, busy: () => false, adopt: (...a) => { adopted.push(a) },
    restore: async () => ({ error: "no worktrees in this test" }),
  }
  return { root, claude, workspace, agent, adopted, receive }
}

/** The server's sessions endpoints, as the daemon routes them. */
function peer(server: ReturnType<typeof node>, parcels: SessionParcel[] = []): PeerPost {
  return async (_node, path, body) => {
    if (path === "/sessions/receive") { parcels.push(body as unknown as SessionParcel); return receiveSession({ ...body }, server.receive) }
    if (path === "/sessions/stage") { parcels.push(body as unknown as SessionParcel); return stageSession({ ...body }, server.receive) }
    if (path === "/sessions/lease") return readLease(body, server.root)
    if (path === "/sessions/release") return releaseSession(body, { root: server.root, self: "server", busy: () => false })
    return { status: 404, body: { error: "no such path" } }
  }
}

function setup(over: Partial<MoveDeps> = {}) {
  const mac = node("mac"), server = node("server")
  const file = transcriptPath(mac.claude, mac.workspace, ID)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, LINES)
  const parcels: SessionParcel[] = []
  const deps: MoveDeps = {
    root: mac.root, self: "mac", agent: mac.agent, claudeDir: () => mac.claude, busy: () => false,
    session: () => ({ sessionId: ID, model: "sonnet" }),
    snapshot: async () => ({ error: "no worktrees in this test" }),
    post: peer(server, parcels),
    ...over,
  }
  return { mac, server, deps, parcels }
}

describe("moving a session", () => {
  it("copies the transcript to the other node's workspace folder and records the move", async () => {
    const { mac, server, deps } = setup()
    expect(await moveSession(ASK, deps)).toEqual({ status: 200, body: { runsOn: "server" } })
    const there = transcriptPath(server.claude, server.workspace, ID)
    expect(readFileSync(there, "utf-8")).toBe(LINES)
    expect(statSync(there).mode & 0o777).toBe(0o600)
    expect(server.adopted).toEqual([["coder", "github", "acme/api#9", ID, "sonnet"]])
    expect(moveOf("coder", "github", "acme/api#9", mac.root)?.node).toBe("server")
  })

  it("brings it back with to=here", async () => {
    const { mac, deps } = setup()
    await moveSession(ASK, deps)
    expect((await moveSession({ ...ASK, to: "here" }, deps)).body).toEqual({ runsOn: "here", was: "server" })
    expect(listMoves(mac.root)).toEqual([])
  })

  it.each([
    ["a run is going", { busy: () => true }, /run is going/],
    ["there is no session", { session: () => ({}) }, /no Claude Code session/],
    ["the transcript is not here", { session: () => ({ sessionId: ID.replace("0f", "aa") }) }, /transcript was not found/],
    ["the agent is not claude-code", { agent: () => ({ tier: "codex-cli", workspace: "/tmp" }) }, /only a claude-code agent/],
    ["the other node is off", { post: async () => { throw new Error("it cannot be reached now") } }, /did not take the session: it cannot be reached now/],
    ["the other node refuses", { post: async () => ({ status: 404, body: { error: "no agent there" } }) }, /did not take the session: no agent there/],
  ] as Array<[string, Partial<MoveDeps>, RegExp]>)("moves nothing when %s", async (_why, over, error) => {
    const { mac, deps } = setup(over)
    const r = await moveSession(ASK, deps)
    expect(r.status).toBeGreaterThanOrEqual(400)
    expect(r.body.error).toMatch(error)
    expect(listMoves(mac.root)).toEqual([])
  })

  it("refuses a parcel whose id is a path or whose text was changed", async () => {
    const { server, deps, parcels } = setup()
    await moveSession(ASK, deps)
    const good = parcels[0]
    expect((await receiveSession({ ...good, sessionId: "../../x" }, server.receive)).status).toBe(400)
    expect((await receiveSession({ ...good, transcript: "other" }, server.receive)).body.error).toMatch(/sha256/)
    expect(existsSync(join(server.claude, "x.jsonl"))).toBe(false)
  })

  it("ends the move on a node the session comes back to", async () => {
    const { server, deps, parcels } = setup()
    await moveSession(ASK, deps)
    recordMove({ agentId: "coder", channel: "github", chatId: "acme/api#9", node: "mac", movedAt: new Date().toISOString() }, server.root)
    expect((await receiveSession({ ...parcels[0] }, server.receive)).status).toBe(200)
    expect(listMoves(server.root)).toEqual([])
  })

  it("is the owner's to ask for", () => {
    expect(isOwnerOnlyPost("/sessions/move")).toBe(true)
    expect(isControlPost("/sessions/move")).toBe(true)
    expect(isOwnerOnlyPost("/sessions/take")).toBe(true)
    for (const p of ["/sessions/receive", "/sessions/stage", "/sessions/lease", "/sessions/release", "/sessions/take"]) expect(isControlPost(p)).toBe(true)
  })
})

describe("agentx_lookup", () => {
  const move = { channel: "github", chatId: "acme/api#9", node: "server", movedAt: "2026-01-05T10:00:00.000Z" }

  it("says where a moved chat runs", () => {
    const text = formatAgentLookup({ agent: "coder", running: [], requests: [], recent: [], handOffs: [], moved: [movedView(move)] })
    expect(text).toContain("- github: acme/api#9 — on server since 2026-01-05T10:00Z")
  })

  it("keeps a person's chat id out", () => {
    expect(movedView({ ...move, channel: "telegram", chatId: "4242" }).about).toBe("a person's chat")
  })
})

describe("a run of a moved chat", () => {
  const prevCwd = process.cwd()
  let registry: AgentRegistry
  let sent: any[]
  beforeEach(() => {
    process.chdir(dir)
    getEventBus().removeAllListeners()
    seen.ran = 0
    sent = []
    registry = new AgentRegistry(daemonConfigSchema.parse({
      node: { id: "test", name: "test" },
      agents: { coder: { name: "Coder", tier: "claude-code", workspace: dir } },
    }), () => {})
    recordMove({ agentId: "coder", channel: "github", chatId: "acme/api#9", node: "server", movedAt: new Date().toISOString() })
  })
  afterEach(() => { process.chdir(prevCwd) })

  const run = (chatId: string) => registry.execute({ agentId: "coder", message: "go on", context: { channel: "github", chatId } })
  const mesh = (answer: () => Promise<string>) => registry.setMeshFallback({
    findPeerWithSkill: () => undefined, directory: () => [],
    sendTask: (peer, text, agentId, opts) => { sent.push({ peer, text, agentId, opts }); return answer() },
  })

  it("is sent to that node, keeping its session", async () => {
    mesh(async () => "done there")
    expect(await run("acme/api#9")).toMatchObject({ content: "done there", viaMesh: "server" })
    expect(sent[0]).toMatchObject({ peer: "server", text: "go on", agentId: "coder", opts: { freshSession: false, context: { channel: "github", chatId: "acme/api#9" } } })
    expect(seen.ran).toBe(0)
  })

  it("is not run here when that node cannot be reached", async () => {
    mesh(async () => { throw new Error("not healthy") })
    expect((await run("acme/api#9")).error).toMatch(/runs on server.*not healthy/s)
    expect(seen.ran).toBe(0)
  })

  it("leaves other chats running here", async () => {
    mesh(async () => "done there")
    await run("acme/api#10")
    expect(sent).toEqual([])
    expect(seen.ran).toBeGreaterThan(0)
  })
})

describe("a run of a chat with a session lease (#3261 PR 2)", () => {
  const prevCwd = process.cwd()
  let sent: any[]
  const registry = (stage?: string) => {
    const r = new AgentRegistry(daemonConfigSchema.parse({
      node: { id: "test", name: "test" },
      agents: { coder: { name: "Coder", tier: "claude-code", workspace: dir, ...(stage ? { stageSessionsTo: stage } : {}) } },
    }), () => {})
    r.setMeshFallback({
      findPeerWithSkill: () => undefined, directory: () => [],
      sendTask: (peer, text, agentId, opts) => { sent.push({ peer, text, agentId, opts }); return Promise.resolve("done there") },
    })
    return r
  }
  beforeEach(() => { process.chdir(dir); getEventBus().removeAllListeners(); seen.ran = 0; sent = [] })
  afterEach(() => { process.chdir(prevCwd) })
  const run = (r: AgentRegistry) => r.execute({ agentId: "coder", message: "go on", context: { channel: "github", chatId: "acme/api#9" } })

  it("is staged on the agent's peer once it ran here", async () => {
    const r = registry("server")
    const staged: unknown[] = []
    r.setSessionStaging({ gate: async () => ({ run: true }), afterTurn: async (node, chat) => { staged.push([node, chat]) } })
    await run(r)
    expect(seen.ran).toBeGreaterThan(0)
    expect(staged).toEqual([["server", { agentId: "coder", channel: "github", chatId: "acme/api#9" }]])
  })

  it("goes to the node that took the chat, and is not run here", async () => {
    const r = registry("server")
    r.setSessionStaging({ gate: async () => ({ movedTo: "server" }), afterTurn: async () => { throw new Error("not staged") } })
    expect(await run(r)).toMatchObject({ content: "done there", viaMesh: "server" })
    expect(seen.ran).toBe(0)
  })

  it("is refused when nobody can say where it runs", async () => {
    const r = registry()
    r.setSessionStaging({ gate: async () => ({ error: "This chat runs on server, not on this computer." }), afterTurn: async () => {} })
    expect((await run(r)).error).toMatch(/runs on server/)
    expect(seen.ran).toBe(0)
    expect(sent).toEqual([])
  })
})
