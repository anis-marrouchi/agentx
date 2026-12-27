import { describe, expect, it } from "vitest"
import { daemonConfigSchema } from "../src/daemon/config"
import { ownWords } from "../src/daemon/own-words"
import { ownWordsOf } from "../src/hub/boot"
import { homeTopic, topicWords } from "../src/hub/waiting"
import { stepLabel } from "../src/voice/step-label"
import { machineTimeZone } from "../src/utils/time-zone"

// The core names no team (#3882). What it used to hard-code comes from
// agentx.json, and a team that writes its old values there sees no change.

const node = { id: "n", name: "n" }
const agent = (name: string) => ({ name, workspace: "/tmp/w", tier: "claude-code" })

/** The names the Hub's topic list held before, as one team's config. */
const TEAM = {
  node,
  people: [{ id: "sam", name: "Sam Porter" }],
  agents: { "devops-agent": agent("DevOps"), "coder-agent": agent("Coder"), "billing-agent": agent("Billing Studio") },
  business: { name: "Acme", roles: { sales: { title: "Sales" }, pm: { title: "PM" } } },
  dashboard: { hub: { ignoreWords: ["Kickoff"] } },
}

describe("defaults name no agent, person or place", () => {
  const c = daemonConfigSchema.parse({ node })

  it("leaves every agent setting empty", () => {
    expect(c.decisions.routing.codexTrial).toMatchObject({ agents: [], reviewer: "" })
    expect(c.requests.promises.prLead).toBe("")
    expect(c.rules.registryAgent).toBe("")
  })

  it("uses the machine's own time zone", () => {
    expect(c.calls.quietHours.timeZone).toBe(machineTimeZone())
    expect(c.requests.flow.timeZone).toBe(machineTimeZone())
  })

  it("keeps the values a team writes", () => {
    const t = daemonConfigSchema.parse({
      node,
      requests: { promises: { prLead: "lead" }, flow: { timeZone: "Africa/Tunis" } },
      calls: { quietHours: { timeZone: "Africa/Tunis" } },
      rules: { enabled: true, registryAgent: "lead" },
      decisions: { routing: { codexTrial: { agents: ["a", "b"], reviewer: "lead" } } },
    })
    expect(t.requests.promises.prLead).toBe("lead")
    expect(t.requests.flow.timeZone).toBe("Africa/Tunis")
    expect(t.calls.quietHours.timeZone).toBe("Africa/Tunis")
    expect(t.rules.registryAgent).toBe("lead")
    expect(t.decisions.routing.codexTrial).toMatchObject({ agents: ["a", "b"], reviewer: "lead" })
  })
})

describe("own words come from the config", () => {
  const own = new Set(ownWords(daemonConfigSchema.parse(TEAM)))

  it("holds people, agents, roles, the company and the extra words", () => {
    for (const w of ["sam", "porter", "devops-agent", "devops", "coder", "billing", "sales", "pm", "acme", "kickoff"]) expect(own, w).toContain(w)
    // A two-word agent name may hold a product's name, which is a topic.
    expect(own).not.toContain("studio")
  })

  it("the Hub takes none of them for a topic, and still finds the real one", () => {
    expect(topicWords("Close DevOps's promise on Kestrel for Acme", own)).toEqual(["Kestrel"])
    expect(homeTopic("https://gitlab.example.com/tools/acme/-/issues/7", own)).toEqual({ issue: "tools/acme#7" })
  })

  it("adds nothing when the config names nobody", () => {
    expect(ownWords(daemonConfigSchema.parse({ node }))).toEqual([])
  })

  it("reads the page's list, and none outside a browser", () => {
    expect([...ownWordsOf({ AX_HUB: { ownWords: ["acme", 3] } } as any)]).toEqual(["acme"])
    expect(ownWordsOf().size).toBe(0)
  })
})

describe("a team's own server name", () => {
  it("is said by what it is", () => {
    const github = stepLabel("mcp__plugin_github_github__list_issues")
    expect(stepLabel("mcp__acme_gitlab_server__list_issues")).toBe("Checking GitLab")
    expect(stepLabel("mcp__acme-github__list_issues")).toBe(github)
  })
})
