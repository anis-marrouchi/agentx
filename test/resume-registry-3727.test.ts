import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// #3727: the resume brief reaches the agent, through the real registry.

const calls = vi.hoisted(() => [] as { context: string; resume?: string }[])
vi.mock("../src/agents/runtime", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  executeTask: (_def: unknown, _task: unknown, _providers: unknown, _onDelta: unknown, context: string, resume?: string) => {
    calls.push({ context: context ?? "", resume })
    return Promise.resolve({ content: "ok", duration: 1, claudeSessionId: resume ?? "native-1" })
  },
}))

import { AgentRegistry } from "../src/agents/registry"
import { daemonConfigSchema } from "../src/daemon/config"
import { getEventBus } from "../src/events/bus"
import { ResumeService } from "../src/resume/service"

let dir: string
let registry: AgentRegistry
const prevCwd = process.cwd()
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentx-resume-"))
  process.chdir(dir)
  calls.length = 0
  getEventBus().removeAllListeners()
  registry = new AgentRegistry(daemonConfigSchema.parse({
    jobState: { enabled: false },
    node: { id: "test", name: "test" },
    agents: { dev: { name: "Dev", tier: "claude-code", workspace: dir } },
  }), () => {})
  const service = new ResumeService({
    enabled: () => true, log: () => {}, branches: async () => [],
    readersFor: async () => [async (project, ref) => ({
      ref, title: "Page", url: "u", changes: [], links: [],
      comments: [{ at: Date.parse("2026-12-11T10:00:00Z"), by: "lead", text: `Draft of ${project} ${ref.number} shown to Sam.`, url: "u" }],
    })],
  })
  registry.setResumeBrief((input, resumed) => service.brief(input, resumed))
})
afterEach(() => {
  process.chdir(prevCwd)
  rmSync(dir, { recursive: true, force: true })
})
const run = (channel: string, chatId: string, home?: string, more: object = {}) =>
  registry.execute({ agentId: "dev", message: "Finish acme/pages#7", context: { channel, chatId, home }, ...more } as any)

it("a hand-off starts with it, and the same session gets it again only for another issue", async () => {
  await run("a2a", "a2a:lead:dev:1", "acme/pages#7")
  await run("a2a", "a2a:lead:dev:1", "acme/pages#7")
  await run("a2a", "a2a:lead:dev:1", "acme/pages#8")
  expect(calls).toHaveLength(3)
  expect(calls.map((c) => c.resume)).toEqual([undefined, "native-1", "native-1"])
  expect(calls[0].context).toContain("Draft of acme/pages 7 shown to Sam.")
  expect(calls[1].context).not.toContain("[Resume brief")
  expect(calls[2].context).toContain("[Resume brief: acme/pages #8, #7]")
})

it("a chat with a person and a talk-only run never get it", async () => {
  await run("whatsapp", "21600000000")
  await run("a2a", "a2a:lead:dev:2", "acme/pages#7", { talkOnly: true })
  expect(calls).toHaveLength(2)
  for (const c of calls) expect(c.context).not.toContain("[Resume brief")
})
