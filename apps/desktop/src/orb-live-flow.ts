// The orb's live talk (#2796 PR 3), app side, without Electron so it is
// tested on its own. The daemon's /voice/live socket carries the talk:
//
//   app → daemon   binary: 16 kHz mono PCM16LE from the microphone
//                  text:   {"type":"stop"}
//   daemon → app   binary: 24 kHz mono PCM16LE to play
//                  text:   ready | flush | working{tasks,doing?} | said{text,name?} | members{agents,names}
//                          | note{text} | end{reason,fallback}
//
// `said` (#2950) is the line whose audio comes next: the page shows it on
// the pill when that audio starts to play. A guest's line carries its name
// (#2979), and `members` names everyone in the talk when a guest comes or goes.
//
// (src/voice/live/session.ts holds the daemon's side.) The socket opens
// with the owner's token as an Authorization header, never in the address.
// Until "ready" comes the talk has not started: anything else (a refusal,
// a note, a closed socket, no answer in OPEN_LIMIT_MS) means the orb goes
// on turn by turn, with the reason to show. No audio, words or token are
// logged.

/** Longer than the daemon's own 10 s wait for Qwen, so its reason comes first. */
export const LIVE_OPEN_LIMIT_MS = 12_000

/** The WebSocket the link needs: Node's global one (Electron 45) fits. */
export interface LiveWs {
  binaryType: string
  readyState: number
  send(data: string | ArrayBuffer | Uint8Array): void
  close(code?: number): void
  onopen: ((e: unknown) => void) | null
  onmessage: ((e: { data: unknown }) => void) | null
  onerror: ((e: unknown) => void) | null
  onclose: ((e: unknown) => void) | null
}
export type LiveWsFactory = (url: string, headers: Record<string, string>) => LiveWs

export const defaultLiveWs: LiveWsFactory = (url, headers) =>
  new (globalThis as any).WebSocket(url, { headers }) as LiveWs

/** ws://<daemon>/voice/live?agent=<id>, from the daemon's http address.
 *  `call`: an agent's call just answered here; the daemon opens the talk
 *  with that agent, and it speaks first. */
export function liveUrlOf(daemonUrl: string, agent: string, call?: string): string {
  const u = new URL("/voice/live", daemonUrl)
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:"
  if (agent) u.searchParams.set("agent", agent)
  if (call) u.searchParams.set("call", call)
  return u.toString()
}

/** Longest wait for the orb page to open a call's live talk before the
 *  call goes on turn by turn: past the link's own open limit. */
export const CALL_LIVE_LIMIT_MS = LIVE_OPEN_LIMIT_MS + 3_000

/** True when GET /voice/settings says the orb talks live: engine qwen with
 *  its key and workspace set, engine gemini with its key set (#3463), or
 *  engine claude (the daemon says why when it cannot open, e.g. no
 *  ElevenLabs key, and the orb goes turn by turn). */
export function liveIsOn(settings: unknown): boolean {
  return liveEngineOf(settings) !== null
}

export type LiveEngine = "qwen" | "claude" | "gemini" | "caption"

/** The live engine GET /voice/settings names and can open, or null. */
export function liveEngineOf(settings: unknown): LiveEngine | null {
  const s = settings as { general?: { engine?: unknown; liveEngine?: unknown; qwen?: { keySet?: unknown; workspace?: unknown } }; providers?: unknown } | null
  const g = s?.general
  // liveEngine names Gemini; a daemon before #3463 gives only engine.
  const engine = g?.liveEngine ?? g?.engine
  if (engine === "claude" || engine === "caption") return engine
  if (engine === "gemini") {
    const list = s?.providers
    const p = Array.isArray(list) ? list.find((x: { id?: unknown }) => x?.id === "gemini") : undefined
    return p?.keySet === true ? "gemini" : null
  }
  return engine === "qwen" && g?.qwen?.keySet === true && typeof g.qwen.workspace === "string" && g.qwen.workspace.length > 0 ? "qwen" : null
}

/** The pill's title for a live talk. */
export const liveTitle = (engine: LiveEngine): string =>
  engine === "claude" ? "Agent voice" : engine === "gemini" ? "Gemini Live" : engine === "caption" ? "Caption mode" : "Qwen Live"

/** What the pill says during a live talk. `doing`: the step the agent is
 *  on, in plain words (#2838); a daemon without it gives none. With no
 *  agent at work it says nothing: the page's hint line (orb.js liveHint)
 *  shows listening or speaking and how to cut in, end or mute. */
export function liveText(tasks: number, doing = ""): string {
  if (tasks > 0 && doing) return `${doing}…`
  return tasks > 0 ? "An agent is on it. Keep talking; you'll hear what it finds." : ""
}

/** The orb's view in a live talk. It always listens; `working` says an agent
 *  run is under way, so the ball shows thinking (#3920). */
export function liveView(title: string, tasks: number, doing = ""): { state: "listening"; title: string; text: string; working: boolean } {
  return { state: "listening", title, text: liveText(tasks, doing), working: tasks > 0 }
}

export interface LiveHooks {
  /** 24 kHz PCM16 to play. */
  audio(pcm: ArrayBuffer): void
  /** The person cut in: drop the audio queued to play. */
  flush(): void
  /** Agent runs under way; `doing` the step line when the daemon sends one. */
  working(tasks: number, doing?: string): void
  /** The words of the line whose audio comes next (#2950), with the
   *  speaker's name when a guest says it (#2979). */
  said(text: string, name?: string): void
  /** The agents in the talk, by name, host first (#2979). */
  members?(names: string[]): void
  /** The talk ended after it started. `note`: why, to show; `fallback`: it failed, the orb goes on turn by turn. */
  ended(reason: string, fallback: boolean, note: string): void
  log(message: string): void
}

/** Longest spoken line put on the pill; one sentence is far shorter. */
export const LIVE_SAID_MAX = 400

export type LiveStart ={ ok: true } | { ok: false; note: string }

/** What a press must know before its talk opens, read side by side: a slow
 *  answer costs its own time, not the sum. `wanted` decides: when live is
 *  off its answer is returned at once. `stopped`: the person cancelled
 *  meanwhile, so no talk may open. `opening` runs once live is wanted. */
export async function liveNeeds<A>(d: {
  wanted: () => Promise<{ on: boolean; note: string }>
  token: () => Promise<string>
  agent: () => Promise<A>
  stopped: () => boolean
  opening: () => void
}): Promise<{ token: string; agent: A } | { ok: false; note: string }> {
  const off = { ok: false as const, note: "" }
  const rest = Promise.all([d.token(), d.agent()])
  // Live off: nobody waits for these, and their failure is not an error.
  rest.catch(() => {})
  const w = await d.wanted()
  if (d.stopped()) return off
  if (!w.on) return { ok: false, note: w.note }
  d.opening()
  const [token, agent] = await rest
  return d.stopped() ? off : { token, agent }
}

const LOST_NOTE = "The live link to AgentX closed. I'll carry on turn by turn."

/** One live talk at a time, over the daemon's /voice/live. */
export class LiveLink {
  private ws: LiveWs | null = null
  private state: "idle" | "opening" | "open" = "idle"
  private lastNote = ""
  /** Settles the start still opening (#3112): its timer must not outlive a stop. */
  private cancelStart: (() => void) | null = null

  constructor(private h: LiveHooks, private make: LiveWsFactory = defaultLiveWs, private limitMs = LIVE_OPEN_LIMIT_MS) {}

  /** True from start() until the talk ends. */
  get busy(): boolean {
    return this.state !== "idle"
  }

  get open(): boolean {
    return this.state === "open"
  }

  /** Opens the talk; resolves once the voice listens, or with why it did not. */
  start(url: string, token: string): Promise<LiveStart> {
    if (this.state !== "idle") return Promise.resolve({ ok: false, note: "A live talk is already on." })
    this.state = "opening"
    this.lastNote = ""
    let ws: LiveWs
    try {
      ws = this.make(url, token ? { Authorization: `Bearer ${token}` } : {})
    } catch {
      this.state = "idle"
      return Promise.resolve({ ok: false, note: "Live voice could not reach AgentX. I'll carry on turn by turn." })
    }
    ws.binaryType = "arraybuffer"
    this.ws = ws
    return new Promise<LiveStart>((resolve) => {
      let settled = false
      const fail = (why: string, note: string): void => {
        if (settled) return
        settled = true
        clearTimeout(limit)
        this.h.log(`orb live: did not start (${why})`)
        this.drop()
        resolve({ ok: false, note })
      }
      const limit = setTimeout(() => fail("no answer in time", "The live voice did not answer in time. I'll carry on turn by turn."), this.limitMs)
      // Stopped while opening: settle now, no note, so the old timer never touches a newer talk.
      this.cancelStart = () => {
        if (settled) return
        settled = true
        clearTimeout(limit)
        resolve({ ok: false, note: "" })
      }
      ws.onmessage = (e) => {
        const bin = binaryOf(e.data)
        if (bin) {
          if (this.state === "open") this.h.audio(bin)
          return
        }
        const ev = eventOf(e.data)
        if (!ev) return
        if (ev.type === "ready" && !settled) {
          settled = true
          clearTimeout(limit)
          this.cancelStart = null
          this.state = "open"
          this.h.log("orb live: the talk is open")
          resolve({ ok: true })
          return
        }
        if (ev.type === "note") {
          this.lastNote = typeof ev.text === "string" ? ev.text : ""
          return
        }
        if (ev.type === "end") {
          const reason = typeof ev.reason === "string" ? ev.reason : "ended"
          if (!settled) return fail(reason, this.lastNote || "The live voice did not start. I'll carry on turn by turn.")
          return this.finish(reason, ev.fallback === true, this.lastNote)
        }
        if (this.state !== "open") return
        if (ev.type === "flush") this.h.flush()
        else if (ev.type === "working") this.h.working(Math.max(0, Number(ev.tasks) || 0), typeof ev.doing === "string" ? ev.doing.slice(0, 80) : undefined)
        else if (ev.type === "said" && typeof ev.text === "string" && ev.text.trim()) {
          const name = typeof ev.name === "string" && ev.name.trim() ? ev.name.trim().slice(0, 40) : undefined
          this.h.said(ev.text.trim().slice(0, LIVE_SAID_MAX), name)
        } else if (ev.type === "members" && Array.isArray(ev.names)) {
          this.h.members?.(ev.names.filter((n: unknown): n is string => typeof n === "string").map((n: string) => n.slice(0, 40)).slice(0, 8))
        }
      }
      ws.onerror = () => {
        if (!settled) return fail("socket error", "Live voice could not reach AgentX. I'll carry on turn by turn.")
        // An error may come with no close after it (#3106): end the talk here.
        this.finish("socket error", true, this.lastNote || LOST_NOTE)
      }
      ws.onclose = (e) => {
        const code = (e as { code?: unknown } | null)?.code
        if (!settled) return fail(`closed ${code ?? ""}`.trim(), this.lastNote || "AgentX refused the live talk. I'll carry on turn by turn.")
        // Closed with no end event: the daemon went away (a restart).
        this.finish("connection_lost", true, this.lastNote || LOST_NOTE)
      }
    })
  }

  /** Microphone audio, 16 kHz PCM16, while the talk is open. */
  audio(pcm: ArrayBuffer | Uint8Array): void {
    if (this.state === "open" && this.ws && this.ws.readyState === 1) this.ws.send(pcm)
  }

  /** The person ended the talk: told to the daemon, no note. */
  stop(): void {
    if (this.state === "idle") return
    try {
      if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ type: "stop" }))
    } catch {
      // already gone
    }
    this.h.log("orb live: ended by the person")
    this.drop()
  }

  private finish(reason: string, fallback: boolean, note: string): void {
    if (this.state === "idle") return
    this.h.log(`orb live: ended (${reason})`)
    this.drop()
    this.h.ended(reason, fallback, note)
  }

  private drop(): void {
    this.state = "idle"
    const cancel = this.cancelStart
    this.cancelStart = null
    cancel?.()
    const ws = this.ws
    this.ws = null
    if (!ws) return
    ws.onmessage = ws.onerror = ws.onclose = null
    try {
      ws.close(1000)
    } catch {
      // already closed
    }
  }
}

function binaryOf(data: unknown): ArrayBuffer | null {
  if (data instanceof ArrayBuffer) return data
  if (ArrayBuffer.isView(data)) return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
  return null
}

function eventOf(data: unknown): Record<string, unknown> | null {
  if (typeof data !== "string") return null
  try {
    const v = JSON.parse(data) as unknown
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}
