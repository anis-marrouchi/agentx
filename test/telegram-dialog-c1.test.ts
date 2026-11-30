import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { Readable } from "stream"
import type { IncomingMessage, ServerResponse } from "http"
import {
  TOKEN_REFUSED, allowEntryProblem, checkBotToken, parseAllowFrom, saveTelegramAccount, scrubToken, tokenEnvName, type TelegramSaveDeps,
} from "../src/channels/telegram-settings"
import { BLOCKED_MAX, BlockedSenders } from "../src/channels/telegram-blocked"
import { EnvSecretError, referencedEnvNames, writeEnvSecret } from "../src/daemon/secrets-env"
import { setDotenvKey } from "../src/utils/dotenv"
import { loadDotEnv } from "../src/daemon/config"
import { handleAdminApi } from "../src/daemon/admin-panel"
import { wallSettingsTarget } from "../src/daemon/wall-actions"

// #2487 C1: connect a Telegram bot from Settings with no hand edit.
const TOKEN = "123456789:AAH-fakeTokenForTestsOnly_abcdefghijklmn"
const OTHER = "987654321:BBH-anotherFakeToken_zyxwvutsrqponmlkjih"

const getMeOk = (username = "support_bot") => (async () => new Response(JSON.stringify({ ok: true, result: { username, is_bot: true } }), { status: 200 })) as unknown as typeof fetch
const getMeRefused = (async () => new Response(JSON.stringify({ ok: false, description: "Unauthorized" }), { status: 401 })) as unknown as typeof fetch

describe("Who may write: entries", () => {
  it("takes ids, group chat ids, @handles and *, adds the @ to a bare name, drops duplicates", () => {
    expect(parseAllowFrom(["1816212449", "-1003861455814", "@Anis_M", "anis_m", " ", "bob_the_user"])).toEqual(["1816212449", "-1003861455814", "@Anis_M", "@bob_the_user"])
    expect(parseAllowFrom(["@a_long", "*"])).toEqual(["*"])
    expect(parseAllowFrom([])).toEqual([])
    expect(parseAllowFrom(null)).toBeNull()
  })
  it("refuses what is not a Telegram id or handle", () => {
    expect(() => parseAllowFrom(["hello world"])).toThrow(/not a Telegram id or @handle/)
    expect(() => parseAllowFrom(["@ab"])).toThrow()
    expect(() => parseAllowFrom(["@abcd"])).toThrow() // Telegram usernames have 5 to 32 characters
    expect(() => parseAllowFrom("1816212449")).toThrow(/must be a list/)
    expect(allowEntryProblem("12ab")).not.toBeNull()
  })
  it("names the token variable after the account", () => {
    expect(tokenEnvName("support")).toBe("TG_SUPPORT_BOT_TOKEN")
    expect(tokenEnvName("sales-desk_2")).toBe("TG_SALES_DESK_2_BOT_TOKEN")
  })
})

describe("token check (C3: the token is never in an error)", () => {
  it("returns the bot's real username", async () => {
    expect(await checkBotToken(TOKEN, getMeOk("help_bot"))).toEqual({ username: "help_bot" })
  })
  it("refuses a token Telegram does not accept, with fixed text", async () => {
    await expect(checkBotToken(TOKEN, getMeRefused)).rejects.toThrow(TOKEN_REFUSED)
  })
  it("a network error that names the /bot<token>/getMe URL does not leak it", async () => {
    const leaky = (async (url: string) => { throw new Error(`fetch failed for ${url}`) }) as unknown as typeof fetch
    const err = await checkBotToken(TOKEN, leaky).catch((e) => e as Error)
    expect(err.message).not.toContain(TOKEN)
    expect(err.message).not.toContain("api.telegram.org")
  })
  it("refuses something that is not shaped like a token before calling Telegram", async () => {
    let called = false
    const f = (async () => { called = true; return new Response("{}") }) as unknown as typeof fetch
    await expect(checkBotToken("TG_SUPPORT_BOT_TOKEN", f)).rejects.toThrow(/does not look like a bot token/)
    expect(called).toBe(false)
  })
  it("scrubToken takes the token out of a path", () => {
    expect(scrubToken(`GET /bot${TOKEN}/getMe 401`, TOKEN)).toBe("GET /bot<token>/getMe 401")
  })
})

describe("saving an account", () => {
  let cfg: any
  let env: Record<string, string>
  let secrets: Array<{ name: string; value: string; replace: boolean }>
  let mutated = 0
  let reloadAnswer: { applied: string[]; restartRequired: string[] } | null
  const deps = (over: Partial<TelegramSaveDeps> = {}): TelegramSaveDeps => ({
    readConfig: () => JSON.parse(JSON.stringify(cfg)),
    mutate: async (fn) => { mutated++; const summary = fn(cfg); return { summary } },
    writeSecret: async (name, value, replace) => { secrets.push({ name, value, replace }); env[name] = value },
    envHas: (name) => !!env[name],
    reload: async () => reloadAnswer,
    fetch: getMeOk(),
    ...over,
  })
  beforeEach(() => {
    cfg = { node: { id: "n", name: "n" }, agents: { cx: {}, ops: {} }, channels: { telegram: { enabled: true, accounts: {} } } }
    env = {}; secrets = []; mutated = 0; reloadAnswer = { applied: ["telegram(+support)"], restartRequired: [] }
  })

  it("add with a pasted token: .env gets the value, agentx.json only ${NAME}, username from Telegram, who may write saved, live now", async () => {
    const r = await saveTelegramAccount({ id: "support", agentBinding: "cx", botToken: TOKEN, allowFrom: ["@anis_m", "1816212449"] }, false, deps())
    expect(secrets).toEqual([{ name: "TG_SUPPORT_BOT_TOKEN", value: TOKEN, replace: false }])
    expect(cfg.channels.telegram.accounts.support).toEqual({ token: "${TG_SUPPORT_BOT_TOKEN}", agentBinding: "cx", botUsername: "support_bot", allowFrom: ["@anis_m", "1816212449"] })
    expect(r).toMatchObject({ restartRequired: false, botUsername: "support_bot", tokenEnv: "TG_SUPPORT_BOT_TOKEN" })
    expect(JSON.stringify(r)).not.toContain(TOKEN)
    expect(JSON.stringify(cfg)).not.toContain(TOKEN)
  })

  it("an empty list is allowed: nobody can write yet", async () => {
    await saveTelegramAccount({ id: "support", agentBinding: "cx", botToken: TOKEN, allowFrom: [] }, false, deps())
    expect(cfg.channels.telegram.accounts.support.allowFrom).toEqual([])
  })

  it("says a restart is needed only when the daemon's reload answer says so", async () => {
    reloadAnswer = { applied: [], restartRequired: ["channels.telegram"] }
    expect((await saveTelegramAccount({ id: "a1", agentBinding: "cx", botToken: TOKEN }, false, deps())).restartRequired).toBe(true)
    reloadAnswer = { applied: [], restartRequired: ["mesh"] }
    expect((await saveTelegramAccount({ id: "a2", agentBinding: "cx", botTokenEnv: "TG_A2" }, false, deps())).restartRequired).toBe(false)
    reloadAnswer = null
    expect(await saveTelegramAccount({ id: "a3", agentBinding: "cx", botTokenEnv: "TG_A3" }, false, deps())).toMatchObject({ restartRequired: true, daemonDown: true })
  })

  it("a bad token writes nothing at all", async () => {
    const err = await saveTelegramAccount({ id: "support", agentBinding: "cx", botToken: TOKEN }, false, deps({ fetch: getMeRefused })).catch((e) => e as Error)
    expect(err.message).toBe(TOKEN_REFUSED)
    expect(secrets).toEqual([])
    expect(mutated).toBe(0)
  })

  it("a daemon error that quotes the token is scrubbed", async () => {
    const err = await saveTelegramAccount({ id: "support", agentBinding: "cx", botToken: TOKEN }, false, deps({
      writeSecret: async () => { throw new Error(`refused ${TOKEN}`) },
    })).catch((e) => e as Error)
    expect(err.message).not.toContain(TOKEN)
    expect(mutated).toBe(0)
  })

  it("edit with no token keeps the saved one; edit with a token replaces this account's own variable", async () => {
    cfg.channels.telegram.accounts.support = { token: "${TG_SUPPORT_BOT_TOKEN}", agentBinding: "cx" }
    env.TG_SUPPORT_BOT_TOKEN = TOKEN
    await saveTelegramAccount({ id: "support", patch: { allowFrom: ["@anis_m"] } }, true, deps())
    expect(secrets).toEqual([])
    expect(cfg.channels.telegram.accounts.support).toEqual({ token: "${TG_SUPPORT_BOT_TOKEN}", agentBinding: "cx", allowFrom: ["@anis_m"] })
    await saveTelegramAccount({ id: "support", patch: { botToken: OTHER } }, true, deps({ fetch: getMeOk("new_bot") }))
    expect(secrets).toEqual([{ name: "TG_SUPPORT_BOT_TOKEN", value: OTHER, replace: true }])
    expect(cfg.channels.telegram.accounts.support.botUsername).toBe("new_bot")
  })

  it("allowFrom null hands the account back to the shared list", async () => {
    cfg.channels.telegram.accounts.support = { token: "${TG_S}", agentBinding: "cx", allowFrom: ["1"] }
    await saveTelegramAccount({ id: "support", patch: { allowFrom: null } }, true, deps())
    expect(cfg.channels.telegram.accounts.support).not.toHaveProperty("allowFrom")
  })

  it("C1: refuses a variable name another setting uses", async () => {
    cfg.channels.telegram.accounts.sales = { token: "${TG_SHARED}", agentBinding: "ops" }
    const err = await saveTelegramAccount({ id: "support", agentBinding: "cx", botToken: TOKEN, botTokenEnv: "TG_SHARED" }, false, deps()).catch((e) => e as Error & { status: number })
    expect(err.status).toBe(409)
    expect(secrets).toEqual([])
    cfg.providers = { x: { apiKey: "${TG_SUPPORT_BOT_TOKEN}" } }
    await expect(saveTelegramAccount({ id: "support", agentBinding: "cx", botTokenEnv: "TG_SUPPORT_BOT_TOKEN" }, false, deps())).rejects.toThrow(/already used/)
  })

  it("picks a free default name when an old account's token is still in .env", async () => {
    env.TG_SUPPORT_BOT_TOKEN = "left-over"
    const r = await saveTelegramAccount({ id: "support", agentBinding: "cx", botToken: TOKEN }, false, deps())
    expect(r.tokenEnv).toBe("TG_SUPPORT_BOT_TOKEN_2")
  })

  it("the old path (a typed variable name, no token) still works", async () => {
    await saveTelegramAccount({ id: "support", agentBinding: "cx", botTokenEnv: "TG_MINE" }, false, deps())
    expect(cfg.channels.telegram.accounts.support).toEqual({ token: "${TG_MINE}", agentBinding: "cx" })
    expect(secrets).toEqual([])
  })

  it("add needs a token or a variable name", async () => {
    await expect(saveTelegramAccount({ id: "support", agentBinding: "cx" }, false, deps())).rejects.toThrow(/Paste the bot token/)
  })
})

describe("the .env write (C1)", () => {
  let dir = ""
  let envPath = ""
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "agentx-secrets-")); envPath = join(dir, ".env") })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it("writes a new name, mode 600, sets it in the process, and never returns the value", () => {
    const env: NodeJS.ProcessEnv = {}
    const out = writeEnvSecret({ name: "TG_SUPPORT_BOT_TOKEN", value: TOKEN }, { envPath, referenced: new Set(), env })
    expect(out).toEqual({ name: "TG_SUPPORT_BOT_TOKEN", set: true, replaced: false })
    expect(JSON.stringify(out)).not.toContain(TOKEN)
    expect(env.TG_SUPPORT_BOT_TOKEN).toBe(TOKEN)
    expect(readFileSync(envPath, "utf-8")).toContain(`TG_SUPPORT_BOT_TOKEN=${TOKEN}`)
    expect(statSync(envPath).mode & 0o777).toBe(0o600)
  })

  it("keeps every other line and comment where it was, tightens an existing file to 600, leaves no temp file", () => {
    writeFileSync(envPath, "# top comment\nA=1\nTG_S=old\n\n# keep me\nB=2\nTG_S=dup\n", { mode: 0o644 })
    writeEnvSecret({ name: "TG_S", value: "new", replace: true }, { envPath, referenced: new Set(["TG_S"]), env: {} })
    expect(readFileSync(envPath, "utf-8")).toBe("# top comment\nA=1\nTG_S=new\n\n# keep me\nB=2\n")
    expect(statSync(envPath).mode & 0o777).toBe(0o600)
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([])
  })

  it("a new key goes at the end of a file without a final newline", () => {
    writeFileSync(envPath, "A=1")
    setDotenvKey(envPath, "B", "2")
    expect(readFileSync(envPath, "utf-8")).toBe("A=1\nB=2\n")
  })

  it("refuses to replace without replace:true, and refuses names agentx.json does not use (PATH, API keys)", () => {
    writeFileSync(envPath, "TG_S=old\n")
    expect(() => writeEnvSecret({ name: "TG_S", value: "new" }, { envPath, referenced: new Set(["TG_S"]), env: {} })).toThrow(EnvSecretError)
    let e = (() => { try { writeEnvSecret({ name: "PATH", value: "x", replace: true }, { envPath, referenced: new Set(), env: { PATH: "/bin" } }) } catch (x) { return x as EnvSecretError } })()!
    expect(e.status).toBe(403)
    e = (() => { try { writeEnvSecret({ name: "TG_S", value: "x" }, { envPath, referenced: new Set(["TG_S"]), env: {} }) } catch (x) { return x as EnvSecretError } })()!
    expect(e.status).toBe(409)
    expect(readFileSync(envPath, "utf-8")).toBe("TG_S=old\n")
  })

  it("refuses a bad name or a value on two lines", () => {
    expect(() => writeEnvSecret({ name: "tg-lower", value: "x" }, { envPath, referenced: new Set(), env: {} })).toThrow(/capitals/)
    expect(() => writeEnvSecret({ name: "TG_X", value: "a\nB=evil" }, { envPath, referenced: new Set(), env: {} })).toThrow(/one line/)
    expect(existsSync(envPath)).toBe(false)
  })

  it("a reload takes the new value of a key that came from .env; a key the shell set wins", () => {
    const env: NodeJS.ProcessEnv = { SHELL_SET: "from-shell" }
    writeFileSync(envPath, "TG_R_TOKEN=one\nSHELL_SET=from-file\n")
    loadDotEnv(dir, env)
    expect(env).toMatchObject({ TG_R_TOKEN: "one", SHELL_SET: "from-shell" })
    setDotenvKey(envPath, "TG_R_TOKEN", "two")
    setDotenvKey(envPath, "SHELL_SET", "changed")
    loadDotEnv(dir, env)
    expect(env).toMatchObject({ TG_R_TOKEN: "two", SHELL_SET: "from-shell" })
  })

  it("finds every ${NAME} agentx.json refers to", () => {
    expect([...referencedEnvNames({ a: "${TG_A}", b: { c: ["x ${OPENROUTER_API_KEY} y"] }, d: "$NOPE" })].sort()).toEqual(["OPENROUTER_API_KEY", "TG_A"])
  })
})

describe("Recently blocked (C2)", () => {
  it("keeps id, @username, first name and time, newest first, one row per sender, at most 20, never the text", () => {
    let t = 0
    const b = new BlockedSenders(BLOCKED_MAX, () => Date.parse("2026-11-30T08:00:00Z") + (t++) * 1000)
    for (let i = 0; i < 25; i++) b.record("support", { id: 1000 + i, username: `u${i}`, first_name: `N${i}` }, 1000 + i)
    b.record("support", { id: 1003, username: "u3", first_name: "N3" }, -100123)
    const rows = b.list("support")
    expect(rows).toHaveLength(BLOCKED_MAX)
    expect(rows[0]).toEqual({ id: "1003", username: "u3", firstName: "N3", chatId: "-100123", at: expect.any(String) })
    expect(rows.filter((r) => r.id === "1003")).toHaveLength(1)
    expect(Object.keys(rows[1]).sort()).toEqual(["at", "firstName", "id", "username"])
    expect(b.list("other")).toEqual([])
  })

  it("the Settings route maps, and refuses anyone but the owner with 403", async () => {
    expect(wallSettingsTarget("GET", "/api/admin/wall/settings/channels/telegram/blocked")).toBe("/api/admin/channels/telegram/blocked")
    const req = Object.assign(Readable.from([]), { method: "GET", url: "/api/admin/wall/settings/channels/telegram/blocked?account=support" }) as unknown as IncomingMessage
    let status = 0, out = ""
    const res = { writeHead: (s: number) => { status = s; return res }, end: (b: string) => { out = b } } as unknown as ServerResponse
    await handleAdminApi(req, res, "/api/admin/channels/telegram/blocked", { owner: false })
    expect(status).toBe(403)
    expect(JSON.parse(out).error).toMatch(/Only the owner/)
  })
})

describe("Hub data for the dialog", async () => {
  const { allowModeOf, blockedEntry } = await import("../src/hub/settings/channels-data")
  it("reads the mode from the account and the machine list", () => {
    expect(allowModeOf({ id: "a", allowFrom: ["*"] }, [])).toBe("anyone")
    expect(allowModeOf({ id: "a" }, ["1"])).toBe("shared")
    expect(allowModeOf({ id: "a" }, [])).toBe("list")
    expect(allowModeOf({ id: "a", allowFrom: [] }, ["1"])).toBe("list")
    expect(allowModeOf(null, ["1"])).toBe("list")
  })
  it("adds a blocked sender by @handle when there is one, else by id", () => {
    expect(blockedEntry({ id: "42", username: "sara_k", at: "" })).toBe("@sara_k")
    expect(blockedEntry({ id: "42", at: "" })).toBe("42")
  })
})
