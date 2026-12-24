// #3805: one Chrome or VS Code of our own, asked over its debugging port.

import { spawn, type ChildProcess } from "child_process"
import { createServer } from "net"

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export async function until<T>(what: string, ms: number, look: () => Promise<T | null | undefined | false>): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const got = await look().catch(() => null)
    if (got) return got
    if (Date.now() > end) throw new Error(`${what} did not show within ${Math.round(ms / 1000)} s`)
    await sleep(150)
  }
}

const freePort = () => new Promise<number>((done, fail) => {
  const s = createServer()
  s.on("error", fail)
  s.listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => done(port)) })
})

export class Tab {
  private next = 1
  private waiting = new Map<number, { done: (v: any) => void; fail: (e: Error) => void }>()
  private constructor(private ws: WebSocket, readonly proc: ChildProcess) {
    ws.onmessage = (m) => {
      const r = JSON.parse(String(m.data))
      const w = this.waiting.get(r.id)
      if (!w) return
      this.waiting.delete(r.id)
      if (r.error) w.fail(new Error(r.error.message)); else w.done(r.result)
    }
    ws.onclose = () => { for (const w of this.waiting.values()) w.fail(new Error("the test app closed")); this.waiting.clear() }
  }

  /** Start `bin` with a debugging port and join its first page whose URL matches. */
  static async launch(bin: string, args: string[], url: RegExp): Promise<Tab> {
    const port = await freePort()
    const proc = spawn(bin, [`--remote-debugging-port=${port}`, ...args], { stdio: "ignore" })
    try {
      const page = await until(`the test page of ${bin.split("/").pop()}`, 30_000, async () => {
        const all = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; url: string; webSocketDebuggerUrl: string }[]
        return all.find((t) => t.type === "page" && url.test(t.url))
      })
      const ws = new WebSocket(page.webSocketDebuggerUrl)
      await new Promise<void>((done, fail) => { ws.onopen = () => done(); ws.onerror = () => fail(new Error("the test page refused the connection")) })
      return new Tab(ws, proc)
    } catch (e) {
      proc.kill()
      throw e
    }
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.next++
    return new Promise((done, fail) => {
      this.waiting.set(id, { done, fail })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval<T>(expression: string): Promise<T> {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value as T
  }

  /** Note when the page gets a press, for the acting and checking split. */
  watch(): Promise<unknown> {
    return this.eval(`(() => { if (window.__benchWatch) return; window.__benchWatch = 1; window.__benchAt = null;
      const note = () => { window.__benchAt ??= Date.now() };
      addEventListener("pointerdown", note, true); addEventListener("click", note, true) })()`)
  }
  armed(): Promise<unknown> { return this.eval("window.__benchAt = null") }
  pressedAt(): Promise<number | null> { return this.eval("window.__benchAt ?? null") }

  /** Keys go to this page only, whatever is in front. */
  async key(key: string, code: string, vk: number, modifiers = 0): Promise<void> {
    for (const type of ["rawKeyDown", "keyUp"]) await this.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: vk, modifiers })
  }

  async close(): Promise<void> {
    const gone = new Promise<void>((r) => this.proc.once("exit", () => r()))
    if (this.proc.exitCode !== null) return
    await Promise.race([this.send("Browser.close").catch(() => {}), sleep(1_000)])
    await Promise.race([gone, sleep(2_000)])
    if (this.proc.exitCode === null) this.proc.kill()
  }
}
