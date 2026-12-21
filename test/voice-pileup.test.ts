// #3612: instructions that pile up, the warm Whisper, the timing line.
import { describe, it, expect } from "vitest"
import { EventEmitter } from "events"
import { PassThrough } from "stream"
import { correction, instantCommand } from "../src/voice/instant"
import { InstantQueue, queueLine } from "../src/voice/instant-queue"
import { barOf, timingLine } from "../src/voice/live/command-timing"
import { mlxRepo, scriptPython, whisperWorker, WhisperWorker, workerLimits, type Spawner } from "../src/voice/whisper-worker"

describe("instantCommand: cancel all, what's queued, corrections (#3612)", () => {
  it.each([
    ["Cancel all.", "stop"],
    ["stop everything", "stop"],
    ["annule tout", "stop"],
    ["الغي الكل", "stop"],
    ["What's queued?", "queue"],
    ["what is waiting", "queue"],
    ["what are you doing", "queue"],
  ])("%s → %s", (said, kind) => {
    expect(instantCommand(said, () => null)?.kind).toBe(kind)
  })

  it("a correction acts on the words after it", () => {
    expect(correction("No, scroll up.")).toBe("scroll up.")
    expect(correction("actually next tab")).toBe("next tab")
    expect(correction("scroll up")).toBeNull()
    // A lead-in alone is no command (pm-agent review of #3613, N2).
    expect(correction("wait")).toBeNull()
    expect(instantCommand("wait", () => null)).toBeNull()
    expect(instantCommand("Wait.", () => null)).toBeNull()
    expect(instantCommand("No, scroll up.", () => null)).toMatchObject({ kind: "scroll", text: "up 8" })
  })
})

describe("InstantQueue (#3612)", () => {
  it("runs commands one at a time in the order said", async () => {
    const q = new InstantQueue()
    const order: string[] = []
    let hold!: () => void
    const a = q.run("left", () => new Promise<void>((r) => { hold = () => { order.push("left"); r() } }))
    const b = q.run("up", async () => { order.push("up"); return 2 })
    await new Promise((r) => setTimeout(r, 0))
    expect(q.list()).toMatchObject({ doing: { what: "left" }, waiting: [{ what: "up" }] })
    expect(q.size).toBe(2)
    hold()
    expect(await a).toEqual({ dropped: false, value: undefined })
    expect(await b).toEqual({ dropped: false, value: 2 })
    expect(order).toEqual(["left", "up"])
    expect(q.size).toBe(0)
  })

  it("cancel drops what waits; the one being done finishes", async () => {
    const q = new InstantQueue()
    let hold!: () => void
    const a = q.run("left", () => new Promise<void>((r) => { hold = r }))
    const b = q.run("up", async () => 1)
    const c = q.run("down", async () => 1)
    await new Promise((r) => setTimeout(r, 0))
    expect(q.cancel()).toEqual(["up", "down"])
    hold()
    expect((await a).dropped).toBe(false)
    expect(await b).toEqual({ dropped: true })
    expect(await c).toEqual({ dropped: true })
    expect(q.size).toBe(0)
  })

  it("a failing command does not block the next", async () => {
    const q = new InstantQueue()
    const a = q.run("bad", async () => { throw new Error("no") })
    const b = q.run("good", async () => 1)
    await expect(a).rejects.toThrow("no")
    expect(await b).toEqual({ dropped: false, value: 1 })
  })

  it("a command stuck past the limit frees the queue for the next one (#3613 review, S1)", async () => {
    const limited: string[] = []
    const q = new InstantQueue({ limitMs: 30, onLimit: (what) => limited.push(what) })
    let hold!: () => void
    const stuck = q.run("left", () => new Promise<string>((r) => { hold = () => r("late") }))
    const next = q.run("up", async () => 2)
    expect(await next).toEqual({ dropped: false, value: 2 })
    expect(limited).toEqual(["left"])
    expect(q.size).toBe(0)
    // The stuck one still answers when it ends.
    hold()
    expect(await stuck).toEqual({ dropped: false, value: "late" })
    expect(q.size).toBe(0)
  })

  it("a command within the limit is not reported", async () => {
    const limited: string[] = []
    const q = new InstantQueue({ limitMs: 1_000, onLimit: (what) => limited.push(what) })
    expect(await q.run("left", async () => 1)).toEqual({ dropped: false, value: 1 })
    expect(limited).toEqual([])
  })

  it("queueLine says it in a few words", () => {
    expect(queueLine({ doing: null, waiting: [] })).toBe("Nothing queued.")
    expect(queueLine({ doing: { what: "scroll down", at: 0 }, waiting: [{ what: "next tab", at: 0 }] }, ["check the PRs"]))
      .toBe("Doing scroll down, then next tab, 1 job running: check the PRs.")
  })
})

describe("timingLine (#3612)", () => {
  it("holds a click to 1 s and the rest to 300 ms", () => {
    expect(barOf("click")).toBe(1000)
    expect(barOf("key")).toBe(300)
    expect(timingLine("gemini", "live-1", { kind: "key", keys: "ctrl+tab", what: "next tab" } as any, 120, "heard to start 20 ms"))
      .toBe('[voice-timing] gemini live-1 key "next tab": 120 ms word to action, 120 ms mic to action (bar 300 ms: within); heard to start 20 ms')
    expect(timingLine("qwen", "live-1", { kind: "click", what: "Send" } as any, 1200)).toMatch(/bar 1000 ms: over\)$/)
  })

  it("judges the bar from the microphone (#3615)", () => {
    expect(timingLine("qwen", "live-1", { kind: "key", keys: "end", what: "bottom of the page" } as any, 250, "", 900))
      .toBe('[voice-timing] qwen live-1 key "bottom of the page": 250 ms word to action, 900 ms mic to action (bar 300 ms: over)')
  })

  it("never logs typed text", () => {
    expect(timingLine("claude", "t", { kind: "type", text: "my secret", what: "type my secret" } as any, 10)).not.toContain("secret")
  })
})

describe("Whisper that stays loaded (#3612)", () => {
  it("finds the Python behind the mlx_whisper script", () => {
    expect(scriptPython("x", () => "#!/venv/bin/python\nimport x")).toBe("/venv/bin/python")
    expect(scriptPython("x", () => "#!/bin/sh\nexec python")).toBeNull()
    expect(scriptPython("x", () => { throw new Error("gone") })).toBeNull()
  })

  it("picks the model: env first, then the setting, then turbo", () => {
    expect(mlxRepo(undefined, {})).toBe("mlx-community/whisper-large-v3-turbo")
    expect(mlxRepo("mlx-whisper-base", {})).toBe("mlx-community/whisper-base-mlx")
    expect(mlxRepo("mlx-whisper-base", { AGENTX_MLX_MODEL: "x/y" })).toBe("x/y")
  })

  it("is off under the test runner and with AGENTX_MLX_WORKER=0", () => {
    expect(whisperWorker("/nope", "/ffmpeg", undefined, { VITEST: "1" })).toBeNull()
    expect(whisperWorker("/nope", "/ffmpeg", undefined, { AGENTX_MLX_WORKER: "0" })).toBeNull()
  })

  function fake() {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true })
    const reqs: any[] = []
    child.stdin.on("data", (d) => { for (const l of String(d).split("\n").filter(Boolean)) reqs.push(JSON.parse(l)) })
    const spawner: Spawner = () => child as any
    return { child, reqs, spawner, say: (o: unknown) => child.stdout.write(JSON.stringify(o) + "\n") }
  }

  it("loads once and answers each file", async () => {
    const f = fake()
    const w = new WhisperWorker("/py", "repo", "/bin/ffmpeg", f.spawner)
    const started = w.start()
    f.say({ ready: true })
    await started
    const a = w.transcribe("/a.wav")
    await new Promise((r) => setTimeout(r, 0))
    expect(w.waiting).toBe(1)
    f.say({ id: f.reqs[0].id, text: "scroll down" })
    expect(await a).toBe("scroll down")
    expect(w.waiting).toBe(0)
  })

  it("a stopped turn drops its answer; the worker goes on", async () => {
    const f = fake()
    const w = new WhisperWorker("/py", "repo", "/bin/ffmpeg", f.spawner)
    f.say({ ready: true })
    const ac = new AbortController()
    const a = w.transcribe("/a.wav", ac.signal)
    await new Promise((r) => setTimeout(r, 0))
    ac.abort()
    await expect(a).rejects.toThrow("stopped")
    expect(w.waiting).toBe(0)
    f.say({ id: f.reqs[0].id, text: "late" })
    const b = w.transcribe("/b.wav")
    await new Promise((r) => setTimeout(r, 0))
    f.say({ id: f.reqs[1].id, text: "next tab" })
    expect(await b).toBe("next tab")
    expect(w.failed).toBe(false)
  })

  it("a worker that exits fails what waits and is marked failed", async () => {
    const f = fake()
    const w = new WhisperWorker("/py", "repo", "/bin/ffmpeg", f.spawner)
    f.say({ ready: true })
    await w.start()
    const a = w.transcribe("/a.wav")
    await new Promise((r) => setTimeout(r, 0))
    f.child.emit("exit", 1)
    await expect(a).rejects.toThrow(/Whisper stopped/)
    expect(w.failed).toBe(true)
    expect(w.waiting).toBe(0)
  })

  // #3694: each start is a new fake process, ready at once; kill() makes it exit.
  function fakes(limits: { idleMs: number; maxMb: number }) {
    const runs: (ReturnType<typeof fake> & { killed: boolean })[] = []
    const w = new WhisperWorker("/py", "repo", "/bin/ffmpeg", () => {
      const f = Object.assign(fake(), { killed: false })
      f.child.kill = () => { f.killed = true; setImmediate(() => f.child.emit("exit", null)); return true }
      runs.push(f)
      f.say({ ready: true })
      return f.child as any
    }, undefined, limits)
    return { w, runs }
  }
  const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))

  it("ends when idle, and the next turn starts it again with its words kept", async () => {
    const { w, runs } = fakes({ idleMs: 40, maxMb: 0 })
    await w.start()
    const a = w.transcribe("/a.wav")
    await tick(80)
    expect(runs[0].killed).toBe(false) // a turn waits: longer than the idle time, still up
    runs[0].say({ id: runs[0].reqs[0].id, text: "one", mb: 9999 })
    expect(await a).toBe("one")
    await tick(80)
    expect(runs[0].killed).toBe(true)
    expect(w.failed).toBe(false)
    expect(runs).toHaveLength(1)
    const b = w.transcribe("/b.wav")
    await tick()
    expect(runs).toHaveLength(2)
    expect(runs[1].reqs[0].path).toBe("/b.wav")
    runs[1].say({ id: runs[1].reqs[0].id, text: "two" })
    expect(await b).toBe("two")
    w.stop()
  })

  it("starts afresh over the size limit, once no turn waits", async () => {
    const { w, runs } = fakes({ idleMs: 0, maxMb: 1000 })
    const a = w.transcribe("/a.wav")
    const b = w.transcribe("/b.wav")
    await tick()
    runs[0].say({ id: runs[0].reqs[0].id, text: "one", mb: 1200 })
    expect(await a).toBe("one")
    await tick()
    expect(runs[0].killed).toBe(false)
    runs[0].say({ id: runs[0].reqs[1].id, text: "two", mb: 1200 })
    expect(await b).toBe("two")
    await tick()
    expect(runs[0].killed).toBe(true)
    expect(runs).toHaveLength(2)
    const c = w.transcribe("/c.wav")
    await tick()
    runs[1].say({ id: runs[1].reqs[0].id, text: "three", mb: 500 })
    expect(await c).toBe("three")
    await tick()
    expect(runs[1].killed).toBe(false)
    expect(w.failed).toBe(false)
  })

  it("a stopped turn's late answer still counts for the size", async () => {
    const { w, runs } = fakes({ idleMs: 0, maxMb: 1000 })
    const ac = new AbortController()
    const a = w.transcribe("/a.wav", ac.signal)
    await tick()
    ac.abort()
    await expect(a).rejects.toThrow("stopped")
    runs[0].say({ id: runs[0].reqs[0].id, text: "late", mb: 1200 })
    await tick()
    expect(runs[0].killed).toBe(true)
    expect(runs).toHaveLength(2)
  })

  it("a stopped worker does not start again", async () => {
    const { w, runs } = fakes({ idleMs: 0, maxMb: 0 })
    await w.start()
    w.stop()
    await expect(w.transcribe("/a.wav")).rejects.toThrow("Whisper was stopped")
    expect(runs).toHaveLength(1)
  })

  it("reads the limits; 0 turns one off, nonsense keeps the default", () => {
    expect(workerLimits({})).toEqual({ idleMs: 300_000, maxMb: 4096 })
    expect(workerLimits({ AGENTX_MLX_WORKER_IDLE_MIN: "2", AGENTX_MLX_WORKER_MAX_MB: "0" })).toEqual({ idleMs: 120_000, maxMb: 0 })
    expect(workerLimits({ AGENTX_MLX_WORKER_IDLE_MIN: "soon", AGENTX_MLX_WORKER_MAX_MB: "" })).toEqual({ idleMs: 300_000, maxMb: 4096 })
  })
})
