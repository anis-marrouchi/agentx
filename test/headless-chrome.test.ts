import { EventEmitter } from "node:events"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
// @ts-expect-error plain ESM script without type declarations
import { closeChrome, playwrightHeadlessShell } from "../scripts/headless-chrome.mjs"

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

function cache(builds: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "headless-shell-test-"))
  dirs.push(root)
  for (const [build, arch] of Object.entries(builds)) {
    const dir = join(root, build, `chrome-headless-shell-${arch}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "chrome-headless-shell"), "")
  }
  return root
}

describe("playwrightHeadlessShell", () => {
  it("picks the newest installed build by number, not by name order", () => {
    const root = cache({ "chromium_headless_shell-999": "mac-arm64", "chromium_headless_shell-1223": "mac-arm64" })
    expect(playwrightHeadlessShell(root)).toBe(join(root, "chromium_headless_shell-1223", "chrome-headless-shell-mac-arm64", "chrome-headless-shell"))
  })

  it("finds the Intel Mac build", () => {
    const root = cache({ "chromium_headless_shell-1223": "mac-x64" })
    expect(playwrightHeadlessShell(root)).toContain("chrome-headless-shell-mac-x64")
  })

  it("returns undefined when nothing is installed", () => {
    expect(playwrightHeadlessShell(join(tmpdir(), "no-such-playwright-cache"))).toBeUndefined()
  })
})

describe("closeChrome", () => {
  function fakeChrome(exitOn: string | null) {
    const chrome = Object.assign(new EventEmitter(), {
      exitCode: null as number | null,
      signalCode: null as string | null,
      kills: [] as string[],
      kill(signal: string) {
        this.kills.push(signal)
        if (signal === exitOn) { this.signalCode = signal; this.emit("exit") }
        return true
      },
    })
    return chrome
  }

  it("does nothing when the browser already exited", async () => {
    const chrome = fakeChrome("SIGTERM")
    chrome.exitCode = 0
    await closeChrome(chrome, undefined, 10)
    expect(chrome.kills).toEqual([])
  })

  it("falls back to SIGTERM when the browser does not answer Browser.close", async () => {
    const chrome = fakeChrome("SIGTERM")
    await closeChrome(chrome, undefined, 10)
    expect(chrome.kills).toEqual(["SIGTERM"])
  })

  it("ends with SIGKILL when SIGTERM is not enough", async () => {
    const chrome = fakeChrome(null)
    await closeChrome(chrome, undefined, 10)
    expect(chrome.kills).toEqual(["SIGTERM", "SIGKILL"])
  })
})
