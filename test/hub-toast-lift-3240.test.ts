// The Hub's toasts covered the chat box's Send button (#3240): an incident
// toast never times out, so Send stayed covered until it was closed. The
// toasts now stand above a chat box docked under them.
import type { ReactElement } from "react"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import type { ToasterProps } from "sonner"
import { Toaster } from "../src/hub/ui/sonner"
import { LIFT_VAR, toastLift } from "../src/hub/ui/toast-lift"

const box = (top: number, bottom: number, left = 200, right = 1240) => ({ top, bottom, left, right })

describe("toasts above the chat box (#3240)", () => {
  it("lifts the toasts by the docked chat box's height", () => {
    // 1280 x 800 desktop, the shell's composer along the bottom.
    expect(toastLift([box(660, 800)], 1280, 800)).toBe(140)
  })

  it("leaves the toasts down when nothing sits under them", () => {
    expect(toastLift([], 1280, 800)).toBe(0)
    // A chat box at the top of the page (the Feed's).
    expect(toastLift([box(80, 200)], 1280, 800)).toBe(0)
    // Hidden, or scrolled out of sight.
    expect(toastLift([box(0, 0)], 1280, 800)).toBe(0)
    expect(toastLift([box(900, 1040)], 1280, 800)).toBe(0)
    // A centred box that stops short of the toasts' lane on a wide screen.
    expect(toastLift([box(660, 800, 400, 880)], 1280, 800)).toBe(0)
  })

  it("on a phone the toasts span the width, so any docked box lifts them", () => {
    expect(toastLift([box(700, 844, 0, 200)], 390, 844)).toBe(144)
  })

  it("takes the tallest box and never more than half the screen", () => {
    expect(toastLift([box(700, 800), box(600, 800)], 1280, 800)).toBe(200)
    expect(toastLift([box(100, 800)], 1280, 800)).toBe(400)
  })

  it("adds the lift to Sonner's own bottom offset", () => {
    const p = (Toaster({}) as ReactElement<ToasterProps>).props
    expect(p.offset).toEqual({ bottom: `calc(24px + var(${LIFT_VAR}, 0px))` })
    expect(p.mobileOffset).toEqual({ bottom: `calc(16px + var(${LIFT_VAR}, 0px))` })
  })

  it("marks every chat box with a Send button", () => {
    const read = (f: string) => readFileSync(join(__dirname, "../src", f), "utf8")
    expect(read("hub/shell/Composer.tsx")).toContain('data-shell="composer" data-toast-clear')
    expect(read("hub/feed/FeedPage.tsx")).toContain("data-toast-clear")
    expect(read("daemon/ui/pages/wall-chat-input.client.ts")).toContain('id="${P}-comp" data-toast-clear')
  })
})
