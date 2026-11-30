import { spawn } from "child_process"
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { resolve } from "path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { stopRunner } from "../src/daemon/upgrade-stop"

// A stop signal to the upgrade runner, by stage (#2704).

describe("stopRunner", () => {
  it("before the switch: nothing changed", () => {
    const r = stopRunner("SIGTERM", { stage: "before-switch", label: "tn.noqta.agentx", oldDir: "/rel/a" })
    expect(r).toContain("before the switch; nothing changed")
    expect(r).toContain("/rel/a")
  })

  it("after the switch: restores the files and says so", () => {
    let restored = 0
    const r = stopRunner("SIGTERM", { stage: "switched", oldDir: "/rel/a", newDir: "/rel/b", restore: () => { restored++ } })
    expect(restored).toBe(1)
    expect(r).toContain("files restored to /rel/a")
    expect(r).toContain("was not restarted")
  })

  it("after the switch, a failed restore names the new release and the backups", () => {
    const r = stopRunner("SIGHUP", { stage: "switched", newDir: "/rel/b", backupDir: "/bak", restore: () => { throw new Error("EACCES") } })
    expect(r).toContain("restoring them FAILED (EACCES)")
    expect(r).toContain("still point to /rel/b")
    expect(r).toContain("Backups: /bak.")
  })

  it("during the restart: leaves the files and names where they point", () => {
    let restored = 0
    const r = stopRunner("SIGTERM", { stage: "restarting", newDir: "/rel/b", backupDir: "/bak", restore: () => { restored++ } })
    expect(restored).toBe(0)
    expect(r).toContain("settings files point to /rel/b")
    expect(r).toContain("may be down")
  })

  it("after the new daemon answers: says it is up, files stay, the rest did not finish", () => {
    let restored = 0
    const r = stopRunner("SIGTERM", { stage: "upgraded", label: "tn.noqta.agentx", version: "0.337.0", newDir: "/rel/b", backupDir: "/bak", restore: () => { restored++ } })
    expect(restored).toBe(0)
    expect(r).toContain("the daemon (tn.noqta.agentx) answers 0.337.0 on /rel/b")
    expect(r).toContain("settings files stay on it")
    expect(r).toContain("desktop app did not finish")
    expect(r).not.toContain("may be down")
  })

  it("during the roll-back: files already restored", () => {
    expect(stopRunner("SIGINT", { stage: "rolling-back", oldDir: "/rel/a" })).toContain("settings files restored to /rel/a")
  })
})

describe("SIGTERM to a real runner process", () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(resolve(tmpdir(), "agentx-upstop-")) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  /** Starts a child at `stage` with a real settings file switched to the new
   *  release and its backup, kills it, and returns exit code, last.json and
   *  the settings file. */
  async function killAt(stage: string) {
    const plist = resolve(dir, "tn.noqta.agentx.plist")
    const bak = resolve(dir, "backup.plist")
    writeFileSync(plist, "<string>/rel/a/dist/cli.js</string>")
    copyFileSync(plist, bak)
    writeFileSync(plist, "<string>/rel/b/dist/cli.js</string>")
    const last = resolve(dir, "last.json")
    const script = resolve(dir, "runner.ts")
    writeFileSync(script, `
      import { copyFileSync, writeFileSync } from "fs"
      import { installRunnerStopHandlers } from ${JSON.stringify(resolve(__dirname, "../src/daemon/upgrade-stop.ts"))}
      const state = { stage: ${JSON.stringify(stage)}, label: "tn.noqta.agentx", oldDir: "/rel/a", newDir: "/rel/b",
        backupDir: ${JSON.stringify(dir)}, restore: () => copyFileSync(${JSON.stringify(bak)}, ${JSON.stringify(plist)}) }
      installRunnerStopHandlers(state as any, (result, reason) => {
        writeFileSync(${JSON.stringify(last)}, JSON.stringify({ result, reason }))
        console.log("RESULT " + result + ": " + reason)
      })
      console.log("ready")
      setInterval(() => {}, 1000)
    `)
    const tsx = resolve(__dirname, "../node_modules/.bin/tsx")
    const child = spawn(tsx, [script], { stdio: ["ignore", "pipe", "inherit"] })
    let out = ""
    await new Promise<void>((r) => child.stdout!.on("data", (d) => { out += d; if (out.includes("ready")) r() }))
    child.kill("SIGTERM")
    const code = await new Promise<number | null>((r) => child.on("exit", (c) => r(c)))
    return { code, out, last: existsSync(last) ? JSON.parse(readFileSync(last, "utf-8")) : null, plist: readFileSync(plist, "utf-8") }
  }

  it("killed after the switch: RESULT killed in last.json, settings file back on the old release", async () => {
    const r = await killAt("switched")
    expect(r.code).toBe(1)
    expect(r.last?.result).toBe("killed")
    expect(r.last?.reason).toContain("runner got SIGTERM after the settings files were switched")
    expect(r.out).toContain("RESULT killed")
    expect(r.plist).toContain("/rel/a/")
  }, 20_000)

  it("killed during the restart: RESULT killed names the new release, file left as it is", async () => {
    const r = await killAt("restarting")
    expect(r.code).toBe(1)
    expect(r.last?.result).toBe("killed")
    expect(r.last?.reason).toContain("settings files point to /rel/b")
    expect(r.plist).toContain("/rel/b/")
  }, 20_000)
})
