import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { describe, expect, it } from "vitest"
import { appVerdict, desktopAppHealth, desktopSourceHash, installedBuildInfo, parseBuildInfo } from "../src/desktop/app-build"

// The desktop app's build stamp and the stale check (#2605 follow-up).

function desktopDir(): string {
  const d = mkdtempSync(join(tmpdir(), "desk-src-"))
  mkdirSync(join(d, "src"), { recursive: true })
  mkdirSync(join(d, "resources/orb"), { recursive: true })
  writeFileSync(join(d, "package.json"), '{"name":"agentx-desktop"}')
  writeFileSync(join(d, "src/main.ts"), "export {}")
  writeFileSync(join(d, "resources/orb/orb.js"), "1")
  return d
}

describe("desktopSourceHash", () => {
  it("is null without a package.json", () => {
    expect(desktopSourceHash(mkdtempSync(join(tmpdir(), "desk-none-")))).toBeNull()
  })
  it("is the same for the same sources, in any folder", () => {
    expect(desktopSourceHash(desktopDir())).toBe(desktopSourceHash(desktopDir()))
  })
  it("changes when a source or resource changes", () => {
    const a = desktopDir(), b = desktopDir()
    writeFileSync(join(b, "resources/orb/orb.js"), "2")
    expect(desktopSourceHash(a)).not.toBe(desktopSourceHash(b))
  })
  it("ignores the stamp, tests, build output and node_modules", () => {
    const a = desktopDir(), b = desktopDir()
    writeFileSync(join(b, "resources/build-info.json"), "{}")
    for (const dir of ["test", "dist", "release", "node_modules/x"]) {
      mkdirSync(join(b, dir), { recursive: true })
      writeFileSync(join(b, dir, "f.js"), "x")
    }
    expect(desktopSourceHash(b)).toBe(desktopSourceHash(a))
  })
})

describe("parseBuildInfo and appVerdict", () => {
  const info = { version: "0.322.0", commit: "abc12345ff", builtAt: "2026-11-29T00:10:00.000Z", sourceHash: "h1" }
  it("reads a stamp and refuses what is not one", () => {
    expect(parseBuildInfo(JSON.stringify(info))).toEqual(info)
    expect(parseBuildInfo(null)).toBeNull()
    expect(parseBuildInfo("not json")).toBeNull()
    expect(parseBuildInfo('{"version":"1"}')).toBeNull()
  })
  it("calls an app current only when built from the same sources", () => {
    expect(appVerdict("h1", info)).toBe("current")
    expect(appVerdict("h2", info)).toBe("stale")
    // Built before stamps existed: never known to be current.
    expect(appVerdict("h1", null)).toBe("stale")
  })
})

describe("desktopAppHealth", () => {
  it("is null with no app installed", () => {
    const home = mkdtempSync(join(tmpdir(), "desk-home-"))
    expect(desktopAppHealth(() => null, home, 1, [join(home, "Applications/AgentX.app")])).toBeNull()
  })
  it("names the app's build and whether it lags the release, cached for a minute", () => {
    const home = mkdtempSync(join(tmpdir(), "desk-home2-"))
    const root = mkdtempSync(join(tmpdir(), "desk-root-"))
    const src = desktopDir()
    mkdirSync(join(root, "apps"), { recursive: true })
    // The release's sources and an app built from them.
    cpSync(src, join(root, "apps/desktop"), { recursive: true })
    const app = join(home, "Applications/AgentX.app")
    mkdirSync(join(app, "Contents/Resources/resources"), { recursive: true })
    const hash = desktopSourceHash(src)!
    writeFileSync(installedBuildInfo(app), JSON.stringify({ version: "0.322.0", commit: "abc", builtAt: "t", sourceHash: hash }))
    const places = [app]
    expect(desktopAppHealth(() => root, home, 1_000, places)).toEqual({ app, version: "0.322.0", commit: "abc", builtAt: "t", stale: false })
    // A newer release: the stamp no longer matches, seen once the cache ends.
    writeFileSync(installedBuildInfo(app), JSON.stringify({ version: "0.321.0", commit: "old", builtAt: "t", sourceHash: "other" }))
    expect(desktopAppHealth(() => root, home, 30_000, places)?.stale).toBe(false)
    expect(desktopAppHealth(() => root, home, 70_000, places)).toMatchObject({ version: "0.321.0", stale: true })
  })
})
