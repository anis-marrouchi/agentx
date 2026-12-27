import { describe, expect, it } from "vitest"
import { scriptNameOf, senderNameOf, senderTagOf, senderVerdict, taskSenderOf } from "./sender-name"
import { senderLabelOf } from "./delegation"
import { classifyInitiator, isAgentSender } from "./initiator"

describe("named sender (#2467 item 5)", () => {
  it("names an agent by senderAgentId, a script by script", () => {
    expect(senderNameOf({ senderAgentId: " lead-agent " })).toBe("lead-agent")
    expect(senderNameOf({ script: "watchdog" })).toBe("script:watchdog")
    expect(senderNameOf({ senderAgentId: "lead-agent", script: "watchdog" })).toBe("lead-agent")
    expect(senderNameOf({})).toBeUndefined()
  })

  it("takes only a plain script name", () => {
    expect(scriptNameOf({ script: "request-lifecycle.v2" })).toBe("request-lifecycle.v2")
    expect(scriptNameOf({ script: "has space" })).toBeUndefined()
    expect(scriptNameOf({ script: "-starts-with-dash" })).toBeUndefined()
    expect(scriptNameOf({ script: "a".repeat(65) })).toBeUndefined()
    expect(scriptNameOf({ script: 42 })).toBeUndefined()
  })

  it("tags a script as script:, an agent as agent:", () => {
    expect(senderTagOf("script:watchdog")).toBe("script:watchdog")
    expect(senderTagOf("lead-agent")).toBe("agent:lead-agent")
  })

  it("on /task, a context channel or sender names it too", () => {
    expect(taskSenderOf({ context: { channel: "app" } })).toBe("channel:app")
    expect(taskSenderOf({ context: { sender: "admin-ui", channel: "admin" } })).toBe("admin-ui")
    expect(taskSenderOf({ script: "agentx-cli" })).toBe("script:agentx-cli")
    expect(taskSenderOf({ context: {} })).toBeUndefined()
    expect(taskSenderOf({})).toBeUndefined()
  })

  it("refuses or warns only for a request from this machine that names nobody", () => {
    expect(senderVerdict("refuse", undefined, true)).toBe("refuse")
    expect(senderVerdict("warn", undefined, true)).toBe("warn")
    expect(senderVerdict("off", undefined, true)).toBe("named")
    expect(senderVerdict("refuse", "script:watchdog", true)).toBe("named")
    // A mesh peer is named by its sign-in.
    expect(senderVerdict("refuse", undefined, false)).toBe("named")
  })

  it("a script's name is read back from the hand-off root (restart, join key)", () => {
    expect(senderLabelOf("?", { sender: "script:watchdog" })).toBe("script:watchdog")
    expect(senderLabelOf("?", { sender: "agent:claude-architect" })).toBe("claude-architect")
    expect(senderLabelOf("?", { sender: "script:" })).toBeUndefined()
    expect(senderLabelOf("lead-agent", { sender: "script:watchdog" })).toBeUndefined()
  })

  it("a script's hand-off is an agent chain, not a person's", () => {
    expect(isAgentSender("script:watchdog")).toBe(true)
    expect(classifyInitiator({ channel: "app", sender: "script:watchdog" })).toBe("agent")
  })
})
