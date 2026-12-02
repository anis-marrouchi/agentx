import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { SessionStore } from "../src/agents/sessions"
import { readFileSync, rmSync, writeFileSync } from "fs"
import { resolve } from "path"

const TEST_DIR = resolve(__dirname, "../.test-sessions")

describe("SessionStore", () => {
  let store: SessionStore

  beforeEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
    store = new SessionStore(TEST_DIR)
  })

  afterEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
  })

  it("seeds an empty session from a caller transcript, never a warm one", async () => {
    const seed = (content: string) => ({ role: "user" as const, name: "User", content, timestamp: new Date().toISOString() })
    await store.seedIfEmpty("a", "opencode", "ses_1", [seed("earlier ask"), { ...seed("earlier answer"), role: "agent" as const, name: "a" }])
    expect(store.getSession("a", "opencode", "ses_1").messages.map(m => m.content)).toEqual(["earlier ask", "earlier answer"])

    await store.seedIfEmpty("a", "opencode", "ses_1", [seed("replayed transcript")])
    expect(store.getSession("a", "opencode", "ses_1").messages).toHaveLength(2)
  })

  it("recentByChatId finds chatIds that the session filename sanitizes", () => {
    store.addUserMessage("atlas", "whatsapp", "21600000000@s.whatsapp.net", "User", "salam")
    store.addUserMessage("atlas", "gitlab", "group/project:issue:7", "User", "ping")

    const wa = store.recentByChatId({ channel: "whatsapp", chatId: "21600000000@s.whatsapp.net" })
    expect(wa.map(r => r.content)).toEqual(["salam"])
    const gl = store.recentByChatId({ channel: "gitlab", chatId: "group/project:issue:7" })
    expect(gl.map(r => r.content)).toEqual(["ping"])
  })

  it("creates a session on first access", () => {
    const session = store.getSession("atlas", "telegram", "group-1")
    expect(session.agentId).toBe("atlas")
    expect(session.channel).toBe("telegram")
    expect(session.messages).toHaveLength(0)
  })

  it("adds user and agent messages", () => {
    store.addUserMessage("atlas", "telegram", "g1", "Alex", "Hello")
    store.addAgentMessage("atlas", "telegram", "g1", "Hi there!")

    const session = store.getSession("atlas", "telegram", "g1")
    expect(session.messages).toHaveLength(2)
    expect(session.messages[0].role).toBe("user")
    expect(session.messages[1].role).toBe("agent")
  })

  it("builds history context", () => {
    store.addUserMessage("atlas", "telegram", "g1", "Alex", "What is 2+2?")
    store.addAgentMessage("atlas", "telegram", "g1", "4")
    store.addUserMessage("atlas", "telegram", "g1", "Alex", "And 3+3?")

    const context = store.buildHistoryContext("atlas", "telegram", "g1")
    expect(context).toContain("What is 2+2?")
    expect(context).toContain("4")
    expect(context).toContain("And 3+3?")
  })

  it("stores and retrieves Claude session IDs", () => {
    store.setClaudeSessionId("atlas", "telegram", "g1", "abc-123-def")
    const id = store.getClaudeSessionId("atlas", "telegram", "g1")
    expect(id).toBe("abc-123-def")
  })

  it("stores and retrieves Codex session IDs", () => {
    store.setCodexSessionId("atlas", "telegram", "g1", "thread-123")
    const id = store.getCodexSessionId("atlas", "telegram", "g1")
    expect(id).toBe("thread-123")
  })

  it("clearSession removes AgentX history and Claude resume metadata", () => {
    store.addUserMessage("lead", "api", "default", "Alex", "I want monthly subscription")
    store.addAgentMessage("lead", "api", "default", "Thanks Alex")
    store.setClaudeSessionId("lead", "api", "default", "claude-session")
    store.setCodexSessionId("lead", "api", "default", "codex-session")
    store.recordTurnUsage("lead", "api", "default", {
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheCreateTokens: 0,
    })

    store.clearSession("lead", "api", "default")

    const session = store.getSession("lead", "api", "default")
    expect(session.messages).toHaveLength(0)
    expect(session.claudeSessionId).toBeUndefined()
    expect(session.codexSessionId).toBeUndefined()
    expect(session.turnCount).toBeUndefined()
    expect(store.buildHistoryContext("lead", "api", "default")).toBe("")
  })

  it("returns undefined for non-existent session ID", () => {
    const id = store.getClaudeSessionId("atlas", "telegram", "g1")
    expect(id).toBeUndefined()
  })

  it("persists sessions across instances", () => {
    store.addUserMessage("atlas", "telegram", "g1", "Alex", "test")
    store.addAgentMessage("atlas", "telegram", "g1", "reply")

    // Create new store instance pointing to same dir
    const store2 = new SessionStore(TEST_DIR)
    const session = store2.getSession("atlas", "telegram", "g1")
    expect(session.messages).toHaveLength(2)
  })

  it("trims messages beyond max", () => {
    // Add many messages
    for (let i = 0; i < 40; i++) {
      store.addUserMessage("atlas", "t", "g1", "u", `msg ${i}`)
    }

    const session = store.getSession("atlas", "t", "g1")
    expect(session.messages.length).toBeLessThanOrEqual(30)
  })

  it("returns empty context for new sessions", () => {
    const context = store.buildHistoryContext("atlas", "telegram", "g1")
    expect(context).toBe("")
  })
})

describe("SessionStore — day-rollover continuity", () => {
  let store: SessionStore

  beforeEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
    store = new SessionStore(TEST_DIR, { staleMinutes: 720 })
  })
  afterEach(() => rmSync(TEST_DIR, { recursive: true, force: true }))

  /** Write a session file for UTC yesterday, bypassing the (today-keyed) store. */
  function seedYesterday(updatedAt: string, extra: Record<string, unknown> = {}) {
    const prevDay = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
    const key = `atlas:telegram:g1:${prevDay}`
    const record = {
      id: key, agentId: "atlas", channel: "telegram", chatId: "g1", day: prevDay,
      messages: [{ role: "user", name: "Alex", content: "old", timestamp: updatedAt }],
      createdAt: updatedAt, updatedAt,
      claudeSessionId: "sess-yesterday", turnCount: 7, lastTurnContextTokens: 90_000,
      ...extra,
    }
    writeFileSync(resolve(TEST_DIR, ".agentx/sessions", `${key}.json`), JSON.stringify(record))
  }

  it("seeds today's record from yesterday's resumable session (no midnight amnesia)", () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString()
    seedYesterday(twoHoursAgo)
    const s = store.getSession("atlas", "telegram", "g1")
    expect(s.claudeSessionId).toBe("sess-yesterday")
    expect(s.turnCount).toBe(7)
    expect(s.lastTurnContextTokens).toBe(90_000)
    expect(s.messages).toHaveLength(0) // history stays day-scoped
    expect(store.getClaudeSessionId("atlas", "telegram", "g1")).toBe("sess-yesterday")
    expect(store.isSessionStale("atlas", "telegram", "g1")).toBe(false)
  })

  it("carries yesterday's updatedAt so an idle session still goes stale", () => {
    const twentyHoursAgo = new Date(Date.now() - 20 * 3600_000).toISOString()
    seedYesterday(twentyHoursAgo)
    const s = store.getSession("atlas", "telegram", "g1")
    expect(s.claudeSessionId).toBe("sess-yesterday")
    // 20h idle > 12h staleMinutes → the rotation path in execute() clears it
    expect(store.isSessionStale("atlas", "telegram", "g1")).toBe(true)
  })

  it("carries a chat's CLI move over midnight with the ids (#2351 C1)", () => {
    const move = { tier: "codex-cli", model: "gpt-6.2-astra", why: "claude plan window used up", at: 1 }
    seedYesterday(new Date(Date.now() - 3600_000).toISOString(), { claudeSessionId: undefined, codexSessionId: "codex-1", engineMove: move })
    const s = store.getSession("atlas", "telegram", "g1")
    expect(s.engineMove).toEqual(move)
    expect(s.codexSessionId).toBe("codex-1")
    expect(s.claudeSessionId).toBeUndefined()
  })

  it("creates a plain fresh session when yesterday has nothing", () => {
    const s = store.getSession("atlas", "telegram", "g1")
    expect(s.claudeSessionId).toBeUndefined()
    expect(s.turnCount).toBeUndefined()
  })
})

describe("SessionStore — rotation memos", () => {
  let store: SessionStore

  beforeEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
    store = new SessionStore(TEST_DIR)
  })
  afterEach(() => rmSync(TEST_DIR, { recursive: true, force: true }))

  it("round-trips a memo per chat and overwrites on re-rotation", () => {
    store.setRotationMemo("atlas", "telegram", "g1", "- task A in flight", "tier-2")
    expect(store.getRotationMemo("atlas", "telegram", "g1")?.memo).toBe("- task A in flight")
    expect(store.getRotationMemo("atlas", "telegram", "g2")).toBeNull()

    store.setRotationMemo("atlas", "telegram", "g1", "- task B now", "stale")
    const rec = store.getRotationMemo("atlas", "telegram", "g1")!
    expect(rec.memo).toBe("- task B now")
    expect(rec.reason).toBe("stale")
  })

  it("expires memos past the 7-day TTL", () => {
    store.setRotationMemo("atlas", "telegram", "g1", "- ancient task", "stale")
    // Backdate the stored record directly
    const file = resolve(TEST_DIR, ".agentx/sessions", "_rotation-memos.json")
    const memos = JSON.parse(readFileSync(file, "utf-8"))
    memos["atlas:telegram:g1"].capturedAt = new Date(Date.now() - 8 * 86_400_000).toISOString()
    writeFileSync(file, JSON.stringify(memos))
    expect(store.getRotationMemo("atlas", "telegram", "g1")).toBeNull()
  })

  it("treats a corrupt memo file as empty", () => {
    writeFileSync(resolve(TEST_DIR, ".agentx/sessions", "_rotation-memos.json"), "{oops")
    expect(store.getRotationMemo("atlas", "telegram", "g1")).toBeNull()
    store.setRotationMemo("atlas", "telegram", "g1", "- recovers", "max-turns")
    expect(store.getRotationMemo("atlas", "telegram", "g1")?.memo).toBe("- recovers")
  })
})

describe("SessionStore — tier-2 rotation metric (context vs cumulative)", () => {
  let store: SessionStore
  const bigCumulative = { inputTokens: 12_000, outputTokens: 900, cacheReadTokens: 3_200_000, cacheCreateTokens: 130_000 }

  beforeEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
    store = new SessionStore(TEST_DIR, { tierTwoThresholdTokens: 180_000 })
    store.setClaudeSessionId("atlas", "telegram", "g1", "sess-1")
  })
  afterEach(() => rmSync(TEST_DIR, { recursive: true, force: true }))

  it("rotates selected channels earlier without changing other chats, across native runtimes", () => {
    store = new SessionStore(TEST_DIR, {
      tierTwoThresholdTokens: 120_000,
      tierTwoThresholdTokensByChannel: { voice: 60_000, github: 80_000 },
    })
    store.setCodexSessionId("atlas", "voice", "v1", "codex-1")
    store.setClaudeSessionId("atlas", "github", "pr1", "claude-1")
    store.setOpenCodeSessionId("atlas", "telegram", "t1", "opencode-1")
    const usage = { inputTokens: 100, outputTokens: 100, cacheReadTokens: 1_000_000, cacheCreateTokens: 0 }
    store.recordTurnUsage("atlas", "voice", "v1", usage, 60_000)
    store.recordTurnUsage("atlas", "github", "pr1", usage, 79_999)
    store.recordTurnUsage("atlas", "telegram", "t1", usage, 100_000)
    expect(store.shouldRotateByTierTwo("atlas", "voice", "v1")).toBe(true)
    expect(store.shouldRotateByTierTwo("atlas", "github", "pr1")).toBe(false)
    expect(store.shouldRotateByTierTwo("atlas", "telegram", "t1")).toBe(false)
    store.recordTurnUsage("atlas", "github", "pr1", usage, 80_000)
    expect(store.shouldRotateByTierTwo("atlas", "github", "pr1")).toBe(true)
    expect(store.getTierTwoThresholdTokens("telegram")).toBe(120_000)
    expect(store.getTierTwoThresholdTokens()).toBe(120_000)
    store.clearClaudeSessionId("atlas", "voice", "v1")
    expect(store.shouldRotateByTierTwo("atlas", "voice", "v1")).toBe(false)
  })

  it("caps a voice session at 80k unless the config says otherwise, and allows down to 20k (#2902)", () => {
    store = new SessionStore(TEST_DIR, { tierTwoThresholdTokens: 120_000 })
    expect(store.getTierTwoThresholdTokens("voice")).toBe(80_000)
    expect(store.getTierTwoThresholdTokens("telegram")).toBe(120_000)
    store.setClaudeSessionId("atlas", "voice", "v1", "claude-1")
    const usage = { inputTokens: 100, outputTokens: 100, cacheReadTokens: 300_000, cacheCreateTokens: 0 }
    // A fresh lean voice start read 43,974 tokens live (12-02): it must resume, not rotate.
    store.recordTurnUsage("atlas", "voice", "v1", usage, 43_974)
    expect(store.shouldRotateByTierTwo("atlas", "voice", "v1")).toBe(false)
    store.recordTurnUsage("atlas", "voice", "v1", usage, 79_999)
    expect(store.shouldRotateByTierTwo("atlas", "voice", "v1")).toBe(false)
    store.recordTurnUsage("atlas", "voice", "v1", usage, 80_000)
    expect(store.shouldRotateByTierTwo("atlas", "voice", "v1")).toBe(true)
    store = new SessionStore(TEST_DIR, { tierTwoThresholdTokensByChannel: { voice: 25_000, github: 5_000 } })
    expect(store.getTierTwoThresholdTokens("voice")).toBe(25_000)
    expect(store.getTierTwoThresholdTokens("github")).toBe(20_000)
  })

  it("records both the cumulative turn total and the per-request context size", () => {
    store.recordTurnUsage("atlas", "telegram", "g1", bigCumulative, 120_000)
    const s = store.getSession("atlas", "telegram", "g1")
    expect(s.lastTurnInputTokens).toBe(3_342_000)
    expect(s.lastTurnContextTokens).toBe(120_000)
    expect(s.turnCount).toBe(1)
  })

  it("does NOT rotate on a tool-heavy turn whose real context is small (the amnesia bug)", () => {
    // 3.3M cumulative (cache reads across 20 calls) but only 120K real context
    store.recordTurnUsage("atlas", "telegram", "g1", bigCumulative, 120_000)
    expect(store.shouldRotateByTierTwo("atlas", "telegram", "g1")).toBe(false)
  })

  it("rotates when the real context crosses the threshold", () => {
    store.recordTurnUsage("atlas", "telegram", "g1", bigCumulative, 190_000)
    expect(store.shouldRotateByTierTwo("atlas", "telegram", "g1")).toBe(true)
    expect(store.getLastTurnContextTokens("atlas", "telegram", "g1")).toBe(190_000)
  })

  it("falls back to the cumulative total when no context reading exists (non-streaming path)", () => {
    store.recordTurnUsage("atlas", "telegram", "g1", { inputTokens: 190_500, outputTokens: 100, cacheReadTokens: 0, cacheCreateTokens: 0 })
    expect(store.shouldRotateByTierTwo("atlas", "telegram", "g1")).toBe(true)
    store.recordTurnUsage("atlas", "telegram", "g1", { inputTokens: 50_000, outputTokens: 100, cacheReadTokens: 0, cacheCreateTokens: 0 })
    expect(store.shouldRotateByTierTwo("atlas", "telegram", "g1")).toBe(false)
  })

  it("a non-streaming turn clears the previous streaming turn's context reading", () => {
    store.recordTurnUsage("atlas", "telegram", "g1", bigCumulative, 120_000)
    store.recordTurnUsage("atlas", "telegram", "g1", { inputTokens: 30_000, outputTokens: 50, cacheReadTokens: 0, cacheCreateTokens: 0 })
    const s = store.getSession("atlas", "telegram", "g1")
    expect(s.lastTurnContextTokens).toBeUndefined()
    expect(s.lastTurnInputTokens).toBe(30_000)
  })

  it("rotation clears the context reading along with the counters", () => {
    store.recordTurnUsage("atlas", "telegram", "g1", bigCumulative, 190_000)
    store.clearClaudeSessionId("atlas", "telegram", "g1")
    const s = store.getSession("atlas", "telegram", "g1")
    expect(s.lastTurnContextTokens).toBeUndefined()
    expect(s.turnCount).toBeUndefined()
    expect(store.shouldRotateByTierTwo("atlas", "telegram", "g1")).toBe(false)
  })
})

describe("SessionStore — a chat moved to another CLI (#2351)", () => {
  let store: SessionStore
  const move = { tier: "codex-cli", model: "gpt-6.2-astra", why: "claude plan window used up", at: 1 }
  beforeEach(() => { rmSync(TEST_DIR, { recursive: true, force: true }); store = new SessionStore(TEST_DIR) })
  afterEach(() => rmSync(TEST_DIR, { recursive: true, force: true }))

  it("a move drops the old ids and is stored", () => {
    store.setClaudeSessionId("atlas", "telegram", "g1", "claude-1", "claude-opus-5-5")
    store.setEngineMove("atlas", "telegram", "g1", move)
    expect(store.getClaudeSessionId("atlas", "telegram", "g1")).toBeUndefined()
    expect(store.getSessionModel("atlas", "telegram", "g1")).toBeUndefined()
    expect(store.getEngineMove("atlas", "telegram", "g1")).toEqual(move)
  })
  it("a rotation keeps the move; the return and a full reset end it", () => {
    store.setEngineMove("atlas", "telegram", "g1", move)
    store.setCodexSessionId("atlas", "telegram", "g1", "codex-1", "gpt-6.2-astra")
    store.clearClaudeSessionId("atlas", "telegram", "g1")
    expect(store.getEngineMove("atlas", "telegram", "g1")).toEqual(move)
    store.setCodexSessionId("atlas", "telegram", "g1", "codex-2", "gpt-6.2-astra")
    store.clearEngineMove("atlas", "telegram", "g1")
    expect(store.getEngineMove("atlas", "telegram", "g1")).toBeUndefined()
    expect(store.getCodexSessionId("atlas", "telegram", "g1")).toBeUndefined()
    store.setEngineMove("atlas", "telegram", "g1", move)
    store.clearSession("atlas", "telegram", "g1")
    expect(store.getEngineMove("atlas", "telegram", "g1")).toBeUndefined()
  })
})
