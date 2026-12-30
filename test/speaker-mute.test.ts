import { describe, it, expect } from "vitest"
import { EventEmitter } from "events"
import type { ChildProcess } from "child_process"
import type { Play } from "../src/voice/speaker"
import { fileCommand } from "../src/native/play-file"
import { silentSeconds, type PlayHow } from "../src/voice/muted-play"
import { SpeechOut } from "../src/voice/speaking-queue"
import { describeQueue, handleQueue } from "../src/daemon/voice-queue-api"

const voice = { provider: "system" as const, elevenlabs: "v", system: null, fallback: true }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A queue whose player logs how it was asked to play and runs `ms` in all,
 *  a joined player only for what is left. */
function queue(file: string | null, ms = 40) {
  const log: { text: string; how: PlayHow }[] = []
  const ends: string[] = []
  const play: Play = (_f, u, how = { muted: false }) => {
    const p = new EventEmitter() as ChildProcess
    log.push({ text: u.text, how })
    const timer = setTimeout(() => p.emit("close", 0), how.since === undefined ? ms : Math.max(0, how.since + ms - Date.now()))
    ;(p as any).kill = () => { clearTimeout(timer); setTimeout(() => p.emit("close", null), 1) }
    return p
  }
  const s = new SpeechOut(async () => file, play, { onStart: () => ends.push("start"), onStopped: (_u, why) => ends.push(why) })
  return { s, log, ends }
}
const say = (s: SpeechOut, text: string) => s.say({ voice, text, agentId: "a", kind: "answer" })

describe("the speaker mute", () => {
  it("swaps the player of the line under way, which still plays to its end, once", async () => {
    const { s, log, ends } = queue("/nowhere/a.mp3")
    const a = say(s, "one")
    await sleep(10)
    s.mute(true)
    expect(s.view()).toMatchObject({ muted: true, playing: { text: "one" } })
    await sleep(5)
    s.mute(false)
    expect(await a).toBe(true)
    expect(log.map((l) => [l.how.muted, l.how.since !== undefined])).toEqual([[false, false], [true, true], [false, true]])
    expect(ends).toEqual(["start", "finished"])
  })

  it("lines that start while muted go on in time, and the mute stays", async () => {
    const { s, log } = queue("/nowhere/a.mp3", 5)
    s.mute(true)
    expect(await say(s, "one")).toBe(true)
    expect(await say(s, "two")).toBe(true)
    expect(log.map((l) => l.how)).toEqual([{ muted: true }, { muted: true }])
    s.stop()
    expect(s.view().muted).toBe(true)
  })

  it("the host's own voice goes silent at once and comes back with the next line", async () => {
    const { s, log } = queue(null)
    const a = say(s, "one")
    await sleep(5)
    s.mute(true)
    s.mute(false)
    expect(await a).toBe(true)
    await say(s, "two")
    expect(log.map((l) => [l.text, l.how.muted])).toEqual([["one", false], ["one", true], ["two", false]])
  })

  it("a skipped line stays skipped after a swap", async () => {
    const { s, ends } = queue("/nowhere/a.mp3")
    const a = say(s, "one")
    await sleep(5)
    s.mute(true)
    s.skip(s.view().playing!.id)
    expect(await a).toBe(false)
    await sleep(60)
    expect(ends).toEqual(["start", "skipped"])
    expect(s.busy).toBe(false)
  })

  it("a swap just as the line ends by itself still ends it once", async () => {
    for (const swapFirst of [true, false]) {
      const players: EventEmitter[] = []
      const ends: string[] = []
      const play: Play = () => {
        const p = new EventEmitter() as ChildProcess
        ;(p as any).kill = () => {}
        players.push(p)
        return p
      }
      const s = new SpeechOut(async () => "/nowhere/a.mp3", play, { onStopped: (_u, why) => ends.push(why) })
      const a = say(s, "one")
      await sleep(5)
      if (swapFirst) s.mute(true)
      players[0].emit("close", 0)
      if (!swapFirst) s.mute(true)
      expect(ends).toEqual(swapFirst ? [] : ["finished"])
      // The joined player starts past the end and exits at once.
      if (swapFirst) players[1].emit("close", 0)
      expect(await a).toBe(true)
      expect(ends).toEqual(["finished"])
      expect(players).toHaveLength(swapFirst ? 2 : 1)
    }
  })

  it("a line played again after a pause is joined from its second start", async () => {
    const { s, log } = queue("/nowhere/a.mp3")
    const a = say(s, "one")
    await sleep(5)
    s.pause()
    await sleep(20)
    const again = Date.now()
    s.resume()
    await sleep(5)
    s.mute(true)
    expect(await a).toBe(true)
    expect(log.map((l) => l.how.since !== undefined)).toEqual([false, false, true])
    expect(log[2].how.since).toBeGreaterThanOrEqual(again)
  })

  it("over HTTP, and in what an agent is told", async () => {
    const { s } = queue(null)
    const post = (path: string) => handleQueue(s, () => null, "POST", path, {})
    expect(await post("/voice/queue/mute")).toMatchObject({ status: 200, body: { muted: true } })
    expect(describeQueue(s.view())).toContain("speaker is muted")
    expect(await post("/voice/queue/unmute")).toMatchObject({ status: 200, body: { muted: false } })
    expect(describeQueue(s.view())).not.toContain("muted")
  })
})

describe("the player's command", () => {
  it("is plain when nothing is muted, silent when it is, and joins at the place", () => {
    expect(fileCommand("a.mp3", { muted: false }, "darwin")).toEqual(["afplay", ["a.mp3"]])
    expect(fileCommand("a.mp3", { muted: true }, "darwin")).toEqual(["afplay", ["-v", "0", "a.mp3"]])
    expect(fileCommand("a.mp3", { muted: false, since: 7 }, "darwin")[1].slice(-3)).toEqual(["a.mp3", "7", "1"])
    expect(fileCommand("a.mp3", { muted: false }, "linux")).toEqual(["mpg123", ["-q", "a.mp3"]])
    expect(fileCommand("a.mp3", { muted: true, since: 1000 }, "linux", 3000)).toEqual(["mpg123", ["-q", "-f", "0", "-k", "77", "a.mp3"]])
  })

  it("a muted line of the host's voice waits about as long as its words take", () => {
    const words = Array(175).fill("word").join(" ")
    expect(silentSeconds(words, 175, { muted: true })).toBe(60)
    expect(silentSeconds(words, 175, { muted: true, since: 0 }, 45_000)).toBe(15)
    expect(silentSeconds("one", 175, { muted: true, since: 0 }, 45_000)).toBe(0)
  })
})
