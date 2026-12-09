import { describe, it, expect, afterEach } from "vitest"
import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { claudeAccountName, codexSignedIn, parseClaudeTest, setupTestCall } from "../src/daemon/setup-test-call"
import { eventErrorText } from "../src/agents/registry"
import { friendlyModelError } from "../src/agents/error-map"

// Step 1's real test request (#2143, CX first-run test #2640): read the
// CLIs' answers, name the account, keep a pass 10 minutes, never a failure.

const dirs: string[] = []
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "agentx-setup-test-")); dirs.push(d); return d }
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }) })

describe("reading the CLIs", () => {
  it("names the Claude account from auth status, never when signed out", () => {
    expect(claudeAccountName(JSON.stringify({ loggedIn: true, email: "a@b.c", subscriptionType: "max" }))).toBe("signed in as a@b.c, max plan")
    expect(claudeAccountName(JSON.stringify({ loggedIn: true }))).toBe("signed in")
    expect(claudeAccountName(JSON.stringify({ loggedIn: false, email: "a@b.c" }))).toBeUndefined()
    expect(claudeAccountName("not json")).toBeUndefined()
  })

  it("reads a claude -p result: an is_error result is a failure with its words", () => {
    expect(parseClaudeTest(0, JSON.stringify({ type: "result", is_error: false, result: "OK" }), "")).toEqual({ ok: true })
    expect(parseClaudeTest(1, JSON.stringify({ is_error: true, result: "Invalid API key · Please run /login" }), "")).toEqual({ ok: false, error: "Invalid API key · Please run /login" })
    expect(parseClaudeTest(1, "", "boom")).toEqual({ ok: false, error: "boom" })
  })

  it("reads Codex's login from its folder: missing = signed out, keyring = unknown", () => {
    const d = tmp()
    expect(codexSignedIn(d)).toBe(false)
    writeFileSync(join(d, "auth.json"), JSON.stringify({ tokens: { access_token: "x" } }))
    expect(codexSignedIn(d)).toBe(true)
    writeFileSync(join(d, "config.toml"), 'cli_auth_credentials_store = "keyring"\n')
    expect(codexSignedIn(d)).toBeNull()
  })
})

describe("the API-key test", () => {
  it("passes on 200, says 401 plainly, keeps a pass and forgets a failure", async () => {
    const d = tmp()
    writeFileSync(join(d, ".env"), "ANTHROPIC_API_KEY=sk-ant-x\n")
    const saved = process.env.ANTHROPIC_API_KEY
    delete process.env.ANTHROPIC_API_KEY
    try {
      let status = 401, calls = 0
      const fake = (async () => { calls++; return new Response(JSON.stringify({ error: { type: "authentication_error", message: "invalid x-api-key" } }), { status }) }) as unknown as typeof fetch
      const t = setupTestCall(d, { fetch: fake })
      const bad = await t.testCall("api-key")
      expect(bad).toMatchObject({ ok: false })
      expect(bad.error).toMatch(/401 authentication_error/)
      status = 200
      expect(await t.testCall("api-key")).toEqual({ ok: true, account: "Anthropic API key" })
      expect(await t.testCall("api-key")).toEqual({ ok: true, account: "Anthropic API key" })
      expect(calls).toBe(2)
      t.forgetTests()
      await t.testCall("api-key")
      expect(calls).toBe(3)
    } finally { if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved }
  })

  it("a second ask during a slow test joins it, and the pass can be read without a request (#2143 step 1)", async () => {
    const d = tmp()
    writeFileSync(join(d, ".env"), "ANTHROPIC_API_KEY=sk-ant-x\n")
    const saved = process.env.ANTHROPIC_API_KEY
    delete process.env.ANTHROPIC_API_KEY
    try {
      let calls = 0, answer!: () => void
      const fake = (() => { calls++; return new Promise<Response>((ok) => { answer = () => ok(new Response("{}", { status: 200 })) }) }) as unknown as typeof fetch
      const t = setupTestCall(d, { fetch: fake })
      const first = t.testCall("api-key")
      const second = t.testCall("api-key")
      await new Promise((r) => setTimeout(r, 0))
      expect(t.passedTest("api-key")).toBeUndefined()
      answer()
      expect(await first).toEqual({ ok: true, account: "Anthropic API key" })
      expect(await second).toEqual({ ok: true, account: "Anthropic API key" })
      expect(calls).toBe(1)
      expect(t.passedTest("api-key")).toEqual({ ok: true, account: "Anthropic API key" })
    } finally { if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved }
  })
})

describe("errors the Hub and the wizard show (CX: [object Object], raw 401 + cf-ray)", () => {
  it("takes the words out of an error event whose error is an object", () => {
    expect(eventErrorText({ type: "turn.failed", error: { message: "unexpected status 401 Unauthorized" } })).toBe("unexpected status 401 Unauthorized")
    expect(eventErrorText({ type: "error", message: "stream closed" })).toBe("stream closed")
    expect(eventErrorText({ type: "error", error: { error: { message: "deep" } } })).toBe("deep")
    expect(eventErrorText({ type: "error" })).toBe('{"type":"error"}')
  })

  it("a bare 401 from Codex is an account error with the fix, without the cf-ray", () => {
    const f = friendlyModelError("exceeded retry limit, last status: 401 Unauthorized, request id: abc123, cf-ray: 9a8b7c-MRS")
    expect(f.kind).toBe("auth")
    expect(f.message + (f.fix || "")).not.toMatch(/cf-ray|abc123/)
    expect(f.fix).toMatch(/codex login/)
  })

  it("an unknown error drops request ids and cf-ray", () => {
    expect(friendlyModelError("something odd happened, cf-ray: 123-AMS").message).toBe("something odd happened")
  })
})
