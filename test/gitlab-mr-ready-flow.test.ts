import { describe, it, expect } from "vitest"
import { mkdtempSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { MrReadyFlow, isPassNote, liveShaOf, type MrReadyFlowConfig } from "../src/channels/mr-ready-flow"
import { mergeRequestEventInfo, type GitLabMREvent, type MergeRequestEventInfo } from "../src/channels/gitlab"

function mrEvent(attrs: Partial<GitLabMREvent["object_attributes"]>, changes?: GitLabMREvent["changes"]): GitLabMREvent {
  return {
    object_kind: "merge_request",
    user: { name: "Dev", username: "dev" },
    project: { path_with_namespace: "grp/app", web_url: "https://gitlab.example.test/grp/app" },
    object_attributes: {
      iid: 7, title: "feat: x", description: "", state: "opened", action: "update", source_branch: "7-x", target_branch: "main",
      url: "https://gitlab.example.test/grp/app/-/merge_requests/7", last_commit: { id: "abc1234def" }, draft: false, ...attrs,
    },
    ...(changes ? { changes } : {}),
  } as GitLabMREvent
}

function setup(cfg: MrReadyFlowConfig = { reviewer: "rev-agent", deployer: "ops-agent" }, file?: string) {
  const sent: Array<{ to: string; message: string; home: string }> = []
  const items: string[] = []
  const closed: Array<{ id: string; evidence: string }> = []
  const flow = new MrReadyFlow({
    config: () => cfg,
    file,
    handOff: (to, message, home) => { sent.push({ to, message, home }) },
    openItem: (agent, text) => { items.push(`${agent}: ${text}`); return `prm-${items.length}` },
    closeItem: (id, evidence) => { closed.push({ id, evidence }) },
    log: () => {},
  })
  return { flow, sent, items, closed }
}

const ready = () => mergeRequestEventInfo(mrEvent({}, { draft: { previous: true, current: false } }))!

describe("MR ready detection", () => {
  it("sees draft -> ready from changes.draft and from a title losing Draft:", () => {
    expect(ready().readyNow).toBe(true)
    expect(mergeRequestEventInfo(mrEvent({}, { title: { previous: "Draft: feat: x", current: "feat: x" } }))!.readyNow).toBe(true)
    expect(mergeRequestEventInfo(mrEvent({ action: "open" }))!.readyNow).toBe(true)
  })
  it("not for a draft, a plain edit or a push", () => {
    expect(mergeRequestEventInfo(mrEvent({ action: "open", draft: true }))!.readyNow).toBeUndefined()
    expect(mergeRequestEventInfo(mrEvent({}, { title: { previous: "a", current: "b" } }))!.readyNow).toBeUndefined()
    expect(mergeRequestEventInfo(mrEvent({ oldrev: "0000000" }))!.readyNow).toBeUndefined()
  })
})

describe("MrReadyFlow (#3122 AC3)", () => {
  it("Ready hands the MR to the reviewer once and opens its item", () => {
    const { flow, sent, items } = setup()
    flow.onMergeRequest(ready())
    flow.onMergeRequest(ready())
    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe("rev-agent")
    expect(sent[0].home).toBe("https://gitlab.example.test/grp/app/-/merge_requests/7")
    expect(items).toHaveLength(1)
    expect(flow.open().map((e) => e.stage)).toEqual(["review"])
  })

  it("the reviewer's PASS hands it to the deployer; the MR stays open until a live sha", () => {
    const { flow, sent, closed } = setup()
    flow.onMergeRequest(ready())
    flow.onNote({ repo: "grp/app", number: 7, text: "PASS, all ACs met", author: "rev_bot", agentId: "someone-else" })
    expect(sent).toHaveLength(1)
    flow.onNote({ repo: "grp/app", number: 7, text: "PASS, all ACs met at abc1234def, deploy so it goes live", author: "rev_bot", agentId: "rev-agent" })
    expect(sent.map((s) => s.to)).toEqual(["rev-agent", "ops-agent"])
    expect(closed).toEqual([])
    const e = { repo: "grp/app", number: 7, author: "ops_bot", agentId: "ops-agent" }
    flow.onNote({ ...e, text: "Merged, deploying" })
    expect(flow.open()).toHaveLength(1)
    flow.onNote({ ...e, text: "Live on main at 9f8e7d6c", url: "https://gitlab.example.test/n/1" })
    expect(closed).toEqual([{ id: "prm-1", evidence: "https://gitlab.example.test/n/1" }])
    expect(flow.open()).toEqual([])
  })

  it("a FAIL from the reviewer hands nothing on", () => {
    const { flow, sent } = setup()
    flow.onMergeRequest(ready())
    flow.onNote({ repo: "grp/app", number: 7, text: "FAIL: AC2 not met, not a PASS", author: "r", agentId: "rev-agent" })
    expect(sent).toHaveLength(1)
  })

  it("closed without a merge leaves the flow and closes the item; a merge does not", () => {
    const { flow, closed } = setup()
    flow.onMergeRequest(ready())
    flow.onMergeRequest(mergeRequestEventInfo(mrEvent({ action: "merge" }))!)
    expect(flow.open()).toHaveLength(1)
    flow.onMergeRequest(mergeRequestEventInfo(mrEvent({ action: "close" }))!)
    expect(flow.open()).toEqual([])
    expect(closed[0].id).toBe("prm-1")
  })

  it("off with no reviewer, and only in listed projects", () => {
    const off = setup({})
    off.flow.onMergeRequest(ready())
    expect(off.sent).toEqual([])
    const other = setup({ reviewer: "rev-agent", projects: ["grp/other"] })
    other.flow.onMergeRequest(ready())
    expect(other.sent).toEqual([])
  })

  it("persists across a restart: no second hand-off", () => {
    const file = join(mkdtempSync(join(tmpdir(), "mr-flow-")), "flow.json")
    const a = setup(undefined, file)
    a.flow.onMergeRequest(ready())
    const b = setup(undefined, file)
    b.flow.onMergeRequest(ready() as MergeRequestEventInfo)
    expect(b.sent).toEqual([])
    b.flow.onNote({ repo: "grp/app", number: 7, text: "PASS", author: "r", agentId: "rev-agent" })
    expect(b.sent.map((s) => s.to)).toEqual(["ops-agent"])
  })

  it("verdict and live readers", () => {
    expect(isPassNote("Verdict: PASS")).toBe(true)
    expect(isPassNote("passes")).toBe(false)
    expect(isPassNote("PASS on B1, FAIL on B2")).toBe(false)
    expect(liveShaOf("live at 63940e7")).toBe("63940e7")
    expect(liveShaOf("merged 63940e7")).toBeNull()
  })
})
