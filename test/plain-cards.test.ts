// #2499 part 3: a card makes sense on its own (mock M4).
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { cardRuleBreak, plainCardBreak, pointerWords } from "../src/approvals/screen-gate"
import { createCard } from "../src/approvals/cards"
import { countPlainRefusal, readPlainRefusals } from "../src/approvals/plain-count"

const NOW = Date.parse("2026-12-04T20:00:00Z")
const card = (ask: string, choices?: string[]) => ({ title: "Start the next jobs on the site", ask, recommend: "Yes, it is ready.", if_silent: "keep", ...(choices ? { choices } : {}) })

describe("the plain-card check", () => {
  it("refuses the card Anis could not read, with the words it used", () => {
    const r = cardRuleBreak(card("Do you want items 3, 6, 7 and 8 started after 1 and 2, in the order the issue gives?"))
    expect(r).toContain("points at something the owner must look up")
    expect(r).toContain('"items 3, 6, 7 and 8"')
    expect(r).toContain('"the issue"')
  })
  it("refuses references and pointer words in the question", () => {
    for (const ask of ["Merge #412 now?", "Open https://x.test/a and approve?", "Go with option B?", "Run step 4 tonight?", "Ship what the PR does?", "Agree with the plan as discussed?", "Use the list above?"]) {
      expect(plainCardBreak(card(ask)), ask).not.toBeNull()
    }
  })
  it("refuses a choice that is only a letter or a number, or points elsewhere", () => {
    expect(plainCardBreak(card("Which day for the digest?", ["A", "B"]))).toContain('choice "A" is only a letter or a number')
    expect(plainCardBreak(card("Which day for the digest?", ["1)", "2)"]))).toContain("only a letter or a number")
    expect(plainCardBreak(card("Which day for the digest?", ["Monday", "As in option B"]))).toContain('"option B"')
  })
  it("passes plain words, numbers that are amounts, and ordinary language", () => {
    for (const [ask, choices] of [
      ["Pay the hosting invoice of 1250 TND today?", undefined],
      ["Which day for the weekly digest?", ["Monday 08:00", "Friday 16:00"]],
      ["Keep the backup check at one step a day?", undefined],
      ["Raise the alert when usage is above 80%?", undefined],
      ["Send the March summary to the team now?", ["Yes, send it", "Wait until Monday"]],
    ] as const) {
      expect(plainCardBreak(card(ask, choices as string[] | undefined)), ask).toBeNull()
    }
  })
  it("leaves daemon-raised cards to their own tests, and holds a request's card to it", () => {
    expect(plainCardBreak({ ...card("Approve merging a/b#7?"), origin: { kind: "merge-policy" } })).toBeNull()
    expect(plainCardBreak({ ...card("Start step 4 next?"), origin: { kind: "request" } })).not.toBeNull()
  })
  it("names each word once", () => {
    expect(pointerWords("Merge #4 and #4 after step 2")).toEqual(["#4", "step 2"])
  })
})

describe("cards refused for not being plain", () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "plain-")) })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  it("are refused when written and counted per agent and day", () => {
    const input = { ...card("Go with option B?"), raised_by: "writer" }
    const r = createCard(root, input, { now: NOW })
    expect(r).toMatchObject({ ok: false })
    expect(!r.ok && r.error).toContain('"option B"')
    createCard(root, input, { now: NOW })
    expect(readPlainRefusals(root)).toEqual({ "2026-12-04": { writer: 2 } })
  })
  it("other refusals are not counted, and a plain card is saved", () => {
    expect(createCard(root, { ...card("One? Two?"), raised_by: "writer" }, { now: NOW }).ok).toBe(false)
    expect(createCard(root, { ...card("Send the March summary now?"), raised_by: "writer" }, { now: NOW }).ok).toBe(true)
    expect(readPlainRefusals(root)).toEqual({})
  })
  it("keeps 30 days", () => {
    countPlainRefusal(root, "writer", NOW - 40 * 86_400_000)
    countPlainRefusal(root, "writer", NOW)
    expect(Object.keys(readPlainRefusals(root))).toEqual(["2026-12-04"])
  })
})
