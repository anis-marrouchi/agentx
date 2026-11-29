import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { describe, expect, it } from "vitest"
import { desktopSourceHash, installedBuildInfo } from "../src/desktop/app-build"
import { refreshDesktopApp, type RefreshDeps } from "../src/desktop/app-refresh"

// `agentx daemon upgrade` rebuilds a desktop app left behind by the release
// (#2605 follow-up). Build, quit and open are faked; the moves are real.

function release(orb = "1"): string {
  const r = mkdtempSync(join(tmpdir(), "refresh-rel-"))
  mkdirSync(join(r, "apps/desktop/src"), { recursive: true })
  writeFileSync(join(r, "apps/desktop/package.json"), "{}")
  writeFileSync(join(r, "apps/desktop/src/orb.ts"), orb)
  return r
}
function installed(home: string, sourceHash: string | null): string {
  const app = join(home, "Applications/AgentX.app")
  mkdirSync(join(app, "Contents/Resources/resources"), { recursive: true })
  writeFileSync(join(app, "Contents/marker"), "old")
  if (sourceHash) writeFileSync(installedBuildInfo(app), JSON.stringify({ version: "0.321.0", commit: "old12345", builtAt: "t", sourceHash }))
  return app
}

function deps(home: string, over: Partial<RefreshDeps> = {}) {
  const calls: string[] = []
  const d: Partial<RefreshDeps> = {
    mac: true,
    home,
    findApp: (h) => (existsSync(join(h, "Applications/AgentX.app")) ? join(h, "Applications/AgentX.app") : null),
    build: () => {
      calls.push("build")
      const stage = mkdtempSync(join(tmpdir(), "refresh-stage-"))
      const built = join(stage, "AgentX.app")
      mkdirSync(join(built, "Contents"), { recursive: true })
      writeFileSync(join(built, "Contents/marker"), "new")
      mkdirSync(join(built, "Contents/Resources/resources"), { recursive: true })
      writeFileSync(installedBuildInfo(built), JSON.stringify({ version: "0.322.0", commit: "new12345", builtAt: "2026-11-29T08:10:00.000Z", sourceHash: "x" }))
      symlinkSync("marker", join(built, "Contents/link"))
      return { stage, built }
    },
    running: () => true,
    quit: async () => { calls.push("quit") },
    open: () => { calls.push("open") },
    ...over,
  }
  return { d, calls }
}
const opts = (dir: string) => ({ releaseDir: dir, version: "0.322.0", commit: "new12345", log: () => {} })

describe("refreshDesktopApp", () => {
  it("skips off macOS and for a release without apps/desktop", async () => {
    const home = mkdtempSync(join(tmpdir(), "refresh-home-"))
    expect((await refreshDesktopApp(opts(release()), deps(home, { mac: false }).d)).result).toBe("skipped")
    expect((await refreshDesktopApp(opts(mkdtempSync(join(tmpdir(), "refresh-empty-"))), deps(home).d)).result).toBe("skipped")
  })

  it("installs nothing when no app is installed", async () => {
    const home = mkdtempSync(join(tmpdir(), "refresh-home-"))
    const { d, calls } = deps(home)
    expect((await refreshDesktopApp(opts(release()), d)).result).toBe("not-installed")
    expect(calls).toEqual([])
  })

  it("leaves an app built from the same sources alone", async () => {
    const home = mkdtempSync(join(tmpdir(), "refresh-home-"))
    const rel = release()
    installed(home, desktopSourceHash(join(rel, "apps/desktop")))
    const { d, calls } = deps(home)
    expect((await refreshDesktopApp(opts(rel), d)).result).toBe("unchanged")
    expect(calls).toEqual([])
  })

  it("rebuilds a stale running app, puts it in place and starts it again", async () => {
    const home = mkdtempSync(join(tmpdir(), "refresh-home-"))
    const app = installed(home, "older-sources")
    const { d, calls } = deps(home)
    const r = await refreshDesktopApp(opts(release()), d)
    expect(r).toMatchObject({ result: "rebuilt", app, restarted: true, from: { version: "0.321.0" }, to: { version: "0.322.0", commit: "new12345", builtAt: "2026-11-29T08:10:00.000Z" } })
    expect(calls).toEqual(["build", "quit", "open"])
    expect(readFileSync(join(app, "Contents/marker"), "utf8")).toBe("new")
    // The stage is gone; the link still points inside the app.
    expect(readlinkSync(join(app, "Contents/link"))).toBe("marker")
    expect(readFileSync(join(app, "Contents/link"), "utf8")).toBe("new")
    expect(existsSync(`${app}.upgrading`)).toBe(false)
  })

  it("rebuilds an app without a stamp, and does not start one that was not running", async () => {
    const home = mkdtempSync(join(tmpdir(), "refresh-home-"))
    installed(home, null)
    const { d, calls } = deps(home, { running: () => false })
    const r = await refreshDesktopApp(opts(release()), d)
    expect(r).toMatchObject({ result: "rebuilt", restarted: false, from: null })
    expect(calls).toEqual(["build"])
  })

  it("keeps the old app, untouched and running, when the build fails", async () => {
    const home = mkdtempSync(join(tmpdir(), "refresh-home-"))
    const app = installed(home, "older-sources")
    const { d, calls } = deps(home, { build: () => { throw new Error("npm ci failed: network") } })
    const r = await refreshDesktopApp(opts(release()), d)
    expect(r).toMatchObject({ result: "failed", detail: "npm ci failed: network" })
    expect(calls).toEqual([])
    expect(readFileSync(join(app, "Contents/marker"), "utf8")).toBe("old")
  })

  it("puts the old app back and starts it when the new one cannot be copied in", async () => {
    const home = mkdtempSync(join(tmpdir(), "refresh-home-"))
    const app = installed(home, "older-sources")
    const { d, calls } = deps(home, { build: () => ({ stage: mkdtempSync(join(tmpdir(), "refresh-stage-")), built: "/nonexistent/AgentX.app" }) })
    const r = await refreshDesktopApp(opts(release()), d)
    expect(r.result).toBe("failed")
    expect(readFileSync(join(app, "Contents/marker"), "utf8")).toBe("old")
    expect(calls).toEqual(["quit", "open"])
  })
})
