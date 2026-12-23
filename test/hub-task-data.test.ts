import { describe, expect, it } from "vitest"
import {
  allAgents, closeCall, closeConfirmText, closeNoteLabel, dueWord, foldEvents, hm, isOpen, mentionedAgents, mentionText, nodeAgents,
  cancelReason, shortAgo, taskAddress, taskFacts, taskFlags, taskLinks, taskPageHref, taskRead,
  nextStepLine, statusLine, taskStages, taskTabs, taskThreadPath, taskTitle, waitReason, waitsOn, type TaskEvent, type TaskPlanStep, type TaskPost,
} from "../src/hub/task/task-data"

const NOW = Date.UTC(2026, 10, 26, 12, 0, 0)
const post = (over: Partial<TaskPost> = {}): TaskPost => ({
  id: "req-1", state: "in_progress", headline: "Relaunch the demo shop", owner: "coder", createdAt: NOW - 2 * 3600_000, ...over,
})
const step = (over: Partial<TaskPlanStep> = {}): TaskPlanStep => ({
  idx: 0, name: "Build", agentId: "coder", state: "pending", doneWhen: "PR open", evidence: null, note: null, updatedAt: NOW, ...over,
})

describe("task address", () => {
  it("reads id, task, peer and run, and builds the page's address", () => {
    const a = taskAddress(new URLSearchParams("page=task&id=req-1&peer=http%3A%2F%2Fpeer&run=t9"))
    expect(a).toEqual({ id: "req-1", task: null, agent: null, peer: "http://peer", run: "t9" })
    expect(taskPageHref("req-1")).toBe("#page=task&id=req-1")
    expect(taskPageHref("req 1", { peer: "http://p" })).toBe("#page=task&id=req+1&peer=http%3A%2F%2Fp")
    expect(taskPageHref("req-1", { run: "t9" })).toBe("#page=task&id=req-1&run=t9")
  })
  it("reads an old run page address (#2101 T3): its node is the peer, its run opens", () => {
    const a = taskAddress(new URLSearchParams("page=task&task=t1&agent=ops&node=http%3A%2F%2Fpeer&ch=slack&done=1"))
    expect(a).toEqual({ id: null, task: "t1", agent: "ops", peer: "http://peer", run: "t1" })
    // A peer named on its own wins over the old node; a run named wins over the task.
    expect(taskAddress(new URLSearchParams("page=task&task=t1&run=t2&peer=http%3A%2F%2Fa&node=http%3A%2F%2Fb"))).toMatchObject({ peer: "http://a", run: "t2" })
  })
  it("reads the request by id first, then by run, else nothing", () => {
    expect(taskThreadPath({ id: "a/b", task: "t" })).toBe("/api/admin/wall/thread?id=a%2Fb")
    expect(taskThreadPath({ id: null, task: "t1" })).toBe("/api/admin/wall/thread?task=t1")
    expect(taskThreadPath({ id: null, task: null })).toBeNull()
  })
})

describe("taskRead", () => {
  it("is null without a request", () => {
    expect(taskRead(null, null)).toBeNull()
    expect(taskRead({ post: null }, null)).toBeNull()
  })
  it("names the node and fills missing lists", () => {
    const r = taskRead({ node: "mini", post: post() }, "http://peer")!
    expect(r.post.node).toEqual({ name: "mini", peer: "http://peer" })
    expect(r.events).toEqual([])
    expect(r.plan).toEqual([])
  })
})

describe("where it stands", () => {
  it("stands at Asked while open and never run", () => {
    const s = taskStages(post(), [], NOW)
    expect(s.map((x) => [x.name, x.mark])).toEqual([["Asked", "now"], ["Working", "todo"], ["Done", "todo"]])
    expect(s[0].detail).toBe("2h ago")
    expect(s[1].detail).toBe("not picked up yet")
  })
  it("works once it ran, with the estimate on Done", () => {
    const s = taskStages(post({ runs: 2, runMs: 30 * 60_000, estimateMinutes: 80 }), [], NOW)
    expect(s.map((x) => x.mark)).toEqual(["done", "now", "todo"])
    expect(s[1].detail).toBe("2 runs, 30 min")
    expect(s[2].detail).toBe("estimate 1 h 20 min")
  })
  it("adds Waits only while it waits, naming who", () => {
    const blocked = post({ runs: 1, blocked: { who: "@reviewer", why: "needs a review", since: NOW - 3 * 60_000 } })
    const s = taskStages(blocked, [], NOW)
    expect(s.map((x) => x.name)).toEqual(["Asked", "Working", "Waits", "Done"])
    expect(s[2]).toEqual({ name: "Waits", detail: "on @reviewer for 3m", mark: "wait" })
    expect(waitReason(blocked)).toBe("Waits on @reviewer: needs a review")
    expect(waitsOn(post({ state: "waiting_owner" }), [])).toBe("you")
    expect(waitsOn(post({ state: "waiting_other" }), [step({ state: "active", agentId: "qa" })])).toBe("@qa")
    expect(waitsOn(post({ state: "waiting_other" }), [])).toBe("another agent")
  })
  it("ends Done, or with the closed state's word", () => {
    const done = taskStages(post({ state: "done", runs: 1, closedAt: NOW - 60_000 }), [], NOW)
    expect(done[done.length - 1]).toEqual({ name: "Done", detail: "1m ago", mark: "done" })
    for (const state of ["dropped", "declined"]) {
      const s = taskStages(post({ state, closedAt: NOW - 60_000, closeReason: "the shop\nis closed" }), [], NOW)
      expect(s[s.length - 1]).toEqual({ name: "Cancelled", detail: "1m ago · the shop is closed", mark: "end" })
    }
    expect(waitReason(post({ state: "done", blocked: { who: "x", why: "y", since: 0 } }))).toBe("")
  })
  it("says why it waits: the owner's card first, then a forge that closed it", () => {
    const card = { id: "c1", title: "Pick a name", ask: "", recommend: "", silence: "", expiresAt: 0, raisedBy: "coder", createdAt: NOW, source: null, choices: [], draft: null }
    expect(waitReason(post({ ownerCards: [card] }))).toBe("Waits on you: Pick a name")
    expect(waitReason(post({ state: "waiting_owner" }))).toBe("Waits on you")
    expect(waitReason(post({ forgeState: { provider: "gitlab", state: "closed", mismatch: "forge-closed" } }))).toBe("GitLab says closed. Do not pick it up.")
    expect(waitReason(post())).toBe("")
    expect([isOpen("needs_attention"), isOpen("done"), isOpen("dropped")]).toEqual([true, false, false])
  })
  it("gives a reason only for a declined or dropped request that has one", () => {
    expect(cancelReason(post({ state: "declined", closeReason: "out of scope" }))).toBe("out of scope")
    expect(cancelReason(post({ state: "dropped" }))).toBe("")
    expect(cancelReason(post({ state: "done", closeReason: "old" }))).toBe("")
    expect(cancelReason(post({ closeReason: "old" }))).toBe("")
  })
  it("says times in words", () => {
    expect(hm(45)).toBe("45 min")
    expect(hm(120)).toBe("2 h")
    expect(shortAgo(NOW - 30_000, NOW)).toBe("now")
    expect(shortAgo(NOW - 3 * 86400_000, NOW)).toBe("3d")
  })
})

describe("facts, flags and links", () => {
  it("lists only the facts there are, always the times and the id", () => {
    const f = taskFacts(post({ askedBy: "Dana", group: { channel: "telegram", chatId: "42" }, project: "shop", estimateMinutes: 60, runMs: 600_000 }))
    expect(f.map((x) => x.label)).toEqual(["Asked by", "Chat", "Project", "Opened", "Time", "Request"])
    expect(f.find((x) => x.label === "Time")!.value).toBe("10 min of runs against 1 h")
    expect(f.find((x) => x.label === "Opened")!.at).toBe(NOW - 2 * 3600_000)
    expect(taskFacts(post()).find((x) => x.label === "Time")!.value).toBe("No runs yet")
  })
  it("shows agents by name, the id kept for the tooltip; others as they are (#2976)", () => {
    const names: Record<string, string> = { "coder-agent": "Coder", "qa-agent": "QA" }
    const nameOf = (id: string) => names[id] || id
    const f = taskFacts(post({
      askedBy: "coder-agent", loop: { promise: true, owedTo: "qa-agent" }, qa: { verdict: "pass", by: "qa-agent", note: "ok" },
    } as Partial<TaskPost>), nameOf)
    const row = (l: string) => f.find((x) => x.label === l)!
    expect(row("Asked by")).toMatchObject({ value: "Coder", agent: "coder-agent" })
    expect(row("Promised to")).toMatchObject({ value: "QA", agent: "qa-agent" })
    expect(row("QA")).toMatchObject({ value: "PASS by QA: ok", agent: "qa-agent" })
    const other = taskFacts(post({ askedBy: "Dana", loop: { promise: true, owedTo: "owner" } }), nameOf)
    expect(other.find((x) => x.label === "Asked by")).toEqual({ label: "Asked by", value: "Dana" })
    expect(other.find((x) => x.label === "Promised to")).toEqual({ label: "Promised to", value: "you" })
  })
  it("words the loop check", () => {
    const f = taskFacts(post({ loop: { check: "PR merged", verifyState: "failed", verifyDetail: "still open" } }))
    expect(f.find((x) => x.label === "Closes when")!.value).toBe("PR merged (check not met: still open)")
  })
  it("flags time and a forge that disagrees", () => {
    expect(taskFlags(post({ timeFlag: "over the estimate" }))).toEqual(["Time: over the estimate"])
    expect(taskFlags(post({ forgeState: { provider: "github", state: "closed", mismatch: "forge-closed", closedBy: "dana" } }))[0])
      .toBe("GitHub says closed by dana, but this request is still open. Do not pick it up.")
    expect(taskFlags(post({ state: "done", forgeState: { provider: "gitlab", state: "opened", mismatch: "forge-open" } }))[0])
      .toBe("GitLab says open, but this request is done. Close it there or reopen it here.")
    expect(taskFlags(post({ state: "dropped", forgeState: { provider: "gitlab", state: "opened", mismatch: "forge-open" } }))[0])
      .toBe("GitLab says open, but this request is cancelled. Close it there or reopen it here.")
  })
  it("links home, proof and up to three web comments", () => {
    const l = taskLinks(post({
      home: { kind: "issue", link: "https://github.com/o/r/issues/1" }, evidence: "tests pass",
      comments: [1, 2, 3, 4].map((i) => ({ url: "https://c/" + i, at: NOW, agentId: "coder" })),
    }))
    expect(l.map((x) => [x.kind, x.label, x.href])).toEqual([
      ["home", "github.com/o/r/issues/1", "https://github.com/o/r/issues/1"],
      ["proof", "Proof: tests pass", null],
      ["comment", "Comment by coder", "https://c/1"], ["comment", "Comment by coder", "https://c/2"], ["comment", "Comment by coder", "https://c/3"],
    ])
  })
})

describe("the thread", () => {
  it("folds repeats in a row into one line with a count", () => {
    const e = (text: string, at: number): TaskEvent => ({ at, kind: "run", who: "coder", text, status: "ok" })
    const f = foldEvents([e("ran", 1), e("ran", 2), e("other", 3), e("ran", 4)])
    expect(f.map((x) => [x.event.text, x.count])).toEqual([["ran", 2], ["other", 1], ["ran", 1]])
  })
})

describe("actions", () => {
  it("says what Hand off, Done and Drop do", () => {
    expect(closeConfirmText("handoff", "Ship", "QA", false)).toBe("Hand “Ship” to QA. It cannot be taken back.")
    expect(closeConfirmText("done", "Ship", "", true)).toBe("Close “Ship” as done. Your note goes with it. It cannot be taken back.")
    expect(closeConfirmText("drop", "Ship", "", false)).toBe("Drop “Ship”. It cannot be taken back.")
  })
  it("names what the close note becomes", () => {
    expect(closeNoteLabel("handoff")).toBe("Note for the new owner (optional)")
    expect(closeNoteLabel("done")).toBe("Proof or note (optional)")
    expect(closeNoteLabel("drop")).toBe("Why drop it (optional)")
  })
  it("makes the old page's calls", () => {
    expect(closeCall("handoff", "r", "qa", "n")).toEqual({ path: "/api/admin/wall/request/handoff", body: { id: "r", agentId: "qa", note: "n" } })
    expect(closeCall("done", "r", "", "pr")).toEqual({ path: "/api/admin/wall/request/close", body: { id: "r", action: "done", evidence: "pr" } })
    expect(closeCall("drop", "r", "", "why")).toEqual({ path: "/api/admin/wall/request/close", body: { id: "r", action: "drop", reason: "why" } })
  })

  const live = {
    nodes: [
      { name: "here", url: "http://here", agents: [{ id: "coder", name: "Coder" }, { id: "qa", name: "Night Shift", runningTasks: [{ id: "t7" }] }] },
      { name: "far", url: "http://far", agents: [{ id: "coder" }, { id: "scout", name: "Scout" }] },
    ],
  }
  it("finds the agents of the node that keeps it, and every agent once", () => {
    expect(nodeAgents(live, { name: "here" }).map((a) => a.id)).toEqual(["coder", "qa"])
    expect(nodeAgents(live, { name: "far", peer: "http://far" }).map((a) => a.id)).toEqual(["coder", "scout"])
    expect(allAgents(live).map((a) => [a.id, a.peer])).toEqual([["coder", null], ["qa", null], ["scout", "http://far"]])
  })
  it("finds @mentions by id or name, in order, at word boundaries, not the owner", () => {
    const agents = allAgents(live)
    expect(mentionedAgents("@scout and @night shift please, @coder", agents, "coder").map((a) => a.id)).toEqual(["scout", "qa"])
    expect(mentionedAgents("mail a@scout or @scouting", agents, "coder")).toEqual([])
    expect(mentionText("Hub", post(), "look")).toBe("The owner mentioned you in a comment on Hub post req-1 by @coder: \"Relaunch the demo shop\".\n\nTheir comment:\nlook")
  })
})

describe("status line and panel tabs (#2101 R18)", () => {
  const due = (at: number) => post({ loop: { dueAt: at } })
  it("says when it is due, short, and nothing once closed", () => {
    expect(dueWord(due(NOW + 3 * 3600_000), NOW)).toBe("due in 3h")
    expect(dueWord(due(NOW - 2 * 3600_000), NOW)).toBe("2h late")
    expect(dueWord(due(NOW + 10_000), NOW)).toBe("due now")
    expect(dueWord(post(), NOW)).toBe("")
    expect(dueWord(post({ state: "done", loop: { dueAt: NOW - 3600_000 } }), NOW)).toBe("")
  })
  it("after the state: why it was cancelled · due · owner, without the parts it lacks", () => {
    const words = (p: TaskPost) => statusLine(p, "Coder", NOW).map((x) => x.text)
    expect(words(due(NOW + 3600_000))).toEqual(["due in 1h", "Coder"])
    expect(words(post({ state: "done" }))).toEqual(["Coder"])
    expect(words(post({ state: "dropped", closeReason: "the shop is closed" }))).toEqual(["the shop is closed", "Coder"])
  })
  it("marks only the due time as late, not a reason that ends in the word", () => {
    expect(statusLine(due(NOW - 2 * 3600_000), "Coder", NOW)[0]).toEqual({ text: "2h late", late: true })
    expect(statusLine(post({ state: "dropped", closeReason: "asked too late" }), "Coder", NOW).some((x) => x.late)).toBe(false)
  })
  it("titles with the headline, else an untitled line by the owner's name, never the id (#2557 W2, W6)", () => {
    expect(taskTitle(post(), "Coder")).toEqual({ text: "Relaunch the demo shop", untitled: false })
    expect(taskTitle(post({ headline: "  " }), "Coder")).toEqual({ text: "Untitled request from Coder", untitled: true })
  })
  it("names the next step and who holds it (#2557 W3)", () => {
    const nameOf = (id: string) => ({ coder: "Coder", devops: "DevOps" } as Record<string, string>)[id] || id
    const plan = [step({ idx: 1, name: "Build", state: "done" }), step({ idx: 2, name: "Deploy", agentId: "devops", state: "pending" })]
    // The Tasks list's words for the stage (#3466), shown while it waits too.
    expect(nextStepLine(post(), plan, nameOf)).toBe("Step 2 of 2 · Deploy · DevOps")
    expect(nextStepLine(post(), [], nameOf)).toBe("Next: Coder works on it")
    expect(nextStepLine(post({ state: "done" }), plan, nameOf)).toBe("")
    expect(nextStepLine(post({ state: "waiting_owner" }), plan, nameOf)).toBe("Step 2 of 2 · Deploy · DevOps")
    expect(nextStepLine(post({ state: "waiting_owner" }), [], nameOf)).toBe("")
    expect(nextStepLine(post(), [step({ state: "done" })], nameOf)).toBe("The one step is done")
  })
  it("tabs that have something, in order; Run opens first once there is a run, else the result, else the first", () => {
    const r = (over: Partial<TaskPost> = {}, plan: TaskPlanStep[] = []) => ({ post: post(over), plan })
    const result = { text: "Shipped", at: NOW, from: "reply", taskId: null, agentId: null }
    expect(taskTabs(r(), 0, 0)).toEqual({ tabs: ["facts"], first: "facts" })
    expect(taskTabs(r({}, [step()]), 0, 1)).toEqual({ tabs: ["plan", "facts", "links"], first: "plan" })
    expect(taskTabs(r({ result }, [step()]), 0, 0)).toEqual({ tabs: ["plan", "result", "facts"], first: "result" })
    // One run, the live one alone: Run is there and open (Anis 2026-11-30).
    expect(taskTabs(r({}, [step()]), 1, 0)).toEqual({ tabs: ["run", "flow", "plan", "facts"], first: "run" })
    expect(taskTabs(r({ result }, [step()]), 3, 1)).toEqual({ tabs: ["run", "flow", "plan", "result", "facts", "links"], first: "run" })
  })
})

describe("the Task page thread names agents (#2557 W5)", () => {
  it("shows display names, never ids or @ids", async () => {
    const { createElement } = await import("react")
    const { renderToStaticMarkup } = await import("react-dom/server")
    const { Thread } = await import("../src/hub/task/parts")
    const { TooltipProvider } = await import("../src/hub/ui")
    const names: Record<string, string> = { "builder-agent": "Builder", "writer-agent": "Writer" }
    const events = [
      { at: 1, kind: "reply", who: "builder-agent", text: "Done", mentions: ["writer-agent"] },
      { at: 2, kind: "handoff", who: "builder-agent", text: "Over to you", route: { from: "builder-agent", to: "writer-agent" } },
    ]
    const out = renderToStaticMarkup(createElement(TooltipProvider, null, createElement(Thread, { events, now: 3, nameOf: (id: string) => names[id] || id })))
    expect(out).toContain(">Builder<")
    expect(out).toContain("→ Writer")
    expect(out).not.toContain("builder-agent")
    expect(out).not.toContain("@writer")
  })
})
