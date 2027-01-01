// Settings › Voice, the Orb and Lumen group (#3962): the switches of the app's
// menu, changed from the Hub.
//
//   GET  /voice/switches       what each switch says now, and who is running
//   POST /voice/switches       one change: {on} or {opens} for Lumen, {orbSide} for the orb
//   GET  /voice/switches/app   the desktop app's line (SSE), open while it runs:
//                              ?orbSide= is its value, a change asked here goes down it
//   POST /voice/switches/app   {orbSide}: the app's value after a change
//
// Nothing is stored here. Lumen keeps its two switches in its own settings, the
// app keeps the orb's in its own: each is asked, and each says what it kept.

import { existsSync } from "fs"
import type { IncomingMessage, ServerResponse } from "http"
import { homedir } from "os"
import { join } from "path"
import { getSeatMode } from "@/decisions/seat"
import { ORB_SIDE_SEAT } from "@/decisions/seats/orb-side"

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
  /** The desktop app's open line; the newest one when a second app starts. */
  private app: App | null = null
  private heard = new Set<() => void>()

  constructor(d: VoiceSwitchesDeps = {}) {
    this.mac = d.mac ?? process.platform === "darwin"
    this.lumenUrl = d.lumenUrl ?? LUMEN_URL
    this.lumenInstalled = d.lumenInstalled ?? lumenApp
    this.replyMs = d.replyMs ?? REPLY_MS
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
    const side = new URL(req.url ?? "", "http://x").searchParams.get("orbSide")
    if (side !== "true" && side !== "false") return { status: 400, body: { error: "orbSide must be true or false." } }
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" })
    res.write(": open\n\n")
    const app: App = { side: side === "true", res }
    this.app = app
    res.on("close", () => { if (this.app === app) this.app = null })
    return null
  }

  /** What the app kept after a change, made here or in its menu. */
  report(body: unknown): SwitchesReply {
    const side = isObject(body) ? body.orbSide : undefined
    if (typeof side !== "boolean") return { status: 400, body: { error: "orbSide must be true or false." } }
    if (!this.app) return { status: 409, body: { error: APP_CLOSED } }
    this.app.side = side
    for (const h of this.heard) h()
    return { status: 200, body: { ok: true } }
  }

  private async changeOrb(value: boolean): Promise<string | null> {
    if (!this.app) return APP_CLOSED
    if (this.app.side === value) return null
    const kept = new Promise<boolean>((done) => {
      const end = (ok: boolean): void => { clearTimeout(timer); this.heard.delete(look); done(ok) }
      const look = (): void => { if (this.app?.side === value) end(true) }
      const timer = setTimeout(() => end(false), this.replyMs)
      this.heard.add(look)
    })
    this.app.res.write(`data: ${JSON.stringify({ orbSide: value })}\n\n`)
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
