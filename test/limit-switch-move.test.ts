import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { requestMove } from "../src/agents/limit-switch-move"
import { readCliAccounts } from "../src/agents/cli-accounts"
import { resetFullMarks } from "../src/agents/limit-switch"

// #2351 S3: agentx_node move.
const NOW = 1_800_000_000_000
let dir: string, file: string
const agents = () => ({ ops: { name: "Ops", tier: "claude-code", workspace: dir, model: "claude-opus-5-5" } }) as any
const codex = { engine: "codex-cli", installed: true, signedIn: true, reading: "ok", windows: [{ window: "primary", usedPercent: 10, resetsAt: null }] }
const sensor = async () => ({ others: [codex] }) as any
const seed = (ls: unknown) => { mkdirSync(join(dir, ".agentx"), { recursive: true }); writeFileSync(file, JSON.stringify({ limitSwitch: ls })) }
const on = { cli: true, mayDropModel: false, order: ["codex"], agents: { ops: { clis: ["codex"], accepted: [] } } }

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "move-")); file = join(dir, ".agentx", "cli-accounts.json"); resetFullMarks() })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("requestMove", () => {
  it("refuses an unknown agent, an unknown CLI, and a move the rule would refuse", async () => {
    seed({ ...on, cli: false })
    expect(await requestMove({ agent: "nope", cli: "codex" }, agents(), sensor, NOW, file)).toMatchObject({ ok: false, status: 404 })
    expect(await requestMove({ agent: "ops", cli: "gemini" }, agents(), sensor, NOW, file)).toMatchObject({ ok: false, status: 400 })
    expect(await requestMove({ agent: "ops", cli: "codex" }, agents(), sensor, NOW, file)).toMatchObject({ ok: false, status: 409, error: "move to codex refused: switch CLI is off" })
    seed(on)
    expect(await requestMove({ agent: "ops", cli: "antigravity" }, agents(), sensor, NOW, file)).toMatchObject({ ok: false, error: expect.stringContaining("not allowed") })
    expect(await requestMove({ agent: "ops", cli: "codex" }, agents(), async () => ({ others: [{ ...codex, signedIn: false }] }) as any, NOW, file)).toMatchObject({ ok: false, error: expect.stringContaining("not signed in") })
  })

  it("stores one pending move per agent; a new one replaces it", async () => {
    seed(on)
    expect(await requestMove({ agent: "ops", cli: "codex", reason: "long job" }, agents(), sensor, NOW, file)).toMatchObject({ ok: true })
    await requestMove({ agent: "ops", cli: "codex", reason: "again" }, agents(), sensor, NOW + 5, file)
    expect(readCliAccounts(file).limitSwitch?.pending).toEqual({ ops: { cli: "codex", reason: "again", at: NOW + 5 } })
  })
})
