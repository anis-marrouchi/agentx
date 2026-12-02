import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { execFileSync } from "child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { RequestTracker, type RequestSettings } from "../src/requests/tracker"
import { handleRequestsCall } from "../src/requests/daemon-api"
import { missingProofs, deliverablesOf, type CloseProofCtx } from "../src/requests/close-proof"
import { commitProofChecker, parseCommitLink } from "../src/requests/commit-proof"
import { checkProofLink } from "../src/requests/proof-link"

// #2781: work in a repo with no remote closes with a commit id as its proof.
const SAID = "Build the parser and write its tests in the local tools repo."
const ITEMS = ["parser", "tests"]
const CLOSE_WHEN = { kind: "issue", provider: "gitlab", ref: "example/tracker#7", state: "closed" }
const settings: RequestSettings = { enabled: true, channels: [], from: ["telegram:4242"], staleAfterHours: 24, retentionDays: 90 }
const ID = "req-t1"

let tmp: string
let db: Database.Database
let store: RequestStore
let workspace: string
let sha: string

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" } }).trim()

function repo(dir: string): string {
  mkdirSync(dir, { recursive: true })
  git(dir, "init", "-q")
  writeFileSync(path.join(dir, "a.txt"), "a\n")
  git(dir, "add", "a.txt")
  git(dir, "commit", "-q", "-m", "first")
  return git(dir, "rev-parse", "HEAD")
}

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-commit-proof-"))
  workspace = path.join(tmp, "ws")
  sha = repo(workspace)
  db = new Database(path.join(tmp, "db.sqlite"))
  store = new RequestStore(db)
  const tracker = new RequestTracker(store, () => settings, () => {}, () => 5_000)
  tracker.taskStarted({
    agentId: "coder", channel: "telegram", chatId: "chat-1", taskId: "t1", messagePreview: SAID, fullMessage: SAID,
    at: "", humanRoot: true, sender: { id: "4242" },
  } as any)
  store.progress(ID, 5_500)
  store.setLoop(ID, { closeWhen: CLOSE_WHEN as any }, 5_500)
  store.setDeliverables(ID, ITEMS)
})
afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

const met = async () => ({ verdict: "met" as const, detail: "example/tracker#7 is closed" })
const checker = () => commitProofChecker((id) => (id === "coder" ? workspace : null))

function api(body: Record<string, unknown>, now: number, opts: { closeProof?: CloseProofCtx; commits?: boolean } = {}) {
  return handleRequestsCall("POST", "/requests", { agentId: "coder", ...body }, {
    store, tracker: undefined as any, enabled: true, hasAgent: (id) => id === "coder", now,
    runningTurn: (agentId) => (agentId === "coder" ? { channel: "telegram", chatId: "chat-1" } : null),
    check: met, closeProof: opts.closeProof, commitProof: opts.commits === false ? undefined : checker(),
  }, { taskId: "t1" })
}

describe("parseCommitLink", () => {
  it("reads the sha and the optional repo path", () => {
    expect(parseCommitLink("commit:ABCDEF1")).toEqual({ sha: "abcdef1", repo: null })
    expect(parseCommitLink("commit:abcdef1@/srv/tools")).toEqual({ sha: "abcdef1", repo: "/srv/tools" })
    expect(parseCommitLink("commit:abc")).toBeNull()
    expect(parseCommitLink("commit:xyz1234")).toBeNull()
    expect(parseCommitLink("https://example.test/c/abcdef1")).toBeNull()
  })
})

describe("a commit id as a proof link (#2781)", () => {
  const block: CloseProofCtx = { mode: "block", ownerCheckOn: false }

  it("a remote-less workspace repo: valid shas close the request in block mode", async () => {
    const first = await api({ action: "done", work: "code", id: ID, evidence: "both done" }, 7_000, { closeProof: block })
    expect(first.status).toBe(409)
    const proofs = [{ deliverable: 1, link: `commit:${sha}` }, { deliverable: "tests", link: `commit:${sha.slice(0, 7)}` }]
    const second = await api({ action: "done", work: "code", id: ID, evidence: "both done", proofs }, 8_000, { closeProof: block })
    expect(second.status).toBe(200)
    const r = store.get(ID)!
    expect(r.state).toBe("done")
    expect(missingProofs(r, deliverablesOf(r)!)).toEqual([])
  })

  it("a repo path names another remote-less repo, absolute or from the workspace", async () => {
    const other = repo(path.join(workspace, "sub"))
    expect((await api({ action: "step", id: ID, proofs: [{ deliverable: 1, link: `commit:${other}@sub` }] }, 6_000)).status).toBe(200)
    expect((await api({ action: "step", id: ID, proofs: [{ deliverable: 2, link: `commit:${other}@${path.join(workspace, "sub")}` }] }, 6_000)).status).toBe(200)
    expect(missingProofs(store.get(ID)!, deliverablesOf(store.get(ID)!)!)).toEqual([])
  })

  it("an unknown sha is refused", async () => {
    const res = await api({ action: "step", id: ID, proofs: [{ deliverable: 1, link: "commit:0000000deadbeef" }] }, 6_000)
    expect(res.status).toBe(400)
    expect((res.body as any).error).toMatch(/commit 0000000deadbeef is not in/)
  })

  it("a repo with a remote is refused with a hint to give the http commit URL", async () => {
    git(workspace, "remote", "add", "origin", "https://git.example.test/example/tools.git")
    const res = await api({ action: "step", id: ID, proofs: [{ deliverable: 1, link: `commit:${sha}` }] }, 6_000)
    expect(res.status).toBe(400)
    expect((res.body as any).error).toMatch(/has a remote \(origin\).*http\(s\) commit URL/)
  })

  it("a path that is not a git repo is refused", async () => {
    mkdirSync(path.join(tmp, "plain"))
    const res = await api({ action: "step", id: ID, proofs: [{ deliverable: 1, link: `commit:${sha}@${path.join(tmp, "plain")}` }] }, 6_000)
    expect(res.status).toBe(400)
    expect((res.body as any).error).toMatch(/is not a git repo/)
  })

  it("a node with no commit check refuses commit links; other links are still http(s) only", async () => {
    const res = await api({ action: "step", id: ID, proofs: [{ deliverable: 1, link: `commit:${sha}` }] }, 6_000, { commits: false })
    expect(res.status).toBe(400)
    expect((res.body as any).error).toMatch(/commit links are not checked on this node/)
    const file = await api({ action: "step", id: ID, proofs: [{ deliverable: 1, link: "file:///tmp/x" }] }, 6_000)
    expect(file.status).toBe(400)
    expect((file.body as any).error).toMatch(/http\(s\) address.*commit:<sha>/)
  })

  it("the proof-link check reads a commit link as checked when given, without fetching", async () => {
    const r = await checkProofLink(`commit:${sha}`, "done")
    expect(r.state).toBe("verified")
  })
})
