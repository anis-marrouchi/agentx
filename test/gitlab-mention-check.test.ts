import { describe, it, expect } from "vitest"
import { checkAgentMentions } from "../src/channels/mention-check"
import { GitLabAdapter, type GitLabChannelConfig } from "../src/channels/gitlab"

const opts = {
  aliases: { devops: "devops-agent", Hakim: "pm-agent", qa: "qa_human" },
  isAgent: (id: string) => ["pm-agent", "devops-agent", "coder-agent", "ghost-agent"].includes(id),
  usernameOf: (id: string) => ({ "pm-agent": "team_pm_bot", "devops-agent": "team_devops_bot", "coder-agent": "team_coder_bot" } as Record<string, string>)[id],
  isKnownUsername: (u: string) => ["team_pm_bot", "team_devops_bot", "team_coder_bot"].includes(u.toLowerCase()),
}

describe("checkAgentMentions (#3122 AC4)", () => {
  it("resolves configured aliases to the agent's real bot account", () => {
    const r = checkAgentMentions("@devops please merge, @hakim to review.", opts)
    expect(r.text).toBe("@team_devops_bot please merge, @team_pm_bot to review.")
    expect(r.resolved).toEqual([{ from: "devops", to: "team_devops_bot" }, { from: "hakim", to: "team_pm_bot" }])
    expect(r.rejected).toEqual([])
  })

  it("rewrites an agent id to the username the agent posts as", () => {
    expect(checkAgentMentions("Ready for @pm-agent", opts).text).toBe("Ready for @team_pm_bot")
  })

  it("an alias may name a username directly", () => {
    expect(checkAgentMentions("cc @qa", opts).text).toBe("cc @qa_human")
  })

  it("rejects an agent-shaped name with no account by dropping its @", () => {
    const r = checkAgentMentions("ping @devopz-agent and @noqta_review_bot", opts)
    expect(r.text).toBe("ping devopz-agent and noqta_review_bot")
    expect(r.rejected).toEqual(["devopz-agent", "noqta_review_bot"])
  })

  it("rejects an alias or agent with no known username", () => {
    const r = checkAgentMentions("@ghost-agent", { ...opts, aliases: { ghost: "ghost-agent" } })
    expect(r.text).toBe("@ghost-agent")
    const a = checkAgentMentions("@ghost", { ...opts, aliases: { ghost: "ghost-agent" } })
    expect(a.text).toBe("ghost")
    expect(a.rejected).toEqual(["ghost"])
  })

  it("leaves people, known bots, emails and code alone", () => {
    const text = "@alice and @team_pm_bot; mail a@devops.test; `@devops` and\n```\n@devops-agent\n```"
    const r = checkAgentMentions(text, opts)
    expect(r.text).toBe(text)
    expect(r.resolved).toEqual([])
    expect(r.rejected).toEqual([])
  })
})

describe("GitLabAdapter.checkMentions", () => {
  it("uses agentMappings usernames and live aliases", () => {
    const cfg: GitLabChannelConfig = {
      webhookPort: 0, host: "https://gitlab.example.test", token: "glpat-test-token-000000", routes: [],
      agentMappings: [{ agentId: "pm-agent", gitlabUsernames: ["team_pm_bot"], keywords: [] }],
      knownAgentIds: ["pm-agent", "helper"],
      mentionAliases: () => ({ pm: "pm-agent" }),
    }
    const a = new GitLabAdapter(cfg, () => {}) as any
    a.agentToUsername.set("pm-agent", "team_pm_bot")
    a.botUsernames.add("team_pm_bot")
    a.deriveDefaultMappings()
    expect(a.checkMentions("@pm and @pm-agent and @helper and @nobody-agent", "coder").text)
      .toBe("@team_pm_bot and @team_pm_bot and @helper and nobody-agent")
  })
})
