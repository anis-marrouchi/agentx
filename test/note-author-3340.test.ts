import { describe, it, expect, beforeEach, afterEach } from "vitest"
import Database from "better-sqlite3"
import { AgentPosts, noteAuthorResolver, signedBy } from "../src/channels/note-author"
import { GitHubAdapter } from "../src/channels/github"
import { GitLabAdapter } from "../src/channels/gitlab"
import { detectAgentxMarker, UNKNOWN_AGENT } from "../src/channels/outbound-marker"
import { emitTraceStepsFromStreamEvent } from "../src/agents/registry"
import { getEventBus } from "../src/events/bus"
import { ensureForgeCommentsTable, insertForgeComment } from "../src/storage/forge-comments"
import type { IncomingMessage } from "../src/channels/types"

// #3340: a note's author comes from what this node saw, not from the text.
// Agents here post with the owner's own login.

const OWNER = "sam-owner"
const REPO = "acme/widgets"
const T0 = Date.now()
const iso = (t: number) => new Date(t).toISOString()

let db: Database.Database
let posts: AgentPosts
let off: () => void

beforeEach(() => {
  db = new Database(":memory:")
  ensureForgeCommentsTable(db)
  db.exec("CREATE TABLE task_traces (agent_id TEXT, started_at INTEGER, finished_at INTEGER)")
  posts = new AgentPosts()
  const keep = (p: any) => insertForgeComment(db, { ...p, agentId: p.agentId ?? null, at: Date.parse(p.at) })
  getEventBus().on("forge:commented", keep)
  off = () => getEventBus().off("forge:commented", keep)
})
afterEach(() => { off(); db.close() })

const resolver = () => noteAuthorResolver({ db: () => db, posts, isLocalAgent: (id) => ["coder", "writer"].includes(id) })
const ran = (agent: string, from: number, to: number | null) => db.prepare("INSERT INTO task_traces VALUES (?, ?, ?)").run(agent, from, to)
const note = (over: Partial<Parameters<ReturnType<typeof resolver>>[0]> = {}) =>
  ({ channel: "github" as const, repo: REPO, number: 5, id: "101", body: "Started.", at: iso(Date.now()), ...over })

describe("who wrote a note posted with the owner's login", () => {
  it("is the agent whose command answered with the note's address, signature or not", async () => {
    posts.started("c1", "coder", `gh issue comment 5 --repo ${REPO} --body-file /tmp/n.md`)
    posts.finished("c1", `https://github.com/${REPO}/issues/5#issuecomment-101\n`)
    expect(await resolver()(note())).toBe("coder")
    // The text claims another agent.
    expect(await resolver()(note({ body: "Started.\n\n<!-- agentx:writer -->" }))).toBe("coder")
    // Kept: a restart forgets the command, not the note.
    posts = new AgentPosts()
    expect(await resolver()(note())).toBe("coder")
  })

  it("waits for a command still running", async () => {
    posts.started("c1", "coder", "gh pr comment 5 --body hi")
    const asked = resolver()(note())
    posts.finished("c1", `https://github.com/${REPO}/pull/5#issuecomment-101`)
    expect(await asked).toBe("coder")
  })

  it("is the agent whose command was on that issue just then, when it prints no address", async () => {
    posts.started("c1", "coder", "gh pr review 5 --approve --body ok")
    posts.finished("c1", "")
    expect(await resolver()(note({ number: 6, kind: "review" }))).toBeNull()
    expect(await resolver()(note({ kind: "review" }))).toBe("coder")
    // One command, one note: the next one is the owner's. The same note asked again is not.
    expect(await resolver()(note({ id: "102", kind: "review" }))).toBeNull()
    expect(await resolver()(note({ kind: "review" }))).toBe("coder")
  })

  it("names no agent when two may have written it", async () => {
    for (const a of ["coder", "writer"]) { posts.started(a, a, "gh issue close 5 --comment done"); posts.finished(a, "") }
    expect(await resolver()(note())).toBe(UNKNOWN_AGENT)
  })

  it("stays the owner's when no agent posted, also while one only reads", async () => {
    posts.started("c1", "coder", `gh api repos/${REPO}/issues/5/comments --jq '.[].html_url'`)
    posts.finished("c1", `https://github.com/${REPO}/issues/5#issuecomment-101`)
    expect(await resolver()(note())).toBeNull()
  })

  it("a command that also lists other notes claims none of them", async () => {
    posts.started("c1", "coder", `gh issue comment 5 --body hi; gh api repos/${REPO}/issues/5/comments`)
    posts.finished("c1", [90, 91, 101].map((n) => `https://github.com/${REPO}/issues/5#issuecomment-${n}`).join("\n"))
    expect(db.prepare("SELECT COUNT(*) AS n FROM forge_comments").get()).toEqual({ n: 0 })
    expect(await resolver()(note())).toBe("coder")
  })

  it("a signature counts only when that agent was running", async () => {
    const signed = note({ body: "Done.\n\n<!-- agentx:writer -->" })
    expect(await resolver()(signed)).toBe(UNKNOWN_AGENT)
    ran("writer", T0 - 60_000, null)
    expect(await resolver()(signed)).toBe("writer")
    // An agent of another node: this one cannot tell, and keeps it.
    expect(await resolver()(note({ body: "Done.\n\n<!-- agentx:peer-agent -->" }))).toBe("peer-agent")
  })

  it("reads the commands out of Claude and Codex runs", async () => {
    const mod = await import("../src/channels/note-author")
    const r = noteAuthorResolver({ db: () => db, isLocalAgent: () => true, posts: mod.agentPosts })
    emitTraceStepsFromStreamEvent("t1", "coder", { type: "assistant", message: { content: [{ type: "tool_use", id: "u1", name: "Bash", input: { command: "gh issue comment 5 -b hi" } }] } })
    emitTraceStepsFromStreamEvent("t1", "coder", { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "u1", content: `https://github.com/${REPO}/issues/5#issuecomment-201` }] } })
    expect(await r(note({ id: "201" }))).toBe("coder")
    const item = { id: "i1", type: "command_execution", command: "glab mr note 7 -m hi" }
    emitTraceStepsFromStreamEvent("t2", "writer", { type: "item.started", item })
    emitTraceStepsFromStreamEvent("t2", "writer", { type: "item.completed", item: { ...item, aggregated_output: "https://git.example.com/acme/site/-/merge_requests/7#note_301" } })
    expect(await r(note({ channel: "gitlab", repo: "acme/site", number: 7, id: "301" }))).toBe("writer")
  })
})

describe("signedBy", () => {
  it("puts the real author's signature in place of the one in the text", () => {
    expect(detectAgentxMarker(signedBy("Done.\n\n<!-- agentx:writer -->", "coder"))).toBe("coder")
    expect(signedBy("Hello", null)).toBe("Hello")
    const kept = signedBy("Hi\n<!-- agentx:no-wake -->", "coder")
    expect(detectAgentxMarker(kept)).toBe("coder")
    expect(kept).toContain("<!-- agentx:no-wake -->")
  })
})

describe("a note an agent posted through the owner's login reaches the next agent as that agent's", () => {
  it("on GitHub", async () => {
    const adapter = new GitHubAdapter({
      routes: [{ repo: REPO, agent: "writer" }], agentMappings: [{ agentId: "writer", githubUsernames: [OWNER] }], noteAuthor: resolver(),
    } as any, () => {})
    const got: IncomingMessage[] = []
    adapter.onMessage(async (m: IncomingMessage) => { got.push(m) })
    const seen: any[] = []
    adapter.onForgeComment((c) => seen.push(c))
    const send = (id: number, body: string) => adapter.handleWebhook({ "x-github-event": "issue_comment" }, {
      action: "created", repository: { full_name: REPO },
      issue: { number: 5, title: "T", state: "open", html_url: "" },
      comment: { id, body, html_url: "", created_at: iso(Date.now()), user: { login: OWNER } },
    })
    posts.started("c1", "coder", "gh issue comment 5 --body-file n.md")
    posts.finished("c1", `https://github.com/${REPO}/issues/5#issuecomment-101`)
    await send(101, "@writer please check.")
    await send(102, "@writer thank you.")
    expect(got.map((m) => m.sender.name)).toEqual(["agent:coder", OWNER])
    expect(got[0].text).toContain("coder (an AgentX agent, posted with sam-owner's account) commented:")
    expect(seen[0]).toMatchObject({ agentId: "coder", byAgentx: true })
  })

  it("on GitLab, in the notes read back", async () => {
    insertForgeComment(db, { channel: "gitlab", chatId: "acme/site:issue:5", commentId: "9", agentId: "coder", at: T0 })
    expect(await resolver()(note({ channel: "gitlab", id: "9", old: true }))).toBe("coder")
    expect(await resolver()(note({ channel: "gitlab", id: "10", old: true }))).toBeNull()
    expect(GitLabAdapter).toBeDefined()
  })
})
