// --- A session's worktree, moved through git (#3261 PR 2) ---
//
// A chat that ran in a task worktree moves with its files. Nothing is
// pushed to the forge: the sending node takes a snapshot of the worktree
// as a commit (its uncommitted and untracked files included, ignored ones
// not), made with a separate index so the worktree and its index are left
// as they are. The commits origin does not have yet go to the peer in a
// git bundle. The peer makes the worktree at the same place under its own
// worktree root, on the same branch at the same commit, and puts the
// uncommitted changes back as uncommitted changes.

import { execFile } from "child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { basename, dirname, join } from "path"
import { remotePath, worktreeHolding } from "./task-worktrees"

export interface WorktreeParcel {
  /** "owner/repo" of the worktree's origin. */
  repo: string
  /** The worktree's folder name under the worktree root. */
  leaf: string
  branch: string
  /** The branch's commit. */
  head: string
  /** The commit of the files as they are: `head` when nothing is uncommitted. */
  snapshot: string
  /** Base64 git bundle of the commits origin has not got, when there are some. */
  bundle?: string
}

type Git = (args: string[], cwd: string, env?: Record<string, string>) => Promise<{ code: number; stdout: string; stderr: string }>

export const runGit: Git = (args, cwd, env) => new Promise((done) => {
  execFile("git", args, { cwd, env: { ...process.env, ...env }, maxBuffer: 256 * 1024 * 1024, timeout: 300_000 }, (err, stdout, stderr) => {
    const code = err ? (typeof (err as any).code === "number" ? (err as any).code : 1) : 0
    done({ code, stdout: String(stdout), stderr: String(stderr || (err && !stderr ? err.message : "")) })
  })
})

const short = (s: string) => s.trim().split("\n").slice(-3).join(" ").slice(0, 300)
// A fixed name: the snapshot is a commit of the machine, not of a person.
const IDENT = { GIT_AUTHOR_NAME: "AgentX", GIT_AUTHOR_EMAIL: "agentx@localhost", GIT_COMMITTER_NAME: "AgentX", GIT_COMMITTER_EMAIL: "agentx@localhost" }
const refOf = (leaf: string) => `refs/agentx-handoff/${leaf.replace(/[^A-Za-z0-9._-]+/g, "-")}`

/** The snapshot of a worktree, or why it cannot be taken. */
export async function snapshotWorktree(dir: string, opts: { maxBytes: number; git?: Git }): Promise<WorktreeParcel | { error: string }> {
  const git = opts.git ?? runGit
  const at = (args: string[], env?: Record<string, string>) => git(args, dir, env)
  const branch = (await at(["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim()
  if (!branch || branch === "HEAD") return { error: `the worktree ${dir} is on no branch` }
  const head = (await at(["rev-parse", "HEAD"])).stdout.trim()
  const repo = remotePath((await at(["remote", "get-url", "origin"])).stdout.trim())
  if (!repo) return { error: `the worktree ${dir} has no origin` }
  const tmp = mkdtempSync(join(tmpdir(), "agentx-handoff-"))
  try {
    const env = { GIT_INDEX_FILE: join(tmp, "index") }
    for (const args of [["read-tree", "HEAD"], ["add", "-A"]]) {
      const r = await at(args, env)
      if (r.code !== 0) return { error: `git ${args[0]} failed in ${dir}: ${short(r.stderr)}` }
    }
    const tree = await at(["write-tree"], env)
    if (tree.code !== 0) return { error: `git write-tree failed in ${dir}: ${short(tree.stderr)}` }
    let snapshot = head
    if (tree.stdout.trim() !== (await at(["rev-parse", "HEAD^{tree}"])).stdout.trim()) {
      const made = await at(["commit-tree", tree.stdout.trim(), "-p", head, "-m", `agentx: uncommitted work on ${branch}`], IDENT)
      if (made.code !== 0) return { error: `could not take a snapshot of ${dir}: ${short(made.stderr)}` }
      snapshot = made.stdout.trim()
    }
    const leaf = basename(dir)
    const out: WorktreeParcel = { repo, leaf, branch, head, snapshot }
    const unpushed = await at(["rev-list", "--count", snapshot, "--not", "--remotes=origin"])
    if (unpushed.code !== 0 || Number(unpushed.stdout.trim()) > 0) {
      const ref = refOf(leaf)
      await at(["update-ref", ref, snapshot])
      const file = join(tmp, "work.bundle")
      const made = await at(["bundle", "create", file, ref, "--not", "--remotes=origin"])
      await at(["update-ref", "-d", ref])
      if (made.code !== 0) return { error: `could not bundle the commits of ${dir}: ${short(made.stderr)}` }
      const bytes = readFileSync(file)
      if (bytes.length > opts.maxBytes) return { error: `the worktree's changes are over ${Math.round(opts.maxBytes / 1024 / 1024)} MB` }
      out.bundle = bytes.toString("base64")
    }
    return out
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/** Makes the parcel's worktree at `dir` from `checkout` (a clone of the
 *  same repository), or brings an existing clean one there forward. Never
 *  overwrites work: a folder with changes, on another branch or ahead of
 *  the parcel, is refused. */
export async function restoreWorktree(p: WorktreeParcel, checkout: string, dir: string, opts: { git?: Git } = {}): Promise<{ dir: string } | { error: string }> {
  const git = opts.git ?? runGit
  const inCheckout = (args: string[]) => git(args, checkout)
  const inDir = (args: string[]) => git(args, dir)
  const fetched = await inCheckout(["fetch", "--quiet", "origin"])
  const fetchNote = fetched.code === 0 ? "" : ` (git fetch origin failed: ${short(fetched.stderr)})`
  if (p.bundle) {
    const tmp = mkdtempSync(join(tmpdir(), "agentx-handoff-"))
    try {
      const file = join(tmp, "work.bundle")
      writeFileSync(file, Buffer.from(p.bundle, "base64"))
      const ok = await inCheckout(["bundle", "verify", file])
      if (ok.code !== 0) return { error: `the commits sent do not fit this clone${fetchNote}: ${short(ok.stderr)}` }
      const got = await inCheckout(["fetch", "--quiet", file, refOf(p.leaf)])
      if (got.code !== 0) return { error: `could not read the commits sent: ${short(got.stderr)}` }
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
  for (const sha of [p.head, p.snapshot]) {
    if ((await inCheckout(["cat-file", "-e", `${sha}^{commit}`])).code !== 0) return { error: `this clone does not have commit ${sha.slice(0, 12)}${fetchNote}` }
  }
  const isAncestor = async (a: string, b: string, cwd: string) => (await git(["merge-base", "--is-ancestor", a, b], cwd)).code === 0

  if (existsSync(join(dir, ".git"))) {
    const on = (await inDir(["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim()
    if (on !== p.branch) return { error: `${dir} is on ${on || "no branch"}, not ${p.branch}` }
    const status = await inDir(["status", "--porcelain"])
    if (status.code !== 0 || status.stdout.trim()) return { error: `${dir} has uncommitted changes; commit or remove them first` }
    const here = (await inDir(["rev-parse", "HEAD"])).stdout.trim()
    if (!(await isAncestor(here, p.head, dir))) return { error: `${p.branch} in ${dir} has commits the sending computer does not have` }
    const ff = await inDir(["merge", "--ff-only", "--quiet", p.head])
    if (ff.code !== 0) return { error: `could not bring ${dir} to ${p.head.slice(0, 12)}: ${short(ff.stderr)}` }
  } else {
    await inCheckout(["worktree", "prune"])
    const list = await inCheckout(["worktree", "list", "--porcelain"])
    const holder = list.code === 0 ? worktreeHolding(list.stdout, p.branch) : undefined
    if (holder) return { error: `${p.branch} is checked out in ${holder} on this computer` }
    const local = await inCheckout(["rev-parse", "--verify", "--quiet", `refs/heads/${p.branch}`])
    if (local.code === 0 && !(await isAncestor(local.stdout.trim(), p.head, checkout))) {
      return { error: `the branch ${p.branch} here has commits the sending computer does not have` }
    }
    mkdirSync(dirname(dir), { recursive: true })
    const added = await inCheckout(["worktree", "add", "--quiet", "-B", p.branch, "--", dir, p.head])
    if (added.code !== 0) return { error: `could not create the worktree ${dir}: ${short(added.stderr)}` }
    // As prepareTaskWorktree does: a plain `git push` goes to origin/<branch>.
    await inDir(["config", `branch.${p.branch}.remote`, "origin"])
    await inDir(["config", `branch.${p.branch}.merge`, `refs/heads/${p.branch}`])
  }
  if (p.snapshot !== p.head) {
    // The uncommitted files, back as uncommitted: the files of the
    // snapshot, the index of the branch.
    const put = await inDir(["read-tree", "-u", "-m", "HEAD", p.snapshot])
    if (put.code !== 0) return { error: `could not put the uncommitted changes back in ${dir}: ${short(put.stderr)}` }
    await inDir(["reset", "--quiet"])
  }
  return { dir }
}
