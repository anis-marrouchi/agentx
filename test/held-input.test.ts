import { afterEach, describe, it, expect, vi } from "vitest"
import { describeComputer, handleComputer, type ComputerDeps, type ComputerState } from "../src/daemon/computer-api"
import { heldInput, MAX_DOWN_MS } from "../src/daemon/held-input"
import { heldKeys, steering } from "../src/computer-use/keys"
import type { Presence } from "../src/voice/presence"

// #3718: keys, a mouse button and steady movement held together. Above all,
// nothing stays down: each way out is one test here.

const ok = { error: null }
const pointer: Presence = { moveTo() {}, say() {}, clear() {}, park() {}, close() {} }

/** A keyboard and mouse that remember what is down. */
function machine(over: Partial<ComputerDeps> = {}) {
  const down = new Set<string>()
  const sent: string[] = []
  const log: string[] = []
  const state: ComputerState = {} as ComputerState
  const deps: ComputerDeps = {
    isRunningTurn: () => true,
    allowActions: () => true,
    floorHeldByOther: () => null,
    pointer: () => pointer,
    read: async () => ({ app: "Game", window: "Level 1", ocr: false, items: [] }),
    scroll: async () => null,
    open: async (t) => ({ opened: t, error: null }),
    press: async (s) => { sent.push(`press ${s.action}`); return ok },
    frontApp: async () => "Game",
    state,
    log: (m) => log.push(m),
    keyStep: async (step, keys) => {
      sent.push(`${step} ${keys}`)
      for (const k of keys.split("+")) step === "down" ? down.add(k) : down.delete(k)
      return ok
    },
    mouse: async (step, _at, button) => {
      sent.push(`mouse ${step} ${button}`)
      if (step === "down") down.add(`${button} button`)
      if (step === "up") down.delete(`${button} button`)
      return ok
    },
    steer: async (dx, dy) => { sent.push(`steer ${dx},${dy}`); dx || dy ? down.add("moving") : down.delete("moving"); return ok },
    releaseHeld: async (keys, button) => { sent.push(`release ${[...keys, button].filter(Boolean).join("+")}`); down.clear(); return ok },
    stopRuns: async () => { sent.push("end runs") },
    ...over,
  }
  const call = async (action: string, body: Record<string, unknown> = {}, agentId = "coder-agent") => {
    const r = await handleComputer(deps, "POST", { agentId, action, ...body }, { taskId: "t1" })
    return { status: r.status, body: r.body as any, text: describeComputer(r.body as any, r.status) }
  }
  const holdAll = async () => {
    await call("down", { keys: "w+d" })
    await call("down", { x: 10, y: 10 })
    await call("steer", { text: "left" })
    expect([...down]).toEqual(["w", "d", "left button", "moving"])
  }
  return { call, down, sent, log, deps, holdAll }
}

afterEach(async () => { await heldInput.release("test over"); vi.useRealTimers() })

describe("what can be held (#3718)", () => {
  it("several keys with a mouse button, and one key let go while the rest stays", async () => {
    const m = machine()
    await m.holdAll()
    expect(heldInput.names).toEqual(["w", "d", "left button", "steering"])
    await m.call("down", { keys: "space" })
    await m.call("up", { keys: "w" })
    expect([...m.down]).toEqual(["d", "left button", "moving", "space"])
    // A key that is down already is not pressed again.
    const before = m.sent.length
    expect((await m.call("down", { keys: "d" })).status).toBe(200)
    expect(m.sent.length).toBe(before)
  })

  it("steering changes speed and direction with no stop in between", async () => {
    const m = machine()
    for (const text of ["left", "faster", "up and right 300", "slower", "straight"]) expect((await m.call("steer", { text })).status).toBe(200)
    await m.call("steer", { dx: 50, dy: -20 })
    expect(m.sent).toEqual(["steer -400,0", "steer -600,0", "steer 212,-212", "steer 141,-141", "steer 0,0", "steer 50,-20"])
    expect((await m.call("steer", { text: "somewhere" })).status).toBe(400)
  })

  it("reads the keys and the movement as people say them", () => {
    expect(heldKeys("w+d")).toEqual(["w", "d"])
    expect(heldKeys("w, a, shift")).toEqual(["shift", "w", "a"])
    expect(heldKeys("cmd++")).toEqual(["cmd", "plus"])
    expect(heldKeys("")).toBeNull()
    expect(steering("faster", null)).toBeNull()
    expect(steering("right 99999", null)).toEqual({ dx: 4000, dy: 0 })
  })

  it("logs start and stop, timed from the end of speech", async () => {
    const m = machine()
    heldInput.heard("coder-agent", Date.now() - 250)
    await m.call("down", { keys: "w" })
    await heldInput.release("stop said", Date.now() - 90)
    const held = m.log.filter((l) => l.startsWith("[held]"))
    expect(held[0]).toMatch(/^\[held\] coder-agent holds w in \d+ ms, 2[5-9]\d ms from the end of speech$/)
    expect(held[1]).toMatch(/^\[held\] coder-agent let go of w \(stop said\) in \d+ ms, 9\d|1\d\d ms from the end of speech$/)
  })
})

describe("nothing stays down (#3718)", () => {
  it("stop lets go of everything in one step, whoever holds the floor and whatever is in front", async () => {
    let floor: string | null = null, front = "Game"
    const m = machine({ floorHeldByOther: () => floor, frontApp: async () => front, allowActions: () => floor === null })
    await m.holdAll()
    floor = "Another agent"; front = "1Password"
    const r = await m.call("stop")
    expect(r.status).toBe(200)
    expect(r.text).toMatch(/^Stopped: let go of w, d, left button, steering/)
    expect(m.sent.at(-1)).toBe("release w+d+left")
    expect([...m.down]).toEqual([])
    expect(heldInput.active).toBe(false)
    expect((await m.call("stop")).status).toBe(200)
  })

  it("up with nothing named lets go of everything", async () => {
    const m = machine()
    await m.holdAll()
    expect((await m.call("up")).status).toBe(200)
    expect([...m.down]).toEqual([])
  })

  it("an error in any later step lets go of everything, and says so", async () => {
    const m = machine({ press: async () => { throw new Error("the helper broke") } })
    await m.holdAll()
    const r = await m.call("key", { keys: "e" }).catch((e) => ({ body: { error: String(e) } }))
    expect(r.body.error).toMatch(/helper broke/)
    expect([...m.down]).toEqual([])
  })

  it("a held key that fails to go down lets go of the others", async () => {
    const m = machine()
    await m.holdAll()
    m.deps.keyStep = async () => ({ error: "no such key here" })
    const r = await m.call("down", { keys: "e" })
    expect(r.status).toBe(502)
    expect(r.body.error).toMatch(/Let go of w, d, e, left button, steering\./)
    expect([...m.down]).toEqual([])
  })

  it("the time limit lets go; a new held command starts it again", async () => {
    vi.useFakeTimers()
    const m = machine()
    await m.holdAll()
    await vi.advanceTimersByTimeAsync(MAX_DOWN_MS - 1000)
    await m.call("steer", { text: "faster" })
    await vi.advanceTimersByTimeAsync(MAX_DOWN_MS - 1000)
    expect(m.down.size).toBe(4)
    await vi.advanceTimersByTimeAsync(1000)
    expect([...m.down]).toEqual([])
  })

  it("another app in front lets go before anything else is pressed", async () => {
    let front = "Game"
    const m = machine({ frontApp: async () => front })
    await m.holdAll()
    front = "Browser"
    await m.call("steer", { text: "right" })
    expect(m.sent.slice(-2)).toEqual(["release w+d+left", "steer 400,0"])
    expect([...m.down]).toEqual(["moving"])
  })

  it("a stop while a key is on its way down still lets it go", async () => {
    const m = machine()
    let arrive = () => {}
    m.deps.keyStep = (step, keys) => new Promise((r) => { arrive = () => { m.down.add(keys); r(ok) }; m.sent.push(`${step} ${keys}`) })
    const press = m.call("down", { keys: "w" })
    await vi.waitFor(() => expect(m.sent).toEqual(["down w"]))
    await m.call("stop")
    arrive()
    expect((await press).status).toBe(409)
    expect([...m.down]).toEqual([])
    expect(heldInput.active).toBe(false)
  })

  it("a stop ends a timed hold under way and lets go of its key", async () => {
    let end = () => {}
    const m = machine({
      press: () => new Promise((r) => { m.down.add("w"); end = () => r(ok) }),
      stopRuns: async () => { m.sent.push("end runs"); end() },
    })
    const hold = m.call("hold", { keys: "w", seconds: 5 })
    await vi.waitFor(() => expect([...m.down]).toEqual(["w"]))
    await m.call("stop")
    expect(m.sent).toEqual(["end runs", "release w"])
    expect([...m.down]).toEqual([])
    expect((await hold).status).toBeGreaterThanOrEqual(400)
  })

  it("lets go key by key when the one release fails", async () => {
    const m = machine({ releaseHeld: async () => ({ error: "the helper is gone" }) })
    await m.call("down", { keys: "w+d" })
    await m.call("down", { x: 10, y: 10 })
    expect((await m.call("stop")).status).toBe(200)
    expect(m.sent.slice(-2)).toEqual(["up w+d", "mouse up left"])
    expect([...m.down]).toEqual([])
  })

  it("Esc twice is watched for exactly while something is held", async () => {
    const watch: boolean[] = []
    const m = machine({ holding: (_a, on) => watch.push(on) })
    await m.call("down", { keys: "w" })
    expect(watch).toEqual([true])
    await m.call("up", { keys: "w" })
    expect(watch).toEqual([true, false])
    await m.call("down", { keys: "w" })
    await m.call("stop")
    expect(watch).toEqual([true, false, true, false])
  })
})

describe("the usual yes (#3714, #3718)", () => {
  it("a private app in front takes no held input", async () => {
    const m = machine({ frontApp: async () => "1Password" })
    for (const [a, b] of [["down", { keys: "w" }], ["down", { x: 1, y: 1 }], ["steer", { text: "left" }]] as const) {
      expect((await m.call(a, b)).status).toBeGreaterThanOrEqual(400)
    }
    expect(m.sent).toEqual([])
  })

  it("a shortcut built in two steps asks as if pressed in one", async () => {
    // cmd first, then the key; and the key first, then cmd.
    for (const [first, second] of [["cmd", "return"], ["cmd", "q"], ["q", "cmd"], ["cmd", "delete"]]) {
      const m = machine()
      await m.call("down", { keys: first, confirmed: true })
      const r = await m.call("down", { keys: second })
      expect(r.status, `${first} then ${second}`).toBe(409)
      expect(r.body.error).toMatch(/ask the person/)
      expect([...m.down]).toEqual([])
    }
  })

  it("a press beside a held cmd is checked as the shortcut it makes", async () => {
    const m = machine()
    await m.call("down", { keys: "cmd", confirmed: true })
    expect((await m.call("key", { keys: "q" })).status).toBe(409)
    expect(m.sent).not.toContain("press key")
  })
})
