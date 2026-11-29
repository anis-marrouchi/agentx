// --- The scene's line to the AgentX window (#2639) ---
//
// The AgentX window is an iframe running the real Hub on the fake backend
// (app/sim.ts). This turns the AppBridge calls of the player into messages
// to it and waits for each answer. Each load starts the page afresh, so
// one example never sees another's data.
import type { AppBridge, SimEvent, SimRect, SimSeed } from "./types"

const LOAD_TIMEOUT_MS = 20_000
const OP_TIMEOUT_MS = 30_000

export function createAppBridge(iframe: HTMLIFrameElement, isDark: () => boolean = () => document.documentElement.classList.contains("dark")): AppBridge {
  let next = 1
  const waiting = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>()
  let ready: (() => void) | null = null

  window.addEventListener("message", (e: MessageEvent) => {
    if (e.source !== iframe.contentWindow || !e.data || typeof e.data.sim !== "string") return
    if (e.data.sim === "ready") { ready?.(); ready = null; return }
    const w = waiting.get(e.data.id)
    if (!w) return
    waiting.delete(e.data.id)
    if (e.data.sim === "ok") w.ok(e.data.result)
    else w.fail(new Error(String(e.data.result)))
  })

  const call = <T,>(op: string, args: unknown = {}, ms = OP_TIMEOUT_MS) => new Promise<T>((ok, fail) => {
    const id = next++
    const t = setTimeout(() => { waiting.delete(id); fail(new Error(`the AgentX window did not answer (${op})`)) }, ms)
    waiting.set(id, { ok: (v) => { clearTimeout(t); ok(v as T) }, fail: (e) => { clearTimeout(t); fail(e) } })
    iframe.contentWindow?.postMessage({ sim: "op", id, op, args }, "*")
  })

  /** A fresh page: wait for its "ready". */
  const reload = () => new Promise<void>((ok, fail) => {
    const t = setTimeout(() => fail(new Error("the AgentX window did not start")), LOAD_TIMEOUT_MS)
    ready = () => { clearTimeout(t); ok() }
    const src = iframe.getAttribute("data-src") || iframe.src
    // A new query, not a new hash: only that makes the frame load again.
    iframe.src = src.split(/[?#]/)[0] + "?boot=" + Date.now()
  })

  return {
    async load(hash: string, seed: SimSeed) {
      await reload()
      // The seed goes over as plain JSON (structured clone of plain data).
      await call<void>("load", { hash, seed: JSON.parse(JSON.stringify(seed)), dark: isDark() }, LOAD_TIMEOUT_MS)
    },
    go: (hash) => call<void>("go", { hash }),
    rect: (target) => call<SimRect | null>("rect", { target }),
    click: (target) => call<void>("click", { target }),
    type: (target, text, perCharMs, after) => call<void>("type", { target, text, perCharMs, after }),
    push: (event: SimEvent) => call<void>("push", { event }),
    theme: (dark) => { void call<void>("theme", { dark }).catch(() => {}) },
  }
}
