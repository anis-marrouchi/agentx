import { describe, it, expect, afterEach, vi } from "vitest"
import { tmpdir } from "os"

// A queued turn's reply goes back to its chat only when the channel has an
// adapter: a `requests` pick-up has none, and posting failed (#1259).

import { AgentRegistry } from "../src/agents/registry"
import { daemonConfigSchema } from "../src/daemon/config"
import { setMessageRouter, resetMessageRouterForTesting } from "../src/channels/router-instance"

afterEach(() => resetMessageRouterForTesting())

function setup() {
  const sendOutbound = vi.fn(async () => {})
  setMessageRouter({ getChannel: (name: string) => (name === "telegram" ? {} : undefined), sendOutbound } as any)
  const logs: string[] = []
  const config = daemonConfigSchema.parse({
    node: { id: "test", name: "test" },
    agents: { ops: { name: "Ops", tier: "claude-code", workspace: tmpdir() } },
  })
  const r = new AgentRegistry(config, (m: string) => logs.push(m)) as any
  return { r, sendOutbound, logs }
}

describe("posting a queued turn's reply", () => {
  it("posts on a channel with an adapter", () => {
    const { r, sendOutbound } = setup()
    r.postQueuedResponseToChannel("ops", { channel: "telegram", chatId: "c1" }, { content: "done" })
    // The queued turn's answer is the agent's reply in the chat (#1892).
    expect(sendOutbound).toHaveBeenCalledWith(expect.objectContaining({ channel: "telegram", chatId: "c1", text: "done" }), { countsAsReply: true })
  })

  // The running turn read the queued message (#3369).
  it("posts the \"Got it\" for a person's message only, never for an agent's", () => {
    const { r, sendOutbound } = setup()
    const resp = { content: "Got it.", midTurnDelivered: true }
    r.postQueuedResponseToChannel("ops", { channel: "telegram", chatId: "c1", sender: "agent:worker" }, resp)
    expect(sendOutbound).not.toHaveBeenCalled()
    r.postQueuedResponseToChannel("ops", { channel: "telegram", chatId: "c1", sender: "Sam" }, resp)
    expect(sendOutbound).toHaveBeenCalledTimes(1)
  })

  it("skips a requests pick-up, which has no adapter", () => {
    const { r, sendOutbound, logs } = setup()
    r.postQueuedResponseToChannel("ops", { channel: "requests", chatId: "req-1" }, { content: "done" })
    expect(sendOutbound).not.toHaveBeenCalled()
    expect(logs.some((l) => l.includes("queued response post failed") || l.includes("no adapter"))).toBe(false)
  })

  it("logs once when a real channel has no adapter", () => {
    const { r, sendOutbound, logs } = setup()
    r.postQueuedResponseToChannel("ops", { channel: "whatsapp", chatId: "c1" }, { content: "done" })
    expect(sendOutbound).not.toHaveBeenCalled()
    expect(logs.filter((l) => l.includes('no adapter for channel "whatsapp"'))).toHaveLength(1)
  })

})
