import { describe, it, expect, vi, afterEach } from "vitest"
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { PresenceHost } from "../src/daemon/voice-presence"
import { PresenceOverlay, REST_SECONDS, endRecorded, posFile, reapPresence, presenceLook, systemProcesses, withControls, type Presence, type ProcessOps } from "../src/voice/presence"
import { SpeechOut } from "../src/voice/speaking-queue"
import { Channel, type LineModel } from "../src/voice/talk-model"

const agents: any = { "secretary-agent": { name: "Secretary", systemPrompt: "You are the secretary." } }

/** Every overlay the host creates, and what was sent to it. */
function overlays() {
  const made: Array<{ agentId: string; log: string[]; alive: boolean; stop: (by: "esc" | "mouse") => void }> = []
  const factory = (_look: any, agentId: string): Presence => {
    const stops: Array<(by: "esc" | "mouse") => void> = []
    const o = { agentId, log: [] as string[], alive: true, stop: (by: "esc" | "mouse") => stops.forEach((fn) => fn(by)) }
    made.push(o)
    return {
      moveTo: () => o.log.push("move"), say: (t) => o.log.push(`say ${t}`), clear: () => o.log.push("clear"),
      park: () => o.log.push("park"), ping: () => o.log.push("ping"),
      guard: (on) => o.log.push(`guard esc=${on.esc} mouse=${on.mouse}`), onStop: (fn) => { stops.push(fn) },
      close: () => { o.log.push("close"); o.alive = false },
      get alive() { return o.alive },
    }
  }
  return { made, factory }
}

class IdleModel implements LineModel {
  reply(_m: string, signal?: AbortSignal) { const c = new Channel<string>(); signal?.addEventListener("abort", () => c.end()); return c.read(signal) }
  close() {}
}

const speech = () => new SpeechOut(async () => null, (() => { throw new Error("no audio") }) as any)

describe("PresenceHost: one overlay per agent", () => {
  afterEach(() => vi.useRealTimers())

  const lesson = (host: PresenceHost, agentId = "secretary-agent") => host.lesson(agentId, "open the pulls page", "teach", speech(), () => new IdleModel())

  it("reuses the agent's overlay across lessons", () => {
    const { made, factory } = overlays()
    const host = new PresenceHost(() => agents, () => {}, { overlay: factory })
    lesson(host)
    lesson(host)
    expect(made).toHaveLength(1)
    expect(host.onScreen).toEqual(["secretary-agent"])
  })

  it("the lesson's end fades the overlay out", () => {
    const { made, factory } = overlays()
    const host = new PresenceHost(() => agents, () => {}, { overlay: factory })
    const l = lesson(host)
    expect(host.onScreen).toEqual(["secretary-agent"])
    l.stop("stopped by the listener")
    expect(made[0].log.slice(-2)).toEqual(["say ", "close"])
    expect(host.onScreen).toEqual([])
  })

  it("a caption lesson's text goes to the panel only: its bubble stays empty, with or without the pointer (#3765)", () => {
    for (const pointer of [true, false]) {
      const { made, factory } = overlays()
      const host = new PresenceHost(() => agents, () => {}, { overlay: factory, voiceSettings: () => ({ pointer }), screen: { readScreen: () => new Promise(() => {}), act: async () => ({ error: null }) } })
      const panel: string[] = []
      const l = host.lesson("secretary-agent", "open the pulls page", "act", speech(), () => new IdleModel(), undefined, (t) => panel.push(t))
      void l.run()
      expect(panel).toEqual([expect.stringContaining("You asked: open the pulls page")])
      expect(made.flatMap((m) => m.log).filter((x) => x.startsWith("say") && x !== "say ")).toEqual([])
      l.stop("stopped by the listener")
      expect(host.onScreen).toEqual([])
    }
  })

  it("with voice.pointer off, a lesson draws nothing", () => {
    const { made, factory } = overlays()
    const host = new PresenceHost(() => agents, () => {}, { overlay: factory, voiceSettings: () => ({ pointer: false }) })
    lesson(host).stop("stopped by the listener")
    expect(made).toEqual([])
    expect(host.onScreen).toEqual([])
  })

  it("pings a held overlay, and redraws one whose helper has exited", () => {
    vi.useFakeTimers()
    const { made, factory } = overlays()
    const host = new PresenceHost(() => agents, () => {}, { overlay: factory })
    lesson(host)
    vi.advanceTimersByTime(45_000)
    expect(made[0].log.filter((l) => l === "ping").length).toBeGreaterThanOrEqual(2)
    made[0].alive = false // idle-exited or crashed
    lesson(host)
    expect(made).toHaveLength(2)
    host.close()
    expect(made[1].alive).toBe(false)
  })

  it("a lesson that takes the overlay keeps its Esc stop when the older one ends (#3382)", () => {
    const { made, factory } = overlays()
    const host = new PresenceHost(() => agents, () => {}, { overlay: factory })
    const first = lesson(host)
    const second = lesson(host)
    first.stop("stopped by the listener")
    expect(made[0].log.filter((l) => l.startsWith("guard"))).toEqual(["guard esc=true mouse=false", "guard esc=true mouse=false"])
    expect(made[0].alive).toBe(true)
    expect(host.onScreen).toEqual(["secretary-agent"])
    const third = lesson(host)
    made[0].stop("esc")
    // Only the lesson holding the overlay hears Esc.
    expect(third.state).toBe("ended")
    expect(second.state).toBe("running")
    expect(made[0].log.at(-3)).toBe("guard esc=false mouse=false")
  })

  it("a helper redrawn mid-lesson gets the lesson's guard again (#3382)", () => {
    const { made, factory } = overlays()
    const host = new PresenceHost(() => agents, () => {}, { overlay: factory })
    const l = lesson(host)
    made[0].alive = false // crashed mid-lesson
    host.pointer("secretary-agent")
    expect(made).toHaveLength(2)
    expect(made[1].log).toContain("guard esc=true mouse=false")
    made[1].stop("esc")
    expect(l.state).toBe("ended")
    expect(made[1].alive).toBe(false)
  })

  it("hide and close leave nothing on screen", () => {
    const { made, factory } = overlays()
    const host = new PresenceHost(() => ({ ...agents, "coder-agent": { name: "Coder" } }), () => {}, { overlay: factory })
    lesson(host)
    lesson(host, "coder-agent")
    host.hide("secretary-agent")
    expect(host.onScreen).toEqual(["coder-agent"])
    host.close()
    expect(made.every((m) => !m.alive)).toBe(true)
  })
})

describe("machine-wide registry", () => {
  const ps = (commands: Record<number, string>, orphans: number[] = []) => {
    const killed: number[] = []
    const ops: ProcessOps = { command: (pid) => commands[pid] ?? null, kill: (pid) => { killed.push(pid) }, orphans: () => orphans }
    return { ops, killed }
  }

  it("ends the recorded overlay only if it is still a presence helper", () => {
    const dir = mkdtempSync(join(tmpdir(), "presence-"))
    writeFileSync(join(dir, "secretary-agent.pid"), "111")
    writeFileSync(join(dir, "coder-agent.pid"), "222")
    const { ops, killed } = ps({ 111: "/Applications/AgentX Helper.app/Contents/MacOS/agentx-mac-helper presence --name Secretary", 222: "/usr/bin/vim notes" })
    endRecorded("secretary-agent", dir, ops)
    endRecorded("coder-agent", dir, ops)
    expect(killed).toEqual([111])
    expect(existsSync(join(dir, "secretary-agent.pid"))).toBe(false)
  })

  it("reaps recorded overlays and orphaned helpers on start", () => {
    const dir = mkdtempSync(join(tmpdir(), "presence-"))
    writeFileSync(join(dir, "secretary-agent.pid"), "111")
    const { ops, killed } = ps({ 111: "agentx-mac-helper presence --name Secretary" }, [333])
    expect(reapPresence(dir, ops)).toBe(2)
    expect(killed).toEqual([111, 333])
    expect(reapPresence(join(dir, "missing"), ps({}).ops)).toBe(0)
  })

  it("the character with its tag is gone when either one goes, unless the tag never started (#1591)", () => {
    const part = (alive: { v: boolean }): Presence => ({ moveTo() {}, say() {}, clear() {}, park() {}, close() {}, get alive() { return alive.v } })
    const character = { v: true }, tag = { v: true }
    const both = withControls(part(character), part(tag))
    expect(both.alive).toBe(true)
    tag.v = false
    expect(both.alive).toBe(false)
    tag.v = true; character.v = false
    expect(both.alive).toBe(false)
    // No helper on this machine: the tag was never there, the character still is.
    const alone = withControls(part({ v: true }), part({ v: false }))
    expect(alone.alive).toBe(true)
  })

  it("keeps where the person dragged a tag across restarts", () => {
    const dir = mkdtempSync(join(tmpdir(), "presence-"))
    writeFileSync(posFile(dir, "secretary-agent"), '{"x":40,"y":900}')
    reapPresence(dir, ps({}).ops)
    endRecorded("secretary-agent", dir, ps({}).ops)
    expect(readFileSync(posFile(dir, "secretary-agent"), "utf8")).toBe('{"x":40,"y":900}')
  })
})

describe("PresenceOverlay process", () => {
  it.skipIf(process.platform === "win32")("records its pid, replaces the previous overlay for the agent, and clears the record on exit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "presence-"))
    // A stand-in helper with the real name, so the ps check recognises it.
    const helper = join(dir, "agentx-mac-helper")
    // Shell builtins only: an exec would replace the command line ps reads,
    // and the overlay would no longer recognise the stand-in as a helper.
    writeFileSync(helper, "#!/bin/sh\nwhile read -r _; do :; done\n")
    chmodSync(helper, 0o755)
    const look = presenceLook("secretary-agent", agents["secretary-agent"])
    const pidOf = () => readFileSync(join(dir, "secretary-agent.pid"), "utf8").trim()
    const running = (pid: string) => systemProcesses.command(Number(pid)) !== null
    const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)) }

    const first = new PresenceOverlay(look, helper, "secretary-agent", dir)
    const firstPid = pidOf()
    await until(() => (systemProcesses.command(Number(firstPid)) ?? "").includes("presence"))
    expect(systemProcesses.command(Number(firstPid))).toMatch(/agentx-mac-helper\S*\s+presence\b/)
    const second = new PresenceOverlay(look, helper, "secretary-agent", dir)
    const secondPid = pidOf()
    expect(secondPid).not.toBe(firstPid)
    await until(() => !running(firstPid) && !first.alive)
    expect(running(firstPid)).toBe(false)
    expect(first.alive).toBe(false)
    expect(second.alive).toBe(true)

    second.close()
    await until(() => !running(secondPid) && !existsSync(join(dir, "secretary-agent.pid")))
    expect(running(secondPid)).toBe(false)
    expect(existsSync(join(dir, "secretary-agent.pid"))).toBe(false)
  }, 20_000) // three waits of up to 5 s each

  it.skipIf(process.platform === "win32")("tells the helper where this agent's tag position lives", async () => {
    const dir = mkdtempSync(join(tmpdir(), "presence-"))
    const helper = join(dir, "agentx-mac-helper")
    writeFileSync(helper, `#!/bin/sh\nprintf '%s\\n' "$@" > "${join(dir, "args")}"\ncat >/dev/null\n`)
    chmodSync(helper, 0o755)
    const overlay = new PresenceOverlay(presenceLook("secretary-agent", agents["secretary-agent"]), helper, "team/secretary", dir)
    // The shell creates the file before printf fills it: wait for the content, not the file.
    const read = () => { try { return readFileSync(join(dir, "args"), "utf8") } catch { return "" } }
    for (let i = 0; i < 100 && !read().includes("--pos-file"); i++) await new Promise((r) => setTimeout(r, 50))
    const args = read().split("\n")
    expect(args[args.indexOf("--pos-file") + 1]).toBe(join(dir, "team_secretary.pos"))
    overlay.close()
  })

  it.skipIf(process.platform === "win32")("the × on the tag reaches the owner as a dismiss, once (#1493)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "presence-"))
    const helper = join(dir, "agentx-mac-helper")
    // A helper whose person clicks × at once: noise, then the event split across writes.
    writeFileSync(helper, `#!/bin/sh\nprintf 'not json\\n{"event":"dis'\nsleep 0.1\nprintf 'miss"}\\n{"event":"dismiss"}\\n'\ncat >/dev/null\n`)
    chmodSync(helper, 0o755)
    const overlay = new PresenceOverlay(presenceLook("secretary-agent", agents["secretary-agent"]), helper, "secretary-agent", dir)
    let n = 0
    overlay.onDismiss(() => n++)
    for (let i = 0; i < 100 && n === 0; i++) await new Promise((r) => setTimeout(r, 20))
    await new Promise((r) => setTimeout(r, 100))
    expect(n).toBe(1)
    overlay.close()
  })

  it.skipIf(process.platform === "win32")("the cursor rests after REST_SECONDS; the character's tag draws no arrow (#1591)", async () => {
    // A stand-in helper that records its arguments, one per directory.
    const argsOf = async (opts: { tagOnly?: boolean }) => {
      const dir = mkdtempSync(join(tmpdir(), "presence-"))
      const helper = join(dir, "agentx-mac-helper")
      writeFileSync(helper, `#!/bin/sh\nprintf '%s\\n' "$@" > "${join(dir, "args")}"\ncat >/dev/null\n`)
      chmodSync(helper, 0o755)
      const overlay = new PresenceOverlay(presenceLook("secretary-agent", agents["secretary-agent"]), helper, "secretary-agent", dir, opts)
      const read = () => { try { return readFileSync(join(dir, "args"), "utf8") } catch { return "" } }
      for (let i = 0; i < 100 && !read().includes("--pos-file"); i++) await new Promise((r) => setTimeout(r, 50))
      overlay.close()
      return read().split("\n")
    }
    const plain = await argsOf({}), tagOnly = await argsOf({ tagOnly: true })
    expect(plain[plain.indexOf("--rest") + 1]).toBe(String(REST_SECONDS))
    expect(plain).not.toContain("--tag-only")
    expect(tagOnly).toContain("--tag-only")
    expect(tagOnly).not.toContain("--rest")
    // Each look keeps where its own tag was pinned.
    const pos = (a: string[]) => a[a.indexOf("--pos-file") + 1]
    expect(pos(plain)).toMatch(/secretary-agent\.pos$/)
    expect(pos(tagOnly)).toMatch(/secretary-agent\.tag\.pos$/)
  })

  it.skipIf(process.platform === "win32")("Skip on the tag reaches the owner every time it is pressed (#1591)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "presence-"))
    const helper = join(dir, "agentx-mac-helper")
    writeFileSync(helper, `#!/bin/sh\nprintf '{"event":"skip"}\\n'\nsleep 0.1\nprintf '{"event":"skip"}\\n'\ncat >/dev/null\n`)
    chmodSync(helper, 0o755)
    const overlay = new PresenceOverlay(presenceLook("secretary-agent", agents["secretary-agent"]), helper, "secretary-agent", dir)
    let n = 0
    overlay.onSkip(() => n++)
    for (let i = 0; i < 100 && n < 2; i++) await new Promise((r) => setTimeout(r, 20))
    expect(n).toBe(2)
    overlay.close()
  })

  it.skipIf(process.platform === "win32")("the guard is sent to the helper and its stops reach the owner (#3382)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "presence-"))
    const helper = join(dir, "agentx-mac-helper")
    const got = join(dir, "stdin")
    writeFileSync(helper, `#!/bin/sh\nprintf '{"event":"stop","by":"esc"}\\n{"event":"stop","by":"mouse"}\\n{"event":"stop"}\\n'\ncat >"${got}"\n`)
    chmodSync(helper, 0o755)
    const overlay = new PresenceOverlay(presenceLook("secretary-agent", agents["secretary-agent"]), helper, "secretary-agent", dir)
    const by: string[] = []
    overlay.onStop((g) => by.push(g))
    overlay.guard({ esc: true, mouse: false })
    for (let i = 0; i < 100 && by.length < 2; i++) await new Promise((r) => setTimeout(r, 20))
    expect(by).toEqual(["esc", "mouse"])
    overlay.close()
    for (let i = 0; i < 100 && !readFileSync(got, "utf8").includes("guard"); i++) await new Promise((r) => setTimeout(r, 20))
    expect(JSON.parse(readFileSync(got, "utf8").trim())).toEqual({ cmd: "guard", esc: true, mouse: false })
  })

  it("Esc twice stops what an agent holds with no lesson running (#3718)", () => {
    let gesture = (_by: "esc" | "mouse") => {}
    const guards: unknown[] = []
    const how: string[] = []
    const host = new PresenceHost(() => agents, () => {}, {
      overlay: () => ({ moveTo() {}, say() {}, clear() {}, park() {}, close() {}, guard: (on) => { guards.push(on) }, onStop: (fn) => { gesture = fn } }),
      onStop: (h) => how.push(h),
    })
    host.holding("secretary-agent", true)
    gesture("esc")
    host.holding("secretary-agent", false)
    expect(guards).toEqual([{ esc: true, mouse: false }, { esc: false, mouse: false }])
    expect(how).toEqual(["Esc twice"])
    host.close()
  })

  it("a lesson whose overlay is closed on screen ends (#1493)", () => {
    let dismiss = () => {}
    const host = new PresenceHost(() => agents, () => {}, {
      overlay: () => ({ moveTo() {}, say() {}, clear() {}, park() {}, close() {}, onDismiss: (fn: () => void) => { dismiss = fn } }),
    })
    const l = host.lesson("secretary-agent", "open the pulls page", "teach", speech(), () => new IdleModel())
    const ended: string[] = []
    l.on((e) => { if (e.type === "end") ended.push(e.reason) })
    dismiss()
    expect(l.state).toBe("ended")
    expect(ended).toEqual(["dismissed on screen"])
    expect(host.onScreen).toEqual([])
  })
})
