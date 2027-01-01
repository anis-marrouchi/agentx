import { machineTimeZone } from "../src/utils/time-zone"
import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { RequestStore, firstLink } from "../src/requests/store"
import { RequestTracker, isOwnerTurn, senderOf, type RequestSettings } from "../src/requests/tracker"
import { runRequestsSweep, attentionText } from "../src/requests/sweep"
import { requestsConfigSchema } from "../src/daemon/config"
import { DEFAULT_DRIFT_SETTINGS } from "../src/requests/drift/check"
import { DelegationManager, type DelegationDeps } from "../src/a2a/delegation"
import { attachRequests } from "../src/requests/attach"
import { getEventBus } from "../src/events/bus"

const HOUR = 3_600_000
const ON: RequestSettings = { enabled: true, channels: [], from: ["telegram:4242"], staleAfterHours: 24, retentionDays: 90 }

let tmp: string
let db: Database.Database
let store: RequestStore
let tracker: RequestTracker
let settings: RequestSettings
let clock: number
let logs: string[]

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-requests-"))
  db = new Database(path.join(tmp, "db.sqlite"))
  store = new RequestStore(db)
  settings = { ...ON }
  clock = 1_000_000
  logs = []
  tracker = new RequestTracker(store, () => settings, (m) => logs.push(m), () => clock)
})

afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

/** A turn the owner starts on Telegram. */
function start(taskId: string, over: Record<string, unknown> = {}) {
  tracker.taskStarted({
    agentId: "coder", channel: "telegram", chatId: "chat-1", taskId,
    messagePreview: "build the report", fullMessage: "build the report and deploy it",
    at: new Date(clock).toISOString(), humanRoot: true, sender: { name: "Owner", id: "4242" },
    ...over,
  } as any)
}

function end(taskId: string, over: Record<string, unknown> = {}) {
  tracker.taskCompleted({
    agentId: "coder", channel: "telegram", chatId: "chat-1", taskId, durationMs: 10,
    at: new Date(clock).toISOString(), ...over,
  } as any)
}

const dlg = (id: string) => ({ id, caller: "coder", callee: "devops", origin: { channel: "telegram", chatId: "chat-1" } })

describe("settings", () => {
  it("is off by default, with a 24 hour quiet time and 90 day retention", () => {
    expect(requestsConfigSchema.parse(undefined)).toEqual({ enabled: false, learning: {}, channels: [], from: [], staleAfterHours: 24, settleHandedBack: true, settleOwnerWait: "warn", stepWaitHold: "warn", homeCloses: true, releaseOnOwnerTurn: true, retentionDays: 90, plans: { enabled: true, stallMinutes: 30, maxNudges: 3, approveKinds: ["message"], disabledAgents: [], requireForWork: ["code"], requireOverMinutes: 30, continue: { enabled: false, only: [], maxTurnsPerDay: 10, maxCostUsdPerDay: 5 } }, sprints: { enabled: true, idleMinutes: 30 }, checkers: { enabled: ["url", "issue", "git-ancestor", "reply", "checks"], checkEveryMinutes: 10, repos: {}, urlAllow: [] }, headlines: { enabled: true, provider: "claude-code", model: "claude-haiku-4-5-20251001", timeoutSeconds: 30 }, statusDrift: DEFAULT_DRIFT_SETTINGS, promises: { requireProof: true, facts: true, factTtlDays: 7, cards: false, duePush: true, acceptWake: true, prLead: "", leadMinutes: 15, graceMinutes: 30 }, catchPromises: { enabled: true, dailyCap: 300, waitingOwner: true, provider: "claude-code", model: "claude-haiku-4-5-20251001", timeoutSeconds: 30 }, jobs: { wake: { enabled: true, maxWakes: 5, maxCostUsd: 10, graceMinutes: 10, maxBackgroundMinutes: 180, batchMinutes: 60 } }, autoResend: { enabled: true, afterMinutes: 5, holdMaxHours: 12 }, ownerCheck: { enabled: false, provider: "claude-code", model: "claude-sonnet-5-5", perCheck: 2, maxAgeHours: 48, timeoutSeconds: 60, wakeOnPlanMismatch: true, wakeOnMismatch: true, maxReopens: 2, beforeClose: "warn", beforeCloseSeconds: 20 }, closeProof: { mode: "off", perCheck: 2, askPerCheck: 3 }, proofCheck: { mode: "off", maxLinks: 10, totalTimeoutMs: 20_000, perSweep: 3 }, waitingStep: { mode: "warn" }, dueTimes: { mode: "off", capacity: 0, defaultEstimateMinutes: 30, factorDays: 30, factorMinRows: 3, fillMissing: false, maxOpenPromises: 50, ownerBuffer: 0.2 }, flow: { timeZone: machineTimeZone(), days: 7 } })
  })

  it("records nothing while it is off", () => {
    settings.enabled = false
    start("t1")
    end("t1", { error: "boom" })
    expect(db.prepare("SELECT COUNT(*) AS n FROM requests").get()).toEqual({ n: 0 })
  })
})

describe("who counts as the owner", () => {
  it("takes this node's own surfaces without a from list, when the daemon marked the turn", () => {
    for (const ch of ["voice", "app", "dashboard", "webrtc"]) expect(isOwnerTurn({ channels: [], from: [] }, ch, undefined, true)).toBe(true)
  })

  it("does not take those surfaces on the channel name alone (#393)", () => {
    // What a caller of /task can claim: the channel, and any sender.
    for (const ch of ["voice", "app", "dashboard", "webrtc"]) {
      expect(isOwnerTurn({ channels: [], from: [] }, ch, undefined)).toBe(false)
      expect(isOwnerTurn({ channels: [], from: [] }, ch, { name: "operator" }, false)).toBe(false)
    }
  })

  it("skips turns the daemon itself starts on those surfaces", () => {
    expect(isOwnerTurn({ channels: [], from: [] }, "voice", { name: "Camera" }, true)).toBe(false)
    expect(isOwnerTurn({ channels: [], from: [] }, "voice", { name: "Owner" }, true)).toBe(true)
  })

  it("records a dashboard turn only with the daemon's mark", () => {
    start("t1", { channel: "dashboard", chatId: "assistant", sender: { name: "operator" } })
    expect(db.prepare("SELECT COUNT(*) AS n FROM requests").get()).toEqual({ n: 0 })
    start("t2", { channel: "dashboard", chatId: "assistant", sender: { name: "operator" }, operator: true })
    expect(store.get("req-t2")).toMatchObject({ channel: "dashboard", text: "build the report and deploy it" })
  })

  it("takes nobody on a public channel when the from list is empty", () => {
    expect(isOwnerTurn({ channels: [], from: [] }, "github", { id: "1", username: "anyone" })).toBe(false)
  })

  it("matches the sender id, or the login on a forge, on its own channel only", () => {
    const s = { channels: [], from: ["telegram:4242", "github:Octo", "gitlab:@sara", "whatsapp:+216 20 123 456"] }
    expect(isOwnerTurn(s, "telegram", { id: "4242" })).toBe(true)
    expect(isOwnerTurn(s, "github", { id: "o/r:issue:1", username: "octo" })).toBe(true)
    expect(isOwnerTurn(s, "gitlab", { id: "g/p:issue:1", username: "Sara" })).toBe(true)
    expect(isOwnerTurn(s, "whatsapp", { id: "21620123456@s.whatsapp.net" })).toBe(true)
    // An entry means nothing on another channel.
    expect(isOwnerTurn(s, "gitlab", { username: "octo" })).toBe(false)
    expect(isOwnerTurn(s, "whatsapp", { id: "4242" })).toBe(false)
    expect(isOwnerTurn(s, "telegram", { id: "9" })).toBe(false)
    expect(isOwnerTurn(s, "gitlab", { id: "github:octo" })).toBe(false)
    // A display name is never matched.
    expect(senderOf({ sender: "4242", senderId: "9" })).toEqual({ name: "4242", id: "9", username: undefined })
    expect(isOwnerTurn(s, "telegram", senderOf({ sender: "4242", senderId: "9" }))).toBe(false)
  })

  it("never matches a username beside an id: anyone could set theirs to the owner's id (#393)", () => {
    const s = { channels: [], from: ["telegram:4242", "github:octo/repo:issue:7", "whatsapp:21620123456"] }
    expect(isOwnerTurn(s, "telegram", { id: "9", username: "4242" })).toBe(false)
    // On a forge the id is the thread: listing one must not make everyone on it the owner.
    expect(isOwnerTurn(s, "github", { id: "octo/repo:issue:7", username: "anyone" })).toBe(false)
    // On WhatsApp the username is the chat's number, not the sender's.
    expect(isOwnerTurn(s, "whatsapp", { id: "21699999999", username: "21620123456" })).toBe(false)
  })

  it("accepts only channel:id entries in the settings", () => {
    expect(requestsConfigSchema.safeParse({ from: ["marrouchi"] }).success).toBe(false)
    expect(requestsConfigSchema.safeParse({ from: ["gitlab:marrouchi"] }).success).toBe(true)
  })

  it("keeps to the listed channels when there are any", () => {
    expect(isOwnerTurn({ channels: ["telegram"], from: ["telegram:4242"] }, "voice", undefined)).toBe(false)
    expect(isOwnerTurn({ channels: ["telegram"], from: ["telegram:4242"] }, "telegram@bot2", { id: "4242" })).toBe(true)
  })
})

describe("capture", () => {
  it("opens nothing for a turn that answers and ends cleanly", () => {
    start("t1")
    expect(store.get("req-t1")?.state).toBe("candidate")
    end("t1")
    expect(store.get("req-t1")).toBeNull()
    expect(store.listOpen()).toEqual([])
  })

  it("ignores turns from other people, delegated hops and callbacks", () => {
    start("t1", { sender: { name: "Owner", id: "777" } })
    start("t2", { humanRoot: false })
    expect(db.prepare("SELECT COUNT(*) AS n FROM requests").get()).toEqual({ n: 0 })
  })

  it("records who, where, when, the words and the agent", () => {
    start("t1")
    end("t1", { error: "exploded" })
    expect(store.listOpen()[0]).toMatchObject({
      id: "req-t1", channel: "telegram", chatId: "chat-1", sender: "Owner", agentId: "coder",
      text: "build the report and deploy it", createdAt: 1_000_000,
    })
  })
})

describe("a turn whose message is a prompt wrapper", () => {
  it("records what the person typed, not the wrapper (#401)", () => {
    start("t1", {
      channel: "dashboard", chatId: "assistant", sender: { name: "operator" },
      messagePreview: "You are answering a question from the AgentX dashboard.",
      fullMessage: "You are answering a question from the AgentX dashboard.\n\nTHEIR QUESTION:\nrestart the docs build",
      requestText: "restart the docs build", operator: true,
    })
    expect(store.get("req-t1")!.text).toBe("restart the docs build")
  })
})

describe("on the daemon's event bus", () => {
  it("follows the run events the registry emits, and stops when detached", () => {
    const attached = attachRequests(db, () => settings, () => {})
    const bus = getEventBus()
    const at = new Date().toISOString()
    bus.emit("task:started", {
      agentId: "coder", channel: "voice", chatId: "mac", taskId: "bus-1", messagePreview: "ship it", fullMessage: "ship it",
      at, humanRoot: true, operator: true,
    })
    expect(attached.store.get("req-bus-1")?.state).toBe("candidate")
    bus.emit("task:completed", { agentId: "coder", channel: "voice", chatId: "mac", taskId: "bus-1", durationMs: 5, error: "Task timed out after 60 minutes", at })
    expect(attached.store.get("req-bus-1")?.state).toBe("needs_attention")

    attached.detach()
    bus.emit("task:started", { agentId: "coder", channel: "voice", chatId: "mac", taskId: "bus-2", messagePreview: "x", at, humanRoot: true, operator: true })
    expect(attached.store.get("req-bus-2")).toBeNull()
  })
})

describe("failure", () => {
  it("moves the request to needs attention with what happened", () => {
    start("t1")
    end("t1", { error: "model refused the request" })
    const r = store.get("req-t1")!
    expect(r.state).toBe("needs_attention")
    expect(r.attentionReason).toBe("coder failed: model refused the request")
  })

  it("does not treat a run the person stopped as a failure", () => {
    start("t1")
    end("t1", { error: "cancelled by operator", errorKind: "cancelled" })
    expect(store.get("req-t1")).toBeNull()
  })

  it("does not treat a run a stop signal paused as a failure (#857)", () => {
    start("t1")
    end("t1", { error: "stopped by owner: deploy", errorKind: "stopped", stopped: true })
    const r = store.get("req-t1")
    expect(r?.state).not.toBe("needs_attention")
    expect(r?.attentionReason ?? null).toBeNull()
  })

  it("covers a failed delegation: the request the turn handed on comes back", () => {
    start("t1")
    tracker.delegationStarted(dlg("dlg-1"))
    end("t1")
    expect(store.get("req-t1")?.state).toBe("waiting_other")
    tracker.delegationDone(dlg("dlg-1"), "error", "devops crashed")
    expect(store.get("req-t1")).toMatchObject({ state: "needs_attention", attentionReason: "The work handed to devops failed: devops crashed" })
  })

  it("does not attach a delegation from someone else's turn to the owner's open request", () => {
    start("t1")
    end("t1", { error: "boom" })
    start("t2", { sender: { name: "Guest", id: "777" } })
    tracker.delegationStarted(dlg("dlg-2"))
    end("t2")
    expect(store.byLink("delegation", "dlg-2")).toBeNull()
    expect(store.get("req-t1")?.state).toBe("needs_attention")
  })

  it("keeps a request open after a delegation finishes: closing is explicit", () => {
    start("t1")
    tracker.delegationStarted(dlg("dlg-1"))
    end("t1")
    tracker.delegationDone(dlg("dlg-1"), "done", "all good")
    expect(store.get("req-t1")?.state).toBe("in_progress")
  })

  it("keeps a request waiting on another agent when the delegation ended waiting (#1100)", () => {
    start("t1")
    tracker.delegationStarted(dlg("dlg-1"))
    end("t1")
    tracker.delegationDone(dlg("dlg-1"), "waiting", "build started")
    expect(store.get("req-t1")?.state).toBe("waiting_other")
  })

  it("notes the request when a delegated answer was not passed on after a restart (#846)", () => {
    start("t1")
    tracker.delegationStarted(dlg("dlg-1"))
    end("t1")
    tracker.delegationDone(dlg("dlg-1"), "done", "all good")
    tracker.relayFailed(dlg("dlg-1"), "all good", "its re-run gave no reply")
    expect(store.get("req-t1")).toMatchObject({
      state: "needs_attention",
      attentionReason: "The answer from devops was not passed on after a restart (its re-run gave no reply). It said: all good",
    })
  })
})

describe("timeout", () => {
  it("names a run that hit its time limit", () => {
    start("t1")
    end("t1", { error: "Task timed out after 60 minutes" })
    expect(store.get("req-t1")).toMatchObject({ state: "needs_attention", attentionReason: "coder timed out: Task timed out after 60 minutes" })
  })

  it("names a delegation that did not answer in time", () => {
    start("t1")
    tracker.delegationStarted(dlg("dlg-1"))
    end("t1")
    tracker.delegationDone(dlg("dlg-1"), "timeout", "No answer from devops after 30 minute(s).")
    expect(store.get("req-t1")?.attentionReason).toBe("The work handed to devops did not answer in time: No answer from devops after 30 minute(s).")
  })

  it("reminds the agent to close the request when the delegated answer comes back", async () => {
    start("t1")
    const turns: string[] = []
    const mgr = new DelegationManager({
      timeoutMs: 60_000,
      runLocal: () => Promise.resolve({ content: "deployed" }),
      runPeer: () => Promise.resolve(""),
      injectTurn: async (turn) => { turns.push(turn.message); return { content: "told" } },
      isChatBusy: () => false,
      canDeliver: () => true,
      deliver: async () => {},
      log: () => {},
      onStarted: (rec) => tracker.delegationStarted(rec),
      onDone: (rec, result) => tracker.delegationDone(rec, result.status, result.text),
      callbackNote: (rec) => tracker.closingNote(rec.id),
    })
    mgr.start({ caller: { agentId: "coder", context: { channel: "telegram", chatId: "chat-1", sender: "Owner" } }, callee: "devops", message: "deploy it" })
    end("t1")
    await new Promise((r) => setTimeout(r, 10))
    expect(turns).toHaveLength(1)
    expect(turns[0]).toContain("open request req-t1")
    expect(turns[0]).toContain('{action:"done", id:"req-t1"')
    expect(tracker.closingNote("dlg-unknown")).toBeUndefined()
    store.close("req-t1", "done", "https://example.test/x", clock)
    expect(tracker.closingNote(store.links("req-t1").find((l) => l.kind === "delegation")!.ref)).toBeUndefined()
  })

  it("is fed by the delegation manager itself", async () => {
    start("t1")
    const deps: DelegationDeps = {
      timeoutMs: 60_000,
      runLocal: () => Promise.resolve({ content: "", error: "callee blew up" }),
      runPeer: () => Promise.resolve(""),
      injectTurn: async () => ({ content: "told" }),
      isChatBusy: () => false,
      canDeliver: () => true,
      deliver: async () => {},
      log: () => {},
      onStarted: (rec) => tracker.delegationStarted(rec),
      onDone: (rec, result) => tracker.delegationDone(rec, result.status, result.text),
    }
    const mgr = new DelegationManager(deps)
    mgr.start({ caller: { agentId: "coder", context: { channel: "telegram", chatId: "chat-1", sender: "Owner" } }, callee: "devops", message: "deploy it" })
    expect(store.get("req-t1")?.state).toBe("waiting_other")
    await new Promise((r) => setTimeout(r, 10))
    expect(store.get("req-t1")).toMatchObject({ state: "needs_attention", attentionReason: "The work handed to devops failed: callee blew up" })
  })
})

describe("restart", () => {
  it("keeps the request while the shutdown cuts the run, then follows the boot's decision", () => {
    start("t1")
    end("t1", { error: "daemon stopping", interrupted: true })
    expect(store.get("req-t1")?.state).toBe("candidate")

    tracker.resumeOutcome({ taskId: "t1", decision: "reported", reason: "started 45 min ago (limit 30)" })
    expect(store.get("req-t1")).toMatchObject({
      state: "needs_attention",
      attentionReason: "Cut off by a restart and not picked up again (started 45 min ago (limit 30))",
    })
  })

  it("raises a run the boot step skips, with the reason, and leaves one another process claimed", () => {
    start("t1")
    end("t1", { error: "daemon stopping", interrupted: true })
    tracker.resumeOutcome({ taskId: "t1", decision: "already-claimed", reason: "another process claimed it" })
    expect(store.get("req-t1")?.state).toBe("candidate")

    tracker.resumeOutcome({ taskId: "t1", decision: "skipped", reason: "scheduled job: the next scheduled run covers it" })
    expect(store.get("req-t1")).toMatchObject({
      state: "needs_attention",
      attentionReason: "Cut off by a restart and not picked up again (scheduled job: the next scheduled run covers it)",
    })
  })

  it("leaves nothing behind when a plain turn is resumed and then just answers", () => {
    start("t1")
    end("t1", { interrupted: true, error: "daemon stopping" })
    tracker.resumeOutcome({ taskId: "t1", decision: "resumed", reason: "cut off by a restart" })
    start("t2", { resumedFrom: "t1" })
    expect(store.byLink("run", "t2")?.id).toBe("req-t1")
    end("t2")
    expect(store.get("req-t1")).toBeNull()
    expect(store.listOpen()).toEqual([])
  })

  it("stays one open request when a resumed run had already handed work on", () => {
    start("t1")
    tracker.delegationStarted(dlg("dlg-1"))
    end("t1", { interrupted: true, error: "daemon stopping" })
    tracker.resumeOutcome({ taskId: "t1", decision: "resumed", reason: "cut off by a restart" })
    start("t2", { resumedFrom: "t1" })
    end("t2")
    expect(store.listOpen().map((r) => r.id)).toEqual(["req-t1"])
    expect(store.get("req-t1")?.state).toBe("in_progress")
  })

  it("raises a resumed turn that fails", () => {
    start("t1")
    end("t1", { interrupted: true, error: "daemon stopping" })
    tracker.resumeOutcome({ taskId: "t1", decision: "resumed", reason: "cut off by a restart" })
    start("t2", { resumedFrom: "t1" })
    end("t2", { error: "model overloaded" })
    expect(store.get("req-t1")).toMatchObject({ state: "needs_attention", attentionReason: "coder failed: model overloaded" })
  })

  it("comes back when the resumed run fails too", () => {
    start("t1")
    end("t1", { interrupted: true, error: "daemon stopping" })
    tracker.resumeOutcome({ taskId: "t1", decision: "resume-failed", reason: "resume failed: no adapter" })
    expect(store.get("req-t1")?.state).toBe("needs_attention")
  })

  it("survives the restart itself: the record is on disk", () => {
    start("t1")
    tracker.delegationStarted(dlg("dlg-1"))
    db.close()
    db = new Database(path.join(tmp, "db.sqlite"))
    store = new RequestStore(db)
    tracker = new RequestTracker(store, () => settings, () => {}, () => clock)
    tracker.delegationDone(dlg("dlg-1"), "lost", "This machine restarted while the work was in progress.")
    expect(store.get("req-t1")?.attentionReason).toBe("The work handed to devops was lost in a restart: This machine restarted while the work was in progress.")
  })
})

describe("the minute check", () => {
  const sweep = (over: Partial<Parameters<typeof runRequestsSweep>[0]> = {}) => {
    const told: string[] = []
    return runRequestsSweep({
      store, settings, log: (m) => logs.push(m), now: clock,
      notify: async (_title, message, r) => { told.push(`${r.id}|${message}`) },
      ...over,
    }).then((result) => ({ result, told }))
  }

  it("tells the owner once about a request that needs attention", async () => {
    start("t1")
    end("t1", { error: "Task timed out after 60 minutes" })
    const first = await sweep()
    expect(first.result.notified).toBe(1)
    expect(first.told[0]).toContain("build the report and deploy it")
    expect(first.told[0]).toContain("coder timed out")
    clock += HOUR
    const second = await sweep()
    expect(second.result.notified).toBe(0)
    expect(second.told).toEqual([])
    expect(store.get("req-t1")?.state).toBe("needs_attention")
  })

  it("tries again at the next check when the notice could not be sent, then stops", async () => {
    start("t1")
    end("t1", { error: "boom" })
    await sweep({ notify: async () => { throw new Error("push down") } })
    expect(logs.join("\n")).toContain("couldn't tell the owner about req-t1, will try again")
    expect((await sweep()).told).toHaveLength(1)
    expect((await sweep()).told).toEqual([])
  })

  it("brings back a request with no activity for staleAfterHours, not sooner", async () => {
    settings.staleAfterHours = 2
    settings.settleHandedBack = false
    start("t1")
    tracker.delegationStarted(dlg("dlg-1"))
    end("t1")
    tracker.delegationDone(dlg("dlg-1"), "done", "ok")
    clock += 2 * HOUR - 1
    expect((await sweep()).result.quiet).toBe(0)
    clock += 2
    const { result, told } = await sweep()
    expect(result).toMatchObject({ quiet: 1, notified: 1 })
    expect(told[0]).toContain("No activity for 2 h")
  })

  describe("settles a request whose handed work came back (#1138)", () => {
    const handed = (status: "done" | "waiting" | "error" = "done", text = "deployed: https://example.test/deploys/7.") => {
      start("t1")
      tracker.delegationStarted(dlg("dlg-1"))
      end("t1")
      tracker.delegationDone(dlg("dlg-1"), status, text)
    }

    it("closes it as done with the delegate's link once quiet, and tells nobody", async () => {
      handed()
      clock += 24 * HOUR - 1
      expect((await sweep()).result.settled).toBe(0)
      clock += 2
      const { result, told } = await sweep()
      expect(result).toMatchObject({ settled: 1, quiet: 0, notified: 0 })
      expect(told).toEqual([])
      expect(store.get("req-t1")).toMatchObject({ state: "done", evidence: "https://example.test/deploys/7", verifyState: "unverified" })
      expect(logs.join("\n")).toContain("req-t1 settled: handed work came back with https://example.test/deploys/7")
    })

    describe("with requests.proofCheck on (#2122)", () => {
      const outcome = (state: "verified" | "unverified", refuse: string | null = null) => async (links: string[]) =>
        ({ verify: { state, detail: `Link ${state === "verified" ? "checked" : "not verified"}: ${links[0]}` }, refuse, results: [] })

      it("records what the link showed on the settle", async () => {
        handed()
        clock += 25 * HOUR
        const asked: string[][] = []
        const check = outcome("verified")
        const { result } = await sweep({ proofCheck: (links, claim) => { asked.push(links); return check(links) } })
        expect(result.settled).toBe(1)
        expect(asked).toEqual([["https://example.test/deploys/7"]])
        expect(store.get("req-t1")).toMatchObject({ state: "done", verifyState: "verified", verifyDetail: expect.stringContaining("Link checked: https://example.test/deploys/7") })
      })

      it("block: a firm failure keeps it open, tells its agent once, and is not opened again", async () => {
        handed()
        clock += 25 * HOUR
        const said: string[] = []
        let opened = 0
        const over = {
          proofCheck: async (links: string[]) => { opened++; return outcome("unverified", "https://example.test/deploys/7 answered HTTP 404")(links) },
          tellAgent: async (_a: string, text: string) => { said.push(text) },
          hasAgent: () => true,
        }
        expect((await sweep(over)).result.settled).toBe(0)
        // Left open: the quiet check raises it, never closed as done.
        expect(store.get("req-t1")).toMatchObject({ state: "needs_attention", verifyState: "failed" })
        expect(said).toHaveLength(1)
        expect(said[0]).toContain("answered HTTP 404")
        expect((await sweep(over)).result.settled).toBe(0)
        expect(opened).toBe(1)
        expect(said).toHaveLength(1)
      })

      it("checks the link against the hand-back's own words, the headline only as what it is about (review C5)", async () => {
        handed("done", "reviewed, 2 comments left: https://github.com/acme/app/pull/5")
        clock += 25 * HOUR
        const claims: unknown[] = []
        await sweep({ proofCheck: async (links, claim) => { claims.push(claim); return outcome("verified")(links) } })
        expect(claims).toEqual([{ said: "reviewed, 2 comments left: https://github.com/acme/app/pull/5", about: expect.any(String) }])
      })

      it("checks at most perSweep hand-backs per run; the rest settle on the next (review C6)", async () => {
        for (const n of [1, 2, 3, 4, 5]) {
          const chat = { chatId: `chat-${n}` }
          start(`t${n}`, chat)
          tracker.delegationStarted({ ...dlg(`dlg-${n}`), origin: { channel: "telegram", chatId: `chat-${n}` } })
          end(`t${n}`, chat)
          tracker.delegationDone({ ...dlg(`dlg-${n}`), origin: { channel: "telegram", chatId: `chat-${n}` } }, "done", `deployed: https://example.test/deploys/${n}`)
        }
        clock += 25 * HOUR
        settings = { ...settings, proofCheck: { mode: "warn", perSweep: 2 } }
        let opened = 0
        const over = { proofCheck: async (links: string[]) => { opened++; return outcome("verified")(links) } }
        expect((await sweep(over)).result.settled).toBe(2)
        expect(opened).toBe(2)
        expect((await sweep(over)).result.settled).toBe(2)
        expect((await sweep(over)).result.settled).toBe(1)
        expect(opened).toBe(5)
      })
    })

    describe("when the answer gave no link (noqta#884)", () => {
      it("keeps it open and wakes its agent once to bring the proof", async () => {
        handed("done", "all good")
        clock += 25 * HOUR
        const wakes: string[] = []
        const wakeJob = (id: string, note: string) => { wakes.push(`${id}|${note}`); return true }
        const { result, told } = await sweep({ wakeJob })
        expect(result).toMatchObject({ settled: 0, quiet: 0, notified: 0 })
        expect(told).toEqual([])
        const r = store.get("req-t1")!
        expect(r.state).toBe("in_progress")
        expect(r.evidence ?? "").not.toMatch(/^unproven:/)
        expect(wakes).toHaveLength(1)
        expect(wakes[0]).toContain("req-t1|")
        expect(wakes[0]).toContain("the hand-off came back with no proof: bring the link for each thing asked")
        expect(logs.join("\n")).toContain("req-t1 not settled: handed work came back with no proof; coder woken")
        // Repeated checks do not wake it again.
        clock += HOUR
        await sweep({ wakeJob })
        clock += 25 * HOUR
        await sweep({ wakeJob })
        expect(wakes).toHaveLength(1)
        expect(store.get("req-t1")?.state).not.toBe("done")
      })

      it("names each thing asked, through a turn when the job wake does not take it", async () => {
        handed("done", "all good")
        store.setDeliverables("req-t1", ["the report", "the deploy"])
        clock += 25 * HOUR
        const turns: string[] = []
        await sweep({ wakeJob: () => false, tellAgent: async (agent, text) => { turns.push(`${agent}|${text}`) } })
        expect(turns).toHaveLength(1)
        expect(turns[0]).toMatch(/^coder\|/)
        expect(turns[0]).toContain("1. the report")
        expect(turns[0]).toContain("2. the deploy")
        expect(store.get("req-t1")?.state).toBe("in_progress")
      })

      it("asks again for a later hand-back that also has no link", async () => {
        handed("done", "all good")
        clock += 25 * HOUR
        const wakes: string[] = []
        const wakeJob = (id: string) => { wakes.push(id); return true }
        await sweep({ wakeJob })
        store.link("req-t1", "delegation", "dlg-2", clock)
        tracker.delegationDone(dlg("dlg-2"), "done", "still no link")
        clock += 25 * HOUR
        await sweep({ wakeJob })
        expect(wakes).toEqual(["req-t1", "req-t1"])
      })

      it("raises it to the owner when its agent cannot be woken", async () => {
        handed("done", "all good")
        clock += 25 * HOUR
        const { result } = await sweep()
        expect(result).toMatchObject({ settled: 0, quiet: 1 })
        expect(store.get("req-t1")?.state).toBe("needs_attention")
      })

      it("is never written done by settle() itself", () => {
        handed("done", "all good")
        expect(store.settle("req-t1", null, "no link", clock + 25 * HOUR)).toBe(false)
        expect(store.get("req-t1")?.state).toBe("in_progress")
      })
    })

    it("waits for every delegation: one still out keeps it, and it comes back as quiet", async () => {
      handed()
      store.link("req-t1", "delegation", "dlg-2", clock)
      clock += 25 * HOUR
      const { result } = await sweep()
      expect(result.settled).toBe(0)
      expect(store.get("req-t1")?.state).toBe("needs_attention")
    })

    it("never settles a request with a follow-up workflow", async () => {
      handed()
      store.link("req-t1", "workflow", "wf-1", clock)
      clock += 25 * HOUR
      expect((await sweep()).result.settled).toBe(0)
      expect(store.get("req-t1")?.state).toBe("needs_attention")
    })

    it("leaves a failed hand-off to the owner", async () => {
      handed("error", "crashed")
      clock += 25 * HOUR
      expect((await sweep()).result.settled).toBe(0)
      expect(store.get("req-t1")?.state).toBe("needs_attention")
    })

    it("never settles a promise, a loop with a check, or a request in a plan", async () => {
      handed()
      db.prepare("UPDATE requests SET promise = 1 WHERE id = 'req-t1'").run()
      clock += 25 * HOUR
      expect((await sweep()).result.settled).toBe(0)
      db.prepare("UPDATE requests SET promise = 0, state = 'in_progress', attention_reason = NULL, close_when = ? WHERE id = 'req-t1'").run(JSON.stringify({ kind: "url", url: "https://example.test/" }))
      expect((await sweep()).result.settled).toBe(0)
      db.prepare("UPDATE requests SET close_when = NULL, state = 'in_progress' WHERE id = 'req-t1'").run()
      expect((await sweep({ inPlan: (id) => id === "req-t1" })).result.settled).toBe(0)
      // Each check above raised it as quiet; put it back as it was.
      db.prepare("UPDATE requests SET state = 'in_progress', updated_at = 0 WHERE id = 'req-t1'").run()
      expect((await sweep()).result.settled).toBe(1)
    })

    it("never settles on work that came back before the owner sent it back", async () => {
      handed()
      expect(store.handOff("req-t1", "coder", "not right, redo the totals", clock)).toBe(true)
      store.takePickups()
      clock += 25 * HOUR
      expect((await sweep()).result).toMatchObject({ settled: 0, quiet: 1 })
      expect(store.get("req-t1")?.state).toBe("needs_attention")
    })

    it("settles on work that came back after the owner sent it back, with its own link", async () => {
      handed("done", "first: https://example.test/old")
      expect(store.handOff("req-t1", "coder", "not right, redo the totals", clock)).toBe(true)
      store.takePickups()
      tracker.delegationStarted(dlg("dlg-2"))
      store.link("req-t1", "delegation", "dlg-2", clock)
      clock += 1000
      tracker.delegationDone(dlg("dlg-2"), "done", "redone: https://example.test/new")
      clock += 25 * HOUR
      expect((await sweep()).result.settled).toBe(1)
      expect(store.get("req-t1")).toMatchObject({ state: "done", evidence: "https://example.test/new" })
    })

    it("keeps earlier work when a pick-up does not apply", async () => {
      handed()
      expect(store.requestPickup("req-t1", clock)).toBe(false)
      clock += 25 * HOUR
      expect((await sweep()).result.settled).toBe(1)
    })

    describe("while the request still waits on the owner (#1783 retro)", () => {
      const reply = (text: string) => {
        db.exec("CREATE TABLE IF NOT EXISTS task_traces (task_id TEXT PRIMARY KEY, agent_id TEXT, final_response TEXT, started_at INTEGER, finished_at INTEGER)")
        db.prepare("INSERT OR REPLACE INTO task_traces VALUES ('t1', 'coder', ?, ?, ?)").run(text, clock, clock)
      }
      const asks = 'Deploy it now?\n\n```agentx:ui\n{"quickReplies": ["Yes", "Not yet"]}\n```'

      it("never settles in waiting_owner, and settles once the wait ended and it is quiet again", async () => {
        handed()
        store.waitOnOwner("req-t1", "Deploy it now?", clock)
        clock += 25 * HOUR
        expect((await sweep()).result.settled).toBe(0)
        expect(store.get("req-t1")?.state).toBe("waiting_owner")
        store.progress("req-t1", clock)
        clock += 25 * HOUR
        expect((await sweep()).result.settled).toBe(1)
      })

      it("warn (the default): does not close it as done while its last reply asks the owner, logs it with the retro tag, settles once the owner tapped an answer", async () => {
        handed()
        reply(asks)
        clock += 25 * HOUR
        expect((await sweep()).result.settled).toBe(0)
        expect(store.get("req-t1")?.state).not.toBe("done")
        expect(logs.join("\n")).toContain("retro:01M6VAK5YD0QYR720EDQ8XSGEN req-t1 not settled (warn mode): its last reply asks the owner")
        // Another topic in the same chat is not the answer.
        start("t2", { fullMessage: "also, what is on my calendar today?" })
        db.prepare("UPDATE requests SET state = 'in_progress', attention_reason = NULL, updated_at = 0 WHERE id = 'req-t1'").run()
        expect((await sweep()).result.settled).toBe(0)
        clock += 1000
        start("t3", { fullMessage: "Yes " })
        db.prepare("UPDATE requests SET state = 'in_progress', attention_reason = NULL, updated_at = 0 WHERE id = 'req-t1'").run()
        expect((await sweep()).result.settled).toBe(1)
      })

      it("a last reply with no tap answers does not hold it", async () => {
        handed()
        reply("Deployed, all done.")
        clock += 25 * HOUR
        expect((await sweep()).result.settled).toBe(1)
        expect(logs.join("\n")).not.toContain("retro:01M6VAK5")
      })

      it("off: settles as before", async () => {
        settings.settleOwnerWait = "off"
        handed()
        reply(asks)
        clock += 25 * HOUR
        expect((await sweep()).result.settled).toBe(1)
      })
    })

    it("takes the proof of the delegation that answered last", async () => {
      handed("done", "first: https://example.test/a")
      tracker.delegationStarted(dlg("dlg-0"))
      store.link("req-t1", "delegation", "dlg-0", clock - 10)
      clock += 1000
      tracker.delegationDone(dlg("dlg-0"), "done", "second: https://example.test/b")
      expect(store.handBackProof("req-t1")?.proof).toBe("https://example.test/b")
    })

    describe("with a due time of the agent's own (#1214)", () => {
      const due = (at: number) => db.prepare("UPDATE requests SET due_at = ? WHERE id = 'req-t1'").run(at)

      it("settles once quiet, with the due time still ahead", async () => {
        handed()
        due(clock + 48 * HOUR)
        clock += 25 * HOUR
        expect((await sweep()).result).toMatchObject({ settled: 1, quiet: 0, notified: 0 })
        expect(store.get("req-t1")).toMatchObject({ state: "done", evidence: "https://example.test/deploys/7" })
      })

      it("is not raised as overdue once its work came back, and settles once quiet", async () => {
        handed()
        due(clock + HOUR)
        clock += 2 * HOUR
        const { result, told } = await sweep()
        expect(result).toMatchObject({ settled: 0, quiet: 0, notified: 0 })
        expect(told).toEqual([])
        expect(store.get("req-t1")?.state).toBe("in_progress")
        clock += 23 * HOUR
        expect((await sweep()).result).toMatchObject({ settled: 1, quiet: 0, notified: 0 })
      })

      it("settles one already raised for being overdue once its work has been back that long", async () => {
        handed()
        due(clock + HOUR)
        clock += 2 * HOUR
        store.needsAttention("req-t1", "Past its due time (yesterday)", clock)
        clock += 22 * HOUR
        expect((await sweep()).result.settled).toBe(0)
        clock += 2 * HOUR
        expect((await sweep()).result.settled).toBe(1)
        expect(store.get("req-t1")).toMatchObject({ state: "done", evidence: "https://example.test/deploys/7" })
      })

      it("is raised as overdue when its last reply asks the owner, not left in progress (retro 01M6VAK5)", async () => {
        handed()
        db.exec("CREATE TABLE IF NOT EXISTS task_traces (task_id TEXT PRIMARY KEY, agent_id TEXT, final_response TEXT, started_at INTEGER, finished_at INTEGER)")
        db.prepare("INSERT OR REPLACE INTO task_traces VALUES ('t1', 'coder', ?, ?, ?)").run('Deploy it now?\n\n```agentx:ui\n{"quickReplies": ["Yes", "Not yet"]}\n```', clock, clock)
        due(clock + HOUR)
        clock += 2 * HOUR
        expect((await sweep()).result).toMatchObject({ settled: 0, quiet: 1 })
        expect(store.get("req-t1")?.attentionReason).toMatch(/^Past its due time/)
      })

      it("is still raised as overdue while work is out", async () => {
        start("t1")
        tracker.delegationStarted(dlg("dlg-1"))
        end("t1")
        due(clock + HOUR)
        clock += 2 * HOUR
        expect((await sweep()).result).toMatchObject({ settled: 0, quiet: 1 })
        expect(store.get("req-t1")?.attentionReason).toMatch(/^Past its due time/)
      })

      it("is still raised as overdue with settleHandedBack false", async () => {
        settings.settleHandedBack = false
        handed()
        due(clock + HOUR)
        clock += 2 * HOUR
        expect((await sweep()).result).toMatchObject({ settled: 0, quiet: 1 })
      })
    })

    it("leaves a request that already needs attention alone", async () => {
      handed()
      store.needsAttention("req-t1", "No activity for 24 h", clock)
      clock += 25 * HOUR
      expect((await sweep()).result.settled).toBe(0)
      expect(store.get("req-t1")?.state).toBe("needs_attention")
    })

    it("is off with settleHandedBack false", async () => {
      settings.settleHandedBack = false
      handed()
      clock += 25 * HOUR
      expect((await sweep()).result).toMatchObject({ settled: 0, quiet: 1 })
    })

    it("takes the first web link of an answer, without trailing punctuation", () => {
      expect(firstLink("Merged (https://example.test/pr/12). Deployed.")).toBe("https://example.test/pr/12")
      expect(firstLink("see **https://example.test/a_b**.")).toBe("https://example.test/a_b")
      expect(firstLink("no link here")).toBeNull()
      expect(firstLink("docs: https://example.test/wiki/A_(b).")).toBe("https://example.test/wiki/A_(b)")
    })

    it("does not settle links from before endings were kept", async () => {
      handed()
      db.prepare("UPDATE request_links SET ended = NULL WHERE ref = 'dlg-1'").run()
      clock += 25 * HOUR
      expect((await sweep()).result.settled).toBe(0)
    })
  })

  it("brings back a turn that never reported an end", async () => {
    start("t1")
    clock += 25 * HOUR
    await sweep()
    expect(store.get("req-t1")?.attentionReason).toContain("never reported an end")
  })

  it("keeps older open requests listed first when newer ones arrive", async () => {
    start("t1"); end("t1", { error: "a" })
    clock += 1000
    start("t2"); end("t2", { error: "b" })
    clock += 1000
    start("t3"); end("t3")
    expect(store.listOpen().map((r) => r.id)).toEqual(["req-t1", "req-t2"])
  })

  it("deletes closed requests after retentionDays and never an open one", async () => {
    start("t1"); end("t1", { error: "a" })
    start("t2"); end("t2", { error: "b" })
    store.close("req-t2", "done", "https://example.test/pr/1", clock)
    clock += 91 * 24 * HOUR
    expect((await sweep()).result.pruned).toBe(1)
    expect(store.get("req-t2")).toBeNull()
    expect(store.get("req-t1")?.state).toBe("needs_attention")
    expect(store.links("req-t2")).toEqual([])
  })

  it("does nothing while the feature is off", async () => {
    start("t1"); end("t1", { error: "a" })
    settings.enabled = false
    expect((await sweep()).result).toEqual({ checked: 0, verified: 0, homesClosed: 0, settled: 0, quiet: 0, notified: 0, pruned: 0, pickedUp: 0, resent: 0, held: 0, duePushed: 0, prLeads: 0, leadWoken: 0, dueAsked: 0 })
  })
})

describe("waiting on the owner", () => {
  it("shows the question and is not treated as quiet", async () => {
    start("t1")
    store.waitOnOwner("req-t1", "Deploy to the server now, or after the review?", clock)
    end("t1")
    expect(store.listOpen()[0]).toMatchObject({ state: "waiting_owner", question: "Deploy to the server now, or after the review?" })
    clock += 72 * HOUR
    const result = await runRequestsSweep({ store, settings, log: () => {}, now: clock, notify: async () => {} })
    expect(result).toEqual({ checked: 0, verified: 0, homesClosed: 0, settled: 0, quiet: 0, notified: 0, pruned: 0, pickedUp: 0, resent: 0, held: 0, duePushed: 0, prLeads: 0, leadWoken: 0, dueAsked: 0 })
    expect(store.get("req-t1")?.state).toBe("waiting_owner")
  })

  const card = (over: Record<string, unknown> = {}) => ({
    id: "card-1", raised_by: "coder", ask: "Deploy to production today?", if_silent: "discard",
    reply: { channel: "telegram", chatId: "chat-1" }, status: "pending", ...over,
  })
  /** The running turn the call that raised the card proved. */
  const turn = { channel: "telegram", chatId: "chat-1" }

  it("starts when the agent raises a decision card from the request's turn", () => {
    start("t1")
    tracker.cardRaised(card(), turn)
    end("t1")
    expect(store.get("req-t1")).toMatchObject({ state: "waiting_owner", question: "Deploy to production today?" })
    expect(store.byLink("card", "card-1")?.id).toBe("req-t1")
  })

  it("leaves a card raised outside a recorded turn alone", () => {
    tracker.cardRaised(card(), turn)
    expect(store.byLink("card", "card-1")).toBeNull()
  })

  it("leaves the request alone when the call proves no turn, whatever the card says (#393)", () => {
    start("t1")
    // Another caller writes coder's id and coder's chat on its card.
    tracker.cardRaised(card(), null)
    // A call that proves a turn in another chat reaches nothing in this one.
    tracker.cardRaised(card({ id: "card-2" }), { channel: "telegram", chatId: "chat-2" })
    expect(store.get("req-t1")?.state).toBe("candidate")
    expect(store.byLink("card", "card-1")).toBeNull()
    expect(store.byLink("card", "card-2")).toBeNull()
  })

  it("goes on once the owner answers the card", () => {
    start("t1"); tracker.cardRaised(card(), turn); end("t1")
    tracker.cardResolved(card({ status: "decided", verdict: "yes" }))
    expect(store.get("req-t1")).toMatchObject({ state: "in_progress", question: null })
  })

  it("needs attention when the card expires unanswered; it does not close", async () => {
    start("t1"); tracker.cardRaised(card(), turn); end("t1")
    tracker.cardResolved(card({ status: "expired", outcome: "discard" }))
    expect(store.get("req-t1")).toMatchObject({
      state: "needs_attention",
      attentionReason: 'Your answer did not come before the card expired (Deploy to production today?); "discard" was applied',
    })
    const told: string[] = []
    await runRequestsSweep({ store, settings, log: () => {}, now: clock, notify: async (_t, m) => { told.push(m) } })
    expect(told).toHaveLength(1)
  })

  it("needs attention when a second card expires after the first was answered", () => {
    start("t1")
    tracker.cardRaised(card(), turn)
    tracker.cardRaised(card({ id: "card-2", ask: "Which server?" }), turn)
    end("t1")
    tracker.cardResolved(card({ status: "decided", verdict: "yes" }))
    expect(store.get("req-t1")?.state).toBe("in_progress")

    tracker.cardResolved(card({ id: "card-2", ask: "Which server?", status: "expired", outcome: "discard" }))
    expect(store.get("req-t1")).toMatchObject({
      state: "needs_attention",
      attentionReason: 'Your answer did not come before the card expired (Which server?); "discard" was applied',
    })
  })

  it("needs attention on expiry even for an old card that said approve: no card approves itself (#741)", () => {
    start("t1"); tracker.cardRaised(card({ if_silent: "approve" }), turn); end("t1")
    tracker.cardResolved(card({ status: "expired", outcome: "approve", if_silent: "approve" }))
    expect(store.get("req-t1")?.state).toBe("needs_attention")
  })

  it("goes back to in progress once work continues, and the question is cleared", () => {
    start("t1")
    store.waitOnOwner("req-t1", "Which server?", clock)
    store.progress("req-t1", clock + 1)
    expect(store.get("req-t1")).toMatchObject({ state: "in_progress", question: null })
  })
})

describe("closing", () => {
  it("needs evidence for done and a reason for declined or dropped", () => {
    start("t1"); end("t1", { error: "a" })
    expect(() => store.close("req-t1", "done", "  ", clock)).toThrow(/evidence/)
    expect(() => store.close("req-t1", "dropped", "", clock)).toThrow(/reason/)
    expect(store.close("req-t1", "done", "https://example.test/pr/7", clock)).toBe(true)
    expect(store.get("req-t1")).toMatchObject({ state: "done", evidence: "https://example.test/pr/7", closedAt: clock })
  })

  it("stays closed whatever arrives afterwards", () => {
    start("t1")
    tracker.delegationStarted(dlg("dlg-1"))
    end("t1")
    store.close("req-t1", "dropped", "no longer needed", clock)
    tracker.delegationDone(dlg("dlg-1"), "error", "late failure")
    expect(store.get("req-t1")).toMatchObject({ state: "dropped", closeReason: "no longer needed" })
    expect(store.close("req-t1", "done", "x", clock)).toBe(false)
  })

  it("raises a second failure again after work resumed", async () => {
    start("t1"); end("t1", { error: "first" })
    await runRequestsSweep({ store, settings, log: () => {}, now: clock, notify: async () => {} })
    store.progress("req-t1", clock)
    expect(store.needsAttention("req-t1", "second", clock)).toBe(true)
    expect(store.awaitingNotice().map((r) => r.id)).toEqual(["req-t1"])
    expect(attentionText(store.get("req-t1")!)).toContain("What happened: second")
  })
})
