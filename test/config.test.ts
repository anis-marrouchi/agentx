import { describe, it, expect } from "vitest"
import { daemonConfigSchema } from "../src/daemon/config"

describe("daemonConfigSchema", () => {
  it("validates channel-specific session rotation limits without silently stripping them", () => {
    const config = { node: { id: "test", name: "Test" }, session: { tierTwoThresholdTokensByChannel: { voice: 60_000, github: 80_000 } } }
    expect(daemonConfigSchema.parse(config).session.tierTwoThresholdTokensByChannel).toEqual({ voice: 60_000, github: 80_000 })
    expect(daemonConfigSchema.parse({ node: config.node }).session.tierTwoThresholdTokensByChannel).toEqual({})
    // Down to 20k since #2902 (a voice session cap).
    expect(daemonConfigSchema.safeParse({ ...config, session: { tierTwoThresholdTokensByChannel: { voice: 20_000 } } }).success).toBe(true)
    for (const tokens of [19_999, 200_001, 60_000.5]) {
      expect(daemonConfigSchema.safeParse({ ...config, session: { tierTwoThresholdTokensByChannel: { voice: tokens } } }).success).toBe(false)
    }
  })
  it("validates the per-channel session profile and the lean settings (#615)", () => {
    const node = { id: "test", name: "Test" }
    const defaults = daemonConfigSchema.parse({ node }).session
    expect(defaults.profileByChannel).toEqual({})
    expect(defaults.lean).toEqual({ mcpServers: ["agentx"], settingSources: ["project", "local"], contextOnDemand: true, tools: [], toolsByChannel: {}, agentxTools: [], agentxToolsByChannel: {} })

    const set = daemonConfigSchema.parse({ node, session: {
      profileByChannel: { github: "full", telegram: "lean" },
      lean: { mcpServers: ["agentx", "codegraph"], settingSources: ["project"], contextOnDemand: false },
    } }).session
    expect(set.profileByChannel).toEqual({ github: "full", telegram: "lean" })
    expect(set.lean).toEqual({ mcpServers: ["agentx", "codegraph"], settingSources: ["project"], contextOnDemand: false, tools: [], toolsByChannel: {}, agentxTools: [], agentxToolsByChannel: {} })

    expect(daemonConfigSchema.safeParse({ node, session: { profileByChannel: { github: "tiny" } } }).success).toBe(false)
    expect(daemonConfigSchema.safeParse({ node, session: { lean: { settingSources: ["global"] } } }).success).toBe(false)
  })
  it("validates minimal config", () => {
    const result = daemonConfigSchema.safeParse({
      node: { id: "test", name: "Test" },
    })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.node.id).toBe("test")
      expect(result.data.node.bind).toBe("127.0.0.1:18800") // default
      expect(result.data.agents).toEqual({})
      expect(result.data.crons).toEqual({})
    }
  })

  it("validates full agent config", () => {
    const result = daemonConfigSchema.safeParse({
      node: { id: "test", name: "Test" },
      agents: {
        "my-agent": {
          name: "My Agent",
          workspace: "/tmp/workspace",
          tier: "claude-code",
          mentions: ["@bot"],
        },
      },
    })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.agents["my-agent"].name).toBe("My Agent")
      expect(result.data.agents["my-agent"].maxConcurrent).toBe(1) // default
      expect(result.data.agents["my-agent"].permissionMode).toBe("default")
    }
  })

  it("validates codex-cli agent config", () => {
    const result = daemonConfigSchema.safeParse({
      node: { id: "test", name: "Test" },
      agents: {
        "codex-agent": {
          name: "Codex Agent",
          workspace: "/tmp/workspace",
          tier: "codex-cli",
        },
      },
    })
    expect(result.success).toBe(true)
  })

  it("validates opencode agent config", () => {
    const result = daemonConfigSchema.safeParse({
      node: { id: "test", name: "Test" },
      agents: {
        "opencode-agent": {
          name: "OpenCode Agent",
          workspace: "/tmp/workspace",
          tier: "opencode",
          model: "openai/gpt-5.6-sol",
        },
      },
    })
    expect(result.success).toBe(true)
  })

  it("validates telegram config", () => {
    const result = daemonConfigSchema.safeParse({
      node: { id: "test", name: "Test" },
      channels: {
        telegram: {
          enabled: true,
          accounts: {
            default: { token: "123:ABC", agentBinding: "agent-1" },
          },
        },
      },
    })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.channels.telegram.enabled).toBe(true)
      expect(result.data.channels.telegram.policy.group).toBe("mention-required") // default
    }
  })

  it("validates whatsapp config with routes", () => {
    const result = daemonConfigSchema.safeParse({
      node: { id: "test", name: "Test" },
      channels: {
        whatsapp: {
          enabled: true,
          defaultAgent: "atlas",
          routes: [
            { contact: "+1234567890", agent: "atlas" },
            { group: "Team Chat", agent: "devops" },
          ],
        },
      },
    })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.channels.whatsapp.routes).toHaveLength(2)
      expect(result.data.channels.whatsapp.defaultAgent).toBe("atlas")
    }
  })

  it("validates discord config", () => {
    const result = daemonConfigSchema.safeParse({
      node: { id: "test", name: "Test" },
      channels: {
        discord: { enabled: true, token: "discord-token", agentBinding: "bot" },
      },
    })
    expect(result.success).toBe(true)
  })

  it("validates cron config", () => {
    const result = daemonConfigSchema.safeParse({
      node: { id: "test", name: "Test" },
      crons: {
        "daily-report": {
          schedule: "0 9 * * *",
          agent: "atlas",
          prompt: "Generate report",
        },
      },
    })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.crons["daily-report"].timezone).toBe("UTC") // default
      expect(result.data.crons["daily-report"].timeout).toBe(600) // default
      expect(result.data.crons["daily-report"].enabled).toBe(true) // default
    }
  })

  it("validates mesh config", () => {
    const result = daemonConfigSchema.safeParse({
      node: { id: "test", name: "Test" },
      mesh: {
        enabled: true,
        peers: [{ url: "http://10.0.0.1:18800", name: "server-2" }],
      },
    })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.mesh.peers).toHaveLength(1)
      expect(result.data.mesh.healthCheck.interval).toBe(60) // default
    }
  })

  it("rejects invalid tier", () => {
    const result = daemonConfigSchema.safeParse({
      node: { id: "test", name: "Test" },
      agents: {
        bad: { name: "Bad", workspace: "/tmp", tier: "invalid" },
      },
    })
    expect(result.success).toBe(false)
  })
})
