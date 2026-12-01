// The part of `ws` (8.x, which ships no types) that /voice/live uses
// (voice-live-route.ts, #2796) and the phone's live talk relay
// (app-voice-live.ts, #2823), as tui/marked-terminal.d.ts does for its module.
declare module "ws" {
  import type { IncomingMessage, Server } from "http"
  import type { Duplex } from "stream"

  export type RawData = Buffer | ArrayBuffer | Buffer[]

  export class WebSocket {
    static readonly CONNECTING: 0
    static readonly OPEN: 1
    static readonly CLOSING: 2
    static readonly CLOSED: 3
    constructor(address: string, opts?: { headers?: Record<string, string>; maxPayload?: number })
    readonly readyState: number
    send(data: string | Buffer | RawData, opts?: { binary?: boolean }): void
    close(code?: number, reason?: string): void
    terminate(): void
    on(event: "open", fn: () => void): this
    on(event: "message", fn: (data: Buffer, isBinary: boolean) => void): this
    on(event: "close", fn: (code: number, reason: Buffer) => void): this
    on(event: "error", fn: (err: Error) => void): this
    on(event: "unexpected-response", fn: (req: IncomingMessage, res: IncomingMessage) => void): this
  }

  export class WebSocketServer {
    constructor(opts: { noServer: true; maxPayload?: number } | { server: Server; maxPayload?: number })
    handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, done: (ws: WebSocket) => void): void
    on(event: "connection", fn: (ws: WebSocket, req: IncomingMessage) => void): this
    close(): void
  }
}
