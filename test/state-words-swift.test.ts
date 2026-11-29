// The Mac widget's request panel and the Hub side menu say a state with the
// same word, icon and colour from one source (#2101 R11).
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

import { haStateIcon, haStateIconName, haStateWord } from "../src/daemon/ui/pages/hub-agents"
import { STATE_WORDS_SWIFT_PATH, stateOrder, stateWordsSwift } from "../src/daemon/ui/pages/state-words-swift"
import { STATE_ICON } from "../src/hub/shell/menu"

describe("state words shared by the Hub and the Mac widget (#2101 R11)", () => {
  it("StateWords.swift is what pnpm gen:state-words makes from hub-agents.ts", () => {
    const onDisk = readFileSync(join(__dirname, "..", STATE_WORDS_SWIFT_PATH), "utf8")
    expect(onDisk, "run pnpm gen:state-words and commit the file").toBe(stateWordsSwift())
  })

  it("covers every state, in the side menu's group order", () => {
    expect(stateOrder()).toEqual(["needs", "failed", "working", "done", "idle"])
  })

  it("carries the side menu's words and icons into Swift", () => {
    const swift = stateWordsSwift()
    for (const s of stateOrder()) {
      expect(swift).toContain(`case .${s}: return ${JSON.stringify(haStateWord(s))}`)
      expect(swift).toContain(`case .${s}: return ${JSON.stringify(haStateIconName(s))}`)
    }
    expect(swift).toContain('case .working: return "Working"')
    expect(swift).toContain("case .working: return nil") // the spinner is drawn, not a symbol
  })

  it("the React menu, the old Hub menu and the widget use one icon table", () => {
    for (const s of stateOrder()) {
      expect(STATE_ICON[s]).toBe(haStateIconName(s))
      // haStateIcon draws the svg it is given under the same lucide name.
      expect(haStateIcon(s, { [haStateIconName(s)]: "<svg/>" })).toContain("<svg/>")
    }
  })
})
