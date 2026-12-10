import { describe, it, expect } from "vitest"
import { execFileSync } from "child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs"
import { createRequire } from "module"
import { tmpdir } from "os"
import { join, resolve } from "path"
import { channelCosts, costPerTask, emptyRangeReason } from "../src/daemon/usage-channels"
import { TokenTracker, usageDir, type DailyUsage } from "../src/daemon/token-tracker"
import { writeDaemonRoot } from "../src/utils/daemon-root"

const ch = (tasks: number, cacheRead: number) => ({
  tasks,
  inputTokens: 10,
  outputTokens: 20,
  cacheReadTokens: cacheRead,
  cacheCreateTokens: 0,
  tier2InputTokens: 0,
  tier2OutputTokens: 0,
  tier2CacheReadTokens: 5,
  tier2CacheCreateTokens: 0,
  totalDuration: 0,
  errors: 0,
})

const days: Record<string, DailyUsage> = {
  "2026-10-01": { date: "2026-10-01", agents: { a: { byChannel: { github: ch(2, 100), cron: ch(1, 50) } } as any } },
  "2026-10-03": { date: "2026-10-03", agents: { a: { byChannel: { github: ch(3, 200) } } as any, b: { byChannel: { github: ch(1, 1) } } as any } },
  "2026-10-04": { date: "2026-10-04", agents: { a: { byChannel: { github: ch(99, 9999) } } as any } },
}
const tracker = {
  getDate: (date: string) => days[date] || null,
  // One unit of cost per cache-read token keeps the sums readable.
  cost: (u: any) => (u.cacheReadTokens || 0) + (u.tier2CacheReadTokens || 0),
}

describe("channelCosts", () => {
  it("sums each channel across agents and days inside the range only", () => {
    const report = channelCosts(tracker, "2026-10-01", "2026-10-03")
    expect(report.days).toBe(2) // 10-02 has no file, 10-04 is outside
    expect(report.channels.github).toMatchObject({ tasks: 6, cacheRead: 316, cost: 316 })
    expect(report.channels.cron).toMatchObject({ tasks: 1, cacheRead: 55 })
    expect(report.total).toMatchObject({ tasks: 7, cost: 371 })
    expect(costPerTask(report.channels.github)).toBeCloseTo(316 / 6)
  })

  it("has no cost per task for a channel with no tasks", () => {
    expect(costPerTask(undefined)).toBeNull()
    expect(costPerTask(channelCosts(tracker, "2026-09-01", "2026-09-02").total)).toBeNull()
  })
})

describe("emptyRangeReason", () => {
  it("names the missing folder and how to fix it", () => {
    expect(emptyRangeReason({ days: 0 }, "/tmp/x/.agentx/usage", false)).toContain("No usage folder at /tmp/x/.agentx/usage")
  })
  it("flags a range with no file, so it is not read as zero usage", () => {
    expect(emptyRangeReason({ days: 0 }, "/a/.agentx/usage", true)).toContain("No usage file in /a/.agentx/usage")
  })
  it("is null when the range has data", () => {
    expect(emptyRangeReason({ days: 3 }, "/a/.agentx/usage", true)).toBeNull()
  })
})

// The CLI read `<cwd>/.agentx/usage`, so run from anywhere but the daemon's
// folder it found no data (agentx#3234).
describe("usage folder from any working folder", () => {
  const projectRoot = resolve(__dirname, "..")
  const setup = () => {
    const tmp = mkdtempSync(join(tmpdir(), "agentx-usage-dir-"))
    const home = join(tmp, "home"), root = join(tmp, "install"), elsewhere = join(tmp, "elsewhere")
    for (const d of [home, join(root, ".agentx", "usage"), elsewhere]) mkdirSync(d, { recursive: true })
    writeFileSync(join(root, "agentx.json"), "{}")
    writeFileSync(join(root, ".agentx", "usage", "2026-10-01.json"), JSON.stringify(days["2026-10-01"]))
    writeDaemonRoot(root, home)
    return { tmp, home, root, elsewhere }
  }

  it("is the daemon's usage folder, from the daemon's folder and from elsewhere", () => {
    const { tmp, home, root, elsewhere } = setup()
    try {
      const want = join(root, ".agentx", "usage")
      expect(usageDir({ cwd: root, env: {}, home })).toBe(want)
      expect(usageDir({ cwd: elsewhere, env: {}, home })).toBe(want)
    } finally { rmSync(tmp, { recursive: true, force: true }) }
  })

  it("is not created by a reader", () => {
    const { tmp, elsewhere } = setup()
    try {
      const dir = join(elsewhere, ".agentx", "usage")
      expect(new TokenTracker(dir, { create: false }).getDate("2026-10-01")).toBeNull()
      expect(existsSync(dir)).toBe(false)
    } finally { rmSync(tmp, { recursive: true, force: true }) }
  })

  it("`usage channels` reads the same days from another folder as from the daemon's folder", () => {
    const { tmp, home, root, elsewhere } = setup()
    const run = (cwd: string) => JSON.parse(execFileSync(
      process.execPath,
      [createRequire(import.meta.url).resolve("tsx/cli"), "--tsconfig", join(projectRoot, "tsconfig.json"), join(projectRoot, "src/cli.ts"), "usage", "channels", "--from", "2026-10-01", "--to", "2026-10-03", "--json"],
      {
        cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, HOME: home, AGENTX_ROOT: "", FORCE_COLOR: "0", PATH: resolve(process.execPath, "..") + ":" + process.env.PATH },
      },
    ))
    try {
      const fromRoot = run(root), fromElsewhere = run(elsewhere)
      expect(fromRoot.days).toBe(1)
      expect(fromElsewhere).toEqual(fromRoot)
      expect(existsSync(join(elsewhere, ".agentx"))).toBe(false)
    } finally { rmSync(tmp, { recursive: true, force: true }) }
  }, 60_000)
})
