import { describe, it, expect, beforeEach } from "vitest"
import { getAttachRegistry, resetAttachRegistry } from "../src/attach"
import { hubMessageText, hubMessages, sendFromHub } from "../src/attach/hub-talk"
import { LocalSessions } from "../src/attach/local-sessions"
import { onPrompt, onSessionStart, onStop } from "../src/attach/service"
import { HUB_CHANNEL } from "../src/attach/types"
import { localSessionsTarget } from "../src/daemon/hub-local-sessions-api"
import { hubStateLine, threadEntries } from "../src/hub/local-sessions"

// #2109 S3, research note §5 (C1): a message typed in the Hub for a coding
// session AgentX did not start is only announced. The person at the terminal
// takes it with /inbox; the Stop hook never takes the turn for it, whatever
// the session's delivery mode, and a message nobody takes expires.

const SID = "0b5e7c1a-1111-4222-8333-944455556666"
const T0 = Date.now()

function parse(out: string): any {
  return out === "" ? null : JSON.parse(out)
}

/** A person's Claude Code session, as its hooks report it. */
function openSession(list: LocalSessions, id = SID, extra: Record<string, unknown> = {}) {
  list.record({ event: "session-start", session_id: id, cwd: "/work/acme-site", ...extra } as any, T0)
}

beforeEach(() => resetAttachRegistry())

describe("a Hub message to an outside session is only announced", () => {
  it("the Stop hook says it waits and never returns decision: block", () => {
    const list = new LocalSessions()
    openSession(list)
    const r = sendFromHub(getAttachRegistry(), list, SID, "Can you rerun the tests?", "the owner", T0)
    expect(r.ok).toBe(true)

    const out = parse(onStop({ session_id: SID, last_assistant_message: "Done with the refactor." }))
    expect(out.decision).toBeUndefined()
    expect(out.reason).toBeUndefined()
    expect(out.systemMessage).toContain("1 message from the AgentX Hub waiting")
    expect(out.systemMessage).toContain("/inbox")
    // Still waiting: announcing it did not hand it over.
    expect(hubMessages(getAttachRegistry(), SID).map((m) => m.state)).toEqual(["waiting"])
  })

  it("stays announce-only even for a session bound in auto mode", () => {
    const list = new LocalSessions()
    openSession(list)
    const reg = getAttachRegistry()
    reg.register(SID, { cwd: "/work/acme-site" })
    reg.bind(SID, "cx-agent", "auto")
    sendFromHub(reg, list, SID, "Hub message", "the owner", T0)

    const out = parse(onStop({ session_id: SID, last_assistant_message: "ok" }))
    expect(out.decision).toBeUndefined()
    expect(out.systemMessage).toContain("from the AgentX Hub")
    expect(hubMessages(reg, SID)[0].state).toBe("waiting")
  })

  it("auto mode still takes a channel message and leaves the Hub one waiting", () => {
    const list = new LocalSessions()
    openSession(list)
    const reg = getAttachRegistry()
    reg.register(SID, { cwd: "/work/acme-site" })
    reg.bind(SID, "cx-agent", "auto")
    sendFromHub(reg, list, SID, "Hub message", "the owner", T0)
    void reg.offer({ agentId: "cx-agent", text: "From Telegram", channel: "telegram", chatId: "c1", sender: "bob" })

    const out = parse(onStop({ session_id: SID, last_assistant_message: "ok" }))
    expect(out.decision).toBe("block")
    expect(out.reason).toContain("From Telegram")
    expect(out.reason).not.toContain("Hub message")
    expect(hubMessages(reg, SID)[0].state).toBe("waiting")
  })

  /** A session bound to an agent, with a message typed in the Hub. */
  function boundWithHubMessage(mode: "manual" | "notify" | "auto") {
    const list = new LocalSessions()
    openSession(list)
    const reg = getAttachRegistry()
    reg.register(SID, { cwd: "/work/acme-site" })
    reg.bind(SID, "cx-agent", mode)
    sendFromHub(reg, list, SID, "Hub message", "the owner", T0)
    return reg
  }
  const fromTelegram = () =>
    void getAttachRegistry().offer({ agentId: "cx-agent", text: "From Telegram", channel: "telegram", chatId: "c1", sender: "bob" })

  it("is announced to a session bound in manual mode, without channel messages", () => {
    const reg = boundWithHubMessage("manual")
    fromTelegram()

    const out = parse(onStop({ session_id: SID, last_assistant_message: "ok" }))
    expect(out.decision).toBeUndefined()
    expect(out.systemMessage).toBe("[agentx] 1 message from the AgentX Hub waiting — run /inbox to answer.")
    expect(hubMessages(reg, SID)[0].state).toBe("waiting")
  })

  it("is not counted as the agent's message in notify mode", () => {
    boundWithHubMessage("notify")

    const out = parse(onStop({ session_id: SID, last_assistant_message: "ok" }))
    expect(out.systemMessage).toContain("from the AgentX Hub")
    expect(out.systemMessage).not.toContain("cx-agent")
  })

  it("notify mode tells both when a channel message waits too", () => {
    boundWithHubMessage("notify")
    fromTelegram()

    const out = parse(onStop({ session_id: SID, last_assistant_message: "ok" }))
    expect(out.systemMessage).toContain("1 message waiting for cx-agent")
    expect(out.systemMessage).toContain("1 message from the AgentX Hub waiting")
  })

  it("the model is never pointed at it when a prompt or a session starts", () => {
    boundWithHubMessage("auto")
    expect(onPrompt({ session_id: SID, prompt: "hi" })).toBe("")
    expect(onSessionStart({ session_id: SID, cwd: "/work/acme-site" })).not.toContain("already waiting")

    fromTelegram()
    const out = parse(onPrompt({ session_id: SID, prompt: "hi" }))
    expect(out.hookSpecificOutput.additionalContext).toContain("1 message queued for cx-agent")
  })

  it("a session with nothing from the Hub stays untouched", () => {
    const list = new LocalSessions()
    openSession(list)
    getAttachRegistry().register(SID, { cwd: "/work/acme-site" })
    expect(onStop({ session_id: SID, last_assistant_message: "hi" })).toBe("")
  })
})

describe("/inbox takes it and the answer comes back", () => {
  it("claim, then the Stop hook harvests the reply as the answer", () => {
    const list = new LocalSessions()
    openSession(list)
    const reg = getAttachRegistry()
    sendFromHub(reg, list, SID, "What changed?", "the owner", T0)

    // What /inbox does (agentx_attach_next → /attach/next).
    const item = reg.claim(SID)
    expect(item?.channel).toBe(HUB_CHANNEL)
    expect(hubMessages(reg, SID)[0].state).toBe("taken")

    const out = onStop({ session_id: SID, last_assistant_message: "Two files changed." })
    expect(out).toBe("")
    expect(reg.item(item!.id)?.answer).toBe("Two files changed.")
    expect(hubMessages(reg, SID)[0].state).toBe("answered")
  })

  it("the session reads who asked and where the reply goes", () => {
    const text = hubMessageText({ sender: "the owner", text: "What changed?" }, 2)
    expect(text).toContain("Message from the owner in the AgentX Hub")
    expect(text).toContain("What changed?")
    expect(text).toContain("Your reply shows in the Hub.")
    expect(text).toContain("2 more waiting")
  })
})

describe("a message nobody takes expires", () => {
  it("waits hubWaitMs, keeps the quiet session meanwhile, then expires", () => {
    const list = new LocalSessions()
    openSession(list)
    const reg = getAttachRegistry()
    const { hubWaitMs, staleSessionMs, claimTimeoutMs } = reg.options()
    expect(hubWaitMs).toBeGreaterThan(claimTimeoutMs)
    sendFromHub(reg, list, SID, "Anyone there?", "the owner", T0)

    // Past the channel claim time and the stale-session time: still waiting.
    reg.sweep(T0 + Math.max(claimTimeoutMs, staleSessionMs) + 1)
    expect(hubMessages(reg, SID)[0].state).toBe("waiting")
    expect(reg.get(SID)).toBeDefined()

    reg.sweep(T0 + hubWaitMs)
    expect(hubMessages(reg, SID)[0].state).toBe("expired")
    expect(hubStateLine({ state: "expired" })).toContain("Send it again")
  })

  it("a session that ends takes its waiting message with it", () => {
    const list = new LocalSessions()
    openSession(list)
    const reg = getAttachRegistry()
    sendFromHub(reg, list, SID, "Hello", "the owner", T0)
    reg.deregister(SID, T0 + 1, { forget: true })
    expect(hubMessages(reg, SID)[0].state).toBe("expired")
  })
})

describe("who can be written to", () => {
  it("refuses an empty message, a closed session, and Codex or Gemini sessions", () => {
    const list = new LocalSessions()
    openSession(list)
    openSession(list, "codex-1", { tool: "codex" })
    openSession(list, "gemini-1", { tool: "gemini" })
    const reg = getAttachRegistry()
    expect(sendFromHub(reg, list, SID, "   ", "the owner", T0)).toMatchObject({ ok: false, status: 400 })
    expect(sendFromHub(reg, list, "not-open", "hi", "the owner", T0)).toMatchObject({ ok: false, status: 404 })
    expect(sendFromHub(reg, list, "codex-1", "hi", "the owner", T0)).toMatchObject({ ok: false, status: 409 })
    expect(sendFromHub(reg, list, "gemini-1", "hi", "the owner", T0)).toMatchObject({ ok: false, status: 409 })
  })

  it("an AgentX run is never in the list, so it cannot be written to", () => {
    const list = new LocalSessions()
    list.record({ event: "session-start", session_id: "run-1", cwd: "/w", task: "1" }, T0)
    expect(sendFromHub(getAttachRegistry(), list, "run-1", "hi", "the owner", T0)).toMatchObject({ ok: false, status: 404 })
  })

  it("a watching session takes no messages", () => {
    const list = new LocalSessions()
    openSession(list)
    const reg = getAttachRegistry()
    reg.register(SID, {})
    reg.watch(SID, { subscriptions: [], cursor: { at: new Date(T0).toISOString() } })
    expect(sendFromHub(reg, list, SID, "hi", "the owner", T0)).toMatchObject({ ok: false, status: 409 })
  })
})

describe("the Hub side", () => {
  it("the dashboard forwards only GET list/thread and POST send", () => {
    const base = "/api/admin/hub/local-sessions"
    expect(localSessionsTarget("GET", base)).toBe("/attach/local")
    expect(localSessionsTarget("GET", base + "/" + SID)).toBe("/attach/local/" + SID)
    expect(localSessionsTarget("POST", base + "/" + SID + "/send")).toBe("/attach/local/" + SID + "/send")
    expect(localSessionsTarget("GET", base + "/" + SID + "/send")).toBeNull()
    expect(localSessionsTarget("POST", base + "/" + SID)).toBeNull()
    expect(localSessionsTarget("POST", base)).toBeNull()
    expect(localSessionsTarget("POST", base + "/../x/send")).toBeNull()
  })

  it("the thread shows prompts and Hub messages in the order they happened", () => {
    const entries = threadEntries({
      turns_: [{ prompt: "first", at: 10 }, { prompt: "/inbox", at: 30, answer: "Two files.", answeredAt: 40 }],
      hub: [{ id: "h1", text: "What changed?", at: 20, state: "answered" }],
    })
    expect(entries.map((e) => (e.kind === "hub" ? "hub:" + e.message.text : "turn:" + e.turn.prompt))).toEqual([
      "turn:first", "hub:What changed?", "turn:/inbox",
    ])
    expect(entries[2]).toMatchObject({ kind: "turn", last: true })
    expect(threadEntries({ turns_: [] })).toEqual([])
  })
})
