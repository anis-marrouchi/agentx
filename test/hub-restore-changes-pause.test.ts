// #2101 restore: the Files panel's Changes and File tabs (#2188) and the
// Task page composer's Pause and Resume (#2365), rebuilt in the React Hub.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"
import {
  ChangesTab, FileTab, changesRequests, commentsWord, diffCounts, diffFileUrl, diffUrl, lineAt,
  type ChangesPost, type DiffFileReply, type WallDiffReply,
} from "../src/hub/shell/ChangesTab"
import { Composer, type ComposerPause } from "../src/hub/shell/Composer"
import { pauseState, pauseUrl, stoppedOf } from "../src/hub/task/runs"
import { TooltipProvider } from "../src/hub/ui"
import { ICON_NAMES } from "../src/hub/ui/icons"

const post = (id: string, o: Partial<ChangesPost> = {}): ChangesPost => ({
  id, state: "in_progress", headline: "Fix " + id, owner: "ada", updatedAt: 1, mergeRef: "o/r#1", ...o,
})

function seeded(key: unknown[], data: unknown, el: ReturnType<typeof createElement>): string {
  const qc = new QueryClient()
  qc.setQueryData(key, data)
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(TooltipProvider, null, el)))
}

describe("Changes: which request", () => {
  it("the agent's open requests with a diff, newest first, by owner or active step", () => {
    const posts = [
      post("a", { updatedAt: 1 }),
      post("b", { updatedAt: 3, owner: "bo", stepAgent: "ada" }),
      post("c", { updatedAt: 5, mergeRef: null }),
      post("d", { updatedAt: 9, state: "done" }),
      post("e", { updatedAt: 7, owner: "bo" }),
    ]
    expect(changesRequests(posts, "ada").map((p) => p.id)).toEqual(["b", "a"])
    expect(changesRequests(posts, undefined)).toEqual([])
    expect(changesRequests(undefined, "ada")).toEqual([])
  })
  it("reads the old endpoints", () => {
    expect(diffUrl("r1")).toBe("/api/admin/wall/diff?id=r1")
    expect(diffUrl("r1", "o/r#2")).toBe("/api/admin/wall/diff?id=r1&pr=o%2Fr%232")
    expect(diffFileUrl("r1", "src/a.ts", "o/r#2")).toBe("/api/admin/wall/diff-file?id=r1&path=src%2Fa.ts&pr=o%2Fr%232")
  })
  it("counts lines and names the comment's side", () => {
    const hunks = [{ header: "@@", lines: [{ kind: "add" as const, newLine: 2, text: "x" }, { kind: "del" as const, oldLine: 3, text: "y" }, { kind: "ctx" as const, oldLine: 1, newLine: 1, text: "" }] }]
    expect(diffCounts({ hunks })).toEqual({ adds: 1, dels: 1 })
    expect(lineAt(hunks[0].lines[1])).toEqual({ side: "old", line: 3 })
    expect(lineAt(hunks[0].lines[0])).toEqual({ side: "new", line: 2 })
    expect(commentsWord(1)).toBe("1 comment")
    expect(commentsWord(2)).toBe("2 comments")
  })
})

describe("Changes and File tabs draw", () => {
  const diff: WallDiffReply = {
    prs: [{ ref: "o/r#1", title: "Fix", state: "open", headSha: "abcdef1234567890" }], ref: "o/r#1", provider: "github", headSha: "abcdef1234567890", truncated: false,
    files: [
      { file: "src/a.ts", status: "modified", hunks: [{ header: "@@ -1 +1 @@", lines: [{ kind: "del", oldLine: 1, text: "old" }, { kind: "add", newLine: 1, text: "new" }] }] },
      { file: "img.png", status: "binary", hunks: [] },
    ],
  }
  it("Changes: the request, its PR at the head commit, each file with counts and a File button", () => {
    const p = post("r1")
    const html = seeded(["wall-diff", "r1", null, ""], diff, createElement(ChangesTab, { post: p, list: [p], onPick: () => {}, onOpenFile: () => {} }))
    expect(html).toContain('data-files="changes"')
    expect(html).toContain("Fix r1")
    expect(html).toContain("abcdef123456")
    expect(html).toMatch(/data-changes-file="src\/a.ts"[\s\S]*\+1[\s\S]*−1[\s\S]*File/)
    expect(html).toContain("Binary file: not shown.")
    expect(html).toContain("Select a line to comment on it.")
    expect(html).toMatch(/Send 0 comments to agent/)
  })
  it("Changes: no PR yet says so", () => {
    const p = post("r2")
    const html = seeded(["wall-diff", "r2", null, ""], { ...diff, ref: null, prs: [], files: [] }, createElement(ChangesTab, { post: p, list: [p], onPick: () => {}, onOpenFile: () => {} }))
    expect(html).toContain("No pull or merge request names this issue yet.")
  })
  it("File: the whole file, its added lines marked, and Back to Changes", () => {
    const p = post("r1")
    const f: DiffFileReply = { ref: "o/r#1", headSha: "abcdef1234567890", path: "src/a.ts", status: "modified", lines: ["one", "two"], truncated: false, changed: [2] }
    const html = seeded(["wall-diff-file", "r1", null, "o/r#1", "src/a.ts"], f, createElement(FileTab, { post: p, file: { path: "src/a.ts", pr: "o/r#1" }, onBack: () => {} }))
    expect(html).toContain('data-files="file"')
    expect(html).toContain("1 lines added or changed")
    expect(html).toMatch(/<tr class="is-add"><td class="wdf__n">2<\/td>/)
    expect(html).toMatch(/Changes<\/button>/)
  })
})

describe("Pause and Resume", () => {
  const live = { nodes: [{ name: "n", url: "http://n", stoppedTasks: [{ id: "t1", state: "stopped", resumable: true }, { id: "t2", state: "winding-down", resumable: false }] }] }
  it("finds the paused record and says where the run stands", () => {
    expect(stoppedOf(live, "t1")?.state).toBe("stopped")
    expect(stoppedOf(live, "zz")).toBeNull()
    expect(pauseState({ running: true, record: null, asked: "" })).toBe("running")
    expect(pauseState({ running: false, record: null, asked: "" })).toBeNull()
    expect(pauseState({ running: true, record: null, asked: "pausing" })).toBe("pausing")
    expect(pauseState({ running: false, record: stoppedOf(live, "t2"), asked: "" })).toBe("pausing")
    expect(pauseState({ running: false, record: stoppedOf(live, "t1"), asked: "" })).toBe("paused")
    expect(pauseState({ running: false, record: { id: "x", state: "stopped", resumable: false }, asked: "" })).toBeNull()
    expect(pauseState({ running: false, record: stoppedOf(live, "t1"), asked: "resumed" })).toBeNull()
    expect(pauseUrl("http://n", "pause")).toBe("/api/admin/wall/live/pause?node=http%3A%2F%2Fn")
  })
  const card = (state: ComposerPause["state"]) => renderToStaticMarkup(createElement(TooltipProvider, null, createElement(Composer, {
    agent: { id: "ada", name: "Ada" }, onSend: async () => true, onStop: state === "running" ? () => {} : undefined,
    pause: { state, onPause: () => {}, onResume: () => {} },
  })))
  it("running: Pause beside Stop", () => {
    const html = card("running")
    expect(html).toMatch(/aria-label="Pause"[\s\S]*aria-label="Stop"/)
    expect(html).not.toContain('data-shell="resume"')
  })
  it("pausing: a status line, the box rests", () => {
    const html = card("pausing")
    expect(html).toContain("Writing its plan…")
    expect(html).not.toContain('aria-label="Pause"')
    expect(html).toMatch(/<textarea[^>]*disabled/)
  })
  it("paused: Resume in place of Send", () => {
    const html = card("paused")
    expect(html).toMatch(/data-shell="resume"[\s\S]*Resume/)
    expect(html).not.toContain('aria-label="Send"')
    expect(html).toContain("Paused. Resume goes on from its plan.")
  })
  it("no pause: the card is as before", () => {
    const html = renderToStaticMarkup(createElement(TooltipProvider, null, createElement(Composer, { agent: { id: "ada", name: "Ada" }, onSend: async () => true })))
    expect(html).not.toContain('aria-label="Pause"')
    expect(html).toContain('aria-label="Send"')
  })
  it("draws its icons from the Hub set", () => {
    for (const n of ["pause", "play", "square", "file-text", "x", "refresh-cw"]) expect(ICON_NAMES).toContain(n)
  })
})
