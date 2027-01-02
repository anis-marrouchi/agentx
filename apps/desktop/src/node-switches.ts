// "Orb makes room by itself" in Settings › Voice (#3962). The app keeps the
// switch (settings.ts) and the node only passes it on: this line tells the node
// what it is while the app runs, and brings a change made in the Hub.
// No Electron here, so it can be tested with plain Node (test/node-switches.test.mjs).

import { randomUUID } from "crypto"
import { followEvents } from "./event-line.js"

const AGAIN_MS = 500

export interface NodeSwitchesOptions {
  daemon: string
  side: () => boolean
  /** A change asked in the Hub: the same path as a click in the menu. */
  change: (side: boolean) => void
  log: (message: string, err?: unknown) => void
}

/** The change in one line of the stream, or null. */
export function readChange(line: string): boolean | null {
  if (!line.startsWith("data:")) return null
  try {
    const d = JSON.parse(line.slice(5)) as { orbSide?: unknown } | null
    return typeof d?.orbSide === "boolean" ? d.orbSide : null
  } catch {
    return null
  }
}

export class NodeSwitches {
  private stop: (() => void) | null = null
  /** The name of the open line; null while the node has not opened it. */
  private line: string | null = null
  /** What the node has for this line; null when it waits for an answer. */
  private told: boolean | null = null
  private sending = false

  constructor(private readonly o: NodeSwitchesOptions) {}

  follow(): void {
    let asked = { line: "", side: false }
    this.stop ??= followEvents({
      url: () => {
        asked = { line: randomUUID(), side: this.o.side() }
        return `${this.o.daemon}/voice/switches/app?line=${asked.line}&orbSide=${asked.side}`
      },
      onLine: (line) => {
        if (line === ": open") {
          this.line = asked.line
          this.told = asked.side
          return this.tell() // the switch may have changed while the line opened
        }
        const side = readChange(line)
        if (side === null) return
        this.told = null // answered even when nothing changed: the Hub waits for it
        if (side !== this.o.side()) this.o.change(side)
        this.tell()
      },
      onEnd: () => { this.line = null },
    })
  }

  close(): void {
    this.line = null
    this.stop?.()
  }

  /** The switch may have changed: the node hears it once. */
  tell(): void {
    if (!this.sending) void this.send()
  }

  /** One at a time, so the last one the node hears is the newest, and again
   *  until the node has it. A line that ended needs nothing: the next one opens
   *  with the value. */
  private async send(): Promise<void> {
    this.sending = true
    let failed = false
    while (this.line && this.told !== this.o.side()) {
      const line = this.line
      const side = this.o.side()
      this.told = null // the node may take it and its answer still get lost
      try {
        await this.post(line, side)
        if (line === this.line) this.told = side
        failed = false
      } catch (err) {
        if (line !== this.line) continue
        if (!failed) this.o.log("orb: the node did not take the switch, trying again", err)
        failed = true
        await new Promise((r) => setTimeout(r, AGAIN_MS))
      }
    }
    this.sending = false
  }

  private async post(line: string, orbSide: boolean): Promise<void> {
    const r = await fetch(`${this.o.daemon}/voice/switches/app`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ line, orbSide }),
      signal: AbortSignal.timeout(3_000),
    })
    await r.body?.cancel()
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
  }
}
