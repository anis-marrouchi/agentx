// The screen gate (#2616): a PR that changes a frozen old Hub page fails
// unless its body says why, with the issue.
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { frozenPatterns, frozenTouched, oldPageReason, screenGate } from "../scripts/hub-screen-gate-lib.mjs"

const register = readFileSync(new URL("../docs/design/screens.md", import.meta.url), "utf8")

describe("the register's frozen list", () => {
  it("reads the frozen rows, not the current ones", () => {
    const p = frozenPatterns(register)
    expect(p).toContain("src/daemon/ui/pages/wall-chat-input.client.ts")
    expect(p).toContain("src/daemon/ui/pages/wall-task.client.ts")
    expect(p).toContain("src/daemon/ui/pages/wall-settings*.client.ts")
    // Jobs and Agents are still built on their old pages.
    expect(p.some((x) => x.includes("wall-jobledger"))).toBe(false)
    expect(p.some((x) => x.includes("wall-agents"))).toBe(false)
  })
  it("leaves the files the React Hub imports alone", () => {
    const shared = ["hub-agents.ts", "hub-folds.ts", "wall-feed-model.ts", "wall-files.ts", "wall-sidebar.ts", "wall-tree.ts"]
      .map((f) => "src/daemon/ui/pages/" + f)
    expect(frozenTouched(shared, frozenPatterns(register))).toEqual([])
  })
  it("a * matches inside one folder only", () => {
    const p = ["src/daemon/ui/pages/wall-settings*.client.ts"]
    expect(frozenTouched(["src/daemon/ui/pages/wall-settings-mesh.client.ts"], p)).toHaveLength(1)
    expect(frozenTouched(["src/daemon/ui/pages/wall-settings.client.ts"], p)).toHaveLength(1)
    expect(frozenTouched(["src/daemon/ui/pages/x/wall-settings.client.ts", "src/daemon/ui/pages/wall-settings.ts"], p)).toEqual([])
  })
})

describe("the gate", () => {
  const files = ["src/hub/feed/FeedPage.tsx", "src/daemon/ui/pages/wall-chat.client.ts"]
  it("passes a PR that changes no frozen file", () => {
    expect(screenGate({ register, files: ["src/hub/feed/FeedPage.tsx"], body: "" }).ok).toBe(true)
  })
  it("fails a frozen file with no reason, and names it", () => {
    const r = screenGate({ register, files, body: "Polish the old chat." })
    expect(r.ok).toBe(false)
    expect(r.touched).toEqual(["src/daemon/ui/pages/wall-chat.client.ts"])
  })
  it("passes with an Old page change line that names the issue", () => {
    expect(screenGate({ register, files, body: "Why\r\nOld page change: guests lose the send button (#2700)\r\n" }).ok).toBe(true)
    expect(oldPageReason("old page change: see https://github.com/o/r/issues/12")).toContain("issues/12")
  })
  it("a reason without an issue does not count", () => {
    expect(oldPageReason("Old page change: small fix")).toBeNull()
    expect(screenGate({ register, files, body: "Old page change: small fix" }).ok).toBe(false)
  })
})
