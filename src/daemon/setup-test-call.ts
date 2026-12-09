import { execFile } from "child_process"
import { readFileSync } from "fs"
import { homedir, tmpdir } from "os"
import { join, resolve } from "path"
import { findBinary } from "@/voice/transcribe"
import { codexAuthHasLogin, codexCredentialsStore } from "@/agents/codex-login"
import { readDotenv } from "@/utils/dotenv"
import type { SetupEngine, TestResult } from "./setup-flow"

// --- Step 1's real test request (#2143, CX first-run test #2640) ---
//
// The wizard showed ✓ "connected" when a CLI was only installed. Now one
// short request goes to the account before the ✓, the same way the agent
// will call it:
//
//   claude-code  `claude -p "Reply with OK." --output-format json`; the
//                account is named from `claude auth status`
//   codex-cli    `codex exec --skip-git-repo-check … "Reply with OK."`
//   api-key      GET api.anthropic.com/v1/models with the saved key (no
//                tokens spent; a wrong key answers 401)
//
// A passing result is kept 10 minutes so reloading the page does not spend
// another request; a failure is never kept. Nothing here logs a key.

const PROMPT = "Reply with the single word OK."
const CLI_TIMEOUT_MS = 90_000
const OK_TTL_MS = 10 * 60_000
// Only names the account after the test passed: never worth a second 90 s.
const AUTH_STATUS_TIMEOUT_MS = 15_000

function run(bin: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs = CLI_TIMEOUT_MS): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) => {
    const child = execFile(bin, args, { cwd: tmpdir(), env, timeout: timeoutMs, maxBuffer: 1 << 20, encoding: "utf-8" }, (err: any, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0
      const timedOut = err?.killed ? `It did not answer within ${timeoutMs / 1000} s.` : ""
      done({ code, stdout: String(stdout || ""), stderr: timedOut || String(stderr || "") })
    })
    // Nothing is typed into the CLI: an open stdin can keep it waiting.
    child.stdin?.end()
  })
}

/** Who Claude Code is signed in as, from `claude auth status` JSON. */
export function claudeAccountName(statusJson: string): string | undefined {
  try {
    const v = JSON.parse(statusJson)
    if (!v?.loggedIn) return undefined
    const plan = typeof v.subscriptionType === "string" && v.subscriptionType ? `${v.subscriptionType} plan` : ""
    const who = typeof v.email === "string" && v.email ? `signed in as ${v.email}` : "signed in"
    return plan ? `${who}, ${plan}` : who
  } catch { return undefined }
}

/** A `claude -p --output-format json` result as a test result. */
export function parseClaudeTest(code: number, stdout: string, stderr: string): TestResult {
  try {
    const v = JSON.parse(stdout.trim().split("\n").pop() || "")
    if (v?.is_error) return { ok: false, error: String(v.result || v.error || "Claude Code returned an error.") }
    if (typeof v?.result === "string") return { ok: true }
  } catch { /* not JSON: fall through */ }
  if (code === 0 && stdout.trim()) return { ok: true }
  return { ok: false, error: (stderr || stdout).trim() || `Claude Code exited with code ${code}.` }
}

/** Whether the default Codex folder holds a login: true, false, or null
 *  (keyring store, unreadable). Codex prints its status to stderr only. */
export function codexSignedIn(home = process.env.CODEX_HOME || join(homedir(), ".codex")): boolean | null {
  let config = ""
  try { config = readFileSync(join(home, "config.toml"), "utf8") } catch { /* none */ }
  const store = codexCredentialsStore(config)
  if (store && store !== "file") return null
  try { return codexAuthHasLogin(readFileSync(join(home, "auth.json"), "utf8")) } catch (e: any) { return e?.code === "ENOENT" ? false : null }
}

export function setupTestCall(dir: string, deps: { fetch?: typeof fetch; now?: () => number } = {}) {
  const passed = new Map<SetupEngine, { at: number; result: TestResult }>()
  const now = deps.now ?? Date.now
  const http = deps.fetch ?? fetch

  async function once(engine: SetupEngine): Promise<TestResult> {
    const env = { ...process.env }
    if (engine === "claude-code") {
      const bin = findBinary("claude")
      if (!bin) return { ok: false, error: "spawn claude ENOENT" }
      const t = await run(bin, ["-p", PROMPT, "--output-format", "json"], env)
      const r = parseClaudeTest(t.code, t.stdout, t.stderr)
      if (!r.ok) return r
      const status = await run(bin, ["auth", "status"], env, AUTH_STATUS_TIMEOUT_MS)
      return { ok: true, account: claudeAccountName(status.stdout) }
    }
    if (engine === "codex-cli") {
      const bin = findBinary("codex")
      if (!bin) return { ok: false, error: "spawn codex ENOENT" }
      const r = await run(bin, ["exec", "--skip-git-repo-check", "--color", "never", "--sandbox", "read-only", PROMPT], env)
      return r.code === 0 ? { ok: true } : { ok: false, error: r.stderr.trim().split("\n").slice(-3).join(" ") || `Codex exited with code ${r.code}.` }
    }
    if (engine === "api-key") {
      const key = process.env.ANTHROPIC_API_KEY || readDotenv(resolve(dir, ".env")).ANTHROPIC_API_KEY
      if (!key) return { ok: false, error: "no api key" }
      try {
        const res = await http("https://api.anthropic.com/v1/models?limit=1", {
          headers: { "x-api-key": key, "anthropic-version": "2023-06-01" }, signal: AbortSignal.timeout(15_000),
        })
        if (res.ok) return { ok: true, account: "Anthropic API key" }
        const body: any = await res.json().catch(() => ({}))
        return { ok: false, error: `HTTP ${res.status} ${body?.error?.type || ""} ${body?.error?.message || ""}`.trim() }
      } catch (e: any) {
        return { ok: false, error: `could not reach api.anthropic.com (${e?.message || e})` }
      }
    }
    return { ok: false, error: "This engine cannot be tested from setup." }
  }

  // One request per account at a time: a reload, a second tab or the
  // page's own check during a slow test joins the one already running
  // instead of starting another CLI (#2143, step 1 waited for minutes).
  const running = new Map<SetupEngine, Promise<TestResult>>()
  const fresh = (engine: SetupEngine): TestResult | undefined => {
    const hit = passed.get(engine)
    return hit && now() - hit.at < OK_TTL_MS ? hit.result : undefined
  }

  return {
    testCall: (engine: SetupEngine): Promise<TestResult> => {
      const hit = fresh(engine)
      if (hit) return Promise.resolve(hit)
      const inFlight = running.get(engine)
      if (inFlight) return inFlight
      const p = once(engine).then((result) => {
        if (result.ok) passed.set(engine, { at: now(), result })
        else passed.delete(engine)
        return result
      }).finally(() => { if (running.get(engine) === p) running.delete(engine) })
      running.set(engine, p)
      return p
    },
    /** A pass still kept, without sending anything (GET /api/setup/state). */
    passedTest: fresh,
    forgetTests: () => { passed.clear(); running.clear() },
  }
}

const byDir = new Map<string, ReturnType<typeof setupTestCall>>()
/** One tester per folder for the dashboard's life: the dashboard builds
 *  the setup deps per request, and the 10-minute pass must outlive that. */
export function setupTestCallFor(dir: string): ReturnType<typeof setupTestCall> {
  let t = byDir.get(dir)
  if (!t) { t = setupTestCall(dir); byDir.set(dir, t) }
  return t
}
