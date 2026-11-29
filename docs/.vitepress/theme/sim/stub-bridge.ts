// A stand-in AppBridge (#2639): no app behind it. Used to try the scene on
// its own, and by DesktopSim when no bridgeFactory is given.

import type { AppBridge, SimRect } from "./types"

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export function createStubBridge(iframe?: HTMLIFrameElement): AppBridge {
  // The middle of the app's page, measured when asked.
  const middle = (): SimRect => {
    const w = iframe?.clientWidth || 1000
    const h = iframe?.clientHeight || 640
    return { x: w / 2 - 60, y: h / 2 - 16, w: 120, h: 32 }
  }
  return {
    load: () => wait(300),
    go: () => wait(50),
    rect: async () => middle(),
    click: () => wait(50),
    type: (_t, text, perCharMs = 35) => wait(text.length * perCharMs),
    push: () => wait(50),
    theme: () => {},
  }
}
