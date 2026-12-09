// The Hub's toasts (#3225): an incident toast flickered under the pointer and
// its close click gave no clear result. The Toaster keeps the toasts laid out
// the same with or without the pointer (`expand`), and the close button gets a
// larger hit area with hover and pressed states.
import type { ReactElement } from "react"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import type { ToasterProps } from "sonner"
import { Toaster } from "../src/hub/ui/sonner"

const props = (p: ToasterProps = {}) => (Toaster(p) as ReactElement<ToasterProps>).props

describe("Hub Toaster (#3225)", () => {
  it("does not re-stack the toasts on hover", () => {
    expect(props().expand).toBe(true)
  })

  it("hooks the close button's look on the toaster, outside .ax-hub", () => {
    // The toaster renders outside the Hub root, where the Tailwind utilities never reach (#3225).
    expect(props().className).toBe("ax-toaster")
    const css = readFileSync(join(__dirname, "../src/hub/styles.css"), "utf8")
    for (const c of ["width: 24px; height: 24px", "inset: -4px", "background: var(--ax-surface-3)", "background: var(--ax-border)"]) expect(css).toContain(c)
  })

  it("keeps bottom right and lets a caller override", () => {
    expect(props().position).toBe("bottom-right")
    expect(props({ position: "top-center" }).position).toBe("top-center")
  })
})
