import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { execFileSync } from "child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { dirname, join } from "path"

// A chat's session moves with its task worktree, is staged on a peer after
// each turn, and runs on one node only (#3261 PR 2).

import {
  LEASE_MS, NotSentError, buildParcel, leaseOf, moveOf, moveSession, readLease, receiveSession, releaseSession, runGate, stageAfterTurn, stageSession, takeSession, transcriptPath,
  type PeerPost, type ReceiveDeps, type StageDeps,
} from "../src/agents/session-moves"
import { restoreWorktree, snapshotWorktree } from "../src/agents/session-worktree"

const ID = "0f8b7c1e-2222-4333-8444-555566667777"
const CHAT = { agentId: "coder", channel: "github", chatId: "acme/api#9" }
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf-8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim()

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "agentx-handoff-")) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

/** An origin with one commit on main, and a clone of it per node. */
function repos() {
  const origin = join(dir, "forge", "acme", "api.git")
  mkdirSync(origin, { recursive: true })
  git(origin, "init", "--bare", "-q", "-b", "main")
  const seed = join(dir, "seed")
  git(dir, "clone", "-q", origin, seed)
  writeFileSync(join(seed, "a.txt"), "one\n")
  git(seed, "add", ".")
  git(seed, "commit", "-qm", "first")
  git(seed, "push", "-q", "origin", "main")
  const clone = (name: string) => {
    const c = join(dir, name, "api")
    mkdirSync(dirname(c), { recursive: true })
    // A URL, not a path: a worktree's repository is read from its origin's URL.
    git(dir, "clone", "-q", `file://localhost${origin}`, c)
    return c
  }
  return { origin, mac: clone("mac"), server: clone("server") }
}

/** A task worktree on the mac with a commit not pushed, a changed file and a new one. */
function workInWorktree(checkout: string): string {
  const wt = join(dirname(checkout), ".agentx-worktrees", "api", "issue-9")
  git(checkout, "worktree", "add", "-q", "-b", "agentx/issue-9", wt, "origin/main")
  writeFileSync(join(wt, "b.txt"), "committed\n")
  git(wt, "add", ".")
  git(wt, "commit", "-qm", "work")
  writeFileSync(join(wt, "a.txt"), "changed\n")
  writeFileSync(join(wt, "new.txt"), "untracked\n")
  return wt
}

describe("a worktree moved through git", () => {
  it("arrives on the same branch and commit, with its uncommitted files still uncommitted", async () => {
    const { mac, server } = repos()
    const wt = workInWorktree(mac)
    const before = git(wt, "status", "--porcelain")
    const parcel = await snapshotWorktree(wt, { maxBytes: 10_000_000 })
    if ("error" in parcel) throw new Error(parcel.error)
    expect(parcel.repo).toMatch(/acme\/api$/)
    expect(parcel).toMatchObject({ leaf: "issue-9", branch: "agentx/issue-9", head: git(wt, "rev-parse", "HEAD") })
    expect(parcel.snapshot).not.toBe(parcel.head)
    expect(parcel.bundle).toBeTruthy()
    // The sending worktree is left as it was.
    expect(git(wt, "status", "--porcelain")).toBe(before)

    const there = join(dirname(server), ".agentx-worktrees", "api", "issue-9")
    expect(await restoreWorktree(parcel, server, there)).toEqual({ dir: there })
    expect(git(there, "rev-parse", "--abbrev-ref", "HEAD")).toBe("agentx/issue-9")
    expect(git(there, "rev-parse", "HEAD")).toBe(parcel.head)
    expect(readFileSync(join(there, "a.txt"), "utf-8")).toBe("changed\n")
    expect(readFileSync(join(there, "new.txt"), "utf-8")).toBe("untracked\n")
    // Changed, not staged; new, not tracked: as on the sending computer.
    expect(git(there, "diff", "--cached", "--name-only")).toBe("")
    expect(git(there, "diff", "--name-only")).toBe("a.txt")
    expect(git(there, "ls-files", "--others", "--exclude-standard")).toBe("new.txt")
  })

  it("sends no bundle when origin has every commit and nothing is uncommitted", async () => {
    const { mac } = repos()
    const wt = join(dirname(mac), "wt")
    git(mac, "worktree", "add", "-q", "-b", "agentx/issue-3", wt, "origin/main")
    git(wt, "push", "-q", "origin", "agentx/issue-3")
    const parcel = await snapshotWorktree(wt, { maxBytes: 10_000_000 })
    expect(parcel).toMatchObject({ snapshot: (parcel as any).head })
    expect((parcel as any).bundle).toBeUndefined()
  })

  it("never overwrites a folder that has work of its own", async () => {
    const { mac, server } = repos()
    const parcel = await snapshotWorktree(workInWorktree(mac), { maxBytes: 10_000_000 })
    if ("error" in parcel) throw new Error(parcel.error)
    const there = join(dirname(server), "wt")
    git(server, "worktree", "add", "-q", "-b", "agentx/issue-9", there, "origin/main")
    writeFileSync(join(there, "mine.txt"), "keep me\n")
    expect(await restoreWorktree(parcel, server, there)).toEqual({ error: expect.stringMatching(/uncommitted changes/) })
    expect(readFileSync(join(there, "mine.txt"), "utf-8")).toBe("keep me\n")
  })
})

/** Two nodes, mac and server, wired as the daemon wires them. */
function mesh(opts: { worktree?: boolean } = {}) {
  const { mac, server } = repos()
  const wt = opts.worktree ? workInWorktree(mac) : undefined
  const node = (name: string, checkout: string) => {
    const root = join(dir, name), claude = join(root, "claude")
    const adopted: unknown[][] = []
    const receive: ReceiveDeps = {
      root, self: name, agent: () => ({ tier: "claude-code", workspace: checkout }), claudeDir: () => claude, busy: () => false,
      adopt: (...a) => { adopted.push(a) },
      restore: (_agent, p) => restoreWorktree(p, checkout, join(dirname(checkout), ".agentx-worktrees", "api", p.leaf)),
    }
    return { root, claude, checkout, adopted, receive }
  }
  const m = node("mac", mac), s = node("server", server)
  const transcript = `{"type":"user","cwd":${JSON.stringify(wt ?? mac)}}\n{"type":"assistant"}\n`
  const file = transcriptPath(m.claude, wt ?? mac, ID)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, transcript)
  let serverUp = true, serverKnownDown = false
  const post: PeerPost = async (_node, path, body) => {
    if (serverKnownDown) throw new NotSentError("it cannot be reached now")
    if (!serverUp) throw new Error("the request timed out")
    if (path === "/sessions/receive") return receiveSession({ ...body }, s.receive)
    if (path === "/sessions/stage") return stageSession({ ...body }, s.receive)
    if (path === "/sessions/lease") return readLease(body, s.root)
    if (path === "/sessions/release") return releaseSession(body, { root: s.root, self: "server", busy: () => false })
    return { status: 404, body: {} }
  }
  let now = Date.now()
  const deps: StageDeps = {
    root: m.root, self: "mac", post, agent: m.receive.agent, claudeDir: () => m.claude, busy: () => false,
    session: () => ({ sessionId: ID }),
    snapshot: (d) => snapshotWorktree(d, { maxBytes: 10_000_000 }),
    now: () => now,
  }
  const gate = () => runGate(CHAT, { root: m.root, self: "mac", post, now: () => now })
  // The server's view of the mac: asleep (the owner takes the chat because
  // it is), so only the lease stands in the way.
  const take = () => takeSession({ agent: CHAT.agentId, channel: CHAT.channel, chatId: CHAT.chatId }, {
    ...s.receive, reachable: () => false, now: () => now,
  })
  return {
    mac: m, server: s, wt, deps, gate, take,
    serverDown: () => { serverUp = false },
    serverUpAgain: () => { serverUp = true; serverKnownDown = false },
    serverKnownDown: () => { serverKnownDown = true },
    later: (ms: number) => { now += ms },
  }
}

describe("a chat that ran in a task worktree", () => {
  it("moves with its worktree, and its transcript lands in that folder", async () => {
    const n = mesh({ worktree: true })
    const r = await moveSession({ agent: "coder", channel: "github", chatId: "acme/api#9", to: "server" }, n.deps)
    expect(r).toEqual({ status: 200, body: { runsOn: "server", worktree: "agentx/issue-9" } })
    const there = join(dirname(n.server.checkout), ".agentx-worktrees", "api", "issue-9")
    expect(readFileSync(join(there, "new.txt"), "utf-8")).toBe("untracked\n")
    expect(existsSync(transcriptPath(n.server.claude, there, ID))).toBe(true)
    expect(leaseOf("coder", "github", "acme/api#9", n.server.root)?.holder).toBe("server")
  })
})

describe("staging and the lease", () => {
  it("stages after each turn; the peer holds the copy and names this node as the one that runs it", async () => {
    const n = mesh({ worktree: true })
    await stageAfterTurn("server", CHAT, n.deps)
    expect(leaseOf("coder", "github", "acme/api#9", n.server.root)).toMatchObject({ holder: "mac", fence: 1 })
    expect(n.server.adopted).toEqual([])
    expect(await n.gate()).toEqual({ run: true })
  })

  it("lets the peer take the chat only once the lease ran out, and never runs it on both", async () => {
    const n = mesh({ worktree: true })
    await stageAfterTurn("server", CHAT, n.deps)
    // The mac stays on: the peer may not take it within the lease.
    expect((await n.take()).body.error).toMatch(/less than 10 minutes ago/)
    n.later(LEASE_MS + 1000)
    // The mac goes to sleep; the copy on the server is made live there.
    const r = await n.take()
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ runsOn: "server", was: "mac", fence: 2 })
    expect(n.server.adopted).toHaveLength(1)
    expect(existsSync(join(dirname(n.server.checkout), ".agentx-worktrees", "api", "issue-9", "new.txt"))).toBe(true)
    // The mac wakes: its next run asks the server, learns it took the
    // chat, and sends the run there instead of running it.
    expect(await n.gate()).toEqual({ movedTo: "server" })
    expect(moveOf("coder", "github", "acme/api#9", n.mac.root)?.node).toBe("server")
    expect(await n.gate()).toEqual({ run: true }) // the registry sends a moved chat on before the gate
  })

  it("refuses a run when the lease ran out and the peer cannot say who runs the chat", async () => {
    const n = mesh()
    await stageAfterTurn("server", CHAT, n.deps)
    n.later(LEASE_MS + 1000)
    n.serverDown()
    expect(await n.gate()).toEqual({ error: expect.stringMatching(/could not be reached to check/) })
    n.serverUpAgain()
    expect(await n.gate()).toEqual({ run: true })
    // Renewed: the next runs within the lease ask nothing.
    n.serverDown()
    expect(await n.gate()).toEqual({ run: true })
  })

  it("refuses a worktree parcel whose branch is not a branch name", async () => {
    const n = mesh({ worktree: true })
    const parcel = await buildParcel(CHAT.agentId, CHAT.channel, CHAT.chatId, n.deps)
    if (!("sessionId" in parcel)) throw new Error("no parcel")
    for (const branch of ["--upload-pack=x", "a..b", "a b"]) {
      const r = stageSession({ ...parcel, worktree: { ...parcel.worktree!, branch }, from: "mac" }, n.server.receive)
      expect(r).toEqual({ status: 400, body: { error: "bad worktree branch" } })
    }
  })

  it("keeps no staged row when the copy was never sent, so the chat still runs here", async () => {
    const n = mesh()
    n.serverKnownDown()
    await stageAfterTurn("server", CHAT, n.deps)
    expect(existsSync(join(n.mac.root, ".agentx", "session-staged.json")) ? JSON.parse(readFileSync(join(n.mac.root, ".agentx", "session-staged.json"), "utf-8")) : []).toEqual([])
    expect(await n.gate()).toEqual({ run: true })
    // A typo'd or retired peer name: the same, never sent.
    await stageAfterTurn("nowhere", CHAT, { ...n.deps, post: async () => { throw new NotSentError("it is not a mesh peer of this computer") } })
    expect(await n.gate()).toEqual({ run: true })
  })

  it("keeps the staged row when the copy was sent but no answer came, and refuses until the peer answers", async () => {
    const n = mesh()
    n.serverDown()
    await stageAfterTurn("server", CHAT, n.deps)
    expect(await n.gate()).toEqual({ error: expect.stringMatching(/could not be reached to check/) })
    n.serverUpAgain()
    expect(await n.gate()).toEqual({ run: true })
  })

  it("learns at the next staging that the peer took the chat", async () => {
    const n = mesh()
    await stageAfterTurn("server", CHAT, n.deps)
    n.later(LEASE_MS + 1000)
    expect((await n.take()).status).toBe(200)
    await stageAfterTurn("server", CHAT, n.deps)
    expect(moveOf("coder", "github", "acme/api#9", n.mac.root)?.node).toBe("server")
  })

  it("a peer that runs a chat refuses to run it for another node's lease, and gives it back on release", async () => {
    const n = mesh()
    await moveSession({ agent: "coder", channel: "github", chatId: "acme/api#9", to: "server" }, n.deps)
    expect(await runGate(CHAT, { root: n.server.root, self: "server", post: async () => { throw new Error("unused") } })).toEqual({ run: true })
    expect((await moveSession({ agent: "coder", channel: "github", chatId: "acme/api#9", to: "here" }, n.deps)).status).toBe(200)
    expect(await runGate(CHAT, { root: n.server.root, self: "server", post: async () => { throw new Error("unused") } }))
      .toEqual({ error: "This chat runs on mac, not on this computer." })
  })
})
