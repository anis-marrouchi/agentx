import { describe, expect, it } from "vitest"
import { explainAccess, checkGrantLevel, BAD_HOME, VERB_LEVEL, type ExplainDeps } from "../src/coord/explain"
import { explainLines } from "../src/commands/coord"
import { isMeshGatedPath } from "../src/daemon/mesh-auth"
import { NO_GRANT, PAUSED, WAITING_HOST } from "../src/guests/grants"
import type { GuestGrant } from "../src/guests/store"

// explain (#2150 PR C): may <who> <read|post|claim|complete> on <home>, and
// which rule says so. The same rule checks the coordination verbs run.

const HOME = "o/r#5"

function grant(over: Partial<GuestGrant> = {}): GuestGrant {
  return {
    id: "g_12", name: "Support", guest: "Acme", agentId: "a", folders: [], skills: [], commands: [],
    homes: [HOME], level: "act", state: "active", tokenId: "t1",
    createdAt: "2026-12-01T00:00:00.000Z", expiresAt: "2027-01-01T00:00:00.000Z", usage: { turns: 0, tokens: 0 },
    ...over,
  }
}

function deps(over: Partial<ExplainDeps> & { grants?: GuestGrant[] } = {}): ExplainDeps {
  const grants = over.grants ?? [grant()]
  return {
    hasAgent: over.hasAgent ?? ((id) => id === "a" || id === "b"),
    getGrant: over.getGrant ?? ((id) => grants.find((g) => g.id === id) ?? null),
    holder: over.holder ?? (() => null),
  }
}

const run = (who: string, action: string | undefined, d = deps(), home: unknown = HOME) => {
  const out = explainAccess({ who, home, action }, d)
  if (!out.ok) throw new Error(out.error)
  return out.explanation
}
const rule = (e: ReturnType<typeof run>, name: string) => e.because.find((r) => r.rule === name)

describe("explain: guests", () => {
  it("an active grant at act with the home listed may claim, and says why", () => {
    const e = run("guest:g_12", "claim")
    expect(e.allowed).toBe(true)
    expect(e.because.map((r) => r.rule)).toEqual(["grant.known", "grant.active", "grant.homes", "grant.level", "home.lease", "ask"])
    expect(rule(e, "grant.homes")).toEqual({ rule: "grant.homes", ok: true, detail: "o/r#5 listed" })
  })

  it("a propose grant cannot claim; it needs act", () => {
    const e = run("guest:g_12", "claim", deps({ grants: [grant({ level: "propose" })] }))
    expect(e.allowed).toBe(false)
    expect(rule(e, "grant.level")).toEqual({ rule: "grant.level", ok: false, detail: "propose cannot claim; needs act" })
  })

  it("verb levels follow the design: read report, post propose, claim and complete act", () => {
    expect(VERB_LEVEL).toEqual({ read: "report", post: "propose", claim: "act", complete: "act" })
    expect(checkGrantLevel("report", "read").ok).toBe(true)
    expect(checkGrantLevel("report", "post").ok).toBe(false)
    expect(checkGrantLevel("propose", "post").ok).toBe(true)
    expect(checkGrantLevel("propose", "complete").ok).toBe(false)
  })

  it("a grant with no homes has no coordination access (B5)", () => {
    for (const homes of [undefined, []]) {
      const e = run("guest:g_12", "read", deps({ grants: [grant({ homes })] }))
      expect(e.allowed).toBe(false)
      expect(rule(e, "grant.homes")?.detail).toBe("no request homes on this grant; the host adds them")
    }
  })

  it("a home the grant does not list is refused; listed homes are compared normalised", () => {
    expect(rule(run("guest:g_12", "read", deps(), "o/r#6"), "grant.homes")).toMatchObject({ ok: false, detail: "o/r#6 not listed" })
    const e = run("guest:g_12", "read", deps({ grants: [grant({ homes: ["https://github.com/o/r/issues/5"] })] }), "https://github.com/o/r/issues/5")
    expect(rule(e, "grant.homes")?.ok).toBe(true)
  })

  it("pending, paused and ended grants say why", () => {
    const of = (state: GuestGrant["state"]) => rule(run("guest:g_12", "read", deps({ grants: [grant({ state })] })), "grant.active")
    expect(of("pending")).toEqual({ rule: "grant.active", ok: false, detail: WAITING_HOST })
    expect(of("paused")).toEqual({ rule: "grant.active", ok: false, detail: PAUSED })
    expect(of("ended")).toEqual({ rule: "grant.active", ok: false, detail: NO_GRANT })
  })

  it("an unknown grant is refused with no further rules", () => {
    const e = run("guest:nope", "read")
    expect(e.allowed).toBe(false)
    expect(e.because).toEqual([{ rule: "grant.known", ok: false, detail: NO_GRANT }, expect.objectContaining({ rule: "ask" })])
  })

  it("a guest's claim checks the lease on the grant's agent lane", () => {
    const seen: string[] = []
    const e = run("guest:g_12", "claim", deps({ holder: (agentId, home) => { seen.push(`${agentId}|${home}`); return { holderId: "lease-1", taskId: "t9", startedAt: 0 } } }))
    expect(seen).toEqual(["a|o/r#5"])
    expect(e.allowed).toBe(false)
    expect(e.holder).toEqual({ lane: "a", kind: "local", holderId: "lease-1", taskId: "t9", since: "1970-01-01T00:00:00.000Z", expiresAt: null })
    expect(rule(e, "home.lease")?.ok).toBe(false)
  })
})

describe("explain: local agents", () => {
  it("a known agent may read and post", () => {
    for (const action of ["read", "post"]) expect(run("b", action).allowed).toBe(true)
  })

  it("an unknown agent is refused", () => {
    const e = run("zed", "read")
    expect(e.allowed).toBe(false)
    expect(rule(e, "agent.known")?.detail).toBe('no agent "zed" on this node')
  })

  it("a claim on a held home waits; the holder is shown on every action", () => {
    const d = deps({ holder: () => ({ holderId: "lease-2", startedAt: 1000 }) })
    expect(run("b", "claim", d).allowed).toBe(false)
    const read = run("b", "read", d)
    expect(read.allowed).toBe(true)
    expect(read.holder?.holderId).toBe("lease-2")
  })

  it("complete is checked per step, so it neither allows nor refuses here", () => {
    const e = run("b", "complete")
    expect(rule(e, "step.owner")?.ok).toBeNull()
    expect(e.allowed).toBe(true)
  })
})

describe("explain: input", () => {
  it("ask is always shown as not checked until #2116 and does not count", () => {
    const e = run("b", "read")
    expect(e.because.at(-1)).toEqual({ rule: "ask", ok: null, detail: "not checked until #2116" })
  })

  it("action defaults to read", () => {
    expect(run("b", undefined).action).toBe("read")
  })

  it("a home that names no project, an unknown action or no who is a 400", () => {
    expect(explainAccess({ who: "b", home: "#5", action: "read" }, deps())).toEqual({ ok: false, status: 400, error: BAD_HOME })
    expect(explainAccess({ who: "b", home: HOME, action: "merge" }, deps())).toMatchObject({ ok: false, status: 400 })
    expect(explainAccess({ who: "", home: HOME }, deps())).toMatchObject({ ok: false, status: 400 })
  })

  it("the route is mesh gated: it names grants and lease holders", () => {
    expect(isMeshGatedPath("/api/coord/explain")).toBe(true)
  })

  it("the CLI prints the verdict and one line per rule", () => {
    const lines = explainLines(run("guest:g_12", "claim", deps({ grants: [grant({ level: "propose" })] })))
    expect(lines[0]).toContain("not allowed")
    expect(lines.some((l) => l.includes("grant.level") && l.includes("propose cannot claim; needs act"))).toBe(true)
  })
})
