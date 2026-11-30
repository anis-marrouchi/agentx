import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"

const logged: unknown[] = []
vi.mock("../src/utils/logger", () => {
  const keep = (...a: unknown[]) => { logged.push(a) }
  return { logger: { info: keep, warn: keep, error: keep, debug: keep } }
})

import { parseAgyModels, parseCodexModels, parseOpencodeModels } from "../src/agents/conventions"
import { cliModels, dropCliModels, ID_RE, MODELS_TTL_MS, resetCliModels, type ProbeDeps } from "../src/agents/cli-models"
import type { CliAccounts } from "../src/agents/cli-accounts"

// #2349 PR 2: the models a CLI offers, from fixture outputs (C3: `codex
// debug models` is a debug command that may change).
const fixture = (f: string) => readFileSync(join(__dirname, "fixtures", "cli-models", f), "utf-8")
const FAKE_TOKEN = "sk-fake-2349-PLANTED-TOKEN"

function deps(over: Partial<ProbeDeps> & { out?: string } = {}): ProbeDeps & { calls: { bin: string; args: string[]; env: NodeJS.ProcessEnv }[] } {
  const calls: { bin: string; args: string[]; env: NodeJS.ProcessEnv }[] = []
  let t = 1_000_000
  return {
    calls,
    run: async (bin, args, env) => { calls.push({ bin, args, env }); return over.out ?? "" },
    findBin: (c) => `/fake/bin/${c}`,
    readAccounts: () => ({}),
    now: () => t,
    ...over,
    ...(over.now ? {} : { now: () => t }),
  }
}

beforeEach(() => { resetCliModels(); logged.length = 0 })

describe("the list parsers", () => {
  it("codex: listed slugs with their names, hidden ones left out", () => {
    const m = parseCodexModels(fixture("codex-debug-models.json"))
    expect(m[0]).toEqual({ id: "gpt-6.2-sol", label: "GPT-6.2-Sol" })
    expect(m.map((x) => x.id)).not.toContain("gpt-reserve")
    expect(m.map((x) => x.id)).not.toContain("codex-auto-review")
    expect(m).toHaveLength(10)
    expect(parseCodexModels("not json")).toEqual([])
    expect(parseCodexModels('{"other":1}')).toEqual([])
  })
  it("opencode: one provider/model per line", () => {
    const m = parseOpencodeModels(fixture("opencode-models.txt"))
    expect(m.map((x) => x.id)).toContain("openai/gpt-5.5")
    expect(m.map((x) => x.id)).toContain("openrouter/~anthropic/claude-haiku-latest")
    expect(parseOpencodeModels("Fetching...\n\n")).toEqual([])
  })
  it("agy: id, tab, label", () => {
    const m = parseAgyModels(fixture("agy-models.txt"))
    expect(m[0]).toEqual({ id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" })
    expect(m).toHaveLength(27)
  })
  it("every fixture id passes the id pattern; a leading dash or a space does not", () => {
    for (const m of [...parseCodexModels(fixture("codex-debug-models.json")), ...parseOpencodeModels(fixture("opencode-models.txt")), ...parseAgyModels(fixture("agy-models.txt"))]) {
      expect(ID_RE.test(m.id), m.id).toBe(true)
    }
    for (const bad of ["-rf", "--model", "a b", "a;b", "$(x)", ""]) expect(ID_RE.test(bad), bad).toBe(false)
  })
})

describe("cliModels", () => {
  it("refuses an engine that is not a catalog CLI", async () => {
    for (const e of ["sdk", "orchestrator", "nope", "constructor", "__proto__"]) {
      await expect(cliModels(e, deps())).rejects.toMatchObject({ status: 404 })
    }
  })

  it("claude-code has no list command: the seed list, no probe", async () => {
    const d = deps()
    const r = await cliModels("claude-code", d)
    expect(r.state).toBe("seed")
    expect(r.models.map((m) => m.id)).toContain("claude-opus-5-5")
    expect(d.calls).toHaveLength(0)
  })

  it("runs the CLI's own command without a shell and returns its list", async () => {
    const d = deps({ out: fixture("agy-models.txt") })
    const r = await cliModels("antigravity-cli", d)
    expect(d.calls).toEqual([expect.objectContaining({ bin: "/fake/bin/agy", args: ["models"] })])
    expect(r).toMatchObject({ engine: "antigravity-cli", account: "default", state: "listed" })
    expect(r.models).toHaveLength(27)
  })

  it("drops ids that fail the pattern", async () => {
    const r = await cliModels("opencode", deps({ out: "openai/gpt-5.5\n-x/evil\nopenai/a b\n" }))
    expect(r.models).toEqual([{ id: "openai/gpt-5.5" }])
  })

  it("an empty answer that exits 0 keeps the seed list and says not refreshed (opencode)", async () => {
    const r = await cliModels("opencode", deps({ out: "" }))
    expect(r).toMatchObject({ state: "not-refreshed", readAt: null })
    const c = await cliModels("codex-cli", deps({ out: "" }))
    expect(c.state).toBe("not-refreshed")
    expect(c.models.map((m) => m.id)).toContain("gpt-6.2-sol")
  })

  it("a failed or timed-out command keeps the seed list", async () => {
    const r = await cliModels("codex-cli", deps({ run: async () => { throw Object.assign(new Error("Command failed"), { code: null, signal: "SIGTERM", killed: true }) } }))
    expect(r.state).toBe("not-refreshed")
    expect(r.models.length).toBeGreaterThan(0)
  })

  it("a CLI that is not installed says so, with no list", async () => {
    expect(await cliModels("codex-cli", deps({ findBin: () => null }))).toMatchObject({ state: "not-installed", models: [] })
    const enoent = deps({ run: async () => { throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }) } })
    expect(await cliModels("codex-cli", enoent)).toMatchObject({ state: "not-installed", models: [] })
  })

  it("keeps a list 5 minutes, then asks again", async () => {
    let t = 0
    const d = deps({ out: fixture("agy-models.txt"), now: () => t })
    await cliModels("antigravity-cli", d)
    t = MODELS_TTL_MS - 1
    await cliModels("antigravity-cli", d)
    expect(d.calls).toHaveLength(1)
    t = MODELS_TTL_MS + 1
    await cliModels("antigravity-cli", d)
    expect(d.calls).toHaveLength(2)
  })

  it("two asks at once share one probe", async () => {
    let release!: (s: string) => void
    const d = deps({ run: (bin, args, env) => { d.calls.push({ bin, args, env }); return new Promise((ok) => { release = ok }) } })
    const a = cliModels("opencode", d)
    const b = cliModels("opencode", d)
    release("openai/gpt-5.5\n")
    expect(await a).toEqual(await b)
    expect(d.calls).toHaveLength(1)
  })

  it("an account change drops the list, and a probe running across it is not kept", async () => {
    let release!: (s: string) => void
    const d = deps({ run: (bin, args, env) => { d.calls.push({ bin, args, env }); return new Promise((ok) => { release = ok }) } })
    const old = cliModels("codex-cli", d)
    dropCliModels("codex")
    release(fixture("codex-debug-models.json"))
    expect((await old).state).toBe("listed")
    const again = cliModels("codex-cli", d)
    release(fixture("codex-debug-models.json"))
    await again
    expect(d.calls).toHaveLength(2)
  })

  it("keys the list by the active account's folder and runs the CLI in it", async () => {
    const home = mkdtempSync(join(tmpdir(), "cli-models-"))
    let state: CliAccounts = {}
    const d = deps({ out: fixture("codex-debug-models.json"), readAccounts: () => state })
    expect((await cliModels("codex-cli", d)).account).toBe("default")
    state = { codex: { profiles: [{ name: "work", dir: join(home, "work") }], active: "work" } }
    const r = await cliModels("codex-cli", d)
    expect(r.account).toBe("work")
    expect(d.calls).toHaveLength(2)
    expect(d.calls[1].env.CODEX_HOME).toBe(join(home, "work"))
  })

  it("runs agy with the picked Google account's folder as HOME", async () => {
    const state: CliAccounts = { antigravity: { profiles: [{ name: "g2", dir: "/tmp/agy-g2" }], active: "g2" } }
    const d = deps({ out: fixture("agy-models.txt"), readAccounts: () => state })
    await cliModels("antigravity-cli", d)
    expect(d.calls[0].env.HOME).toBe("/tmp/agy-g2")
    expect(d.calls[0].env.AGENTX_AGY_HOME).toBeUndefined()
  })

  it("only ids and labels leave: a planted token in the env or the output is in neither the answer nor the log", async () => {
    process.env.AGENTX_TEST_FAKE_TOKEN = FAKE_TOKEN
    try {
      const out = `${FAKE_TOKEN}\nopenai/gpt-5.5\nopenai/${FAKE_TOKEN} with space\n`
      const r = await cliModels("opencode", deps({ out }))
      await cliModels("codex-cli", deps({ run: async () => { throw Object.assign(new Error(`Command failed: ${FAKE_TOKEN}`), { code: 1, stderr: FAKE_TOKEN }) } }))
      expect(JSON.stringify(r)).not.toContain(FAKE_TOKEN)
      expect(JSON.stringify(logged)).not.toContain(FAKE_TOKEN)
    } finally { delete process.env.AGENTX_TEST_FAKE_TOKEN }
  })
})
