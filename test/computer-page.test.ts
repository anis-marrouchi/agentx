import { describe, it, expect } from "vitest"
import { describeComputer, handleComputer, CARRY_LEAD_MS, type ComputerDeps } from "../src/daemon/computer-api"
import { cdpFront, pageArgs, pageExpression, PAGE_SCRIPT, type PageArgs, type PageDeps, type PageResult } from "../src/computer-use/page-dom"
import type { Presence } from "../src/voice/presence"

describe("page args (#3027)", () => {
  it("takes annotate, carry and restore with words, never code", () => {
    expect(pageArgs({ do: "eval", target: "x" })).toEqual({ error: "page: do is one of annotate, carry, restore" })
    expect(pageArgs({ do: "annotate" })).toMatchObject({ error: expect.stringContaining("target") })
    expect(pageArgs({ do: "annotate", target: "Pinned", seconds: 0 })).toMatchObject({ error: expect.stringContaining("seconds") })
    expect(pageArgs({ do: "annotate", target: "Pinned", seconds: 601 })).toMatchObject({ error: expect.stringContaining("seconds") })
    expect(pageArgs({ do: "carry", target: "Pinned" })).toMatchObject({ error: expect.stringContaining("to") })
    expect(pageArgs({ do: "annotate", target: " Pinned ", text: "Here", color: "red" }))
      .toEqual({ verb: "annotate", target: "Pinned", seconds: 60, color: "#1A56C4", label: "Here" })
    expect(pageArgs({ do: "carry", target: "Pinned", to: "Footer", seconds: 20 }))
      .toEqual({ verb: "carry", target: "Pinned", to: "Footer", seconds: 20, color: "#1A56C4", ms: 900 })
    expect(pageArgs({ do: "restore", target: "ignored" })).toEqual({ verb: "restore" })
  })

  it("passes the words as JSON data, so they cannot become code", () => {
    const e = pageExpression({ verb: "annotate", target: "\"); fetch(\"x", seconds: 5, color: "#000000" })
    expect(e.startsWith(PAGE_SCRIPT)).toBe(true)
    expect(e.slice(PAGE_SCRIPT.length)).toBe(`(${JSON.stringify({ verb: "annotate", target: "\"); fetch(\"x", seconds: 5, color: "#000000" })})`)
  })

  it("the page script never clicks, submits, sends, stores or reads values", () => {
    for (const bad of ["click", "submit", "fetch", "XMLHttpRequest", "sendBeacon", "WebSocket", "localStorage", "sessionStorage",
      "cookie", "indexedDB", ".value", "dispatchEvent", "location", "eval(", "Function(", "innerHTML", "open("]) {
      expect(PAGE_SCRIPT, bad).not.toContain(bad)
    }
  })
})

// A small stand-in for the page: just what the script touches.
function fakePage() {
  const timers: Array<() => void> = []
  const mk = (tag: string, text: string, rect: { left: number; top: number; width: number; height: number }, style: string | null = null) => {
    const attrs = new Map<string, string>(style === null ? [] : [["style", style]])
    return {
      tagName: tag, innerText: text, style: {} as Record<string, string>, children: [] as unknown[], removed: false,
      getAttribute: (k: string) => attrs.get(k) ?? null,
      setAttribute: (k: string, v: string) => { attrs.set(k, v) },
      removeAttribute: (k: string) => { attrs.delete(k) },
      closest: () => null,
      getBoundingClientRect: () => ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height }),
      scrollIntoView() {},
      appendChild(c: unknown) { this.children.push(c) },
      remove() { this.removed = true },
    }
  }
  const card = mk("DIV", "Pinned repositories", { left: 100, top: 200, width: 300, height: 80 }, "color: red")
  const foot = mk("FOOTER", "Footer", { left: 100, top: 600, width: 300, height: 40 })
  const added: Array<ReturnType<typeof mk>> = []
  const document = {
    body: { querySelectorAll: () => [card, foot] },
    documentElement: { appendChild: (m: ReturnType<typeof mk>) => added.push(m) },
    createElement: (tag: string) => mk(tag.toUpperCase(), "", { left: 0, top: 0, width: 0, height: 0 }),
  }
  const window: Record<string, unknown> = { outerHeight: 900, innerHeight: 800, innerWidth: 1200, screenX: 10, screenY: 20, scrollX: 0, scrollY: 0 }
  const run = (args: PageArgs): PageResult => new Function("window", "document", "getComputedStyle", "setTimeout", "clearTimeout",
    `return ${pageExpression(args)}`)(window, document, () => ({ position: "static" }), (f: () => void) => timers.push(f), () => {})
  return { run, card, foot, added, timers }
}

describe("page script (#3027)", () => {
  it("outlines a real element and answers its place in screen points", () => {
    const p = fakePage()
    const r = p.run({ verb: "annotate", target: "pinned", label: "Here", seconds: 5, color: "#1A56C4" })
    expect(r).toEqual({ ok: true, label: "Pinned repositories", from: { x: 110, y: 320, width: 300, height: 80 } })
    expect(p.added).toHaveLength(1)
    expect(p.added[0].getAttribute("data-agentx-mark")).toBe("")
  })

  it("carries the element to the words given, then restore puts every change back", () => {
    const p = fakePage()
    const r = p.run({ verb: "carry", target: "Pinned", to: "Footer", seconds: 5, color: "#1A56C4", ms: 900 })
    expect(r).toMatchObject({ ok: true, from: { x: 110, y: 320 }, to: { x: 110, y: 700 } })
    expect(p.card.style.transform).toBe("translate(0px,380px) scale(1.04)")
    expect(p.card.style.pointerEvents).toBe("none")
    p.run({ verb: "annotate", target: "Footer", seconds: 5, color: "#1A56C4" })
    expect(p.run({ verb: "restore" })).toEqual({ ok: true, undone: 2 })
    expect(p.card.getAttribute("style")).toBe("color: red")
    expect(p.added[0].removed).toBe(true)
  })

  it("undoes everything by itself after seconds, and says when nothing reads the words", () => {
    const p = fakePage()
    p.run({ verb: "carry", target: "Pinned", toRect: { x: 10, y: 120, width: 0, height: 0 }, seconds: 5, color: "#1A56C4", ms: 900 })
    p.timers.at(-1)!()
    expect(p.card.getAttribute("style")).toBe("color: red")
    expect(p.run({ verb: "annotate", target: "nope", seconds: 5, color: "#1A56C4" })).toEqual({ ok: false, error: "Nothing on the page reads \"nope\"." })
  })

  it("a carry with a lead starts moving only after it", () => {
    const p = fakePage()
    p.run({ verb: "carry", target: "Pinned", to: "Footer", seconds: 5, color: "#1A56C4", ms: 900, lead: 400 })
    expect(p.card.style.transform).toBeUndefined()
    p.timers[0]()
    expect(p.card.style.transform).toBe("translate(0px,380px) scale(1.04)")
  })
})

describe("POST /computer page (#3027)", () => {
  const TAB = { id: "1", url: "https://github.com/anis-marrouchi", title: "GitHub", ws: "ws://x" }
  function setup(page?: Partial<PageDeps>, answer: PageResult = { ok: true, label: "Pinned", from: { x: 1, y: 2, width: 3, height: 4 } }) {
    const moves: string[] = []
    const runs: PageArgs[] = []
    const pointer: Presence = { moveTo: (r) => moves.push(`move ${r.x},${r.y}`), say: (t) => moves.push(`say ${t}`), clear() {}, park() {}, close() {} }
    const deps: ComputerDeps = {
      isRunningTurn: () => true, allowActions: () => false, floorHeldByOther: () => null, pointer: () => pointer,
      read: async () => { throw new Error("no read") }, scroll: async () => null, open: async () => ({ opened: null, error: null }),
      press: async () => ({ error: null }), log() {}, now: () => 0,
      sleep: async (ms) => { moves.push(`wait ${ms}`) },
      ...(page === undefined ? {} : { page: { front: async () => TAB, run: async (_t, a) => { runs.push(a); return answer }, ...page } }),
    }
    return { call: (b: Record<string, unknown>) => handleComputer(deps, "POST", { agentId: "coder-agent", action: "page", ...b }), moves, runs }
  }

  it("is refused where there is no agent Chrome, with the way out", async () => {
    expect((await setup().call({ do: "annotate", target: "x" })).status).toBe(501)
    const r = await setup({ front: async () => null }).call({ do: "annotate", target: "x" })
    expect(r.status).toBe(503)
    expect((r.body as any).error).toContain("agent Chrome")
  })

  it("annotate works without allowed actions and moves the drawn cursor onto it", async () => {
    const s = setup({})
    const r = await s.call({ do: "annotate", target: "Pinned", text: "Your pins" })
    expect(r.status).toBe(200)
    expect(s.moves).toEqual(["move 1,2", "say Your pins"])
    expect(describeComputer(r.body, 200)).toContain("Outlined \"Pinned\" at 1,2 3x4 on https://github.com/anis-marrouchi")
  })

  it("carry glides the cursor onto it first, then both travel together", async () => {
    const s = setup({}, { ok: true, label: "Pinned", from: { x: 1, y: 2, width: 3, height: 4 }, to: { x: 1, y: 500, width: 3, height: 4 } })
    const r = await s.call({ do: "carry", target: "Pinned", to: "Footer" })
    expect(r.status).toBe(200)
    expect(s.runs[0]).toMatchObject({ verb: "carry", lead: CARRY_LEAD_MS })
    expect(s.moves).toEqual(["move 1,2", `wait ${CARRY_LEAD_MS}`, "move 1,500"])
  })

  it("restore leaves the cursor alone; a miss is a 404", async () => {
    const s = setup({}, { ok: true, undone: 3 })
    const r = await s.call({ do: "restore" })
    expect(s.moves).toEqual([])
    expect(describeComputer(r.body, 200)).toContain("3 changes undone")
    expect((await setup({}, { ok: false, error: "Nothing on the page reads \"x\"." }).call({ do: "annotate", target: "x" })).status).toBe(404)
    expect((await setup({}).call({ do: "eval" })).status).toBe(400)
  })
})

describe("cdpFront (#3027)", () => {
  it("takes the first web page, skipping Chrome's own pages", async () => {
    const list = [
      { type: "page", url: "chrome://newtab/", webSocketDebuggerUrl: "ws://a" },
      { type: "service_worker", url: "https://x", webSocketDebuggerUrl: "ws://b" },
      { id: "7", type: "page", url: "https://github.com/", title: "GitHub", webSocketDebuggerUrl: "ws://c" },
    ]
    const f = (async () => new Response(JSON.stringify(list))) as unknown as typeof fetch
    expect(await cdpFront(9222, f)).toEqual({ id: "7", url: "https://github.com/", title: "GitHub", ws: "ws://c" })
    const down = (async () => { throw new Error("ECONNREFUSED") }) as unknown as typeof fetch
    expect(await cdpFront(9222, down)).toBeNull()
  })
})
