import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { AgentMemory } from "../src/agents/agent-memory"
import { memoryContextLines, renderMemoryBlock } from "../src/agents/memory-context"
import { levelByRule, levelOf, levelText } from "../src/agents/memory-level"
import { MemoryStore, type MemoryFact } from "../src/agents/memory-store"
import { memory } from "../src/commands/memory"
import { improveConfigSchema } from "../src/daemon/config"
import { listRuns, undoRun } from "../src/improve/tidy"
import { planFactTidy, tidyStage } from "../src/improve/tidy-stage"

// #3728: importance decides what is kept, tidied at night and recalled.

const DAY = 86_400_000
const ALPHA = "acme/alpha"
const BETA = "acme/beta"
let tmp: string
let store: MemoryStore
let notes: AgentMemory

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-importance-"))
  store = new MemoryStore(tmp)
  notes = new AgentMemory({ baseDir: path.join(tmp, ".agentx") })
})
afterEach(() => rmSync(tmp, { recursive: true, force: true }))

const src = { channel: "dashboard", chatId: "c1", sender: "s", date: "2026-11-01" }
const add = (agent: string, content: string, over: Partial<MemoryFact> = {}, ageDays = 0): MemoryFact => {
  const { createdAt: _c, id: _i, ...rest } = over
  store.addMemory(agent, { agentId: agent, category: "fact", content, keywords: [], source: src, ...rest } as any)
  const all = store.getAll(agent)
  const f = all[all.length - 1]
  f.createdAt = new Date(Date.now() - ageDays * DAY).toISOString()
  store.rewrite(agent, all)
  return f
}
const texts = (facts: MemoryFact[]) => facts.map((f) => f.content)
const level = (content: string, category = "fact") => levelByRule({ category, content }).value

describe("the level of a saved fact", () => {
  it("is major for a decision, a promise, money, a correction or a surprise", () => {
    expect(level("The owner decided to keep the blue theme")).toBe("major")
    expect(level("The owner ruled that the folder is never cleared")).toBe("major")
    expect(level("The client said yes to the second design")).toBe("major")
    expect(level("We promised the client a demo on Monday")).toBe("major")
    expect(level("The yearly plan costs 1,200 EUR")).toBe("major")
    expect(level("Correction: the export runs on the second server")).toBe("major")
    expect(level("The nightly job unexpectedly removed two folders")).toBe("major")
  })
  it("is minor for a routine status and for every task note, normal otherwise", () => {
    expect(level("The release branch is merged")).toBe("minor")
    expect(level("The owner approved the plan, next step is the test", "task-state")).toBe("minor")
    expect(level("[Rotation memo — dashboard:c1] The owner approved the plan")).toBe("minor")
    expect(level("The user prefers short answers")).toBe("normal")
    expect(level("The theme is not yet decided")).toBe("normal")
  })
  it("keeps its reason and source with the fact", () => {
    const f = add("a", "The owner decided to keep the blue theme")
    expect(f.level).toMatchObject({ value: "major", reason: "an owner decision or approval", source: "rule" })
    expect(levelText(f)).toBe("major: an owner decision or approval (rule)")
  })
})

describe("what is kept", () => {
  it("an old major survives a full store; a minor goes first", () => {
    add("a", "The owner decided to keep the blue theme", {}, 400)
    add("a", "The user prefers short answers", {}, 300)
    const all = store.getAll("a")
    for (let i = 0; i < 520; i++) {
      all.push({ ...all[1], id: `m${i}`, content: `The branch number ${i} is merged`, level: undefined, createdAt: new Date(Date.now() - DAY).toISOString() })
    }
    store.rewrite("a", all)
    const run = store.prune("a")!
    const left = texts(store.getAll("a"))
    expect(left.length).toBeLessThan(522)
    expect(left).toContain("The owner decided to keep the blue theme")
    expect(left).toContain("The user prefers short answers")
    expect(run.changes.every((c) => c.before[0].content.includes("is merged"))).toBe(true)
  })

  it("a level set by hand sticks: no run changes it, and an agent does not change the owner's", async () => {
    const f = add("a", "The release branch is merged", { category: "task-state" }, 30)
    expect(store.setLevel("a", f.id, "major", { source: "owner", by: "owner", reason: "keep" })).toBe("set")
    expect(store.setLevel("a", f.id, "minor", { source: "agent", by: "a" })).toBe("owner-set")
    store.prune("a")
    await night()
    expect(levelOf(store.getAll("a")[0])).toMatchObject({ value: "major", reason: "keep", source: "owner" })
    expect(store.setLevel("a", "nope", "minor", { source: "owner", by: "owner" })).toBe("unknown")
  })

  it("a major is replaced only by a newer decision about the same project", () => {
    const older = add("a", "The owner decided the monthly price of the basic plan is 20 EUR", { project: ALPHA }, 90)
    const other = add("a", "The owner decided the monthly price of the basic plan is 30 EUR", { project: BETA }, 60)
    const newer = add("a", "The owner decided the monthly price of the basic plan is 25 EUR", { project: ALPHA }, 1)
    const plan = planFactTidy(store.getAll("a"), { now: Date.now(), staleDays: 30, max: 20 })
    for (const c of plan) expect(c.before.map((b) => b.id)).not.toContain(other.id)
    const gone = plan.flatMap((c) => c.before.filter((b) => b.id !== c.after?.id))
    for (const g of gone) expect([g.id, plan[0].after?.id, plan[0].reason]).toEqual([older.id, newer.id, "newer decision"])
  })

  it("a newer decision is stored, a repeat is not, and a note holding the words does not count", () => {
    add("a", "The owner approved the price of 20 EUR")
    expect(store.hasSimilar("a", "The owner approved the price of 20 EUR")).toBe(true)
    expect(store.hasSimilar("a", "The owner approved the price of 25 EUR")).toBe(false)
    add("b", "The owner approved the price of 20 EUR, next is the page", { category: "task-state" })
    expect(store.hasSimilar("b", "The owner approved the price of 20 EUR")).toBe(false)
  })
})

describe("recall with a project in hand", () => {
  const HERE = { project: ALPHA, channel: "dashboard" }
  const find = (agent: string, msg: string, cue = {}) => texts(store.findRelevant(msg, agent, 8, cue))

  it("a major fact one agent holds reaches another agent on that project", () => {
    add("b", "The owner decided to keep the blue theme", { project: ALPHA }, 200)
    add("b", "The user prefers short answers", { project: ALPHA })
    expect(find("a", "open the work again", HERE)).toEqual(["The owner decided to keep the blue theme"])
  })

  it("nothing of one project reaches work on another, or work with no project", () => {
    add("b", "The owner decided to keep the blue theme", { project: ALPHA })
    add("a", "The owner decided to ship the blue theme in May", { project: ALPHA })
    expect(find("a", "the blue theme", { ...HERE, project: BETA })).toEqual([])
    expect(find("a", "the blue theme", { channel: "dashboard" })).toEqual(["The owner decided to ship the blue theme in May"])
  })

  it("is not offered on a public channel, nor when it waits for review", () => {
    add("b", "The owner decided to keep the blue theme", { project: ALPHA })
    add("c", "The client said yes to the red theme", { project: ALPHA, review: "held" })
    expect(find("a", "theme", HERE)).toEqual(["The owner decided to keep the blue theme"])
    expect(find("a", "theme", { project: ALPHA, channel: "email" })).toEqual([])
  })

  it("a fact whose words name two projects belongs to neither", () => {
    add("b", `The owner decided ${ALPHA}#4 waits for ${BETA}#9`, { project: ALPHA })
    expect(find("a", "what waits", HERE)).toEqual([])
  })

  it("ranks by match, then level, then date, and stays within the prompt budget", () => {
    add("a", "The export button is green", {}, 3)
    add("a", "The owner decided the export button is blue", {}, 90)
    expect(find("a", "export button")[0]).toBe("The owner decided the export button is blue")
    for (let i = 0; i < 40; i++) add("b", `The owner decided point ${i}: ${"detail ".repeat(25)}`, { project: ALPHA })
    const block = renderMemoryBlock(memoryContextLines(store.findRelevant("export button", "a", 8, HERE), []))
    expect(block.length).toBeLessThanOrEqual(2400 + 200)
    expect(block).toContain("export button")
  })
})

const settings = (enabled = true) => improveConfigSchema.parse({ enabled, tidy: { enabled: true } })
async function night(reply?: unknown, enabled = true) {
  const db = new Database(":memory:")
  const calls: string[] = []
  const result = await tidyStage({
    store, notes, settings: settings(enabled), db, commit: true, byHand: true,
    call: async (input) => { calls.push(input); return { text: typeof reply === "string" ? reply : JSON.stringify(reply ?? { facts: [] }), usd: 0.001 } },
  })
  db.close()
  return { result, calls }
}

describe("the room majors take", () => {
  it("a project with many majors leaves room for the agent's own match, and the rest fill what is left", () => {
    for (let i = 0; i < 12; i++) add("a", `The owner decided rule ${i} for ${ALPHA}: ${`word${i} `.repeat(30)}`, { project: ALPHA })
    const own = add("b", `The gallery opens from the side menu in ${ALPHA}`, { project: ALPHA })
    const found = store.findRelevant("where does the gallery open", "b", 8, { project: ALPHA, channel: "dashboard" })
    const at = texts(found).indexOf(own.content)
    expect(at).toBeGreaterThan(0)
    expect(at).toBeLessThan(4)
    expect(found).toHaveLength(13)
    const block = renderMemoryBlock(memoryContextLines(found))
    expect(block).toContain("The gallery opens")
    expect(block.length).toBeLessThanOrEqual(2400)
    expect(block.length).toBeGreaterThan(2000)
  })
})

describe("the night: task notes into lasting facts", () => {
  const NOTE = "The owner approved the yearly price of 900 EUR. Next: update the page."
  const FACT = "The owner approved a yearly price of 900 EUR."

  it("writes the fact under the note's project, once, and lists it as undoable", async () => {
    const note = add("a", NOTE, { category: "task-state", project: ALPHA })
    const first = await night({ facts: [{ group: 1, content: FACT, keywords: ["price"] }] })
    expect(first.calls).toHaveLength(1)
    const saved = store.getAll("a").find((f) => f.category === "fact")!
    expect(saved).toMatchObject({ content: FACT, project: ALPHA, level: { value: "major", source: "rule" } })
    expect(store.getAll("a").find((f) => f.id === note.id)?.distilledAt).toBeTruthy()
    // Read once only.
    expect((await night()).calls).toHaveLength(0)
    // Recall counts do not stand in the way of undo.
    store.recordAccess("a", [saved.id])
    const run = listRuns(store, "a").find((r) => r.changes.some((c) => c.action === "add"))!
    expect(undoRun(store, run.runId, { notes }).restored).toHaveLength(1)
    expect(texts(store.getAll("a"))).toEqual([NOTE])
  })

  it("keeps at most two facts per project, and none that names another project or is a note", async () => {
    add("a", NOTE, { category: "task-state", project: ALPHA })
    await night({ facts: [
      { group: 1, content: `The owner decided ${BETA}#3 is stopped.` },
      { group: 1, content: "[Rotation memo — x] the owner approved it" },
      { group: 7, content: "The owner decided something elsewhere." },
      { group: 1, content: "The owner decided on the first thing." },
      { group: 1, content: "The client was promised a second review." },
      { group: 1, content: "The owner approved a third colour today." },
    ] })
    expect(texts(store.getAll("a").filter((f) => f.category === "fact"))).toEqual([
      "The owner decided on the first thing.", "The client was promised a second review.",
    ])
  })

  it("leaves the notes unread when the reply is broken, and makes no call with improve off", async () => {
    add("a", NOTE, { category: "task-state", project: ALPHA })
    expect((await night("sorry")).result.agents[0].unread).toBe(1)
    expect((await night(undefined, false)).calls).toHaveLength(0)
    expect(store.getAll("a")[0].distilledAt).toBeUndefined()
  })

  it("does not read notes from a source anyone can write to", async () => {
    add("a", NOTE, { category: "task-state", project: ALPHA, source: { ...src, channel: "email" } })
    expect((await night()).calls).toHaveLength(0)
  })

  it("lets old notes expire even when there are more than a night's changes", async () => {
    for (let i = 0; i < 30; i++) add("a", `Step ${i} of the work`, { category: "task-state" }, 20)
    await night()
    expect(store.getAll("a")).toHaveLength(0)
  })
})

describe("agentx memory facts", () => {
  it("level sets it, and refuses an unknown level", async () => {
    const cwd = process.cwd()
    const env = process.env.AGENTX_AGENT_ID
    delete process.env.AGENTX_AGENT_ID
    process.chdir(tmp)
    try {
      const f = add("a", "The user prefers short answers")
      await memory.parseAsync(["facts", "level", f.id, "major", "--agent", "a"], { from: "user" })
      expect(levelOf(new MemoryStore(tmp).getAll("a")[0])).toMatchObject({ value: "major", source: "owner" })
      await memory.parseAsync(["facts", "level", f.id, "huge", "--agent", "a"], { from: "user" })
      expect(process.exitCode).toBe(1)
      process.exitCode = 0
      process.env.AGENTX_AGENT_ID = "b"
      await memory.parseAsync(["facts", "level", f.id, "minor", "--agent", "a"], { from: "user" })
      expect(levelOf(new MemoryStore(tmp).getAll("a")[0]).value).toBe("major")
    } finally {
      process.exitCode = 0
      if (env === undefined) delete process.env.AGENTX_AGENT_ID; else process.env.AGENTX_AGENT_ID = env
      process.chdir(cwd)
    }
  })
})
