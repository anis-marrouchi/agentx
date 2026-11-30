// The part of `ws` (8.x, which ships no types) that /voice/live uses
// (voice-live-route.ts, #2796). As tui/marked-terminal.d.ts does for its module.
declare module "ws" {
  import type { IncomingMessage } from "http"
  import type { Duplex } from "stream"

  export class WebSocket {
    readonly readyState: number
    send(data: string | Buffer): void
    close(code?: number, reason?: string): void
    on(event: "message", fn: (data: Buffer, isBinary: boolean) => void): this
    on(event: "close", fn: (code: number, reason: Buffer) => void): this
    on(event: "error", fn: (err: Error) => void): this
  }

  export class WebSocketServer {
    constructor(opts: { noServer: true; maxPayload?: number })
    handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, done: (ws: WebSocket) => void): void
    close(): void
  }
}
