import { describe, expect, it } from "vitest"
import { SimBackend } from "../docs/.vitepress/theme/sim/app/backend"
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
})
