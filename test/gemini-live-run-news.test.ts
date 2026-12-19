import { afterEach, describe, expect, it, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { commandHead, ProgressFeed, progressLine, progressNews, resultGist, stepDetail, type WorkProgress } from "../src/voice/live/work-progress"
import { clockOf, GEMINI_LIVE_DUPLEX_MODEL, GEMINI_TOOL_RULES, NOTHING_RECEIVED } from "../src/voice/live/gemini-live"
import { LiveSession, type OrbSocket } from "../src/voice/live/session"
import { LiveUsageStore } from "../src/voice/live/usage-store"
import { otherRunLine, requestStateLine, workAsStream } from "../src/daemon/voice-live-wiring"
import type { DaemonConfig } from "../src/daemon/config"
import { MidTurnInbox, midTurnKey } from "../src/agents/mid-turn"
import type { WsLike } from "../src/voice/live/qwen-live"

// #3565 (Anis 12-19): the Gemini Live voice hears what each step of the
// handed-over run did and found, with its time; it can list what it
// received and when, pass the run a question mid-run, and hears the
// owner's other runs end. Replays the shape of talk live-df7a27de: a
// "merge and deploy PRs" hand-over whose steps were all "Running a command".

const start = (id: string, name: string) => ({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", id, name } } })
const snapshot = (id: string, name: string, input: Record<string, unknown> = {}) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } })
const result = (id: string, content: string, isError = false) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content }] } })

const tick = () => new Promise((r) => setTimeout(r, 0))
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, limit = 400): Promise<void> {
  for (let i = 0; i < limit && !cond(); i++) await tick()
  if (!cond()) throw new Error("condition not met")
}
/** Waits in real time: a message passed to the run is checked once a second. */
async function soon(cond: () => boolean, ms = 3_000): Promise<void> {
  for (let left = ms; left > 0 && !cond(); left -= 25) await wait(25)
  if (!cond()) throw new Error("condition not met in time")
}

class FakeOrb implements OrbSocket {
  out: Array<string | Buffer> = []
  send(d: string | Buffer) { this.out.push(d) }
  close() {}
  on() {}
}

class FakeGemini implements WsLike {
  readyState = 0
  sent: any[] = []
  onopen: WsLike["onopen"] = null
  onmessage: WsLike["onmessage"] = null
  onerror: WsLike["onerror"] = null
  onclose: WsLike["onclose"] = null
  constructor() { queueMicrotask(() => { this.readyState = 1; this.onopen?.({}) }) }
  send(data: string) {
    const ev = JSON.parse(data)
    this.sent.push(ev)
    if (ev.event_type === "interaction.create") this.emit({ event_type: "interaction.created", interaction: { id: "i-1" } })
  }
  close() { if (this.readyState === 3) return; this.readyState = 3; queueMicrotask(() => this.onclose?.({ code: 1000, reason: "" })) }
  emit(ev: unknown) { this.onmessage?.({ data: JSON.stringify(ev) }) }
  call(id: string, name: string, args: Record<string, unknown> = {}) { this.emit({ event_type: "function_call", call_id: id, name, arguments: args }) }
  result(callId: string): string | undefined { return this.sent.find((e) => e.event_type === "function_result" && e.call_id === callId)?.result }
}

let dirs: string[] = []
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = [] })
const usage = () => { const d = mkdtempSync(join(tmpdir(), "rn-")); dirs.push(d); return new LiveUsageStore(join(d, "usage.jsonl")) }

const TOKEN = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"

describe("a step says what it acted on and what it found (#3565)", () => {
  it("in detail mode: the command's description, its result's first lines; secrets and paths never", () => {
    const got: WorkProgress[] = []
    const f = new ProgressFeed((p) => got.push(p), { detail: true })
    // The name-only start is skipped: the snapshot has the input.
    f.event(start("t1", "Bash"))
    f.event(snapshot("t1", "Bash", { command: "gh pr merge 3561 --squash", description: "Merge PR 3561" }))
    f.event(result("t1", `✓ Squashed and merged pull request #3561\nusing ${TOKEN} from /Users/someone/.config/gh/hosts.yml`))
    f.event(snapshot("t2", "Read", { file_path: "/Users/someone/project/src/voice/live/session.ts" }))
    f.event(result("t2", "line one\nline two\nline three"))
    f.event(snapshot("t3", "Bash", { command: "cd /tmp/x && pnpm test --run voice" }))
    f.event(result("t3", "Tests failed: 2", true))
    expect(got).toEqual([
      { kind: "step", doing: "Running a command", detail: "Merge PR 3561" },
      { kind: "done", doing: "Running a command", failed: false, detail: "Merge PR 3561", found: expect.stringContaining("Squashed and merged pull request #3561") },
      { kind: "step", doing: "Reading a file", detail: "session.ts" },
      { kind: "done", doing: "Reading a file", failed: false, detail: "session.ts", found: "3 lines" },
      { kind: "step", doing: "Running a command", detail: "pnpm test" },
      { kind: "done", doing: "Running a command", failed: true, detail: "pnpm test", found: "Tests failed: 2" },
    ])
    const found = (got[1] as any).found as string
    expect(found).not.toContain(TOKEN)
    expect(found).not.toMatch(/\/Users|hosts\.yml/)
    expect(progressNews(got[0]!)).toBe("Running a command: Merge PR 3561.")
    expect(progressNews(got[1]!)).toMatch(/^Running a command \(Merge PR 3561\) returned: ✓ Squashed and merged pull request #3561/)
    expect(progressNews(got[5]!)).toBe("Running a command (pnpm test) did not work: Tests failed: 2.")
    // Claude voice says each step aloud: it keeps the label alone.
    expect(progressLine(got[0]!)).toBe("Running a command.")
  })

  it("without detail the feed is as before: the name-only start, no input or output", () => {
    const got: WorkProgress[] = []
    const f = new ProgressFeed((p) => got.push(p))
    f.event(start("t1", "Bash"))
    f.event(snapshot("t1", "Bash", { command: "rm -rf /", description: "Wipe" }))
    f.event(result("t1", "gone"))
    expect(got).toEqual([{ kind: "step", doing: "Running a command" }, { kind: "done", doing: "Running a command", failed: false }])
  })

  it("names the target in a few words, and sums results up", () => {
    expect(commandHead("cd /a/b && git push origin agentx/issue-1")).toBe("git push origin")
    expect(commandHead("curl -H 'x' https://example.com")).toBe("curl")
    expect(stepDetail("mcp__github__merge_pull_request", { pull_number: 3563 })).toBe("PR 3563")
    expect(stepDetail("WebFetch", { url: "https://docs.example.com/a/b?key=1" })).toBe("docs.example.com")
    expect(stepDetail("Grep", { pattern: "sendProgress" })).toBe("for sendProgress")
    expect(stepDetail("Skill", { skill: "x" })).toBeNull()
    expect(resultGist("Grep", "a.ts\nb.ts\n")).toBe("2 results")
    expect(resultGist("Grep", "No files found")).toBe("nothing found")
    expect(resultGist("Edit", "The file was updated")).toBeNull()
    expect(resultGist("Bash", "")).toBe("no output")
  })

  it("the Gemini hand-over runs its feed in detail mode", async () => {
    let detail: boolean | undefined
    const ask = workAsStream(async (_a, _b, _s, _m, _p, _sig, d) => { detail = d; return "ok" })
    await ask("a", "brief", { onText: () => {}, onTool: () => {} }, new AbortController().signal)
    expect(detail).toBe(true)
  })
})

describe("the voice hears the run, with times, and can talk to it (#3565)", () => {
  it("replays a live-df7a27de-like talk: timed steps with results, the received log, the result pushed at once", async () => {
    let made!: FakeGemini
    let t = new Date(2026, 11, 19, 7, 24, 28).getTime()
    let finish: (a: string) => void = () => {}
    let on!: { onProgress?: (p: WorkProgress) => void }
    const logs: string[] = []
    const s = new LiveSession(new FakeOrb(), {
      gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, agent: "helper", usage: usage(), log: (l) => logs.push(l),
      ask: async () => "",
      askStream: (_a, _m, o) => { on = o; return new Promise((r) => { finish = r }) },
      ws: () => (made = new FakeGemini()), now: () => t,
    })
    expect(await s.start()).toBe(true)
    made.call("r0", "received")
    expect(made.result("r0")).toBe(NOTHING_RECEIVED)
    made.call("c1", "hand_over", { task: "Merge and deploy pull requests 3561 and 3563." })
    await until(() => !!on)
    // The agent's real steps, as its detail feed gives them.
    const feed = new ProgressFeed((p) => on.onProgress!(p), { detail: true })
    feed.event(snapshot("b1", "Bash", { command: "gh pr merge 3561 --squash", description: "Merge PR 3561" }))
    t += 4_000
    feed.event(result("b1", "✓ Squashed and merged pull request #3561"))
    t += 2_000
    made.call("n1", "task_news")
    expect(made.result("n1")).toBe(
      `[${clockOf(t - 6_000)}] Running a command: Merge PR 3561. [${clockOf(t - 2_000)}] Running a command (Merge PR 3561) returned: ✓ Squashed and merged pull request #3561`)
    feed.event(snapshot("b2", "Bash", { command: "gh pr merge 3563 --squash", description: "Merge PR 3563" }))
    feed.event(result("b2", "X Pull request #3563 is not mergeable: checks failing", true))
    // "What did you receive, and when?": every update, with its time, and now.
    t += 1_000
    made.call("r1", "received")
    const got = made.result("r1")!
    expect(got.split("\n")).toEqual([
      `[${clockOf(t - 7_000)}] Running a command: Merge PR 3561.`,
      `[${clockOf(t - 3_000)}] Running a command (Merge PR 3561) returned: ✓ Squashed and merged pull request #3561`,
      `[${clockOf(t - 1_000)}] Running a command: Merge PR 3563.`,
      `[${clockOf(t - 1_000)}] Running a command (Merge PR 3563) did not work: X Pull request #3563 is not mergeable: checks failing.`,
      `Now: ${clockOf(t)}.`,
    ])
    // The run ends: its answer goes as the hand-over's result at once, no task_news needed.
    finish("PR 3561 is merged; PR 3563 is blocked by failing checks.")
    await until(() => !!made.result("c1"))
    expect(made.result("c1")).toContain("PR 3563 is blocked")
    made.call("r2", "received")
    expect(made.result("r2")).toContain("Result of the work: PR 3561 is merged")
    expect(GEMINI_TOOL_RULES).toMatch(/call received and answer only from it/)
    // The log never holds the agent's words, only their lengths.
    expect(logs.join("\n")).not.toContain("Squashed")
    s.stop("close_requested")
  })

  it("tell_run passes the voice's question to the running work and says when it was read", async () => {
    let made!: FakeGemini
    let finish: (a: string) => void = () => {}
    const inbox = new MidTurnInbox()
    const key = midTurnKey("helper", "voice", "voice-work:helper")
    const s = new LiveSession(new FakeOrb(), {
      gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, agent: "helper", usage: usage(), log: () => {},
      ask: async () => "",
      askStream: () => new Promise((r) => { finish = r }),
      tellRun: (agent, message) => {
        const e = inbox.offer(midTurnKey(agent, "voice", `voice-work:${agent}`), "-", message, "voice")
        return { taken: () => inbox.isTaken(e.id), withdraw: () => { inbox.withdraw(e.id) } }
      },
      ws: () => (made = new FakeGemini()),
    })
    expect(await s.start()).toBe(true)
    // Nothing runs yet: the voice is told to hand it over instead.
    made.call("t0", "tell_run", { message: "Which PR is next?" })
    await until(() => !!made.result("t0"))
    expect(made.result("t0")).toMatch(/No work is running now/)
    made.call("c1", "hand_over", { task: "Merge the PRs." })
    await tick()
    made.call("t1", "tell_run", { message: "Skip the deploy, only merge." })
    await until(() => !!made.result("t1"))
    expect(made.result("t1")).toMatch(/Passed to the running work/)
    // The run's hook reads it after its current tool call.
    expect(inbox.take(key).map((e) => e.text)).toEqual(["Skip the deploy, only merge."])
    made.call("n1", "task_news")
    await soon(() => !!made.result("n1"))
    expect(made.result("n1")).toMatch(/The run read your message/)
    finish("Merged, deploy skipped.")
    await wait(10)
    s.stop("close_requested")
  })

  it("a message the run never read is taken back when it ends", async () => {
    let made!: FakeGemini
    let finish: (a: string) => void = () => {}
    const inbox = new MidTurnInbox()
    const s = new LiveSession(new FakeOrb(), {
      gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, agent: "helper", usage: usage(), log: () => {},
      ask: async () => "",
      askStream: () => new Promise((r) => { finish = r }),
      tellRun: (agent, message) => {
        const e = inbox.offer(midTurnKey(agent, "voice", `voice-work:${agent}`), "-", message, "voice")
        return { taken: () => inbox.isTaken(e.id), withdraw: () => { inbox.withdraw(e.id) } }
      },
      ws: () => (made = new FakeGemini()),
    })
    expect(await s.start()).toBe(true)
    made.call("c1", "hand_over", { task: "Merge the PRs." })
    await tick()
    made.call("t1", "tell_run", { message: "Also tag a release." })
    await until(() => !!made.result("t1"))
    finish("Merged.")
    made.call("n1", "task_news")
    await soon(() => (made.result("n1") ?? "").includes("ended before it read"))
    expect(inbox.take(midTurnKey("helper", "voice", "voice-work:helper"))).toEqual([])
    s.stop("close_requested")
  })

  describe("#3590: the run reading the message, or ending, is pushed with no timer", () => {
    const talk = async () => {
      let made!: FakeGemini
      let finish: (a: string) => void = () => {}
      const logs: string[] = []
      const inbox = new MidTurnInbox()
      const key = midTurnKey("helper", "voice", "voice-work:helper")
      const s = new LiveSession(new FakeOrb(), {
        gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, agent: "helper", usage: usage(), log: (l) => logs.push(l),
        ask: async () => "",
        askStream: () => new Promise((r) => { finish = r }),
        tellRun: (agent, message) => {
          const e = inbox.offer(midTurnKey(agent, "voice", `voice-work:${agent}`), "-", message, "voice")
          return { taken: () => inbox.isTaken(e.id), withdraw: () => { inbox.withdraw(e.id) }, onTaken: (fn) => inbox.onTaken(e.id, fn) }
        },
        ws: () => (made = new FakeGemini()),
      })
      expect(await s.start()).toBe(true)
      made.call("c1", "hand_over", { task: "Merge the PRs." })
      await tick()
      // From here no timer moves: only the events can bring the news.
      vi.useFakeTimers()
      made.call("t1", "tell_run", { message: "Skip the deploy." })
      await vi.waitFor(() => expect(made.result("t1")).toMatch(/Passed to the running work/))
      return { s, made, logs, inbox, key, finish: (a: string) => finish(a) }
    }
    afterEach(() => { vi.useRealTimers() })

    it("the run reading it reaches the voice at once", async () => {
      const t = await talk()
      t.made.call("n1", "task_news")
      expect(t.inbox.take(t.key).map((e) => e.text)).toEqual(["Skip the deploy."])
      await Promise.resolve()
      expect(t.made.result("n1")).toMatch(/The run read your message/)
      expect(t.logs.join("\n")).toMatch(/message to the run read \d+ms after it was passed \(event\)/)
      expect(t.logs.join("\n")).not.toContain("safety-net poll")
      t.s.stop("close_requested")
    })

    it("the run ending first takes it back and says so at once", async () => {
      const t = await talk()
      t.made.call("n1", "task_news")
      t.finish("Merged.")
      for (let i = 0; i < 20 && !t.made.result("n1"); i++) await Promise.resolve()
      expect(t.made.result("n1")).toMatch(/ended before it read/)
      expect(t.inbox.take(t.key)).toEqual([])
      expect(t.logs.join("\n")).toMatch(/message to the run never read \d+ms after it was passed \(event\)/)
      t.s.stop("close_requested")
    })

    it("a read with no event is caught by the safety-net poll, which logs it", async () => {
      const t = await talk()
      // The take bypasses the event: only the poll can see it.
      const offered = (t.inbox as any).listeners as Map<string, Set<() => void>>
      offered.clear()
      t.inbox.take(t.key)
      t.made.call("n1", "task_news")
      await vi.advanceTimersByTimeAsync(5_000)
      expect(t.made.result("n1")).toMatch(/The run read your message/)
      expect(t.logs.join("\n")).toContain("safety-net poll caught the message to the run: no event came")
      t.s.stop("close_requested")
    })
  })

  it("the owner's other runs ending reach the voice as one line each, until the talk ends", async () => {
    let made!: FakeGemini
    let push: ((line: string) => void) | null = null
    let unsubscribed = false
    const s = new LiveSession(new FakeOrb(), {
      gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, agent: "helper", usage: usage(), log: () => {},
      ask: async () => "",
      otherRuns: (on) => { push = on; return () => { unsubscribed = true } },
      ws: () => (made = new FakeGemini()),
    })
    expect(await s.start()).toBe(true)
    push!("Reviewer finished the scheduled job nightly-check in 42 s.")
    made.call("n1", "task_news")
    expect(made.result("n1")).toMatch(/^\[\d\d:\d\d:\d\d\] Reviewer finished the scheduled job nightly-check in 42 s\.$/)
    made.call("r1", "received")
    expect(made.result("r1")).toContain("Reviewer finished the scheduled job nightly-check")
    s.stop("close_requested")
    expect(unsubscribed).toBe(true)
  })

  it("names another run's end in short; skips voice talks, cut-ins and unknown agents; never a secret or a path", () => {
    // Only the agents' names are read.
    const cfg = { agents: { reviewer: { name: "Reviewer" }, helper: { name: "" } } } as unknown as DaemonConfig
    const base = { agentId: "reviewer", channel: "cron", chatId: "cron:nightly-check", durationMs: 42_000 }
    expect(otherRunLine(cfg, base)).toBe("Reviewer finished the scheduled job nightly-check in 42 s.")
    expect(otherRunLine(cfg, { ...base, channel: "a2a", chatId: "a2a:x", durationMs: 300_000, stopped: true })).toBe("Reviewer stopped a hand-off from another agent after 5 min.")
    const failed = otherRunLine(cfg, { ...base, channel: "workflow", chatId: "w", error: `auth failed with ${TOKEN} at /Users/someone/.env` })!
    expect(failed).toMatch(/^Reviewer failed a workflow step after 42 s: auth failed with/)
    expect(failed).not.toContain(TOKEN)
    expect(failed).not.toContain("/Users")
    expect(otherRunLine(cfg, { ...base, channel: "voice", chatId: "voice-work:helper" })).toBeNull()
    expect(otherRunLine(cfg, { ...base, interrupted: true })).toBeNull()
    expect(otherRunLine(cfg, { ...base, agentId: "ghost" })).toBeNull()
  })

  it("names a request's state change in short; skips working, the talk's own request and unknown agents", () => {
    const cfg = { agents: { reviewer: { name: "Reviewer" } } } as unknown as DaemonConfig
    const r = { agentId: "reviewer", channel: "telegram", headline: "Check the nightly report", text: "raw words" }
    expect(requestStateLine(cfg, r, "blocked")).toBe('Reviewer\'s request "Check the nightly report" is blocked.')
    expect(requestStateLine(cfg, r, "done")).toBe('Reviewer\'s request "Check the nightly report" is done.')
    const leaky = requestStateLine(cfg, { ...r, headline: null, text: `use ${TOKEN} in /Users/someone/.env` }, "waiting")!
    expect(leaky).not.toContain(TOKEN)
    expect(leaky).not.toContain("/Users")
    expect(requestStateLine(cfg, r, "working")).toBeNull()
    expect(requestStateLine(cfg, r, "continue")).toBeNull()
    expect(requestStateLine(cfg, { ...r, channel: "voice" }, "done")).toBeNull()
    expect(requestStateLine(cfg, { ...r, agentId: "ghost" }, "done")).toBeNull()
  })
})
