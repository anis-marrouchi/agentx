import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// #2796: a task the live voice hands over may take one slot over the
// agent's maxConcurrent. Without it, a live task to an agent busy with
// other work waited for that work to end (265 s+ seen on 11-30, owner
// priority, blocked by "agent busy"), while the person waited in the talk.

const hang = vi.hoisted(() => ({ on: false }))
vi.mock("../src/agents/request-planner", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    evaluateRequest: (...args: any[]) => hang.on ? new Promise(() => {}) : real.evaluateRequest(...args),
  }
})
// A voice run skips the request gate and goes on to spawn. Hold the spawn
// until the run is cancelled, so each run keeps its slot: on CI there is no
// claude, the spawn failed at once and freed the slot; on a Mac it ran a
// real claude.
vi.mock("../src/agents/runtime", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    executeTask: (...args: any[]) => {
      if (!hang.on) return real.executeTask(...args)
      const signal: AbortSignal | undefined = args[7]
      return new Promise((resolve) => {
        const end = () => resolve({ content: "", error: "cancelled" })
        if (signal?.aborted) end()
        else signal?.addEventListener("abort", end, { once: true })
      })
    },
  }
})

import { AgentRegistry } from "../src/agents/registry"
import { daemonConfigSchema } from "../src/daemon/config"
import { liveAskAllowed } from "../src/daemon/mesh-auth"

let dir: string
const prevCwd = process.cwd()
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "agentx-extra-slot-")); process.chdir(dir); hang.on = true })
afterEach(() => { hang.on = false; process.chdir(prevCwd); rmSync(dir, { recursive: true, force: true }) })

const config = () => daemonConfigSchema.parse({
  node: { id: "test", name: "test" },
  agents: { ops: { name: "Ops", tier: "claude-code", workspace: dir, maxConcurrent: 1 } },
})

function start(r: AgentRegistry, channel: string, chatId: string, extraSlot?: boolean, liveTalk?: boolean) {
  let onStart!: (taskId: string) => void
  const started = new Promise<string>((resolve) => { onStart = resolve })
  const run = r.execute({ message: "hello", agentId: "ops", context: { channel, chatId }, onStart, ...(extraSlot ? { extraSlot } : {}), ...(liveTalk ? { liveTalk } : {}) })
  return { started, run }
}
const pending = (ms = 700) => new Promise((res) => setTimeout(() => res("pending"), ms))

describe("a live voice task while the agent is at its run cap", () => {
  it("starts beside the running work, one slot over the cap", async () => {
    const r = new AgentRegistry(config(), () => {})
    const busy = start(r, "a2a", "a2a:review")
    const busyId = await busy.started

    const live = start(r, "voice", "voice:ops", true)
    const liveId = await Promise.race([live.started, pending()])
    expect(liveId).not.toBe("pending")

    // Only one over: a second live task waits.
    const second = start(r, "api", "api:other", true)
    expect(await Promise.race([second.started, pending()])).toBe("pending")

    r.cancelRunningTask(liveId as string, "done")
    r.cancelRunningTask(busyId, "done")
    await Promise.all([live.run, busy.run])
    r.cancelRunningTask(await second.started, "done")
    await second.run
  })

  it("a task without the mark still waits for the cap (unchanged)", async () => {
    const r = new AgentRegistry(config(), () => {})
    const busy = start(r, "a2a", "a2a:review")
    const busyId = await busy.started
    const plain = start(r, "api", "api:other")
    expect(await Promise.race([plain.started, pending()])).toBe("pending")
    r.cancelRunningTask(busyId, "done")
    await busy.run
    r.cancelRunningTask(await plain.started, "done")
    await plain.run
  })

  it("live: true from another machine is ignored and the task waits", async () => {
    // What POST /ask does with the body's live flag: a mesh peer, the phone,
    // the widget or Siri cannot take the extra slot.
    const extraSlot = liveAskAllowed(true, "192.168.1.40", "192.168.1.10")
    expect(extraSlot).toBe(false)
    const r = new AgentRegistry(config(), () => {})
    const busy = start(r, "a2a", "a2a:review")
    const busyId = await busy.started
    const remote = start(r, "api", "api:phone", extraSlot)
    expect(await Promise.race([remote.started, pending()])).toBe("pending")
    r.cancelRunningTask(busyId, "done")
    await busy.run
    r.cancelRunningTask(await remote.started, "done")
    await remote.run
  })
})

describe("a live talk turn has its own lane (#2902 step 5)", () => {
  // 12-02 call live-16c7d31e: two runs at the cap, handed-over work in the
  // one extra slot (3/2), and the next talk turn waited 45 s in the queue.
  it("starts at once while the agent is at its cap and handed-over work holds the extra slot", async () => {
    const r = new AgentRegistry(config(), () => {})
    const busy = start(r, "a2a", "a2a:review")
    const busyId = await busy.started
    const work = start(r, "voice", "voice-work:ops", true)
    const workId = await Promise.race([work.started, pending()])
    expect(workId).not.toBe("pending")

    const at = Date.now()
    const talk = start(r, "voice", "voice:ops", false, true)
    const talkId = await Promise.race([talk.started, pending()])
    expect(talkId).not.toBe("pending")
    expect(Date.now() - at).toBeLessThan(500)

    for (const id of [talkId as string, workId as string, busyId]) r.cancelRunningTask(id, "done")
    await Promise.all([talk.run, work.run, busy.run])
  })

  it("takes no slot: handed-over work still starts while a talk turn runs", async () => {
    const r = new AgentRegistry(config(), () => {})
    const busy = start(r, "a2a", "a2a:review")
    const busyId = await busy.started
    const talk = start(r, "voice", "voice:ops", false, true)
    const talkId = await talk.started
    const work = start(r, "voice", "voice-work:ops", true)
    const workId = await Promise.race([work.started, pending()])
    expect(workId).not.toBe("pending")
    // An ordinary run still waits for the cap.
    const plain = start(r, "api", "api:other")
    expect(await Promise.race([plain.started, pending()])).toBe("pending")

    for (const id of [talkId, workId as string, busyId]) r.cancelRunningTask(id, "done")
    await Promise.all([talk.run, work.run, busy.run])
    r.cancelRunningTask(await plain.started, "done")
    await plain.run
  })
})

describe("work asked for in a live talk has its own lane too (#3767)", () => {
  const work = (r: AgentRegistry, chatId: string) => {
    let onStart!: (taskId: string) => void
    const started = new Promise<string>((resolve) => { onStart = resolve })
    return { started, run: r.execute({ message: "hello", agentId: "ops", context: { channel: "voice", chatId }, onStart, voiceWork: true }) }
  }

  it("starts at the cap, several at once, and takes no slot from the agent's other runs", async () => {
    const r = new AgentRegistry(config(), () => {})
    const first = work(r, "voice-work:ops")
    const firstId = await Promise.race([first.started, pending()])
    expect(firstId).not.toBe("pending")
    // The agent's one slot is still free for an ordinary run.
    const busy = start(r, "a2a", "a2a:review")
    const busyId = await Promise.race([busy.started, pending()])
    expect(busyId).not.toBe("pending")
    const second = work(r, "voice-work:ops#2")
    const secondId = await Promise.race([second.started, pending()])
    expect(secondId).not.toBe("pending")
    // An ordinary run still waits for the cap.
    const plain = start(r, "api", "api:other")
    expect(await Promise.race([plain.started, pending()])).toBe("pending")

    for (const id of [firstId, secondId, busyId]) r.cancelRunningTask(id as string, "done")
    await Promise.all([first.run, second.run, busy.run])
    r.cancelRunningTask(await plain.started, "done")
    await plain.run
  })
})

describe("a live talk turn is not held by a voice run still waiting for a slot (#3410)", () => {
  // 12-18 talk live-c7573a10 turn 10: a delegation's answer to the voice
  // chat took the chat's claim, then waited 196 s for the agent's one slot
  // (a long GitLab run held it). The talk turn, which needs no slot, waited
  // behind that claim: agent started 66956 ms after the end of speech.
  // The node queue is what holds a run for its slot; the test config turns it off.
  const prevAdmission = process.env.AGENTX_ADMISSION
  beforeEach(() => { delete process.env.AGENTX_ADMISSION })
  afterEach(() => { process.env.AGENTX_ADMISSION = prevAdmission })

  it("starts at once; the waiting run starts only after the talk turn", async () => {
    const r = new AgentRegistry(config(), () => {})
    const busy = start(r, "a2a", "a2a:review")
    const busyId = await busy.started
    // A callback into the voice chat: not a talk turn, so it needs a slot.
    const parked = start(r, "voice", "voice:ops")
    expect(await Promise.race([parked.started, pending(300)])).toBe("pending")

    const at = Date.now()
    const talk = start(r, "voice", "voice:ops", false, true)
    const talkId = await Promise.race([talk.started, pending()])
    expect(talkId).not.toBe("pending")
    expect(Date.now() - at).toBeLessThan(500)

    // The slot frees while the talk turn runs: the waiting run still waits,
    // two runs never share the chat's process.
    r.cancelRunningTask(busyId, "done")
    await busy.run
    expect(await Promise.race([parked.started, pending()])).toBe("pending")

    r.cancelRunningTask(talkId as string, "done")
    await talk.run
    const parkedId = await Promise.race([parked.started, pending(1500)])
    expect(parkedId).not.toBe("pending")
    r.cancelRunningTask(parkedId as string, "done")
    await parked.run
  })

  it("a second talk turn still waits for the first (unchanged)", async () => {
    const r = new AgentRegistry(config(), () => {})
    const busy = start(r, "a2a", "a2a:review")
    const busyId = await busy.started
    const parked = start(r, "voice", "voice:ops")
    expect(await Promise.race([parked.started, pending(300)])).toBe("pending")
    const talk = start(r, "voice", "voice:ops", false, true)
    const talkId = await talk.started
    const next = start(r, "voice", "voice:ops", false, true)
    expect(await Promise.race([next.started, pending()])).toBe("pending")

    r.cancelRunningTask(talkId, "done")
    await talk.run
    const nextId = await Promise.race([next.started, pending(1500)])
    expect(nextId).not.toBe("pending")
    r.cancelRunningTask(nextId as string, "done")
    await next.run
    r.cancelRunningTask(busyId, "done")
    await busy.run
    r.cancelRunningTask(await parked.started, "done")
    await parked.run
  })
})

describe("who may set live: true on /ask", () => {
  it("the daemon's own live session, on this machine", () => {
    expect(liveAskAllowed(true, "127.0.0.1", "127.0.0.1")).toBe(true)
    expect(liveAskAllowed(true, "::1", "::1")).toBe(true)
    expect(liveAskAllowed(true, "::ffff:127.0.0.1", "::ffff:127.0.0.1")).toBe(true)
    // Bound to one LAN address, the daemon calls itself on it.
    expect(liveAskAllowed(true, "192.168.1.10", "192.168.1.10")).toBe(true)
  })
  it("no one else, and only a real true", () => {
    expect(liveAskAllowed(true, "10.0.0.7", "10.0.0.2")).toBe(false)
    expect(liveAskAllowed(true, "100.64.0.9", "100.64.0.1")).toBe(false)
    expect(liveAskAllowed(true, "", "")).toBe(false)
    expect(liveAskAllowed("true", "127.0.0.1", "127.0.0.1")).toBe(false)
    expect(liveAskAllowed(undefined, "127.0.0.1", "127.0.0.1")).toBe(false)
  })
})
