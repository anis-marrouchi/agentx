import { afterEach, describe, expect, it, vi } from "vitest"
import { watchHash } from "../src/hub/router"

afterEach(() => vi.unstubAllGlobals())

describe("watchHash (#3243)", () => {
  it("reads a hash that moved between the first render and the listener", () => {
    const loc = { hash: "#page=settings&section=channels" }
    const win = new EventTarget()
    vi.stubGlobal("location", loc)
    vi.stubGlobal("window", win)
    let seen = loc.hash // React's first render

    // The old Hub script: replaceState, then its own hashchange. Nobody listens yet.
    loc.hash = "#page=settings-preview&section=channels"
    win.dispatchEvent(new Event("hashchange"))

    const stop = watchHash((h) => { seen = h })
    expect(seen).toBe("#page=settings-preview&section=channels")

    loc.hash = "#page=home"
    win.dispatchEvent(new Event("hashchange"))
    expect(seen).toBe("#page=home")

    stop()
    loc.hash = "#page=live"
    win.dispatchEvent(new Event("hashchange"))
    expect(seen).toBe("#page=home")
  })
})
