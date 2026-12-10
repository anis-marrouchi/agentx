import { describe, expect, it } from "vitest"
import { parseSlackIds, slackSetupProblems } from "../src/channels/slack-allow"

describe("parseSlackIds: Who may write and Channels in Settings (#2118 PR 2)", () => {
  it("takes commas, spaces and new lines, drops repeats, keeps the order", () => {
    expect(parseSlackIds("U012AB, T0XYZ\nU012AB  W9", "people")).toEqual({ ids: ["U012AB", "T0XYZ", "W9"] })
    expect(parseSlackIds(["C1", " G2 "], "channels")).toEqual({ ids: ["C1", "G2"] })
  })
  it("takes * alone for anyone", () => {
    expect(parseSlackIds("*", "people")).toEqual({ ids: ["*"] })
    expect(parseSlackIds("U1, *", "people").error).toMatch(/\* alone/)
  })
  it("refuses a name or @handle and says which one", () => {
    expect(parseSlackIds("U1, @anis", "people").error).toBe("\"@anis\" is not a Slack user or team id. Use ids such as U012AB3CD or T012AB3CD, or * for anyone.")
    expect(parseSlackIds("#general", "channels").error).toBe("\"#general\" is not a Slack channel id. Use ids such as C012AB3CD.")
    expect(parseSlackIds("*", "channels").error).toMatch(/not a Slack channel id/)
  })
  it("gives an empty list for nothing", () => {
    expect(parseSlackIds("", "people")).toEqual({ ids: [] })
    expect(parseSlackIds(undefined, "channels")).toEqual({ ids: [] })
  })
})

describe("slackSetupProblems: what doctor says about Slack (#2118 PR 2)", () => {
  const agents = new Set(["lead"])
  const ok = { enabled: true, botToken: "${B}", appToken: "${A}", agentBinding: "lead", allowFrom: ["U1"] }
  const env = { B: "xoxb-1", A: "xapp-1" }

  it("is quiet when Slack is off or set up", () => {
    expect(slackSetupProblems(undefined, agents, env)).toEqual([])
    expect(slackSetupProblems({ enabled: false }, agents, env)).toEqual([])
    expect(slackSetupProblems(ok, agents, env)).toEqual([])
  })
  it("fails with no one allowed: every message is dropped", () => {
    const p = slackSetupProblems({ ...ok, allowFrom: [] }, agents, env)
    expect(p).toEqual([expect.objectContaining({ severity: "fail", title: expect.stringMatching(/no one may write/) })])
  })
  it("fails on a missing token or an unset variable, warns on an unknown or missing agent", () => {
    expect(slackSetupProblems({ ...ok, appToken: undefined }, agents, env).map((p) => p.title)).toEqual([expect.stringMatching(/appToken is not set/)])
    expect(slackSetupProblems(ok, agents, { B: "xoxb-1" }).map((p) => p.title)).toEqual([expect.stringMatching(/A is not set in the environment/)])
    expect(slackSetupProblems({ ...ok, agentBinding: "ghost" }, agents, env)).toEqual([expect.objectContaining({ severity: "fail", title: expect.stringMatching(/"ghost"/) })])
    expect(slackSetupProblems({ ...ok, agentBinding: "" }, agents, env)).toEqual([expect.objectContaining({ severity: "warn" })])
  })
  it("warns when a token variable holds the wrong kind of token", () => {
    const p = slackSetupProblems(ok, agents, { B: "xapp-1", A: "xapp-1" })
    expect(p).toEqual([expect.objectContaining({ severity: "fail", title: expect.stringMatching(/botToken: B does not start with xoxb-/) })])
  })
})
