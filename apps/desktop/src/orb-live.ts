// The orb's live talk (#2796 PR 3), wired to the orb page. A press starts
// it when Settings › Voice has a live engine (Qwen Live or Claude voice); the page
// streams the microphone and plays what comes back; a second press ends it.
// Anything that keeps it from starting, or ends it early, is shown on the
// pill and the orb goes on turn by turn (orb-voice.ts). The flow itself is
// in orb-live-flow.ts.
//
// An agent's call answered on the orb (req-01M8R223P80M9HCC81BYYAEPJ1)
// takes the same path: orb-calls asks `callLive.start`, the page is told to
// open the talk (orb:live-call) as if pressed, and the talk opens on
// /voice/live?call=<id>, where the calling agent speaks first. The owner
// cuts in on it as on any live talk. When it does not open, the call goes
// on turn by turn as before.

import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from "electron"
import { CALL_LIVE_LIMIT_MS, LiveLink, liveEngineOf, liveNeeds, liveTitle, liveUrlOf, liveView, type LiveEngine, type LiveStart } from "./orb-live-flow.js"
import { chosenAgent, newTurn, note, ownerToken, showView, stopVoice } from "./orb-voice.js"

/** An agent's call as a live talk, for orb-calls. */
export interface CallLive {
  /** Opens the talk on the answered call; true once it listens. `ended`:
   *  the talk ended after it opened; `fallback` means it failed and the
   *  call goes on turn by turn, else the owner ended it. */
  start(call: { id: string; agentId: string }, ended: (fallback: boolean) => void): Promise<boolean>
  /** Ends the call's talk (hang-up), if one is opening or open. */
  stop(): void
}

interface CallTalk {
  id: string
  agentId: string
  /** The page asked to open it. */
  asked: boolean
  /** It opened: its end is the call's business. */
  started: boolean
  opened: (ok: boolean) => void
  ended: (fallback: boolean) => void
}

let impl: CallLive | null = null

/** Before setupOrbLive ran, every call goes turn by turn. */
export const callLive: CallLive = {
  start: (call, ended) => (impl ? impl.start(call, ended) : Promise.resolve(false)),
  stop: () => impl?.stop(),
}

export interface OrbLiveOptions {
  daemonUrl: string
  /** The daemon is on another machine: /voice/live only opens on this one. */
  remote: boolean
  isOrb: (e: IpcMainEvent | IpcMainInvokeEvent) => boolean
  send: (channel: string, ...args: unknown[]) => void
  log: (message: string, err?: unknown) => void
}

const OFF: LiveStart = { ok: false, note: "" }

export function setupOrbLive(o: OrbLiveOptions): void {
  // The engine of the talk now (Qwen Live, Claude voice or Gemini Live), and the pill's
  // title: the agent's name before it when the owner opened the talk (#2721).
  let engineTitle = liveTitle("qwen")
  let title = engineTitle
  let tasks = 0 // agent runs under way in this talk
  /** The agent's call being opened or talked live, if any. */
  let callTalk: CallTalk | null = null
  /** The call's talk is over: orb-calls hangs up, or goes on turn by turn. */
  const callOver = (fallback: boolean): void => {
    const c = callTalk
    callTalk = null
    if (c?.started) c.ended(fallback)
  }
  const link = new LiveLink({
    audio: (pcm) => o.send("orb:live-audio", pcm),
    flush: () => o.send("orb:live-flush"),
    working: (n, doing) => {
      tasks = n
      showView(liveView(title, tasks, doing))
    },
    // The page shows it when its audio starts to play (#2950); a guest's
    // line opens with its name (#2979).
    said: (text, name) => o.send("orb:live-said", name ? `${name}: ${text}` : text),
    // A guest came or went (#2979): the pill's title names everyone.
    members: (names) => {
      title = `${names.join(" · ")} · ${engineTitle}`
      showView(liveView(title, tasks))
    },
    ended: (reason, fallback, text) => {
      o.send("orb:live-end")
      stopVoice()
      if (text) note(title, text, fallback ? "error" : "notice")
      else showView({ state: "idle" })
      if (fallback) o.log(`orb live: back to turn by turn (${reason})`)
      callOver(fallback)
    },
    log: (m) => o.log(m),
  })

  impl = {
    start: async (call, ended) => {
      if (link.busy || callTalk) {
        o.log(`orb live: call ${call.id} goes turn by turn (a live talk is already on)`)
        return false
      }
      if (!(await wanted()).on) return false
      return new Promise<boolean>((resolve) => {
        let done = false
        const mine: CallTalk = {
          ...call, asked: false, started: false, ended,
          opened: (ok) => {
            if (done) return
            done = true
            clearTimeout(limit)
            resolve(ok)
          },
        }
        const limit = setTimeout(() => {
          if (callTalk !== mine) return
          o.log(`orb live: call ${call.id} did not open live in time; turn by turn`)
          callTalk = null
          if (mine.asked && link.busy) {
            link.stop()
            o.send("orb:live-end")
          }
          mine.opened(false)
        }, CALL_LIVE_LIMIT_MS)
        callTalk = mine
        o.log(`orb live: opening call ${call.id} live`)
        o.send("orb:live-call")
      })
    },
    stop: () => {
      const c = callTalk
      callTalk = null
      if (!c) return
      c.opened(false)
      if (link.busy) {
        link.stop()
        o.send("orb:live-end")
        stopVoice()
      }
    },
  }

  /** The engine the daemon's voice settings last named (null: classic);
   *  undefined until one answer came. A press uses it when the daemon is
   *  too busy to answer in time (its main thread stalls for seconds, #3106). */
  let known: LiveEngine | null | undefined
  async function readEngine(): Promise<LiveEngine | null> {
    const r = await fetch(`${o.daemonUrl}/voice/settings`, { signal: AbortSignal.timeout(3_000) })
    if (!r.ok) throw new Error(`voice settings answered ${r.status}`)
    known = liveEngineOf(await r.json())
    return known
  }
  // Read once at start, so the first press already has an answer to fall back on.
  readEngine().catch(() => {})

  /** The daemon's voice settings say live, read fresh on each press: a change
   *  needs no restart. `note`: why not, for the pill; empty when Settings ›
   *  Voice chose classic (turn by turn is what the owner asked for). */
  async function wanted(): Promise<{ on: boolean; note: string }> {
    if (o.remote) {
      o.log("orb live: not used (the daemon is on another machine); talking turn by turn")
      return { on: false, note: "" }
    }
    let engine: LiveEngine | null
    try {
      engine = await readEngine()
    } catch (err) {
      if (known === undefined) {
        o.log("orb live: the daemon's voice settings did not answer; talking turn by turn", err)
        return { on: false, note: "AgentX is busy and did not answer in time. Press again in a moment." }
      }
      o.log(`orb live: the daemon's voice settings did not answer; using the last answer (${known ?? "classic"})`, err)
      engine = known
    }
    if (engine) engineTitle = liveTitle(engine)
    else o.log("orb live: not used (Settings › Voice engine is classic)")
    return { on: engine !== null, note: "" }
  }

  // A press on the orb page: { ok: true } once the voice listens; else the
  // page records turn by turn, and shows `note` when it is not empty.
  // Every way out that is not a live talk writes an "orb live:" line, so the
  // log always says which path a press took.
  ipcMain.handle("orb:live-start", async (e): Promise<LiveStart> => {
    // The page opens an answered call's talk the way it opens a press.
    const call = callTalk && !callTalk.asked ? callTalk : null
    if (call) call.asked = true
    const r = await press(e, call)
    if (call && callTalk === call) {
      if (r.ok) call.started = true
      else callTalk = null
      call.opened(r.ok)
    }
    return r
  })

  // Counts the page's stops: one that comes while a press still reads its
  // settings finds no talk on the link yet, and must still keep it shut.
  let stops = 0

  async function press(e: IpcMainInvokeEvent, call: CallTalk | null): Promise<LiveStart> {
    const at = Date.now()
    const before = stops
    o.log(call ? `orb live: call ${call.id}` : "orb live: press")
    if (!o.isOrb(e)) {
      o.log("orb live: not used (the press did not come from the orb window)")
      return OFF
    }
    if (link.busy) {
      // The page presses only when it has no talk opening or open, so the
      // link missed its talk's end (a socket gone with no close, #3106):
      // end that one and open the new one.
      o.log("orb live: an old talk was still held (the page had none); ending it")
      link.stop()
      if (callTalk?.started) callOver(false)
    }
    try {
      const needs = await liveNeeds({
        wanted,
        // No dashboard.token on this daemon: the Hub page has none, and the
        // daemon lets this machine open the talk without one.
        token: ownerToken,
        // An answered call talks with the calling agent, on its opener.
        agent: async () => (call ? null : chosenAgent()),
        stopped: () => stops !== before,
        opening: () => {
          newTurn()
          title = engineTitle
          tasks = 0
          showView({ state: "listening", title, text: "Connecting…" })
        },
      })
      if (!("token" in needs)) {
        if (stops !== before) o.log("orb live: stopped before the talk opened")
        return needs
      }
      const who = needs.agent
      if (who) title = `${who.name} · ${engineTitle}`
      const url = call ? liveUrlOf(o.daemonUrl, call.agentId, call.id) : liveUrlOf(o.daemonUrl, who?.id || "")
      const r = await link.start(url, needs.token)
      if (r.ok) {
        o.log(`orb live: open ${Date.now() - at} ms after the press`)
        showView(liveView(title, tasks))
      }
      return r
    } catch (err) {
      o.log("orb live: did not start (an error); talking turn by turn", err)
      return { ok: false, note: "Live voice could not start. Press again in a moment." }
    }
  }
  ipcMain.on("orb:live-audio", (e, pcm: unknown) => {
    if (!o.isOrb(e) || !(pcm instanceof ArrayBuffer || pcm instanceof Uint8Array)) return
    link.audio(pcm)
  })
  ipcMain.on("orb:live-stop", (e) => {
    if (!o.isOrb(e)) return
    stops++
    link.stop()
    stopVoice()
    showView({ state: "idle" })
    // On a call, pressing the orb to end the talk hangs up.
    callOver(false)
  })
}
