// A refused Qwen talk leaves no connection behind (#3767): four of them on
// 2026-12-23 made Qwen refuse every new talk of the workspace.
import { createServer } from "node:http"
import type { AddressInfo, Socket } from "node:net"
import { createHash } from "node:crypto"
import { afterEach, expect, it, vi } from "vitest"
import { QwenLive, qwenWs } from "../src/voice/live/qwen-live"

const CFG = { apiKey: "sk-test", workspace: "ws-abc123", region: "ap-southeast-1", model: "qwen-audio-3.1-live" } as const
let stop: (() => void) | undefined
afterEach(() => { stop?.(); stop = undefined })

/** Answers the first message with a refusal, then never says a word more, not even to a close. */
async function refusing(status = 101) {
  const open = new Set<Socket>(), all: Socket[] = []
  const http = createServer()
  http.on("upgrade", (req, socket: Socket) => {
    // "end" is the client hanging up; the server keeps its own half open.
    all.push(socket); open.add(socket); for (const e of ["end", "close"]) socket.on(e, () => open.delete(socket)); socket.on("error", () => {})
    if (status !== 101) { socket.end(`HTTP/1.1 ${status} Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); return }
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64")
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    socket.once("data", () => {
      const body = Buffer.from(JSON.stringify({ type: "error", error: { code: "invalid_value", message: "Unsupported value 'daniel' for 'session.voice'." } }))
      socket.write(Buffer.concat([Buffer.from([0x81, 126, body.length >> 8, body.length & 255]), body]))
    })
  })
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r))
  stop = () => { for (const s of all) s.destroy(); http.close() }
  return { open, url: `ws://127.0.0.1:${(http.address() as AddressInfo).port}` }
}

it("drops the connection of a talk Qwen refused, though Qwen never answers the close", async () => {
  const { open, url } = await refusing()
  const q = new QwenLive({ ...CFG }, {}, (_u, h) => qwenWs(url, h))
  await expect(q.open()).rejects.toThrow("Unsupported value 'daniel'")
  expect(open.size).toBe(1)
  await vi.waitFor(() => expect(open.size).toBe(0), { timeout: 4000, interval: 50 })
})

it("still says the key is refused on a 401 upgrade", async () => {
  const { url } = await refusing(401)
  const q = new QwenLive({ ...CFG }, {}, (_u, h) => qwenWs(url, h))
  await expect(q.open()).rejects.toMatchObject({ kind: "auth" })
})
