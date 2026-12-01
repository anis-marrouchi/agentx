// The orb's live talk (#2796 PR 3), wired to the orb page. A press starts
// it when Settings › Voice has a live engine (Qwen Live or Claude voice); the page
// streams the microphone and plays what comes back; a second press ends it.
// Anything that keeps it from starting, or ends it early, is shown on the
// pill and the orb goes on turn by turn (orb-voice.ts). The flow itself is
// in orb-live-flow.ts.

import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from "electron"
import { LiveLink, liveEngineOf, liveText, liveTitle, liveUrlOf, type LiveStart } from "./orb-live-flow.js"
import { chosenAgentId, newTurn, note, ownerToken, showView, stopVoice } from "./orb-voice.js"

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
  // The engine of the talk now (Qwen Live or Claude voice), for the pill's title.
  let title = liveTitle("qwen")
  const link = new LiveLink({
    audio: (pcm) => o.send("orb:live-audio", pcm),
    flush: () => o.send("orb:live-flush"),
    working: (tasks, doing) => showView({ state: "listening", title, text: liveText(tasks, doing) }),
    ended: (reason, fallback, text) => {
      o.send("orb:live-end")
      stopVoice()
      if (text) note(title, text, fallback ? "error" : "notice")
      else showView({ state: "idle" })
      if (fallback) o.log(`orb live: back to turn by turn (${reason})`)
    },
    log: (m) => o.log(m),
  })

  /** The daemon's voice settings say live, read fresh on each press: a change needs no restart. */
  async function wanted(): Promise<boolean> {
    if (o.remote) {
      o.log("orb live: not used (the daemon is on another machine); talking turn by turn")
      return false
    }
    try {
      const r = await fetch(`${o.daemonUrl}/voice/settings`, { signal: AbortSignal.timeout(3_000) })
      const engine = r.ok ? liveEngineOf(await r.json()) : null
      if (engine) title = liveTitle(engine)
      const on = engine !== null
      if (!on) o.log(`orb live: not used (${r.ok ? "Settings › Voice engine is classic" : `voice settings answered ${r.status}`})`)
      return on
    } catch (err) {
      o.log("orb live: the daemon's voice settings did not answer; talking turn by turn", err)
      return false
    }
  }

  // A press on the orb page: { ok: true } once the voice listens; else the
  // page records turn by turn, and shows `note` when it is not empty.
  // Every way out that is not a live talk writes an "orb live:" line, so the
  // log always says which path a press took.
  ipcMain.handle("orb:live-start", async (e): Promise<LiveStart> => {
    o.log("orb live: press")
    if (!o.isOrb(e)) {
      o.log("orb live: not used (the press did not come from the orb window)")
      return OFF
    }
    if (link.busy) {
      o.log("orb live: not used (a live talk is already opening or open)")
      return OFF
    }
    try {
      if (!(await wanted())) return OFF
      newTurn()
      showView({ state: "listening", title, text: "Connecting…" })
      // No dashboard.token on this daemon: the Hub page has none, and the
      // daemon lets this machine open the talk without one.
      const token = await ownerToken()
      const r = await link.start(liveUrlOf(o.daemonUrl, await chosenAgentId()), token)
      if (r.ok) showView({ state: "listening", title, text: liveText(0) })
      return r
    } catch (err) {
      o.log("orb live: did not start (an error); talking turn by turn", err)
      return OFF
    }
  })
  ipcMain.on("orb:live-audio", (e, pcm: unknown) => {
    if (!o.isOrb(e) || !(pcm instanceof ArrayBuffer || pcm instanceof Uint8Array)) return
    link.audio(pcm)
  })
  ipcMain.on("orb:live-stop", (e) => {
    if (!o.isOrb(e)) return
    link.stop()
    stopVoice()
    showView({ state: "idle" })
  })
}
