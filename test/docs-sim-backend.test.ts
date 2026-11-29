import { describe, expect, it } from "vitest"
import { SIM_DEFAULT_MODEL, SimBackend, runLineText } from "../docs/.vitepress/theme/sim/app/backend"
import { SEED_MODELS } from "../src/agents/conventions/seed-models"
import type { SimSeed } from "../docs/.vitepress/theme/sim/types"

const seed = (): SimSeed => ({
  agents: [{ id: "coder", name: "Coder", role: "Fixes code" }, { id: "devops", name: "DevOps" }],
  threads: [{ id: "t-devops", agent: "devops", messages: [{ role: "user", text: "Ready?" }, { role: "assistant", text: "Yes." }] }],
  waiting: [{ key: "card:pub", agent: "devops", question: "Publish it?" }],
})
const get = (b: SimBackend, path: string) => b.handle("GET", new URL(path, "http://x"), undefined)
const post = (b: SimBackend, path: string, body: unknown) => b.handle("POST", new URL(path, "http://x"), body)
const noWait = () => Promise.resolve()

describe("desktop simulator fake backend (#2639)", () => {
  it("answers the Hub shell's reads from the seed", () => {
    const b = new SimBackend(seed())
    expect((get(b, "/api/agents").json as { id: string }[]).map((a) => a.id)).toEqual(["coder", "devops"])
    const rows = (get(b, "/api/admin/hub/agents?dayStart=0").json as { rows: { id: string; state: string; asks?: unknown[] }[] }).rows
    expect(rows.find((r) => r.id === "devops")).toMatchObject({ state: "needs", asks: [{ key: "card:pub" }] })
    expect(get(b, "/api/admin/approvals").json).toMatchObject({ desk: { count: 1, items: [{ key: "card:pub", title: "Publish it?", agent: "DevOps" }] } })
    expect(get(b, "/api/assistant/threads?agent=devops").json).toEqual({ threads: [{ id: "t-devops" }] })
    expect(get(b, "/api/assistant/thread?id=t-devops").json).toMatchObject({ node: "sim", messages: [{ role: "user" }, { role: "assistant", status: "done" }] })
  })

  it("a send waits for the scenario's reply, which streams and ends the run", async () => {
    const b = new SimBackend(seed())
    const { threadId } = post(b, "/api/assistant", { agentId: "coder", message: "Fix it" }).json as { threadId: string }
    const t = get(b, "/api/assistant/thread?id=" + threadId).json as { messages: { status: string; taskId: string | null }[] }
    const pending = t.messages[1]
    expect(pending.status).toBe("pending")
    const words: string[] = []
    let ended = false
    b.listen(pending.taskId!, { chunk: (w) => words.push(w), end: () => { ended = true } })
    await b.push({ kind: "reply", thread: threadId, text: "Fixed it now." }, noWait)
    expect(words.join("")).toBe("Fixed it now.")
    expect(ended).toBe(true)
    expect(get(b, "/api/assistant/thread?id=" + threadId).json).toMatchObject({ messages: [{}, { status: "done", content: "Fixed it now." }] })
  })

  it("an answer takes the question off the list and tells the app", () => {
    const b = new SimBackend(seed())
    let changes = 0
    b.onChange(() => changes++)
    post(b, "/api/admin/wall/decide", { key: "card:pub", action: "yes" })
    expect(get(b, "/api/admin/approvals").json).toMatchObject({ desk: { count: 0, items: [] } })
    expect(changes).toBe(1)
  })

  it("a reply to an agent with no chat yet starts one", async () => {
    const b = new SimBackend(seed())
    await b.push({ kind: "reply", thread: "coder", text: "Hello." }, noWait)
    expect(get(b, "/api/assistant/threads?agent=coder").json).toEqual({ threads: [{ id: "t-coder" }] })
  })

  it("a path it does not know answers 404 and is noted", () => {
    const b = new SimBackend(seed())
    expect(get(b, "/api/admin/wall/menu").status).toBe(404)
    expect(b.misses).toEqual(["GET /api/admin/wall/menu"])
  })

  it("shows a current model, from the pickers' own list (review C2)", () => {
    const agents = get(new SimBackend(seed()), "/api/agents").json as { model: string; tier: string }[]
    expect(agents[0]).toEqual(expect.objectContaining({ tier: "claude-code", model: SIM_DEFAULT_MODEL }))
    expect(SEED_MODELS["claude-code"].map((m) => m.id)).toContain(SIM_DEFAULT_MODEL)
    expect(SIM_DEFAULT_MODEL).not.toMatch(/-4-/)
  })

  it("waits seed.loadMs on the first read of a page only, so the skeletons show (review C3)", () => {
    const b = new SimBackend({ ...seed(), loadMs: 700 })
    const u = new URL("http://x/api/admin/wall?peer=fleet")
    expect(b.delayFor(u)).toBe(700)
    expect(b.delayFor(u)).toBe(60)
    expect(new SimBackend(seed()).delayFor(u)).toBe(60)
  })

  it("a request shows on the feed, its run streams tool calls, ticks the plan and ends it Done (review C3)", async () => {
    const b = new SimBackend(seed())
    await b.push({ kind: "request", request: { id: "req-1", headline: "Fix the button", agent: "coder", plan: [{ name: "Find it" }, { name: "Fix it" }] } }, noWait)
    expect(get(b, "/api/admin/wall?peer=fleet&days=7&quick=1").json).toMatchObject({ posts: [{ id: "req-1", state: "in_progress", owner: "coder" }] })

    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let calls = 0
    const wait = () => (++calls === 3 ? gate : Promise.resolve())
    await b.push({ kind: "run", request: "req-1", lines: [{ plan: 0, state: "done" }, { tool: "Read", input: "{}", result: "a\nb" }, "Fixed."], result: "Works now.", await: false }, wait)
    // Held after the tool call, before its result: the run is live.
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
    const mid = get(b, "/api/admin/wall/thread?id=req-1").json as { post: { lastRun: { taskId: string } }; events: { kind: string; status: string }[]; plan: { state: string }[] }
    const taskId = mid.post.lastRun.taskId
    expect(mid.events.at(-1)).toMatchObject({ kind: "run", status: "in-flight", ref: taskId })
    expect(mid.plan.map((s) => s.state)).toEqual(["done", "pending"])
    const live = get(b, "/api/live?quick=1").json as { nodes: { agents: { id: string; runningTasks: { id: string; chatId: string }[] }[] }[] }
    expect(live.nodes[0].agents.find((a) => a.id === "coder")?.runningTasks).toEqual([expect.objectContaining({ id: taskId, chatId: "req-1" })])

    const out: string[] = []
    let ended = false
    const l = b.listen(taskId, { chunk: (t) => out.push(t), end: () => { ended = true } })
    expect(l.initial).toBe("→ Read({})\n")
    expect(l.message).toBe("Fix the button")
    release()
    for (let i = 0; i < 20 && !ended; i++) await new Promise((r) => setTimeout(r, 0))
    expect(ended).toBe(true)
    expect(out.join("")).toBe("← a b\nFixed.\n")
    const end = get(b, "/api/admin/wall/thread?id=req-1").json as { post: { state: string; result: { text: string } }; events: { status: string }[]; plan: { state: string }[] }
    expect(end.post).toMatchObject({ state: "done", result: { text: "Works now." } })
    expect(end.events.at(-1)?.status).toBe("ok")
    expect(end.plan.map((s) => s.state)).toEqual(["done", "done"])
    expect(get(b, "/api/task/history?task=" + taskId).json).toMatchObject({ ok: true, transcript: "→ Read({})\n← a b\nFixed.\n" })
  })

  it("a run line reads as the daemon's stream writes it", () => {
    expect(runLineText("Hello")).toEqual(["Hello\n"])
    expect(runLineText({ thought: "Hm\nyes" })).toEqual(["💭 Hm yes\n"])
    expect(runLineText({ tool: "Bash", input: "{\"command\":\"ls\"}" })).toEqual(["→ Bash({\"command\":\"ls\"})\n"])
  })
})
