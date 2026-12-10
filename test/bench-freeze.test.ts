import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { createHash } from "crypto"
import { tmpdir } from "os"
import { join } from "path"
import type Database from "better-sqlite3"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { closeDb, openDb } from "../src/storage/sqlite"
import { bySize, groupKey, pickCases, quantile, spread, targetPositions, type BenchRun } from "../src/bench/freeze/stats"
import { freezeBaseline, readBenchRuns, writeFrozen } from "../src/bench/freeze/freeze"
import { summaryMarkdown } from "../src/bench/freeze/summary"
import { claudeProjectDir } from "../src/traces/flow/find-log"
import { clearLogCache } from "../src/traces/flow/log-cache"
import { parseWhen } from "../src/commands/bench"

// #3138 benchmark v0: made-up runs and session logs only.

const run = (i: number, over: Partial<BenchRun> = {}): BenchRun => ({
  taskId: `r${String(i).padStart(3, "0")}`, agentId: "coder", trigger: "message", resumed: false, startedAt: i,
  startTokens: 1000 + i, inputSide: 100 * i, output: 10, turns: 2, ms: 1000, ...over,
})

describe("stats", () => {
  it("percentiles interpolate between ranks and skip missing values", () => {
    expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3)
    expect(quantile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 0.9)).toBe(91)
    expect(quantile([], 0.5)).toBeNull()
    expect(spread([5, null, 1, 3])).toEqual({ n: 3, p50: 3, p90: 5 })
  })

  it("groups by agent, trigger and fresh/resumed", () => {
    expect(groupKey(run(1))).toBe("coder · message · fresh")
    expect(groupKey(run(1, { trigger: "job", resumed: true }))).toBe("coder · job · resumed")
  })

  it("spreads cases from the smallest to the largest run", () => {
    expect(targetPositions(100, 5)).toEqual([0, 25, 50, 74, 99])
    expect(targetPositions(3, 5)).toEqual([0, 1, 2])
    expect(targetPositions(9, 1)).toEqual([4])
    expect(targetPositions(0, 5)).toEqual([])
  })

  it("sorts by size then id, so the same runs always give the same cases", () => {
    const sorted = bySize([run(3), run(1), run(2, { inputSide: 100 }), run(0)])
    expect(sorted.map((r) => r.taskId)).toEqual(["r000", "r001", "r002", "r003"])
  })

  it("takes the nearest neighbour when a target run cannot be used, never the same run twice", () => {
    const sorted = bySize(Array.from({ length: 10 }, (_, i) => run(i)))
    const bad = new Set(["r000", "r009", "r004"])
    const picked = pickCases(sorted, 3, (r) => (bad.has(r.taskId) ? null : r.taskId))
    expect(picked.map((p) => p.run.taskId)).toEqual(["r001", "r005", "r008"])
    expect(new Set(picked.map((p) => p.position)).size).toBe(3)
  })
})

describe("freezeBaseline", () => {
  const T0 = Date.parse("2026-12-03T10:00:00Z")
  const SINCE = Date.parse("2026-12-02T00:00:00Z")
  const UNTIL = Date.parse("2026-12-09T00:00:00Z")
  let dir: string
  let home: string
  let db: Database.Database
  const ws = "/work/coder"

  function addRun(i: number, opts: { agent?: string; wake?: string | null; log?: boolean; at?: number } = {}) {
    const start = opts.at ?? T0 + i * 60_000
    const input = 2 + i
    const cacheRead = 1000 * (i + 1)
    db.prepare(`INSERT INTO task_traces (task_id, agent_id, channel, chat_id, model, status, started_at, finished_at, duration_ms,
        input_tokens, output_tokens, cache_read_tokens, cache_create_tokens, resumed, num_turns, start_tokens, final_session_id, wake_kind, cost_usd)
      VALUES (?, ?, 'telegram', 'c', 'claude-opus-5-5', 'ok', ?, ?, 4000, ?, 50, ?, 100, 0, 1, ?, ?, ?, 0.01)`)
      .run(`run${i}`, opts.agent ?? "coder", start, start + 4000, input, cacheRead, input + cacheRead + 100, `sess-${i}`, opts.wake ?? null)
    if (opts.log === false) return
    const at = (ms: number) => new Date(start + ms).toISOString()
    const lines = [
      { type: "user", timestamp: at(400), message: { content: "Do the thing\n[Rules for this run]\nR R R" } },
      { type: "api-request", timestamp: at(500), shapeHash: "h" },
      { type: "assistant", timestamp: at(2000), message: { id: `msg_${i}`, model: "claude-opus-5-5", content: [{ type: "text", text: "Done" }],
        usage: { input_tokens: input, output_tokens: 50, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: 100 } } },
    ]
    const d = claudeProjectDir(home, ws)
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, `sess-${i}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n")
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bench-freeze-"))
    home = mkdtempSync(join(tmpdir(), "bench-home-"))
    db = openDb({ path: join(dir, "db.sqlite"), quiet: true })!
    clearLogCache()
    // 25 fresh message runs of coder; the smallest has no log
    for (let i = 0; i < 25; i++) addRun(i, { log: i !== 0 })
    // a thin group: 3 job runs of pm
    for (let i = 30; i < 33; i++) addRun(i, { agent: "pm", wake: "job" })
    // outside the window
    addRun(99, { at: UNTIL + 1000 })
  })
  afterEach(() => {
    closeDb()
    rmSync(dir, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  const freeze = () => freezeBaseline(db, { label: "v0", since: SINCE, until: UNTIL, perGroup: 5, minRuns: 20, workspaceOf: () => ws, home })

  it("describes every group in the window and freezes proven cases only", () => {
    expect(readBenchRuns(db, SINCE, UNTIL)).toHaveLength(28)
    const { baseline, cases } = freeze()
    expect(baseline.totals).toMatchObject({ runs: 28, groups: 2, groupsWithEnough: 1 })
    expect(baseline.groups.map((g) => [g.key, g.runs, g.enough])).toEqual([
      ["coder · message · fresh", 25, true],
      ["pm · job · fresh", 3, false],
    ])
    // the smallest run has no log: set aside, its neighbour taken
    expect(cases.map((c) => c.taskId)).toEqual(["run1", "run6", "run12", "run18", "run24"])
    expect(baseline.accuracy).toMatchObject({ casesWanted: 5, cases: 5, tried: 6 })
    expect(baseline.accuracy.rejected).toEqual([{ taskId: "run0", why: expect.stringMatching(/log/) }])
    expect(cases[0]).toMatchObject({ calls: 1, tools: 0, matchedBy: "session", groupRuns: 25, position: 1 })
    expect(cases[0].blocks.map((b) => b.name)).toEqual(["Message", "Rules for this run"])
    expect(baseline.blocks.map((b) => b.name)).toEqual(expect.arrayContaining(["Message", "Rules for this run"]))
  })

  it("writes once and never overwrites a frozen label; the case list hash matches the file", () => {
    const frozen = freeze()
    const out = join(dir, "bench", "v0")
    const files = writeFrozen(out, frozen)
    const sha = createHash("sha256").update(readFileSync(files.cases)).digest("hex")
    expect(JSON.parse(readFileSync(files.baseline, "utf8")).casesSha256).toBe(sha)
    expect(() => writeFrozen(out, frozen)).toThrow(/already frozen/)
    expect(() => writeFrozen(out, frozen, true)).not.toThrow()
  })

  it("the public summary has token and time figures, no run ids and no spend", () => {
    const md = summaryMarkdown(freeze().baseline)
    expect(md).toMatch(/28 runs\*\* in \*\*2 groups/)
    expect(md).toMatch(/\| coder · message · fresh \| 25 \|/)
    expect(md).not.toMatch(/run\d+|sess-|\$\d|cost_usd/)
  })
})

describe("parseWhen", () => {
  it("reads a UTC date, an ISO time or epoch ms", () => {
    expect(parseWhen("2026-12-02")).toBe(Date.parse("2026-12-02T00:00:00Z"))
    expect(parseWhen("2026-12-02T06:00:00Z")).toBe(Date.parse("2026-12-02T06:00:00Z"))
    expect(parseWhen("1764633600000")).toBe(1764633600000)
    expect(() => parseWhen("soon")).toThrow()
  })
})
