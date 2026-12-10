import { describe, it, expect } from "vitest"
import { readFileSync } from "fs"
import { join } from "path"
import { computerName, machineWords, memoryOnlyNotice } from "../src/notify/machine-words"
import { isDemoDaemon } from "../src/notify/demo-daemon"

// #3171: a push named "laptop-paris" left the owner guessing which machine
// it was and whether he had to act.

describe("machineWords", () => {
  it("uses node.label when set", () => {
    expect(machineWords({ id: "mac", name: "macbook-local", label: "Anis's MacBook, Tunis" }, "MacBook-Pro.local")).toBe("Anis's MacBook, Tunis")
  })
  it("gives the node name with the computer's name when there is no label", () => {
    expect(machineWords({ id: "demo-laptop", name: "laptop-paris" }, "MacBook-Pro.local")).toBe('"laptop-paris" (computer MacBook-Pro)')
  })
  it("does not repeat a node name that is the computer's name", () => {
    expect(machineWords({ name: "clawd-server" }, "clawd-server")).toBe('"clawd-server"')
  })
  it("falls back to the computer's name, then to 'this machine'", () => {
    expect(machineWords({}, "box.local")).toBe("computer box")
    expect(machineWords({}, "")).toBe("this machine")
  })
  it("strips the .local end of a Mac's host name", () => {
    expect(computerName("Anis-MacBook.local")).toBe("Anis-MacBook")
  })
})

describe("memoryOnlyNotice", () => {
  const n = memoryOnlyNotice("Anis's MacBook, Tunis")
  it("names the machine, who fixes it and what the owner must do", () => {
    expect(n.message).toContain("AgentX on Anis's MacBook, Tunis")
    expect(n.message).toContain("Who fixes it:")
    expect(n.message).toContain("For you: nothing to do now.")
  })
  it("keeps log hints and install commands off the phone", () => {
    expect(n.message).not.toMatch(/pnpm|\[storage\/sqlite\]|npm /)
  })
})

describe("demo daemons and the owner (#3171)", () => {
  // The demo's daemons share ~/.agentx with the real one: tellOwner must
  // stop before notify() can put anything in the shared held queue.
  const src = readFileSync(join(__dirname, "../src/daemon/index.ts"), "utf-8")
  it("tellOwner returns for a demo daemon before any send or queue", () => {
    const start = src.indexOf("private async tellOwner(")
    const guard = src.indexOf("if (isDemoDaemon())", start)
    const send = src.indexOf("await notify(", start)
    expect(start).toBeGreaterThan(0)
    expect(guard).toBeGreaterThan(start)
    expect(guard).toBeLessThan(send)
  })
  it("knows a demo daemon by its script", () => {
    expect(isDemoDaemon({ AGENTX_DEMO_SCRIPT: "/tmp/demo-script.json" })).toBe(true)
    expect(isDemoDaemon({})).toBe(false)
  })
  it("does not drain the shared held queue", () => {
    expect(src).toMatch(/if \(!isDemoDaemon\(\)\) \{\s*attachFocusWatcher\(/)
  })
  it("does not write, and so cannot clear, the real call hold", () => {
    expect(src).toMatch(/if \(process\.platform === "darwin" && !isDemoDaemon\(\)\) \{\s*const callTimer/)
  })
  it("sends no sensor push", () => {
    expect(src).toMatch(/push: async \(sensor, level, text\) => isDemoDaemon\(\)/)
  })
})
