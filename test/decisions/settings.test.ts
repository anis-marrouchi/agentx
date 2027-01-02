// Settings › Decisions (#3962): what the page reads, what a save may do, and
// that a key never comes back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { daemonConfigSchema, envWithoutDotEnv, loadDotEnv, setOutsideDotEnv } from "../../src/daemon/config"
import { writeEnvSecret } from "../../src/daemon/secrets-env"
import { decisionKeyNames, decisionsSettingsView, saveDecisionKey, saveDecisionsSettings, testDecisionService } from "../../src/daemon/decisions-settings"
import { _resetDecisionBackendsForTesting, registerDecisionBackend } from "../../src/decisions/backend"
import { DECISIONS, DECISION_GROUPS, NOT_SHOWN, seatServices } from "../../src/decisions/catalogue"

let dir: string, path: string
const config = (decisions: Record<string, unknown> = {}) => daemonConfigSchema.parse({ node: { id: "n", name: "n" }, decisions })
const all = () => true
const noTypesafe = (id: string) => id !== "typesafe"
const onDisk = () => JSON.parse(readFileSync(path, "utf8")).decisions
const start = (decisions: Record<string, unknown> = {}) => {
  writeFileSync(path, JSON.stringify({ node: { id: "n", name: "n" }, decisions }, null, 2))
  return config(decisions)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentx-dec-"))
  mkdirSync(dir, { recursive: true })
  path = join(dir, "agentx.json")
  _resetDecisionBackendsForTesting()
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.unstubAllGlobals()
})

describe("the catalogue", () => {
  const files = (readdirSync("src", { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f)).map((f) => readFileSync(join("src", f), "utf8"))

  it("has a line for every decision in the code, and none that is gone", () => {
    const inCode = new Set(files.flatMap((t) => [...t.matchAll(/_SEAT\b[^=\n]*= ["']([a-z-]+)["']/g)].map((m) => m[1]!)))
    expect(inCode.size).toBeGreaterThan(25)
    const shown = DECISIONS.map((d) => d.seat)
    expect([...inCode].filter((s) => !(s in NOT_SHOWN) && !shown.includes(s))).toEqual([])
    const text = files.join("\n")
    expect(shown.filter((s) => text.split(new RegExp(`["']${s}["']`)).length < 3)).toEqual([])
  })

  it("names the service the code asks when nothing is set", () => {
    for (const t of files) {
      const first = /fallbackBackend: "([a-z]+)"/.exec(t)?.[1]
      if (!first) continue
      const seat = /_SEAT\b[^=\n]*= "([a-z-]+)"/.exec(t)![1]!
      expect(seatServices(seat, undefined, "local").first, seat).toBe(first)
    }
  })

  it("keeps each text short and each row in a group", () => {
    const groups = DECISION_GROUPS.map((g) => g.id)
    for (const d of DECISIONS) {
      expect(groups).toContain(d.group)
      expect(d.help.length, d.seat).toBeLessThanOrEqual(80)
    }
  })
})

describe("what the page reads", () => {
  it("has everything off for a new install", () => {
    const v = decisionsSettingsView(config(), all, {})
    expect(v.enabled).toBe(false)
    expect(new Set(v.seats.map((s) => s.mode))).toEqual(new Set(["off"]))
  })

  it("gives the orb its second choice, whichever goes first, and none to a server of your own", () => {
    const orb = (seats: object) => decisionsSettingsView(config({ seats }), all, {}).seats.find((s) => s.seat === "orb-side")
    expect(orb({})).toMatchObject({ first: "jev", second: "typesafe" })
    expect(orb({ "orb-side": { mode: "active", backend: "typesafe" } })).toMatchObject({ first: "typesafe", second: "jev" })
    expect(orb({ "orb-side": { mode: "active", backend: "my-server" } })).toMatchObject({ first: "my-server", second: null })
    expect(orb({ "orb-side": { mode: "active", second: "none" } })).toMatchObject({ first: "jev", second: null })
  })

  it("shows a decision pinned by the environment, and one that needs another setting", () => {
    const v = decisionsSettingsView(config(), all, { AGENTX_DECISION_SEAT_ORB_SIDE: "shadow" })
    expect(v.seats.find((s) => s.seat === "orb-side")).toMatchObject({ mode: "shadow", pinned: true })
    const lacks = (c: ReturnType<typeof config>, seat: string) => decisionsSettingsView(c, all, {}).seats.find((s) => s.seat === seat)!.lacks
    expect(lacks(config(), "task-tier")).toBe(true)
    expect(lacks(config({ routing: { cheapModels: { "claude-code": "haiku" } } }), "task-tier")).toBe(false)
    expect(lacks(daemonConfigSchema.parse({ node: { id: "n", name: "n" }, situations: { seat: { maxFalseNoReply: 0.01 } } }), "situation-phase")).toBe(false)
    expect(lacks(config(), "situation-phase")).toBe(true)
  })
})

describe("a save", () => {
  it("turns the main switch and keeps every decision as it was", async () => {
    const c = start({ enabled: true, seats: { "orb-side": { mode: "active" } } })
    expect(await saveDecisionsSettings({ enabled: false }, c, path, all)).toMatchObject({ ok: true })
    expect(onDisk()).toMatchObject({ enabled: false, seats: { "orb-side": { mode: "active" } } })
  })

  it("keeps the other settings of a decision", async () => {
    const c = start({ enabled: true, seats: { "orb-side": { mode: "off", timeoutMs: 900 } } })
    await saveDecisionsSettings({ seat: "orb-side", mode: "shadow" }, c, path, all)
    expect(onDisk().seats["orb-side"]).toEqual({ mode: "shadow", timeoutMs: 900 })
  })

  it("drops the model of the service before, and swaps the two when the second moves up", async () => {
    const c = start({ enabled: true, seats: { "orb-side": { mode: "active", backend: "jev", model: "qwen/some-model" } } })
    await saveDecisionsSettings({ seat: "orb-side", service: "typesafe" }, c, path, all)
    expect(onDisk().seats["orb-side"]).toEqual({ mode: "active", backend: "typesafe", second: "jev" })
  })

  it("refuses to turn on one whose service has no key, and writes nothing", async () => {
    const c = start({ enabled: true })
    const r = await saveDecisionsSettings({ seat: "screen-done", mode: "active" }, c, path, noTypesafe)
    expect(r).toMatchObject({ ok: false, error: "TypeSafe has no key yet. Add the key first." })
    expect(onDisk()).toEqual({ enabled: true })
    // Watching sends the words too.
    expect(await saveDecisionsSettings({ seat: "screen-done", mode: "shadow" }, c, path, noTypesafe)).toMatchObject({ ok: false })
    // With a second service that has one, it can run.
    expect(await saveDecisionsSettings({ seat: "screen-done", mode: "active", second: "jev" }, c, path, noTypesafe)).toMatchObject({ ok: true })
  })

  it("always lets one be turned off, and one that sends nothing be turned on", async () => {
    const c = start({ enabled: true, seats: { "screen-done": { mode: "active" } } })
    expect(await saveDecisionsSettings({ seat: "screen-done", mode: "off" }, c, path, () => false)).toMatchObject({ ok: true })
    expect(await saveDecisionsSettings({ seat: "status-claim", mode: "active" }, c, path, () => false)).toMatchObject({ ok: true })
  })

  it("refuses what cannot be", async () => {
    const c = start()
    const save = (p: object) => saveDecisionsSettings(p, c, path, all)
    expect(await save({ seat: "tool-set", mode: "active" })).toMatchObject({ ok: false, error: "This one can only watch for now." })
    expect(await save({ seat: "nope", mode: "active" })).toMatchObject({ ok: false, status: 404 })
    expect(await save({ seat: "orb-side", mode: "loud" })).toMatchObject({ ok: false })
    expect(await save({ seat: "orb-side", service: "elsewhere" })).toMatchObject({ ok: false })
    expect(await save({ seat: "orb-side", second: "jev" })).toMatchObject({ ok: false })
    expect(await save({})).toMatchObject({ ok: false })
  })
})

describe("a service's key", () => {
  const KEY = "tsk-secret-123"
  const deps = (raw: unknown = {}, more = {}) => ({ readConfig: () => raw, writeSecret: vi.fn(() => false), reload: vi.fn(async () => {}), ...more })

  it("goes to .env under the name agentx.json gives it, and never comes back", async () => {
    const d = deps({ decisions: { backends: { typesafe: { apiKeyEnv: "MY_TS_KEY" } } } })
    const r = await saveDecisionKey({ service: "typesafe", value: ` ${KEY} `, replace: true }, d)
    expect(d.writeSecret).toHaveBeenCalledWith("MY_TS_KEY", KEY, true)
    expect(d.reload).toHaveBeenCalledOnce()
    expect(JSON.stringify(r)).not.toContain("secret")
    expect(decisionKeyNames({})).toEqual(["OPENROUTER_API_KEY", "TYPESAFE_API_KEY"])
  })

  it("is refused when it is no key, when the service needs none, or when it is set where AgentX starts", async () => {
    await expect(saveDecisionKey({ service: "typesafe", value: "two words" }, deps())).rejects.toThrow("one word")
    await expect(saveDecisionKey({ service: "local", value: KEY }, deps())).rejects.toThrow("needs no key")
    const d = deps({}, { setOutside: () => true })
    await expect(saveDecisionKey({ service: "jev", value: KEY }, d)).rejects.toThrow("set where AgentX is started")
    expect(d.writeSecret).not.toHaveBeenCalled()
  })

  it("counts as set where AgentX starts, also when .env holds the same value", () => {
    const dir = mkdtempSync(join(tmpdir(), "decision-key-"))
    try {
      const env: NodeJS.ProcessEnv = { SHELL_3962: "a", SAME_3962: "s" }
      writeFileSync(join(dir, ".env"), "SHELL_3962=b\nSAME_3962=s\nexport FILE_3962='c'\n")
      loadDotEnv(dir, env)
      expect(setOutsideDotEnv("SHELL_3962", env)).toBe(true)
      expect(setOutsideDotEnv("SAME_3962", env)).toBe(true)
      expect(setOutsideDotEnv("NOT_SET_3962", env)).toBe(false)
      // Taken from .env, so it can be replaced there, again and again.
      for (const value of ["d", "e"]) {
        expect(setOutsideDotEnv("FILE_3962", env)).toBe(false)
        writeFileSync(join(dir, ".env"), `FILE_3962=${value}\n`)
        loadDotEnv(dir, env)
        expect(env.FILE_3962).toBe(value)
      }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it("can be corrected again and again without a restart, a new one and one from .env", async () => {
    const dir = mkdtempSync(join(tmpdir(), "decision-key-"))
    try {
      const envPath = join(dir, ".env")
      for (const [service, name, start] of [["jev", "OPENROUTER_API_KEY", ""], ["typesafe", "TYPESAFE_API_KEY", "TYPESAFE_API_KEY=first\n"]] as const) {
        const env: NodeJS.ProcessEnv = {}
        writeFileSync(envPath, start)
        loadDotEnv(dir, env)
        const d = {
          readConfig: () => ({}),
          reload: async () => loadDotEnv(dir, env),
          setOutside: (key: string) => setOutsideDotEnv(key, env),
          writeSecret: (key: string, value: string, replace: boolean) => writeEnvSecret({ name: key, value, replace }, { envPath, referenced: new Set([key]), env }).replaced,
        }
        for (const [i, value] of ["wrong", "right", "newer"].entries()) {
          await saveDecisionKey({ service, value, replace: !!start || i > 0 }, d)
          expect(env[name]).toBe(value)
          expect(readFileSync(envPath, "utf-8")).toBe(`${name}=${value}\n`)
        }
      }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it("set by the shell stays so after another Settings page writes it", () => {
    const dir = mkdtempSync(join(tmpdir(), "decision-key-"))
    try {
      const env: NodeJS.ProcessEnv = { OUTSIDE_3962: "shell" }
      writeEnvSecret({ name: "OUTSIDE_3962", value: "new", replace: true }, { envPath: join(dir, ".env"), referenced: new Set(["OUTSIDE_3962"]), env })
      expect(setOutsideDotEnv("OUTSIDE_3962", env)).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it("from .env is not handed to a daemon or dashboard started from here; a shell key is", () => {
    const dir = mkdtempSync(join(tmpdir(), "decision-key-"))
    try {
      const env: NodeJS.ProcessEnv = { SHELL_C_3962: "shell", EMPTY_C_3962: "" }
      writeFileSync(join(dir, ".env"), "SHELL_C_3962=shell\nFILE_C_3962=file\n")
      loadDotEnv(dir, env)
      expect(env.FILE_C_3962).toBe("file")
      expect(envWithoutDotEnv(env)).toEqual({ SHELL_C_3962: "shell", EMPTY_C_3962: "" })
    } finally { rmSync(dir, { recursive: true, force: true }) }
    for (const file of ["commands/start", "commands/setup", "commands/daemon-restart", "daemon/setup-flow-daemon", "daemon/setup-wizard"]) {
      expect(readFileSync(new URL(`../../src/${file}.ts`, import.meta.url), "utf-8")).toContain("env: envWithoutDotEnv()")
    }
  })

  it("written twice in .env, the first line with a value counts", () => {
    const dir = mkdtempSync(join(tmpdir(), "decision-key-"))
    try {
      const env: NodeJS.ProcessEnv = {}
      writeFileSync(join(dir, ".env"), "TWICE_3962=\nTWICE_3962=one\nTWICE_3962=two\n")
      loadDotEnv(dir, env)
      expect(env.TWICE_3962).toBe("one")
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it("has one way into the daemon and the dashboard, or a replaced key is never used", () => {
    for (const file of ["daemon", "board"]) {
      const source = readFileSync(new URL(`../../src/commands/${file}.ts`, import.meta.url), "utf-8")
      expect(source).toContain("loadDotEnv(process.cwd())")
      expect(source).not.toMatch(/process\.env\[[^\]]+\] = /)
    }
  })

  it("is not in a failed test's answer", async () => {
    const failing = (message: string) => registerDecisionBackend("typesafe", () => ({ name: "typesafe", hasKey: () => true, decide: async () => { throw new Error(message) } }) as never)
    failing("typesafe answered with status 401")
    expect(await testDecisionService("typesafe")).toEqual({ ok: false, error: "TypeSafe refused the key." })
    _resetDecisionBackendsForTesting()
    failing("typesafe sent an answer that is not JSON")
    expect(await testDecisionService("typesafe")).toEqual({ ok: false, error: "TypeSafe sent an answer AgentX cannot read." })
    _resetDecisionBackendsForTesting()
    failing(`fetch failed ${KEY}`)
    expect(await testDecisionService("typesafe")).toEqual({ ok: false, error: "Could not reach TypeSafe." })
    _resetDecisionBackendsForTesting()
    expect(await testDecisionService("typesafe")).toEqual({ ok: false, error: "No key yet." })
  })
})
