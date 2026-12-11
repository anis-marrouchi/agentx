import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import Database from "better-sqlite3"
import { MessageRouter } from "../src/channels/router"
import { appChannel } from "../src/daemon/app-channel"
import { CallbackReplies } from "../src/daemon/delegation-wiring"
import { traceInbound } from "../src/requests/checkers/reply"
import { getEventBus } from "../src/events/bus"

// #2492: an agent writes into one of its own phone app chats with
// agentx_send {channel: "app"}; a request waiting for that reply closes.

const CHAT = "app:cabc12345678"
const NOW = Date.UTC(2026, 11, 11, 12)

const cwd = process.cwd()
let dir: string
let db: Database.Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentx-app-channel-"))
  process.chdir(dir)
  db = new Database(":memory:")
  db.exec("CREATE TABLE task_traces (task_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, channel TEXT, chat_id TEXT, status TEXT NOT NULL, started_at INTEGER NOT NULL, person TEXT, sender TEXT)")
  db.prepare("INSERT INTO task_traces (task_id, agent_id, channel, chat_id, status, started_at, person) VALUES ('t1', 'coder', 'app', ?, 'completed', ?, 'owner-a')").run(CHAT, NOW - 10_000)
})
afterEach(() => {
  db.close()
  process.chdir(cwd)
  rmSync(dir, { recursive: true, force: true })
})

function harness() {
  const recorded: string[] = []
  const registry = {
    getAgent: () => undefined,
    refusalFor: () => null,
    getSessionStore: () => ({ addAgentMessage: (agent: string, channel: string, chat: string, text: string) => recorded.push(`${agent} ${channel} ${chat} ${text}`) }),
  } as any
  const config = { agents: { coder: { name: "Coder" }, writer: { name: "Writer" } }, channels: {} } as any
  const router = new MessageRouter(registry, config, undefined, () => {})
  const replies = new CallbackReplies()
  router.addSendOnlyChannel(appChannel({ wiring: { config, registry, router, replies }, db: () => db, now: () => NOW }))
  return { router, replies, recorded }
}

const post = (router: MessageRouter, over: Record<string, unknown> = {}) =>
  router.sendOutbound({ channel: "app", chatId: CHAT, text: "The build is green.", agentId: "coder", ...over } as any)

describe("sending into an app chat", () => {
  it("holds the text for the dashboard to file, as the sending agent, and says so on the bus", async () => {
    const { router, replies } = harness()
    const id = (await post(router)) as string
    expect(replies.get(id)).toMatchObject({ channel: "app", chatId: CHAT, agent: "coder", text: "The build is green.", status: "done" })
    expect(getEventBus().recent({ kind: "delegation" }).filter((e) => e.ref === id)).toMatchObject([{ type: "reply", agentId: "coder" }])
  })

  it("records the post in the agent's session once", async () => {
    const { router, recorded } = harness()
    await post(router)
    expect(recorded).toEqual([`coder app ${CHAT} The build is green.`])
  })

  it("is not listed with the channels that carry messages in", () => {
    expect(harness().router.getChannelNames()).not.toContain("app")
  })

  it.each([
    ["no agent", { agentId: undefined }, /set agentId/],
    ["an agent this machine does not have", { agentId: "ghost" }, /set agentId/],
    ["a chat id of another shape", { chatId: "42" }, /looks like/],
    ["another agent's chat", { agentId: "writer" }, /only into its own app chats/],
    ["a file", { media: { type: "document", path: "/tmp/x" } }, /text only/],
  ])("refuses %s", async (_what, over, error) => {
    await expect(post(harness().router, over)).rejects.toThrow(error as RegExp)
  })
})

describe("a request waiting for an agent's reply on an app chat", () => {
  const replied = (from: string, after = NOW - 1000) => traceInbound(db)("app", CHAT, after, from)

  it("is met by the agent's post, and not before it", async () => {
    const { router } = harness()
    expect(await replied("coder")).toEqual([])
    await post(router)
    expect(await replied("coder")).toEqual([{ person: "coder", at: NOW }])
  })

  it("is not met by another agent's name or an earlier post", async () => {
    await post(harness().router)
    expect(await replied("writer")).toEqual([])
    expect(await replied("coder", NOW + 1)).toEqual([])
  })
})
