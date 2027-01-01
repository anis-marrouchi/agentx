// "Orb makes room by itself" in Settings › Voice (#3962). The app keeps the
// switch (settings.ts) and the node only passes it on: this line tells the node
// what it is while the app runs, and brings a change made in the Hub.
// No Electron here, so it can be tested with plain Node (test/node-switches.test.mjs).

import { followEvents } from "./event-line.js"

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
  /** What the node was told last; null while the line is not open. */
  private told: boolean | null = null

  constructor(private readonly o: NodeSwitchesOptions) {}

  follow(): void {
    this.stop ??= followEvents({
      url: () => {
        this.told = this.o.side()
        return `${this.o.daemon}/voice/switches/app?orbSide=${this.told}`
      },
      onLine: (line) => {
        const side = readChange(line)
        if (side === null) return
        this.told = null // answered even when nothing changed: the Hub waits for it
        if (side !== this.o.side()) this.o.change(side)
        this.tell()
      },
      onEnd: () => {},
    })
  }

  close(): void {
    this.stop?.()
  }

  /** The switch may have changed: the node hears it once. */
  tell(): void {
    const side = this.o.side()
    if (!this.stop || side === this.told) return
    this.told = side
    void fetch(`${this.o.daemon}/voice/switches/app`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ orbSide: side }),
      signal: AbortSignal.timeout(3_000),
    })
      .then((r) => { if (!r.ok && r.status !== 409 && r.status !== 404) throw new Error(`HTTP ${r.status}`) })
      .catch((err) => this.o.log("orb: the node did not take the switch", err))
  }
}
