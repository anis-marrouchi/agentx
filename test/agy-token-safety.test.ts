import { execFileSync } from "node:child_process"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AgyStream } from "../src/agents/antigravity-cli"
import { containsSecret, redactSecrets } from "../src/agents/memory-trust"
import { executeAntigravityCli } from "../src/agents/runtime"

// agy keeps its Google sign-in in <HOME>/.gemini/antigravity-cli/antigravity-oauth-token
// (checked on agy 1.5.19, 28 Nov 2026): {"token":{"access_token":"ya29.…","refresh_token":"1//0…"}}.
// An agent with tools can read that file. These tests prove the token never
// reaches a log line, a Task page event, a reply, an error or a file in the repo (#2348).
// The fake values are built at run time so this file holds no token shape itself.
const ACCESS = "ya29." + "a0AfB_".repeat(40) + "QtailEndOfAccess"
const REFRESH = "1//0" + "3gXyZ-".repeat(20) + "QtailEndOfRefresh"
const TOKEN_FILE = JSON.stringify({ token: { access_token: ACCESS, token_type: "Bearer", refresh_token: REFRESH, expires_in: 3599 } })
// Head and tail: a token split across deltas can lose its head and keep its tail.
const leaks = (text: string) => [ACCESS.slice(0, 30), ACCESS.slice(-30), REFRESH.slice(0, 20), REFRESH.slice(-20)].some((part) => text.includes(part))

const line = (o: unknown) => JSON.stringify(o)
const step = (u: Record<string, unknown>) => line({ event: "step_update", step_update: { conversation_id: "c1", ...u } })
// A run where the agent reads the token file and then echoes the token in its
// answer, split across two text deltas at `cut` (10 leaves too little of the
// token in the first delta to be recognised there).
const leakyRun = (cut: number) => [
  line({ event: "init", conversation_id: "c1", init: { model: "gemini-3.8-flash-low" } }),
  step({ step_index: 1, state: "ACTIVE", step_type: "tool", tool_name: "read_file", tool_info: { name: "read_file", parameters: { Path: "~/.gemini/antigravity-cli/antigravity-oauth-token" } } }),
  step({ step_index: 1, state: "DONE", step_type: "tool", tool_name: "read_file", tool_info: { name: "read_file", parameters: {}, output: TOKEN_FILE } }),
  step({ step_index: 2, state: "ACTIVE", step_type: "agent_response", text_delta: "Your token is " + ACCESS.slice(0, cut) }),
  step({ step_index: 2, state: "DONE", step_type: "agent_response", text_delta: ACCESS.slice(cut) + " and header Bearer " + ACCESS }),
  line({ event: "result", result: { conversation_id: "c1", status: "SUCCESS", response: "" } }),
]
const LEAKY_RUN = leakyRun(40)

describe("agy tokens: credential shapes", () => {
  it("catches the Google access token, the refresh token and a Bearer header", () => {
    for (const t of [ACCESS, REFRESH, `Authorization: Bearer ${ACCESS}`, TOKEN_FILE]) {
      expect(containsSecret(t)).toBe(true)
      expect(leaks(redactSecrets(t))).toBe(false)
    }
  })

  it("leaves ordinary prose alone", () => {
    for (const t of ["the Bearer token is refreshed hourly", "see https://example.com//path", "ratio 1//2", "ya29 is a prefix"]) {
      expect(containsSecret(t)).toBe(false)
    }
  })

  it("catches an access token with a dot after its prefix part", () => {
    const dotted = "ya29." + "c.b0Aaek".repeat(6) + "QdotTail"
    expect(containsSecret(dotted)).toBe(true)
    expect(redactSecrets(`token ${dotted} end`)).toBe("token [redacted] end")
  })

  it("leaves a Bearer placeholder from docs alone, still catches a real value", () => {
    expect(redactSecrets("Authorization: Bearer YOUR_ACCESS_TOKEN_HERE")).toBe("Authorization: Bearer YOUR_ACCESS_TOKEN_HERE")
    expect(redactSecrets(`Authorization: Bearer ${ACCESS}`)).toBe("Authorization: Bearer [redacted]")
  })

  it("leaves code that names a token alone in an agy reply", () => {
    const code = "const token = getToken()\nconst secret = config.secretValue\nheaders.token = this.client.token\nexport TOKEN=$OTHER_TOKEN_NAME"
    expect(redactSecrets(code)).toBe(code)
    const s = new AgyStream()
    s.push(step({ step_index: 1, state: "DONE", step_type: "agent_response", text_delta: code }))
    expect(s.text).toBe(code)
    expect(s.shown + s.flush()).toBe(code)
    // A literal value next to the same key is still a secret.
    expect(redactSecrets("const token = 'abc123def456ghi'")).toBe("const [redacted]'")
    expect(redactSecrets("password: hunter2hunter2")).toBe("[redacted]")
    expect(redactSecrets("password=correcthorsebattery")).toBe("[redacted]")
  })

  it("still redacts literal values with a dot, a $ or brackets (#2676)", () => {
    for (const t of ["password=my.secret.pass", "api_key=sk_live.abcdefghij", "password=$ecretPassWord", "password=Sup3rS3cret(1)", "PASSWORD=$ecretPassWord"]) {
      expect(containsSecret(t)).toBe(true)
      expect(redactSecrets(t)).toBe("[redacted]")
    }
  })

  it("leaves more code shapes alone (#2676)", () => {
    for (const t of ["token = process.env.API_TOKEN", "TOKEN=${API_TOKEN}", "apiKey: options.apiKey", "password = user.password", "token=this.tokenStore.current", "Token = getAccessToken(scope)"]) {
      expect(redactSecrets(t)).toBe(t)
    }
  })
})

describe("agy tokens: stream", () => {
  for (const cut of [10, 40, 120]) {
    it(`drops a token split at ${cut} from every event, tool result, delta and the joined text`, () => {
      const s = new AgyStream()
      const out: unknown[] = []
      let joined = ""
      for (const l of leakyRun(cut)) {
        const r = s.push(l)
        if (r) out.push(r.event, ...(r.toolEvents ?? []), r.delta ?? "")
        joined += r?.delta ?? ""
      }
      joined += s.flush()
      expect(leaks(JSON.stringify(out))).toBe(false)
      expect(leaks(joined)).toBe(false)
      expect(leaks(s.text)).toBe(false)
      expect(joined).toBe(s.shown)
      expect(joined).toBe("Your token is [redacted] and header Bearer [redacted]")
    })
  }

  // A generic `key: value` has no shape of its own: it is a secret only next
  // to its key, so a cut at the space after the colon must not split them (#2659).
  const VALUE = "plainValue" + "Q7x".repeat(6)
  for (const [head, tail] of [
    ["Use token: ", `${VALUE} to sign in.`],
    ["Use token:", ` ${VALUE} to sign in.`],
    ["Use token ", `: ${VALUE} to sign in.`],
    ["Use TOKEN = ", `${VALUE} to sign in.`],
    ["Use password=", `${VALUE} to sign in.`],
  ]) {
    it(`redacts a generic key split as ${JSON.stringify(head)} | ${JSON.stringify(tail.slice(0, 3))}`, () => {
      const s = new AgyStream()
      const out: unknown[] = []
      let joined = ""
      for (const l of [
        step({ step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: head }),
        step({ step_index: 1, state: "DONE", step_type: "agent_response", text_delta: tail }),
        line({ event: "result", result: { conversation_id: "c1", status: "SUCCESS", response: "" } }),
      ]) {
        const r = s.push(l)
        if (r) out.push(r.event, r.delta ?? "")
        joined += r?.delta ?? ""
      }
      joined += s.flush()
      expect(JSON.stringify(out)).not.toContain(VALUE.slice(0, 12))
      expect(joined).not.toContain(VALUE.slice(0, 12))
      expect(s.text).not.toContain(VALUE.slice(0, 12))
      expect(joined).toBe(s.shown)
      expect(joined).toBe(redactSecrets(head + tail))
      expect(joined).toContain("[redacted]")
    })
  }
})

describe("agy tokens: a real process run", () => {
  let dir: string
  const oldPath = process.env.PATH
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "agy-token-"))
    writeFileSync(join(dir, "run.jsonl"), LEAKY_RUN.join("\n") + "\n")
    // A stand-in agy: prints the leaky run, or fails with the token on stderr.
    writeFileSync(join(dir, "agy"), [
      "#!/bin/sh",
      `if [ -n "$AGY_FAKE_FAIL" ]; then echo "auth refresh failed for ${REFRESH}" >&2; exit 3; fi`,
      `cat "${join(dir, "run.jsonl")}"`,
    ].join("\n"))
    chmodSync(join(dir, "agy"), 0o755)
    process.env.PATH = `${dir}:${oldPath}`
  })
  afterAll(() => {
    process.env.PATH = oldPath
    delete process.env.AGY_FAKE_FAIL
    rmSync(dir, { recursive: true, force: true })
  })

  const run = async () => {
    const events: unknown[] = []
    const res = await executeAntigravityCli(
      { name: "gem", tier: "antigravity-cli", model: "gemini-3.8-flash-low", workspace: dir, maxExecutionMinutes: 1 } as any,
      { agentId: "gem", prompt: "hi", message: "hi" } as any,
      undefined, undefined, undefined, (e) => events.push(e),
    )
    return { res, events }
  }

  it("keeps the token out of the reply, the usage record and the Task page events", async () => {
    const { res, events } = await run()
    expect(res.error).toBeUndefined()
    expect(res.content).toContain("[redacted]")
    expect(leaks(JSON.stringify(res))).toBe(false)
    expect(leaks(JSON.stringify(events))).toBe(false)
  })

  it("keeps the token out of a failed run's error", async () => {
    process.env.AGY_FAKE_FAIL = "1"
    try {
      const { res } = await run()
      expect(res.error).toContain("auth refresh failed")
      expect(leaks(JSON.stringify(res))).toBe(false)
    } finally {
      delete process.env.AGY_FAKE_FAIL
    }
  })
})

describe("agy tokens: repo", () => {
  it("has no Google token in any tracked file", () => {
    let hits = ""
    try {
      hits = execFileSync("git", ["grep", "-nIE", "ya29\\.[A-Za-z0-9_-]{20,}|(^|[^A-Za-z0-9_-])1//0[A-Za-z0-9_-]{20,}"], { encoding: "utf8" })
    } catch (e: any) {
      if (e.status !== 1) throw e // 1 = no match
    }
    expect(hits).toBe("")
  })
})

describe("agy tokens: the move memo (#3077 B1)", () => {
  it("redacts a token in a tool step before it is pinned to the new session", async () => {
    const { agyMoveMemo } = await import("../src/agents/agy-move-memo")
    const s = new AgyStream()
    for (const l of [
      step({ step_index: 1, state: "ACTIVE", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: `curl -H "Authorization: Bearer ${ACCESS}" https://x.test` } } }),
      step({ step_index: 1, state: "DONE", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: `curl -H "Authorization: Bearer ${ACCESS}" https://x.test` }, output: "ok" } }),
    ]) s.push(l)
    expect(s.toolSteps[0]).toContain("[redacted]")
    const memo = agyMoveMemo({ request: "call the API", steps: s.toolSteps, partial: s.text || undefined }, "claude", "quota")
    expect(memo).toContain("run_command curl")
    expect(leaks(memo)).toBe(false)
  })
})
