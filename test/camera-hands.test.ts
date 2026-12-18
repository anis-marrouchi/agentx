import { describe, it, expect, vi } from "vitest"
import { EventEmitter } from "events"
import { PassThrough } from "stream"
import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { CameraHands, judge } from "../src/daemon/camera-hands"

// A stand-in for the helper: starts, then answers every "hands" line with `hand`.
function fakeHelper(hand: object | null, startReply: object = { ok: true, started: true }) {
  const calls: string[][] = []
  const lines: string[] = []
  const spawn = vi.fn((_file: string, args: string[]) => {
    calls.push(args)
    const proc: any = new EventEmitter()
    proc.stdout = new PassThrough()
    proc.stdin = new PassThrough()
    proc.stdin.on("data", (b: Buffer) => {
      for (const l of b.toString().split("\n").filter(Boolean)) {
        lines.push(l)
        if (hand) proc.stdout.write(JSON.stringify({ ok: true, ...hand }) + "\n")
      }
    })
    setImmediate(() => proc.stdout.write(JSON.stringify(startReply) + "\n"))
    return proc
  })
  return { spawn: spawn as any, calls, lines }
}

const dir = mkdtempSync(join(tmpdir(), "agentx-hands-test-"))
const helper = join(dir, "helper")
writeFileSync(helper, "")

const make = (h: ReturnType<typeof fakeHelper>, clock: { t: number }) =>
  new CameraHands(() => helper, () => {}, { spawn: h.spawn, platform: "darwin", now: () => clock.t })

describe("judge", () => {
  it("scores the three moves and never guesses from unsure", () => {
    expect(judge("rock", "scissors")).toBe("agent-wins")
    expect(judge("scissors", "paper")).toBe("agent-wins")
    expect(judge("paper", "rock")).toBe("agent-wins")
    expect(judge("rock", "paper")).toBe("person-wins")
    expect(judge("paper", "paper")).toBe("draw")
    expect(judge("rock", "unsure")).toBe("unsure")
  })
})

describe("CameraHands — a fair round, on the device (#3458)", () => {
  it("opens the helper's camera-hands verb and reports the session", async () => {
    const h = fakeHelper(null)
    const hands = make(h, { t: 1000 })
    const s = await hands.open(30)
    expect(h.calls[0]).toEqual(["camera-hands"])
    expect(s).toEqual({ startedAt: 1000, endsAt: 31_000 })
    hands.close()
    expect(hands.session).toBeNull()
  })

  it("rejects when the camera cannot start", async () => {
    const h = fakeHelper(null, { ok: false, error: "camera not started: camera permission is not granted to AgentX Helper" })
    await expect(make(h, { t: 0 }).open()).rejects.toThrow(/permission/)
  })

  it("fixes the move before the go, reads the hand at the go, and judges", async () => {
    const h = fakeHelper({ move: "paper", fingers: 5, confidence: 0.92, frameOffsetMs: 40 })
    const clock = { t: 10_000 }
    const hands = make(h, clock)
    await hands.open()
    hands.commit("rock")
    clock.t = 12_000 // the person says go and shows a hand, 200 ms before the read
    const round = await hands.read(200)
    expect(h.lines).toEqual(["hands 200"])
    expect(round).toMatchObject({ agentMove: "rock", committedAt: 10_000, goAt: 11_800, outcome: "person-wins" })
    expect(round.hand.move).toBe("paper")
    expect(round.committedAt).toBeLessThan(round.goAt)
    hands.close()
  })

  it("refuses a move fixed after the go, and a read with no move", async () => {
    const h = fakeHelper({ move: "rock", fingers: 0, confidence: 0.9 })
    const clock = { t: 10_000 }
    const hands = make(h, clock)
    await hands.open()
    await expect(hands.read(0)).rejects.toThrow(/fix your move first/)
    clock.t = 11_000
    hands.commit("paper")
    clock.t = 11_100 // the go ended 300 ms ago, at 10 800: before the move was fixed
    await expect(hands.read(300)).rejects.toThrow(/not fair/)
    expect(h.lines).toEqual([]) // the camera was never asked
    hands.close()
  })

  it("uses a fixed move once", async () => {
    const h = fakeHelper({ move: "rock", fingers: 0, confidence: 0.9 })
    const clock = { t: 0 }
    const hands = make(h, clock)
    await hands.open()
    hands.commit("rock")
    clock.t = 500
    expect((await hands.read(0)).outcome).toBe("draw")
    await expect(hands.read(0)).rejects.toThrow(/fix your move first/)
    hands.close()
  })

  it("passes an unclear hand through as unsure, with no result", async () => {
    const h = fakeHelper({ move: "unsure", fingers: 1, confidence: 0.2 })
    const clock = { t: 0 }
    const hands = make(h, clock)
    await hands.open()
    hands.commit("scissors")
    clock.t = 100
    const round = await hands.read(0)
    expect(round.hand.move).toBe("unsure")
    expect(round.outcome).toBe("unsure")
    hands.close()
  })

  it("needs an open watch, a real move and a recent go", async () => {
    const hands = make(fakeHelper(null), { t: 0 })
    expect(() => hands.commit("rock")).toThrow(/camera is off/)
    await expect(hands.read(0)).rejects.toThrow(/camera is off/)
    await hands.open()
    expect(() => hands.commit("lizard" as any)).toThrow(/must be one of/)
    hands.commit("rock")
    await expect(hands.read(5000)).rejects.toThrow(/too long ago/)
    hands.close()
  })

  it("ends by itself at the time limit", async () => {
    vi.useFakeTimers()
    try {
      const hands = make(fakeHelper(null), { t: 0 })
      const opened = hands.open(10)
      await vi.advanceTimersByTimeAsync(10)
      await opened
      expect(hands.active).toBe(true)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(hands.active).toBe(false)
    } finally { vi.useRealTimers() }
  })

  it("only runs on a Mac", async () => {
    await expect(new CameraHands(() => helper, () => {}, { platform: "linux" }).open()).rejects.toThrow(/Mac/)
  })
})
