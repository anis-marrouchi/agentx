import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { listAccounts } from "../src/daemon/setup-accounts"
import { plainError, testModel, type SetupEnv } from "../src/daemon/setup-flow"
import { renderSetupPage } from "../src/daemon/ui/pages/setup"

// CX first-run test (#2640) blockers #2743 and #2744: step 1 lists every
// account found, by name, and never shows a signed-out one as ready; the
// first task's failure names the account and is said once.

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "agentx-setup-accounts-")) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

function env(over: Partial<SetupEnv> = {}): SetupEnv {
  return { dir, env: {}, hasBinary: () => false, cliLoggedIn: () => null, ...over }
}
const both = { hasBinary: (b: string) => b === "claude" || b === "codex" }

describe("step 1 lists every account found (#2743)", () => {
  it("names each account; a CLI that says it is signed out is 'not signed in'; a missing CLI is left out", () => {
    writeFileSync(join(dir, ".env"), "ANTHROPIC_API_KEY=sk-ant-x\n")
    const rows = listAccounts(env({ ...both, cliLoggedIn: (b) => (b === "codex" ? false : null) }))
    expect(rows).toEqual([
      { engine: "claude-code", name: "Claude Code", state: "found" },
      { engine: "api-key", name: "Anthropic API key", state: "found" },
      { engine: "codex-cli", name: "Codex CLI", state: "not-signed-in" },
    ])
    rmSync(join(dir, ".env"))
    expect(listAccounts(env())).toEqual([])
  })

  it("testModel says which accounts answered and which did not, and the signed-out Codex is never tried", async () => {
    const tried: string[] = []
    const m = await testModel(env({
      ...both,
      cliLoggedIn: (b) => (b === "codex" ? false : true),
      testCall: async (e) => { tried.push(e); return { ok: false, error: "Not logged in · Please run /login" } },
    }))
    expect(tried).toEqual(["claude-code"])
    expect(m).toMatchObject({ ready: false, tested: false })
    expect(m.switchTo).toBeUndefined()
    expect(m.accounts).toEqual([
      { engine: "claude-code", name: "Claude Code", state: "failed" },
      { engine: "codex-cli", name: "Codex CLI", state: "not-signed-in" },
    ])
  })

  it("an account that answered is shown with who answered", async () => {
    const m = await testModel(env({ hasBinary: (b) => b === "claude", cliLoggedIn: () => true, testCall: async () => ({ ok: true, account: "a@b.c" }) }))
    expect(m.accounts).toEqual([{ engine: "claude-code", name: "Claude Code", state: "answered", account: "a@b.c" }])
  })

  it("the page paints the list and offers no button for a signed-out account", () => {
    const html = renderSetupPage({ configExists: false, agentCount: 0, channelCount: 0 })
    expect(html).toContain('id="m-accounts"')
    expect(html).toContain("paintAccounts(m.accounts)")
    expect(html).toContain("'not-signed-in': 'not signed in'")
  })

  it("Save key sits beside Check again, still submits the key form and leaves with it", () => {
    const html = renderSetupPage({ configExists: false, agentCount: 0, channelCount: 0 })
    const row = html.match(/<div class="sw-actions">[\s\S]*?<\/div>/)?.[0] || ""
    expect(row).toMatch(/type="submit"[^>]*id="m-key-save"[^>]*form="m-key"/)
    expect(row).toContain('id="m-check"')
    expect(html).toContain(".sw-key[hidden] + .sw-actions .sw-key-save { display: none; }")
  })
})

describe("the first task's failure (#2744)", () => {
  it("names the account that refused", () => {
    expect(plainError("401 Unauthorized", "claude-code")).toMatch(/^The model account \(Claude Code\) refused the request/)
    expect(plainError("authentication_error: invalid x-api-key", "api-key")).toMatch(/\(Anthropic API key\)/)
    expect(plainError("401 Unauthorized")).toMatch(/^The model account refused/)
    expect(plainError("401 Unauthorized", "other")).toMatch(/^The model account refused/)
  })

  it("the live answer leaves out the retries' [error] lines, so the error is said once", () => {
    const html = renderSetupPage({ configExists: false, agentCount: 0, channelCount: 0 })
    const src = html.match(/function withoutErrors\(t\) \{[\s\S]*?\n  \}/)?.[0]
    expect(src).toBeTruthy()
    const withoutErrors = new Function(`${src}; return withoutErrors`)() as (t: string) => string
    const ten = Array.from({ length: 10 }, () => "[error] [object Object]\n").join("")
    expect(withoutErrors(ten).trim()).toBe("")
    expect(withoutErrors("Hello\n[error] retry\nthere\n")).toBe("Hello\nthere\n")
    expect(withoutErrors("← [error] tool failed\n")).toBe("← [error] tool failed\n")
  })
})
