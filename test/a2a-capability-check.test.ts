import { describe, it, expect } from "vitest"
import { needsOf, missingAccess, agentsWithAccess, capabilityRefusal } from "../src/a2a/capability-check"
import { daemonConfigSchema } from "../src/daemon/config"
import type { AgentDef } from "../src/daemon/config"

// #2467 item 4: capability check before a hand-off.

const parseAgent = (def: Record<string, unknown>): AgentDef =>
  daemonConfigSchema.parse({ node: { id: "n", name: "n" }, agents: { a: def } }).agents.a
const agent = (reach?: AgentDef["reach"]): AgentDef =>
  parseAgent({ name: "a", workspace: "/tmp/x", tier: "claude-code", ...(reach ? { reach } : {}) })

describe("needsOf", () => {
  it("reads ssh hosts in the usual forms", () => {
    expect(needsOf("Please ssh deploy@web-1 and restart nginx")).toEqual([{ kind: "ssh", host: "web-1" }])
    expect(needsOf("ssh -p 2222 db.example.com, then check disk")).toEqual([{ kind: "ssh", host: "db.example.com" }])
    expect(needsOf("SSH to web-1 and check logs. Then ssh into the db-1.")).toEqual([
      { kind: "ssh", host: "web-1" },
      { kind: "ssh", host: "db-1" },
    ])
  })

  it("does not take common words after ssh for a host", () => {
    expect(needsOf("Add my ssh key to the box")).toEqual([])
    expect(needsOf("The ssh access is broken; check the ssh config")).toEqual([])
    expect(needsOf("ssh into the server and look")).toEqual([])
  })

  it("reads repos only in a sentence that says merge", () => {
    expect(needsOf("Please merge acme/app#12 when green.")).toEqual([{ kind: "merge", repo: "acme/app" }])
    expect(needsOf("Merge https://github.com/acme/app/pull/12 now")).toEqual([{ kind: "merge", repo: "acme/app" }])
    expect(needsOf("merge https://gitlab.example.com/group/sub/site/-/merge_requests/7")).toEqual([{ kind: "merge", repo: "group/sub/site" }])
    expect(needsOf("Review acme/app#12. It was merged yesterday.")).toEqual([])
  })

  it("does not count a merge that is ruled out or only placed in time (pm review of #3029)", () => {
    expect(needsOf("Review acme/app#12, do not merge")).toEqual([])
    expect(needsOf("Review acme/app#12 but don't merge it.")).toEqual([])
    expect(needsOf("Check acme/app#12 — don’t merge yet")).toEqual([])
    expect(needsOf("Never merge acme/app#12 on a Friday.")).toEqual([])
    expect(needsOf("Fix acme/app#12 without merging.")).toEqual([])
    expect(needsOf("Run the tests on acme/app#12 before you merge.")).toEqual([])
    expect(needsOf("Look at acme/app#12 after the merge.")).toEqual([])
    expect(needsOf("No merge on acme/app#12 today.")).toEqual([])
    expect(needsOf("Review acme/app#12, then merge it.")).toEqual([{ kind: "merge", repo: "acme/app" }])
    expect(needsOf("Don't wait: merge acme/app#12.")).toEqual([{ kind: "merge", repo: "acme/app" }])
  })

  it("reads only host-like names after ssh (pm review of #3029)", () => {
    expect(needsOf("ssh works on web-1 now")).toEqual([])
    expect(needsOf("ssh fails since the restart")).toEqual([])
    expect(needsOf("ssh host2 and check")).toEqual([{ kind: "ssh", host: "host2" }])
    expect(needsOf("ssh root@gateway and check")).toEqual([{ kind: "ssh", host: "gateway" }])
    expect(needsOf("ssh gateway and check", ["Gateway"])).toEqual([{ kind: "ssh", host: "gateway" }])
  })

  it("reads a PR link with no scheme as its repo, not the forge's host", () => {
    expect(needsOf("Merge github.com/acme/app/pull/12 now")).toEqual([{ kind: "merge", repo: "acme/app" }])
    expect(needsOf("merge gitlab.example.com/group/site/-/merge_requests/7")).toEqual([{ kind: "merge", repo: "group/site" }])
  })

  it("finds nothing in a plain message", () => {
    expect(needsOf("Write the weekly report and send it to the owner.")).toEqual([])
  })
})

describe("missingAccess", () => {
  it("is permissive when the kind is not declared", () => {
    expect(missingAccess(agent(), [{ kind: "ssh", host: "web-1" }])).toEqual([])
    expect(missingAccess(agent({ merge: ["acme/app"] }), [{ kind: "ssh", host: "web-1" }])).toEqual([])
  })

  it("names what a declared list lacks, case-insensitive, with * for any", () => {
    const def = agent({ hosts: ["Web-1"], merge: ["*"] })
    expect(missingAccess(def, [{ kind: "ssh", host: "web-1" }, { kind: "merge", repo: "x/y" }])).toEqual([])
    expect(missingAccess(def, [{ kind: "ssh", host: "db-1" }])).toEqual([{ kind: "ssh", host: "db-1" }])
  })
})

describe("capabilityRefusal", () => {
  const agents: Record<string, AgentDef> = {
    coder: agent({ hosts: [], merge: [] }),
    devops: agent({ hosts: ["web-1"], merge: ["acme/app"] }),
    ops2: agent({ hosts: ["*"] }),
    plain: agent(),
  }

  it("refuses and names the agent that declares it", () => {
    const r = capabilityRefusal("coder", "Merge acme/app#12 please.", agents)
    expect(r?.missing).toEqual([{ kind: "merge", repo: "acme/app" }])
    expect(r?.instead).toEqual(["devops"])
    expect(r?.why).toContain('Send it to "devops" instead')
  })

  it("suggests only agents that cover every need, never the caller", () => {
    const r = capabilityRefusal("coder", "ssh web-1, then merge acme/app#3.", agents, ["devops"])
    expect(r?.instead).toEqual([])
    expect(r?.why).toContain("No agent on this machine declares it")
    expect(capabilityRefusal("coder", "ssh web-1 and look", agents)?.instead).toEqual(["devops", "ops2"])
  })

  it("lets through a callee with no access, a covered need, or no need", () => {
    expect(capabilityRefusal("plain", "ssh web-1", agents)).toBeNull()
    expect(capabilityRefusal("devops", "ssh web-1 and merge acme/app#1", agents)).toBeNull()
    expect(capabilityRefusal("coder", "Write the docs page", agents)).toBeNull()
    expect(capabilityRefusal("nobody", "ssh web-1", agents)).toBeNull()
  })

  it("lets through a review that says do not merge (pm review of #3029)", () => {
    expect(capabilityRefusal("coder", "Review acme/app#12, do not merge", agents)).toBeNull()
  })

  it("reads a plain host name some agent declares", () => {
    const withGateway = { ...agents, gw: agent({ hosts: ["gateway"] }) }
    expect(capabilityRefusal("coder", "ssh gateway and look", withGateway)?.instead).toEqual(["gw", "ops2"])
  })
})

describe("config", () => {
  it("accepts reach on an agent and rejects unknown keys", () => {
    expect(agent({ hosts: ["web-1"] }).reach).toEqual({ hosts: ["web-1"] })
    expect(() => parseAgent({ name: "a", workspace: "/tmp/x", tier: "claude-code", reach: { ssh: ["x"] } })).toThrow()
  })

  it("defaults the check to refuse", () => {
    expect(daemonConfigSchema.parse({ node: { id: "n", name: "n" } }).mesh.delegation.capabilityCheck).toBe("refuse")
  })
})
