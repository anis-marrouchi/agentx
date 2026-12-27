import { describe, it, expect } from "vitest"
import { codexPick, codexUiTouched, globRe, uiWordIn, type CodexTrialSettings } from "../src/agents/codex-gate"
import { daemonConfigSchema } from "../src/daemon/config"

const s = (over: Partial<CodexTrialSettings> = {}): CodexTrialSettings => ({
  mode: "active",
  agents: ["coder-agent", "dev-session"],
  uiWords: ["ui", "styling", "css", "design"],
  uiPaths: ["**/*.css", "**/*.scss", "**/tailwind.config.*", "**/components/**/layout*", "src/hub/**"],
  ...over,
})
const no = async () => false
const yes = async () => true

describe("codexPick", () => {
  it("stays on Claude when the trial is off or unset", async () => {
    expect((await codexPick(undefined, { agentId: "coder-agent", text: "fix the queue" }, no)).codex).toBe(false)
    expect((await codexPick(s({ mode: "off" }), { agentId: "coder-agent", text: "fix the queue" }, no)).codex).toBe(false)
  })

  it("only picks agents in the trial", async () => {
    const r = await codexPick(s(), { agentId: "pm-agent", text: "fix the queue" }, no)
    expect(r).toMatchObject({ codex: false, why: "pm-agent is not in the codex trial" })
  })

  it("a UI label or word keeps the run on Claude, as a whole word", async () => {
    expect((await codexPick(s(), { agentId: "coder-agent", text: "fix it", labels: ["UI"] }, no)).codex).toBe(false)
    expect((await codexPick(s(), { agentId: "coder-agent", text: "change the CSS of the card" }, no)).codex).toBe(false)
    // "build" contains "ui" but is not the word
    expect((await codexPick(s(), { agentId: "coder-agent", text: "fix the build" }, no)).codex).toBe(true)
  })

  it("the UI check decides last; no answer or an error stays on Claude", async () => {
    expect((await codexPick(s(), { agentId: "coder-agent", text: "fix the queue" }, yes)).codex).toBe(false)
    expect((await codexPick(s(), { agentId: "coder-agent", text: "fix the queue" }, async () => null)).codex).toBe(false)
    expect((await codexPick(s(), { agentId: "coder-agent", text: "fix the queue" }, async () => { throw new Error("x") })).codex).toBe(false)
  })

  it("shadow picks but never moves; active moves", async () => {
    expect(await codexPick(s({ mode: "shadow" }), { agentId: "dev-session", text: "fix the queue" }, no)).toEqual({ codex: true, move: false, why: "not UI work" })
    expect(await codexPick(s(), { agentId: "dev-session", text: "fix the queue" }, no)).toEqual({ codex: true, move: true, why: "not UI work" })
  })
})

describe("codexUiTouched", () => {
  it("lists the UI paths a diff touched", () => {
    const paths = ["src/requests/tracker.ts", "web/app.css", "./tailwind.config.ts", "src/hub/jobs.tsx", "ui/components/cards/layout.tsx"]
    expect(codexUiTouched(paths, s().uiPaths)).toEqual(["web/app.css", "./tailwind.config.ts", "src/hub/jobs.tsx", "ui/components/cards/layout.tsx"])
    expect(codexUiTouched(["src/a.ts", "test/a.test.ts"], s().uiPaths)).toEqual([])
  })

  it("globs: ** spans folders, * stays in one", () => {
    expect(globRe("**/*.css").test("a.css")).toBe(true)
    expect(globRe("src/*.ts").test("src/a/b.ts")).toBe(false)
    expect(uiWordIn("Design review", ["design"])).toBe("design")
  })
})

describe("config", () => {
  it("codex trial is off by default and the join window goes to 3600 s", () => {
    const c = daemonConfigSchema.parse({ node: { id: "n", name: "n" } })
    expect(c.decisions.routing.codexTrial.mode).toBe("off")
    expect(c.decisions.routing.codexTrial.agents).toEqual([])
    expect(c.decisions.routing.codexTrial.reviewer).toBe("")
    const join = daemonConfigSchema.parse({ node: { id: "n", name: "n" }, mesh: { delegation: { coalesceSeconds: 3600 } } })
    expect(join.mesh.delegation.coalesceSeconds).toBe(3600)
    expect(() => daemonConfigSchema.parse({ node: { id: "n", name: "n" }, mesh: { delegation: { coalesceSeconds: 3601 } } })).toThrow()
  })

  it("default uiPaths block screens and leave API routes to Codex", () => {
    const { uiPaths } = daemonConfigSchema.parse({ node: { id: "n", name: "n" } }).decisions.routing.codexTrial
    expect(codexUiTouched([
      "app/page.tsx", "src/app/jobs/layout.tsx", "src/components/Card.tsx", "components/ui/Button.tsx", "web/a.module.css",
      "app/api/jobs/route.ts", "src/app/api/x/route.ts", "src/lib/a.ts",
    ], uiPaths)).toEqual(["app/page.tsx", "src/app/jobs/layout.tsx", "src/components/Card.tsx", "components/ui/Button.tsx", "web/a.module.css"])
  })
})

describe("readUiAnswer (#2891 Haiku UI check)", () => {
  it("reads YES/NO and nothing else", async () => {
    const { readUiAnswer } = await import("../src/agents/codex-ui-check")
    expect(readUiAnswer("YES")).toBe(true)
    expect(readUiAnswer(" no.")).toBe(false)
    expect(readUiAnswer("**Yes**")).toBe(true)
    expect(readUiAnswer("Maybe")).toBeNull()
    expect(readUiAnswer("")).toBeNull()
  })
})
