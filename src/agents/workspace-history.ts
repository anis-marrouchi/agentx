// Workspace history (#3072): every agent workspace is its own git repo, and
// the daemon commits it when one of its agent's runs ends. The commit names
// the agent, the run and its request, so a folder's past can be read back
// with `git log`. Local only: never pushes, never rewrites history.

import { execa } from "execa"
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { askOf } from "@/jobs/headline"
import { JOB_STATE_ASK } from "./run-state"

/** Untracked files above this size are left out of the commit. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024

export const WORKSPACE_GITIGNORE = [
  "# Written by AgentX (workspace history, #3072)",
  "node_modules/",
  ".venv/",
  "venv/",
  "__pycache__/",
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  "*.p12",
  "credentials*.json",
  ".claude/settings.local.json",
  ".agentx/*.sqlite*",
  "*.sqlite",
  "*.sqlite-*",
  "*.log",
  "logs/",
  ".DS_Store",
  "*.mp4",
  "*.mov",
  "*.webm",
  "*.zip",
  "",
].join("\n")

export interface RunEnd {
  agentId: string
  runId?: string
  requestId?: string | null
  headline?: string | null
}

export type HistoryResult =
  | { kind: "committed"; sha: string; files: number; skipped: string[] }
  | { kind: "unchanged" }
  | { kind: "skipped"; reason: string }

const git = (cwd: string, args: string[], env?: Record<string, string>) =>
  execa("git", args, { cwd, reject: false, env })

/** The commit message: one subject line, then the ids on their own lines. */
export function commitMessage(r: RunEnd): string {
  const head = (r.headline ?? "").split("\n")[0].replace(/\s+/g, " ").trim().slice(0, 72)
  const lines = [`agentx: ${r.agentId}${head ? ` — ${head}` : " run"}`, ""]
  lines.push(`Agent: ${r.agentId}`)
  if (r.requestId) lines.push(`Request: ${r.requestId}`)
  if (r.runId) lines.push(`Run: ${r.runId}`)
  return lines.join("\n") + "\n"
}

const PLAN_STEP = /^\[agentx:plan-step [^\]]*\]\n[^\n]*?: "(.+)"\.$/m
const DAEMON_LINE = /^\[(agentx:[^\]]*|Job [a-z]+)\]/

/** What a run was about, for its commit subject (#3098): the plan step's
 *  name, the request's headline, the hand-off's headline, else the first
 *  line of the ask without the daemon's own lines around it. */
export function runHeadline(o: { asked?: string; request?: string | null; delegation?: string | null; jobStateReply?: boolean }): string | null {
  const asked = o.asked ?? ""
  if (o.jobStateReply || asked.startsWith(JOB_STATE_ASK.slice(0, 40))) return "job-state reply"
  const ask = askOf(asked)
  const step = PLAN_STEP.exec(ask)
  if (step) return step[1]
  if (o.request?.trim()) return o.request
  if (o.delegation?.trim()) return o.delegation
  return ask.split("\n").map((l) => l.trim()).find((l) => l && !DAEMON_LINE.test(l)) ?? null
}

/** Where the workspace stands: its own repo, inside another one, or none. */
async function repoState(ws: string): Promise<"own" | "nested" | "none"> {
  const top = await git(ws, ["rev-parse", "--show-toplevel"])
  if (top.exitCode !== 0) return "none"
  try {
    return realpathSync(top.stdout.trim()) === realpathSync(ws) ? "own" : "nested"
  } catch {
    return "nested"
  }
}

/** Make the workspace a repo when it is in none. A workspace inside another
 *  project's repo is that project's, and is left alone. */
export async function ensureWorkspaceRepo(ws: string): Promise<"own" | "nested" | "remote" | "created" | "missing"> {
  if (!existsSync(ws)) return "missing"
  const state = await repoState(ws)
  if (state === "nested") return state
  if (state === "own") {
    // A repo with a remote is a real project (e.g. a live site on main):
    // its history is its team's, so AgentX neither commits nor touches it.
    if ((await git(ws, ["remote"])).stdout.trim()) return "remote"
    await ensureLocalExclude(ws)
    return state
  }
  const init = await git(ws, ["init", "-q"])
  if (init.exitCode !== 0) throw new Error(`git init failed: ${init.stderr.trim()}`)
  const ignore = resolve(ws, ".gitignore")
  if (!existsSync(ignore)) writeFileSync(ignore, WORKSPACE_GITIGNORE)
  return "created"
}

/** A workspace that was a repo already keeps its own .gitignore, which may not
 *  cover secrets or databases. The same patterns go in the repo's local
 *  info/exclude (never committed, never shared), once. */
async function ensureLocalExclude(ws: string): Promise<void> {
  const p = await git(ws, ["rev-parse", "--git-path", "info/exclude"])
  if (p.exitCode !== 0) return
  const file = resolve(ws, p.stdout.trim())
  const now = existsSync(file) ? readFileSync(file, "utf8") : ""
  if (now.includes(WORKSPACE_GITIGNORE.split("\n")[0])) return
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, `${now && !now.endsWith("\n") ? "\n" : ""}${WORKSPACE_GITIGNORE}`)
}

/** Untracked files git would add, minus the ones too big to keep. */
async function untrackedToAdd(ws: string): Promise<{ add: string[]; skipped: string[] }> {
  const out = await git(ws, ["ls-files", "--others", "--exclude-standard", "-z"])
  const add: string[] = []
  const skipped: string[] = []
  for (const f of out.stdout.split("\0").filter(Boolean)) {
    let size = 0
    try { size = statSync(resolve(ws, f)).size } catch { continue }
    ;(size > MAX_FILE_BYTES ? skipped : add).push(f)
  }
  return { add, skipped }
}

/** Commit what the run changed in the workspace. Nothing changed: no commit. */
export async function commitWorkspace(ws: string, run: RunEnd): Promise<HistoryResult> {
  const repo = await ensureWorkspaceRepo(ws)
  if (repo === "missing") return { kind: "skipped", reason: "workspace missing" }
  if (repo === "nested") return { kind: "skipped", reason: "workspace is inside another repo" }
  if (repo === "remote") return { kind: "skipped", reason: "workspace repo has a remote" }

  // No pathspec: newer git (2.56) rejects "." while nothing is tracked yet.
  // The workspace is the repo's top, so the whole tree is the workspace.
  const tracked = await git(ws, ["add", "--update"])
  if (tracked.exitCode !== 0) return { kind: "skipped", reason: `git add failed: ${tracked.stderr.trim()}` }
  const { add, skipped } = await untrackedToAdd(ws)
  for (let i = 0; i < add.length; i += 200) {
    const r = await git(ws, ["add", "--", ...add.slice(i, i + 200)])
    if (r.exitCode !== 0) return { kind: "skipped", reason: `git add failed: ${r.stderr.trim()}` }
  }

  const staged = await git(ws, ["diff", "--cached", "--name-only", "-z"])
  const files = staged.stdout.split("\0").filter(Boolean).length
  if (files === 0) return { kind: "unchanged" }

  const who = { GIT_AUTHOR_NAME: run.agentId, GIT_AUTHOR_EMAIL: `${run.agentId}@agentx.local`,
    GIT_COMMITTER_NAME: "AgentX", GIT_COMMITTER_EMAIL: "agentx@agentx.local" }
  const c = await execa("git", ["commit", "-q", "--no-verify", "--no-gpg-sign", "-F", "-"],
    { cwd: ws, reject: false, env: who, input: commitMessage(run) })
  if (c.exitCode !== 0) return { kind: "skipped", reason: `git commit failed: ${c.stderr.trim()}` }
  const sha = (await git(ws, ["rev-parse", "--short", "HEAD"])).stdout.trim()
  return { kind: "committed", sha, files, skipped }
}

export interface HistoryDeps {
  on: (event: "task:started" | "task:completed", fn: (p: any) => void) => void
  enabled: () => boolean
  workspaceOf: (agentId: string) => string | undefined
  requestOf: (runId: string) => { id: string; headline?: string | null } | null
  /** The headline the sender gave a hand-off this run works on. */
  delegationHeadlineOf?: (runId: string) => string | null | undefined
  log: (msg: string) => void
}

/** Commit an agent's workspace after each of its runs (#3072). Runs on one
 *  workspace are committed one after the other, never at the same time. */
export function attachWorkspaceHistory(d: HistoryDeps): void {
  const asked = new Map<string, { text: string; jobStateReply: boolean }>()
  const queue = new Map<string, Promise<void>>()
  d.on("task:started", (p) => {
    // The full message: the 200-character preview can be all daemon preamble.
    const text = String(p.requestText ?? p.fullMessage ?? p.messagePreview ?? "").slice(0, 4000)
    if (p.taskId && d.enabled()) asked.set(p.taskId, { text, jobStateReply: p.jobStateAsk === true })
  })
  d.on("task:completed", (p) => {
    const said = p.taskId ? asked.get(p.taskId) : undefined
    if (p.taskId) asked.delete(p.taskId)
    if (!d.enabled()) return
    const ws = d.workspaceOf(p.agentId)
    if (!ws) return
    const req = p.taskId ? d.requestOf(p.taskId) : null
    const headline = runHeadline({
      asked: said?.text,
      request: req?.headline,
      delegation: p.taskId ? d.delegationHeadlineOf?.(p.taskId) : null,
      jobStateReply: said?.jobStateReply,
    })
    const run: RunEnd = { agentId: p.agentId, runId: p.taskId, requestId: req?.id ?? null, headline }
    const next = (queue.get(ws) ?? Promise.resolve()).then(async () => {
      const r = await commitWorkspace(ws, run)
      if (r.kind === "committed") {
        d.log(`[history] ${p.agentId}: committed ${r.files} file(s) as ${r.sha}${r.skipped.length ? `, left out ${r.skipped.length} file(s) over 10 MB` : ""}`)
      } else if (r.kind === "skipped" && r.reason !== "workspace is inside another repo") {
        d.log(`[history] ${p.agentId}: not committed (${r.reason})`)
      }
    }).catch((e: any) => d.log(`[history] ${p.agentId}: commit failed: ${e?.message ?? e}`))
    queue.set(ws, next)
    void next.finally(() => { if (queue.get(ws) === next) queue.delete(ws) })
  })
}
