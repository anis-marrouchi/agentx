// #2467 item 7: one owner per home. Over 5 agents on one home in a day,
// a hand-off there tells its callee the count and the one owner.
import { describe, it, expect, onTestFinished } from "vitest"
import Database from "better-sqlite3"
import { DelegationManager, type CalleeRun, type CallerTurn, type DelegationDeps } from "../src/a2a/delegation"
import { HandoffStore } from "../src/a2a/handoff-store"
import { CROWDED_HOME_MARKER, agentsOf, crowdedHome, ownerOf, type HomeActor } from "../src/a2a/home-owner"

const HOME = "noqta/noqta#409"
const H = 3_600_000

function turn(agentId: string): CallerTurn {
  return { agentId, taskId: `run-${agentId}`, context: { channel: "a2a", chatId: `chat-${agentId}` } }
}

function proc(over: Partial<DelegationDeps> = {}) {
  const db = new Database(":memory:")
  onTestFinished(() => db.close())
  const logs: string[] = []
  const runs: Array<{ callee: string; message: string }> = []
  let clock = Date.parse("2026-12-04T00:00:00Z")
  const mgr = new DelegationManager({
    timeoutMs: 60_000,
    pollMs: 1,
    store: new HandoffStore(db),
    homeAgentLimit: 5,
    now: () => clock,
    runLocal: (callee, message, _context, opts) => {
      runs.push({ callee, message })
      opts.onStart(`run-${runs.length}`)
      // Answered at once: the next hand-off on the home does not wait.
      return Promise.resolve<CalleeRun>({ content: "ok" })
    },
    runPeer: () => new Promise<string>(() => {}),
    injectTurn: async () => ({ content: "ok" }),
    isChatBusy: () => false,
    log: (m) => logs.push(m),
    ...over,
  })
  onTestFinished(() => mgr.stop())
  const send = async (caller: string, callee: string, message = `work on ${HOME}`, home: string | null = HOME) => {
    clock += 60_000
    mgr.start({ caller: turn(caller), callee, message, home: home ?? undefined })
    await new Promise((r) => setTimeout(r, 5))
  }
  return { mgr, logs, runs, send, advance: (ms: number) => { clock += ms } }
}

describe("crowdedHome", () => {
  const rows = (pairs: Array<[string, string]>): HomeActor[] => pairs.map(([caller, callee], i) => ({ caller, callee, startedAt: i }))

  it("counts callers and callees once each, never the unnamed caller", () => {
    expect(agentsOf(rows([["a", "b"], ["b", "a"], ["?", "c"]]))).toEqual(["a", "b", "c"])
  })

  it("names the agent that took the most hand-offs, earliest on a tie", () => {
    expect(ownerOf(rows([["a", "b"], ["c", "d"], ["e", "d"]]))).toBe("d")
    expect(ownerOf(rows([["a", "b"], ["c", "d"]]))).toBe("b")
    expect(ownerOf([])).toBeUndefined()
  })

  it("is quiet at the limit and speaks one over it", () => {
    const five = rows([["a", "b"], ["c", "d"], ["e", "b"]])
    expect(crowdedHome(five, HOME, 5, "b")).toBeNull()
    const six = rows([["a", "b"], ["c", "d"], ["e", "b"], ["f", "b"]])
    const crowd = crowdedHome(six, HOME, 5, "d")!
    expect(crowd.agents).toHaveLength(6)
    expect(crowd.owner).toBe("b")
    expect(crowd.note.startsWith(CROWDED_HOME_MARKER)).toBe(true)
    expect(crowd.note).toContain("Its owner is b.")
    expect(crowdedHome(six, HOME, 5, "b")!.note).toContain(`You own ${HOME}`)
    expect(crowdedHome(six, HOME, 0, "d")).toBeNull()
  })
})

describe("a hand-off on a crowded home (#2467 item 7)", () => {
  it("tells the callee the count and the owner once a sixth agent acts on the home", async () => {
    const p = proc()
    await p.send("pm-agent", "coder-agent")
    await p.send("secretary-agent", "coder-agent")
    await p.send("coo-agent", "devops-agent")
    await p.send("coder-agent", "devops-agent")
    // Five agents so far: no note.
    expect(p.runs).toHaveLength(4)
    expect(p.runs.every((r) => !r.message.includes(CROWDED_HOME_MARKER))).toBe(true)
    await p.send("marketing-agent", "devops-agent")
    const last = p.runs[p.runs.length - 1]
    expect(last.message.startsWith(CROWDED_HOME_MARKER)).toBe(true)
    expect(last.message).toContain(`6 agents acted on ${HOME}`)
    // devops-agent took three hand-offs there, coder-agent two.
    expect(last.message).toContain(`You own ${HOME}`)
    expect(last.message.endsWith(`work on ${HOME}`)).toBe(true)
    expect(p.mgr.crowdedHomeNotes()).toBe(1)
    expect(p.logs.filter((l) => l.includes(`agents acted on ${HOME}`))).toHaveLength(1)
  })

  it("logs a crowded home once a day, but tells every callee, and names the owner to the others", async () => {
    const p = proc()
    // a..e and owner: six agents at the fifth send.
    for (const c of ["a", "b", "c", "d", "e"]) await p.send(c, "owner")
    await p.send("f", "owner")
    expect(p.mgr.crowdedHomeNotes()).toBe(2)
    expect(p.logs.filter((l) => l.includes(`agents acted on ${HOME}`))).toHaveLength(1)
    expect(p.runs[p.runs.length - 1].message).toContain(`You own ${HOME}`)
    await p.send("owner", "g")
    expect(p.runs[p.runs.length - 1].message).toContain("Its owner is owner.")
  })

  it("counts only the last day", async () => {
    const p = proc()
    for (const c of ["a", "b", "c", "d"]) await p.send(c, "owner")
    p.advance(25 * H)
    await p.send("e", "owner")
    expect(p.runs).toHaveLength(5)
    expect(p.runs[p.runs.length - 1].message.includes(CROWDED_HOME_MARKER)).toBe(false)
  })

  it("leaves hand-offs with no home, and a limit of 0, alone", async () => {
    const off = proc({ homeAgentLimit: 0 })
    for (const c of ["a", "b", "c", "d", "e", "f"]) await off.send(c, "owner")
    expect(off.runs).toHaveLength(6)
    expect(off.runs.some((r) => r.message.includes(CROWDED_HOME_MARKER))).toBe(false)
    const none = proc()
    for (const c of ["a", "b", "c", "d", "e", "f"]) await none.send(c, "owner", "no home here", null)
    expect(none.runs.some((r) => r.message.includes(CROWDED_HOME_MARKER))).toBe(false)
  })
})
