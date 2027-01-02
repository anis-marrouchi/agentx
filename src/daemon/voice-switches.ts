// Settings › Voice, the Orb and Lumen group (#3962): the switches of the app's
// menu, changed from the Hub.
//
//   GET  /voice/switches       what each switch says now, and who is running
//   POST /voice/switches       one change: {on} or {opens} for Lumen, {orbSide} for the orb
//   GET  /voice/switches/app   the desktop app's line (SSE), open while it runs:
//                              ?orbSide= is its value and ?line= its own name for the
//                              line; a change asked here goes down it
//   POST /voice/switches/app   {line, orbSide}: the app's value after a change
//
// Nothing is stored here. Lumen keeps its two switches in its own settings, the
// app keeps the orb's in its own: each is asked, and each says what it kept.

import { existsSync } from "fs"
import type { IncomingMessage, ServerResponse } from "http"
import { homedir } from "os"
import { join } from "path"
import { getSeatMode } from "@/decisions/seat"
import { ORB_SIDE_SEAT } from "@/decisions/seats/orb-side"
import { isMacOS } from "@/native/macos/platform"

/** The same address as the app's own (apps/desktop/src/lumen.ts). */
const LUMEN_URL = process.env.AGENTX_LUMEN_URL || "http://127.0.0.1:18882"
const REPLY_MS = 2_000

export const LUMEN_CLOSED = "Lumen is not running. Open it to change this."
export const APP_CLOSED = "The AgentX app is not running. Open it to change this."

export interface VoiceSwitchesView {
  /** The switches are about a Mac: elsewhere the group is not shown. */
  mac: boolean
  lumen: { installed: boolean; running: boolean; on: boolean; opens: boolean }
  /** `decision`: the seat behind the orb's switch is not off. */
  orb: { running: boolean; side: boolean; decision: boolean }
}

export interface SwitchesReply {
  status: number
  body: unknown
}

export interface VoiceSwitchesDeps {
  mac?: boolean
  lumenUrl?: string
  lumenInstalled?: () => boolean
  replyMs?: number
}

interface App {
  /** The app's own name for this line: its reports carry it. */
  line: string
  side: boolean
  res: ServerResponse
}

const lumenApp = (): boolean => ["/Applications", join(homedir(), "Applications")].some((d) => existsSync(join(d, "Lumen.app")))
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object"

export class VoiceSwitches {
  private readonly mac: boolean
  private readonly lumenUrl: string
  private readonly lumenInstalled: () => boolean
  private readonly replyMs: number
  /** The open lines, oldest first: a second app may start, and quit again. */
  private apps: App[] = []
  private heard = new Set<() => void>()

  constructor(d: VoiceSwitchesDeps = {}) {
    this.mac = d.mac ?? isMacOS()
    this.lumenUrl = d.lumenUrl ?? LUMEN_URL
    this.lumenInstalled = d.lumenInstalled ?? lumenApp
    this.replyMs = d.replyMs ?? REPLY_MS
  }

  /** The app the switch is about: the one started last. */
  private get app(): App | undefined {
    return this.apps.at(-1)
  }

  async view(): Promise<VoiceSwitchesView> {
    const lumen = this.mac ? await this.askLumen() : null
    return {
      mac: this.mac,
      lumen: { installed: !!lumen || (this.mac && this.lumenInstalled()), running: !!lumen, on: lumen?.on === true, opens: lumen?.opens === true },
      orb: { running: !!this.app, side: this.app?.side === true, decision: getSeatMode(ORB_SIDE_SEAT) !== "off" },
    }
  }

  async change(body: unknown): Promise<SwitchesReply> {
    const [key, value] = (isObject(body) && Object.entries(body)[0]) || []
    if (!isObject(body) || Object.keys(body).length !== 1 || typeof value !== "boolean" || !["on", "opens", "orbSide"].includes(key ?? "")) {
      return { status: 400, body: { error: "Send one switch with true or false." } }
    }
    const error = key === "orbSide" ? await this.changeOrb(value) : await this.changeLumen(key as "on" | "opens", value)
    return error ? { status: 409, body: { error } } : { status: 200, body: { ok: true, switches: await this.view() } }
  }

  /** The app's line. Only its main process opens it: a web page always says where it comes from. */
  join(req: IncomingMessage, res: ServerResponse): SwitchesReply | null {
    if (req.headers.origin || req.headers["sec-fetch-site"]) return { status: 403, body: { error: "Only for the AgentX app on this computer." } }
    const query = new URL(req.url ?? "", "http://x").searchParams
    const side = query.get("orbSide")
    const line = query.get("line")
    if (!line || (side !== "true" && side !== "false")) return { status: 400, body: { error: "Send line, and orbSide as true or false." } }
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" })
    res.write(": open\n\n")
    const app: App = { line, side: side === "true", res }
    this.apps.push(app)
    res.on("close", () => { this.apps = this.apps.filter((a) => a !== app) })
    return null
  }

  /** What the app kept after a change, made here or in its menu. */
  report(body: unknown): SwitchesReply {
    const side = isObject(body) ? body.orbSide : undefined
    if (typeof side !== "boolean") return { status: 400, body: { error: "orbSide must be true or false." } }
    const app = this.apps.find((a) => a.line === (body as { line?: unknown }).line)
    if (!app) return { status: 409, body: { error: "This line is not open." } }
    app.side = side
    for (const h of this.heard) h()
    return { status: 200, body: { ok: true } }
  }

  private async changeOrb(value: boolean): Promise<string | null> {
    const app = this.app
    if (!app) return APP_CLOSED
    if (app.side === value) return null
    const kept = new Promise<boolean>((done) => {
      const end = (ok: boolean): void => { clearTimeout(timer); this.heard.delete(look); done(ok) }
      const look = (): void => { if (app.side === value) end(true) }
      const timer = setTimeout(() => end(false), this.replyMs)
      this.heard.add(look)
    })
    app.res.write(`data: ${JSON.stringify({ orbSide: value })}\n\n`)
    return (await kept) ? null : "The AgentX app did not answer. Try again."
  }

  private async changeLumen(key: "on" | "opens", value: boolean): Promise<string | null> {
    const kept = await this.askLumen({ [key]: value })
    if (!kept) return LUMEN_CLOSED
    return kept[key] === value ? null : "Lumen did not take the change. Try again."
  }

  /** Lumen's settings, after `change` when there is one. Null: not running, the
   *  usual case on most Macs, or something else answers there. */
  private async askLumen(change?: Record<string, boolean>): Promise<Record<string, unknown> | null> {
    try {
      const r = await fetch(this.lumenUrl + (change ? "/settings" : "/state"), {
        ...(change && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) }),
        signal: AbortSignal.timeout(this.replyMs),
      })
      const d: unknown = r.ok ? await r.json() : null
      return isObject(d) && typeof d.on === "boolean" ? d : null
    } catch {
      return null // said to the person as "Lumen is not running"
    }
  }
}
