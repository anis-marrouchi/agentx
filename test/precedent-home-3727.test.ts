import { afterEach, beforeEach, expect, it, vi } from "vitest"
import Database from "better-sqlite3"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// #3727: a hand-off about one project was given another project's cards,
// because the registry did not pass its home on. Through the real registry.

const calls = vi.hoisted(() => [] as string[])
vi.mock("../src/agents/runtime", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  executeTask: (_def: unknown, _task: unknown, _providers: unknown, _onDelta: unknown, context: string) => {
    calls.push(context ?? "")
    return Promise.resolve({ content: "ok", duration: 1 })
  },
}))

import { AgentRegistry } from "../src/agents/registry"
import { daemonConfigSchema } from "../src/daemon/config"
import { getEventBus } from "../src/events/bus"
import { PrecedentService } from "../src/precedents/service"
import { PrecedentStore } from "../src/precedents/store"

const REPO = "acme/app"
let dir: string
const prevCwd = process.cwd()
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentx-precedent-home-"))
  process.chdir(dir)
  calls.length = 0
  getEventBus().removeAllListeners()
})
afterEach(() => {
  process.chdir(prevCwd)
  rmSync(dir, { recursive: true, force: true })
})

it("a hand-off's home reaches the cards: another project's work gets none", async () => {
  const store = new PrecedentStore(new Database(":memory:"))
  store.add({ kind: "pr", ref: `${REPO}#1884`, link: "x", decision: "Merged: swap hold", areas: ["sessions"], paths: [], project: REPO, at: 1 })
  const service = new PrecedentService({
    store, github: null, closedRequests: null, log: () => {},
    settings: () => ({ enabled: true, repos: [REPO], seedDays: 30, briefs: true }),
  })
  const registry = new AgentRegistry(daemonConfigSchema.parse({
    jobState: { enabled: false },
    node: { id: "test", name: "test" },
    agents: { dev: { name: "Dev", tier: "claude-code", workspace: dir } },
  }), () => {})
  registry.setPrecedentBrief((input) => service.brief(input))
  const handOff = (id: string, home: string) => registry.execute({
    agentId: "dev", message: `Finish ${REPO}#7 first. One warm session per topic, through the resume gate.`,
    context: { channel: "a2a", chatId: `a2a:pm:dev:${id}`, home },
  })

  await handOff("dlg-1", `${REPO}#12`)
  await handOff("dlg-2", "client/shop#1")
  expect(calls).toHaveLength(2)
  expect(calls[0]).toContain("Merged: swap hold")
  expect(calls[1]).not.toContain("Merged: swap hold")
})
