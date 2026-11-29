import { describe, expect, it } from "vitest"
import { injectFns } from "../src/daemon/ui/inject"

// Minified functions as two bundle chunks ship them: both chunks named one
// of theirs `Kl` (#2648: numTargetText and outStamp).
const fn = (src: string): Function => new Function(`return (${src})`)()

describe("injectFns with one minified name in two chunks (#2648)", () => {
  it("a sibling's call finds its own group's function, not the later one", () => {
    const page = injectFns({ numTargetText: fn("function Kl(t){return 'target ' + t}"), numRowHtml: fn("function Yl(t){return Kl(t)}") }) +
      injectFns({ outStamp: fn("function Kl(s){return s.indexOf('x')}") }) +
      "return [numRowHtml(5), outStamp('ax')]"
    const g: Record<string, unknown> = {}
    expect(new Function("globalThis", page)(g)).toEqual(["target 5", 1])
  })

  it("keeps the readable and the minified names global, and the data", () => {
    const icon = fn("function Fe(){return Fe.svg.a}")
    ;(icon as unknown as { svg: unknown }).svg = { a: "<svg/>" }
    const g: Record<string, any> = {}
    new Function("globalThis", injectFns({ wflIcon: icon }))(g)
    expect(g.wflIcon()).toBe("<svg/>")
    expect(g.Fe).toBe(g.wflIcon)
  })
})
