// A line of server-sent events that stays open: Lumen's button (lumen.ts) and
// the node's switches (node-switches.ts). Node's http and not fetch: the line
// is quiet for hours, and fetch gives up after minutes.
// No Electron here, so it can be tested with plain Node.

import { get } from "http"

const AGAIN_MS = 3_000

export interface EventLineOptions {
  /** Asked anew at each try. */
  url: () => string
  onLine: (line: string) => void
  /** The line ended, or never opened: it is tried again by itself. */
  onEnd: () => void
}

/** Opens it and keeps it open; the answer closes it for good. */
export function followEvents(o: EventLineOptions): () => void {
  let closed = false
  let stream: { destroy: () => void } | null = null
  let timer: NodeJS.Timeout | null = null
  const open = (): void => {
    let over = false
    const ended = (): void => {
      if (over) return
      over = true
      stream = null
      o.onEnd()
      if (!closed) timer = setTimeout(open, AGAIN_MS)
    }
    const req = get(o.url(), (res) => {
      if (res.statusCode !== 200) {
        res.resume()
        req.destroy()
        return ended()
      }
      let rest = ""
      res.setEncoding("utf8")
      res.on("data", (chunk: string) => {
        const lines = (rest + chunk).split("\n")
        rest = lines.pop() ?? ""
        for (const l of lines) o.onLine(l.trim())
      })
      res.on("close", ended)
    })
    req.on("error", ended)
    stream = req
  }
  open()
  return () => {
    closed = true
    if (timer) clearTimeout(timer)
    stream?.destroy()
  }
}
