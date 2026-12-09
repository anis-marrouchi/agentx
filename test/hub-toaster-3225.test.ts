// The Hub's toasts (#3225): an incident toast flickered under the pointer and
// its close click gave no clear result. The Toaster keeps the toasts laid out
// the same with or without the pointer (`expand`), and the close button gets a
// larger hit area with hover and pressed states.
import type { ReactElement } from "react"
import { describe, expect, it } from "vitest"
import type { ToasterProps } from "sonner"
import { Toaster } from "../src/hub/ui/sonner"

const props = (p: ToasterProps = {}) => (Toaster(p) as ReactElement<ToasterProps>).props

describe("Hub Toaster (#3225)", () => {
  it("does not re-stack the toasts on hover", () => {
    expect(props().expand).toBe(true)
  })

  it("gives the close button a hit area and hover/pressed states", () => {
    const close = props().toastOptions?.classNames?.closeButton ?? ""
    for (const c of ["size-6!", "hover:bg-accent!", "active:bg-border!", "after:-inset-1"]) expect(close).toContain(c)
  })

  it("keeps bottom right and lets a caller override", () => {
    expect(props().position).toBe("bottom-right")
    expect(props({ position: "top-center" }).position).toBe("top-center")
  })
})
