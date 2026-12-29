import { describe, it, expect } from "vitest"
import { classifyInitiator, isHumanFacingTurn, isInsideDelegation, rootInitiatorOf } from "../src/a2a/initiator"

describe("classifyInitiator", () => {
  it("treats chat, phone, voice and review channels as a person", () => {
    for (const channel of ["telegram", "whatsapp", "slack", "discord", "gitlab", "github", "app", "voice", "dashboard"]) {
      expect(classifyInitiator({ channel, chatId: "c1", sender: "Sam" })).toBe("human")
    }
  })

  it("treats machine channels as an agent", () => {
    for (const channel of ["cron", "workflow", "a2a", "mcp", "mesh", "api", "events", "reminder"]) {
      expect(classifyInitiator({ channel, chatId: "c1", sender: "Sam" })).toBe("agent")
    }
  })

  it("treats a machine-shaped sender on a chat channel as an agent", () => {
    expect(classifyInitiator({ channel: "telegram", chatId: "c1", sender: "agent:helper" })).toBe("agent")
    expect(classifyInitiator({ channel: "telegram", chatId: "c1", sender: "cron:daily" })).toBe("agent")
  })

  it("keeps unknown channels on today's behaviour (agent)", () => {
    expect(classifyInitiator({ channel: "something-new", sender: "Sam" })).toBe("agent")
    expect(classifyInitiator(undefined)).toBe("agent")
  })

  it("lets a propagated root win over the hop's own channel", () => {
    const initiator = { kind: "human", channel: "telegram", chatId: "c1" }
    expect(classifyInitiator({ channel: "a2a", sender: "agent:front", initiator })).toBe("human")
    expect(classifyInitiator({ channel: "telegram", sender: "Sam", initiator: { kind: "agent", channel: "cron" } })).toBe("agent")
  })

  it("ignores a malformed root", () => {
    expect(classifyInitiator({ channel: "cron", initiator: { kind: "robot" } })).toBe("agent")
    expect(classifyInitiator({ channel: "telegram", sender: "Sam", initiator: "human" })).toBe("human")
  })
})

describe("rootInitiatorOf", () => {
  it("takes the root a callback turn carries for the delegation it answers (#1749)", () => {
    const root = { kind: "human", channel: "app", chatId: "p1", agentId: "front" }
    expect(rootInitiatorOf({ channel: "app", chatId: "p1", sender: "agent:worker", delegation: { taskId: "dlg-1", from: "worker", root } }, "front")).toEqual(root)
    expect(classifyInitiator({ channel: "app", chatId: "p1", sender: "agent:worker", delegation: { taskId: "dlg-1", from: "worker", root } })).toBe("agent")
  })

  it("makes this turn the root when none travels with it", () => {
    expect(rootInitiatorOf({ channel: "telegram", chatId: "c1", sender: "Sam" }, "front")).toEqual({
      kind: "human", channel: "telegram", chatId: "c1", sender: "Sam", agentId: "front",
    })
  })

  it("passes an existing root on unchanged", () => {
    const initiator = { kind: "human", channel: "app", chatId: "p1", agentId: "front" }
    expect(rootInitiatorOf({ channel: "a2a", sender: "agent:front", initiator }, "middle")).toEqual(initiator)
  })
})

describe("isHumanFacingTurn", () => {
  it("is true only for the turn talking to the person", () => {
    expect(isHumanFacingTurn({ channel: "telegram", chatId: "c1", sender: "Sam" })).toBe(true)
    expect(isHumanFacingTurn({ channel: "app", chatId: "p1" })).toBe(true)
  })

  it("is false for a delegated hop, even when a person is at the root", () => {
    expect(isHumanFacingTurn({ channel: "a2a", sender: "agent:front", initiator: { kind: "human", channel: "telegram" } })).toBe(false)
    // Forwarded with the person's own chat context, as mesh routing does.
    expect(isHumanFacingTurn({ channel: "telegram", chatId: "c1", sender: "Sam", initiator: { kind: "human", channel: "telegram" } })).toBe(false)
  })

  it("is false for a callback turn and for machine turns", () => {
    expect(isHumanFacingTurn({ channel: "telegram", chatId: "c1", sender: "Sam", delegation: { taskId: "t" } })).toBe(false)
    expect(isHumanFacingTurn({ channel: "cron", chatId: "daily" })).toBe(false)
    expect(isHumanFacingTurn(undefined)).toBe(false)
  })
})

describe("isInsideDelegation", () => {
  it("marks delegated hops and callback turns, not root turns", () => {
    expect(isInsideDelegation({ channel: "a2a", initiator: { kind: "human", channel: "telegram" } })).toBe(true)
    expect(isInsideDelegation({ channel: "telegram", delegation: { taskId: "t" } })).toBe(true)
    expect(isInsideDelegation({ channel: "cron", chatId: "daily" })).toBe(false)
    expect(isInsideDelegation({ channel: "cron", initiator: "junk" })).toBe(false)
    expect(isInsideDelegation(undefined)).toBe(false)
  })
})

describe("agrees with the phone app's turns (#276/#278)", () => {
  it("classifies typed and spoken phone turns, local or relayed, as a person", async () => {
    const { upstreamRequest } = await import("../src/daemon/app-chat-relay")
    for (const node of ["local", "node-b"]) {
      for (const spoken of [false, true]) {
        const { body } = upstreamRequest({ node, agent: "front", message: "hi", chatId: "app:cabc12345", spoken })
        const ctx = body.context as Record<string, unknown>
        expect(classifyInitiator(ctx)).toBe("human")
        expect(isHumanFacingTurn(ctx)).toBe(true)
        // The relay no longer names an agent sender.
        expect(body.senderAgentId).toBeUndefined()
      }
    }
  })
})

describe("a person behind a relayed turn (#3331)", () => {
  const relayed = { channel: "requests", chatId: "prm-1", sender: "operator", person: "anis" }

  it("stamps the root as a person when a known person is set", () => {
    expect(rootInitiatorOf(relayed, "pm-agent")).toMatchObject({ kind: "human", person: "anis" })
  })

  it("leaves classifyInitiator and isHumanFacingTurn as they were", () => {
    expect(classifyInitiator(relayed)).toBe("agent")
    expect(isHumanFacingTurn(relayed)).toBe(false)
  })
})
