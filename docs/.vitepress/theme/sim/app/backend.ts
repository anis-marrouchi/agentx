// --- The simulator's fake backend (#2639) ---
//
// The real Hub (src/hub) runs in the AgentX window of the simulated desktop.
// Every read and write it makes lands here instead of on a daemon: the
// answers come from the scenario's seed and change as the scenario pushes
// events (an agent replies, a question arrives). The reply shapes are the
// daemon's own (ShellPage.tsx, waiting.ts, hub-agents.ts, chat-stream.ts).
// Nothing leaves the page.
import type { SimEvent, SimSeed, SimWaiting } from "../types"

export const SIM_NODE = "sim"

interface Msg { seq: number; role: "user" | "assistant"; content: string; status: "pending" | "done" | "error"; taskId: string | null }
interface Thread { id: string; agentId: string; messages: Msg[] }
interface Run { taskId: string; agent: string; thread: string; text: string; done: boolean; listeners: Set<RunListener> }
interface RunListener { chunk(text: string): void; end(): void }

/** A fixed day, so screenshots do not change from run to run. */
const NOW = Date.parse("2026-11-30T09:41:00Z")

export class SimBackend {
  agents: SimSeed["agents"]
  threads = new Map<string, Thread>()
  waiting: SimWaiting[]
  runs = new Map<string, Run>()
  status = new Map<string, "idle" | "working" | "done">()
  /** Paths the app asked for that this backend does not know (for checks). */
  misses: string[] = []
  private seq = 1
  private taskSeq = 1
  private changed = new Set<() => void>()

  constructor(seed: SimSeed) {
    this.agents = seed.agents
    this.waiting = [...(seed.waiting ?? [])]
    for (const a of seed.agents) this.status.set(a.id, a.status ?? "idle")
    for (const t of seed.threads ?? []) {
      this.threads.set(t.id, {
        id: t.id, agentId: t.agent,
        messages: t.messages.map((m) => ({ seq: this.seq++, role: m.role, content: m.text, status: "done", taskId: null })),
      })
    }
  }

  /** Called after every change, so the bridge can ask the app to read again. */
  onChange(fn: () => void): void { this.changed.add(fn) }
  private emit(): void { for (const fn of this.changed) fn() }

  // --- Reads ---

  handle(method: string, url: URL, body: unknown): { status: number; json: unknown } {
    const p = url.pathname
    const q = url.searchParams
    const ok = (json: unknown) => ({ status: 200, json })
    if (method === "GET") {
      if (p === "/api/agents") return ok(this.agents.map((a) => ({ id: a.id, name: a.name, model: a.model ?? "claude-sonnet-4-6" })))
      if (p === "/api/admin/hub/agents") return ok(this.hubAgents())
      if (p === "/api/admin/approvals") return ok({ desk: { count: this.waiting.length, later: 0, items: this.waiting.map((w, i) => this.deskItem(w, i)) } })
      if (p === "/api/assistant/threads") return ok({ threads: this.threadsOf(q.get("agent") || "").map((t) => ({ id: t.id })) })
      if (p === "/api/assistant/thread") {
        const t = this.threads.get(q.get("id") || "")
        return t ? ok({ node: SIM_NODE, thread: { id: t.id, agentId: t.agentId, node: null }, messages: t.messages }) : { status: 404, json: { error: "no such thread" } }
      }
      if (p === "/api/live") return ok({ quick: true, nodes: [] })
    }
    if (method === "POST") {
      if (p === "/api/assistant") return ok(this.send(body as { agentId?: string; threadId?: string; message?: string }))
      if (p === "/api/admin/wall/decide") {
        const key = String((body as { key?: string })?.key ?? "")
        this.waiting = this.waiting.filter((w) => w.key !== key)
        this.emit()
        return ok({ ok: true })
      }
      if (p === "/api/task/action") return ok({ ok: true })
    }
    this.misses.push(method + " " + p)
    // Menu, Settings and the other reads the shell makes but the scenes do
    // not show: an error, so the app keeps its defaults (as with no daemon).
    return { status: 404, json: { error: "not in this demo" } }
  }

  private threadsOf(agent: string): Thread[] {
    return [...this.threads.values()].filter((t) => t.agentId === agent).reverse()
  }

  private deskItem(w: SimWaiting, i: number) {
    const name = this.agents.find((a) => a.id === w.agent)?.name ?? w.agent
    return {
      key: w.key, kind: "card", title: w.question, ask: w.question, facts: w.detail, agent: name,
      choices: w.choices, yes: w.choices ? undefined : "Yes", no: w.choices ? undefined : "No",
      askedAt: new Date(NOW - (10 + i) * 60_000).toISOString(),
    }
  }

  private hubAgents() {
    const rows = this.agents.map((a) => {
      const asks = this.waiting.filter((w) => w.agent === a.id).map((w) => ({ key: w.key, title: w.question, at: NOW - 600_000 }))
      const s = this.status.get(a.id) ?? "idle"
      const state = s === "working" ? "working" : asks.length ? "needs" : s === "done" ? "done" : "idle"
      const line = state === "needs" ? asks[0].title : state === "working" ? (a.role ?? "Working") : (a.role ?? "")
      return {
        id: a.id, name: a.name, node: "This computer", nodeUrl: "", color: null, face: face(a.name), state, line,
        ageMs: 120_000, at: NOW - 120_000, unread: asks.length, taskId: "", runs: state === "working" ? 1 : 0, today: 2,
        ...(asks.length ? { asks, askMs: 600_000 } : {}),
      }
    })
    const count = (s: string) => rows.filter((r) => r.state === s).length
    return { rows, counts: { all: rows.length, working: count("working"), needs: count("needs"), failed: 0, done: count("done"), idle: count("idle") } }
  }

  // --- Chat ---

  /** POST /api/assistant: the question goes in the thread with a pending
   *  answer; the scenario's next reply event fills it. */
  send(b: { agentId?: string; threadId?: string; message?: string }): { threadId: string } {
    const agent = b.agentId || this.agents[0]?.id || "agent"
    let t = b.threadId ? this.threads.get(b.threadId) : this.threadsOf(agent)[0]
    if (!t) { t = { id: "t-" + agent, agentId: agent, messages: [] }; this.threads.set(t.id, t) }
    const taskId = "sim-task-" + this.taskSeq++
    t.messages.push({ seq: this.seq++, role: "user", content: String(b.message ?? ""), status: "done", taskId: null })
    t.messages.push({ seq: this.seq++, role: "assistant", content: "", status: "pending", taskId })
    this.runs.set(taskId, { taskId, agent, thread: t.id, text: "", done: false, listeners: new Set() })
    this.status.set(agent, "working")
    this.emit()
    return { threadId: t.id }
  }

  /** The run's stream, as /api/task/stream sends it. */
  listen(taskId: string, l: RunListener): { initial: string; done: boolean; stop(): void } {
    const run = this.runs.get(taskId)
    if (!run) return { initial: "", done: true, stop() {} }
    run.listeners.add(l)
    return { initial: run.text, done: run.done, stop: () => run.listeners.delete(l) }
  }

  // --- Events from the scenario ---

  async push(e: SimEvent, wait: (ms: number) => Promise<void>): Promise<void> {
    if (e.kind === "waiting") { this.waiting.push(e.item); this.emit(); return }
    if (e.kind === "agent") { this.status.set(e.agent, e.status); this.emit(); return }
    if (e.kind === "reply") {
      let t = this.threads.get(e.thread) ?? this.threadsOf(e.thread)[0]
      // An agent that speaks first, in a chat it does not have yet.
      if (!t && this.agents.some((a) => a.id === e.thread)) {
        t = { id: "t-" + e.thread, agentId: e.thread, messages: [] }
        this.threads.set(t.id, t)
      }
      if (!t) return
      const m = [...t.messages].reverse().find((x) => x.status === "pending")
      const run = m?.taskId ? this.runs.get(m.taskId) : undefined
      if (!m || !run) {
        t.messages.push({ seq: this.seq++, role: "assistant", content: e.text, status: "done", taskId: null })
        this.emit()
        return
      }
      // Word by word, as a real run streams its answer.
      for (const w of e.text.match(/\S+\s*/g) ?? []) {
        run.text += w
        for (const l of run.listeners) l.chunk(w)
        await wait(45)
      }
      run.done = true
      m.content = e.text
      m.status = "done"
      this.status.set(t.agentId, "done")
      for (const l of run.listeners) l.end()
      this.emit()
    }
  }
}

function face(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  return words.slice(0, 2).map((w) => w.charAt(0).toUpperCase()).join("") || "?"
}
