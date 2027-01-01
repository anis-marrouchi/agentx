// #3967: a spoken answer with its drawing, over the real POST /api/assistant.
// The words are whole before the run ends; the drawing comes with the end.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createServer, type Server } from "http"
import { mkdirSync, mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type { AddressInfo } from "net"
import Database from "better-sqlite3"
import { AgentXDaemon } from "../src/daemon"
import { AssistantStore } from "../src/daemon/assistant-store"
import { daemonConfigSchema } from "../src/daemon/config"

const servers: Server[] = []
const home = process.cwd()
let tmp: string
let workspace: string
let db: Database.Database

const WORDS = "First boil the water, then add the tea."
const DRAW = { kind: "steps", items: [{ t: "Boil", at: "boil" }, { t: "Add tea", at: "tea" }] }
const block = (draw: unknown) => "\n```agentx:ui\n" + JSON.stringify({ draw }) + "\n```"

type Exec = (task: { message: string }, onDelta: (d: string, full: string) => void) => Promise<{ content: string }>

async function start(execute: Exec, config: object = {}) {
  const lines: string[] = []
  const store = new AssistantStore(db)
  const daemon = Object.assign(Object.create(AgentXDaemon.prototype), {
    config: daemonConfigSchema.parse({ node: { id: "n", name: "n" }, ...config }),
    log: (l: string) => lines.push(l),
    shuttingDown: false,
    db,
    _assistant: store,
    registry: {
      list: () => [{ id: "helper" }],
      getAgent: () => ({ workspace }),
      runningAgentDrainSeconds: () => 0,
      admission: { startHold: null },
      execute,
    },
  })
  const server = createServer((req, res) => { void daemon.handleHttp(req, res) })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const ask = async (body: object) => {
    const res = await fetch(`${base}/api/assistant`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agentId: "helper", message: "How do I make tea?", ...body }) })
    const { threadId } = await res.json() as { threadId: string }
    return async () => {
      const t = await (await fetch(`${base}/api/assistant/thread?id=${threadId}`)).json() as { messages: any[] }
      return t.messages.at(-1)
    }
  }
  return { ask, lines }
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "agentx-assistant-draw-"))
  process.chdir(tmp)
  workspace = join(tmp, "workspace")
  mkdirSync(workspace)
})
beforeEach(() => {
  db = new Database(":memory:")
  vi.stubEnv("MESH_TOKEN", "")
  vi.stubEnv("AGENTX_ALLOWED_ORIGINS", "")
})
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections?.()
    await new Promise<void>((r) => s.close(() => r()))
  }
  vi.unstubAllEnvs()
  db.close()
})
afterAll(() => {
  process.chdir(home)
  rmSync(tmp, { recursive: true, force: true })
})

describe("a spoken answer with a drawing", () => {
  it("gives the words first and the drawing at the end", async () => {
    let end!: () => void
    const wait = new Promise<void>((r) => { end = r })
    let prompt = ""
    const { ask } = await start(async (task, onDelta) => {
      prompt = task.message
      onDelta(WORDS, WORDS)
      onDelta("\n```agentx:ui\n{", WORDS + "\n```agentx:ui\n{")
      await wait
      return { content: WORDS + block(DRAW) }
    })
    const last = await ask({ spoken: true, draws: true })
    await vi.waitFor(async () => expect(await last()).toMatchObject({ status: "pending", whole: true, content: WORDS }))
    expect((await last()).draw).toBeUndefined()
    expect(prompt).toContain("[Show it while you say it]")
    end()
    await vi.waitFor(async () => expect(await last()).toMatchObject({ status: "done", content: WORDS, draw: [DRAW] }))
    expect((await last()).whole).toBeUndefined()
  })

  it("keeps the words and logs why when the drawing is refused or cut", async () => {
    const answers = [WORDS + block({ ...DRAW, kind: "bars" }), WORDS + "\n```agentx:ui\n{\"draw\": [{"]
    for (const content of answers) {
      const { ask, lines } = await start(async () => ({ content }))
      const last = await ask({ spoken: true, draws: true })
      await vi.waitFor(async () => expect((await last()).status).toBe("done"))
      const row = await last()
      expect(row.content).toBe(WORDS)
      expect(row.draw).toBeUndefined()
      expect(lines.some((l) => l.includes("left out"))).toBe(true)
    }
  })

  it("says an answer once when a one-shot run returns the text of all its steps", async () => {
    const steps = ["Let me look that up.", "Now the second file."]
    const tool = { type: "assistant", message: { content: [{ type: "tool_use", id: "t", name: "Read", input: {} }] } }
    for (const voice of [{ firstLine: true }, { firstLine: false }]) {
      const { ask } = await start(async (_task, onDelta, _think, onEvent) => {
        let full = ""
        const write = (t: string) => { full += t; onDelta(t, full) }
        for (const t of steps) { write(t); onEvent(tool) }
        write(WORDS + block(DRAW))
        return { content: full }
      }, { voice })
      const last = await ask({ spoken: true, draws: true })
      await vi.waitFor(async () => expect(await last()).toMatchObject({ status: "done", draw: [DRAW] }))
      const { content } = await last()
      expect(content).not.toContain("second file")
      expect(content.endsWith(WORDS)).toBe(true)
    }
  })

  it("keeps the answer and its drawing when a tool runs after it", async () => {
    const tool = { type: "assistant", message: { content: [{ type: "tool_use", id: "t", name: "Write", input: {} }] } }
    // A one-shot run returns all steps, another runtime only its last one.
    for (const [end, only] of [["", false], ["\n\nDone.", false], ["\n\nDone.", true]] as const) {
      const { ask } = await start(async (_task, onDelta, _think, onEvent) => {
        let full = WORDS + block(DRAW)
        onDelta(full, full)
        onEvent(tool)
        if (end) { full += end; onDelta(end, full) }
        return { content: only ? end.trim() : full }
      }, { voice: { firstLine: false } })
      const last = await ask({ spoken: true, draws: true })
      await vi.waitFor(async () => expect(await last()).toMatchObject({ status: "done", draw: [DRAW], content: WORDS + end }))
    }
  })

  it("does not read a drawing aloud that came without being asked for", async () => {
    const { ask } = await start(async () => ({ content: WORDS + block(DRAW) }))
    const last = await ask({ spoken: true })
    await vi.waitFor(async () => expect(await last()).toMatchObject({ status: "done", content: WORDS }))
    expect((await last()).draw).toBeUndefined()
  })

  it("is not asked for when nothing can show it, or when it is turned off", async () => {
    const cases: Array<[object, object]> = [[{ spoken: true }, {}], [{ draws: true }, {}], [{ spoken: true, draws: true }, { visualAnswers: false }]]
    for (const [body, config] of cases) {
      let prompt = ""
      const { ask } = await start(async (task) => { prompt = task.message; return { content: WORDS } }, config)
      const last = await ask(body)
      await vi.waitFor(async () => expect((await last()).status).toBe("done"))
      expect(prompt).not.toContain("[Show it while you say it]")
    }
  })
})
