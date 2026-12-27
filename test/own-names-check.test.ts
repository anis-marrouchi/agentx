import { describe, expect, it } from "vitest"
// @ts-expect-error plain script, no types
import { findNames, readNames, repoSlug } from "../scripts/own-names-check-lib.mjs"

const list = JSON.stringify([
  { pattern: "\\bInitech\\b", why: "a company name" },
  { pattern: "\\bmilton-agent\\b" },
])

describe("own-names check (#3882)", () => {
  it("has nothing to look for when the setting is empty", () => {
    expect(readNames(undefined)).toEqual([])
    expect(readNames("  ")).toEqual([])
  })

  it("fails on a setting it cannot read, and never prints it", () => {
    for (const raw of ["[secret-word", '{"pattern":"secret-word"}', '[{"why":"secret-word"}]', '[{"pattern":"(secret-word"}]']) {
      let message = ""
      try {
        readNames(raw)
      } catch (e) {
        message = (e as Error).message
      }
      expect(message).toMatch(/^OWN_NAMES_FORBIDDEN/)
      expect(message).not.toContain("secret-word")
    }
  })

  it("finds a name in code and in comments, with its line", () => {
    const hits = findNames('const a = 1\n// asked by Initech\nconst to = "milton-agent"\n', readNames(list))
    expect(hits.map((h: { line: number; why: string }) => [h.line, h.why])).toEqual([
      [2, "a company name"],
      [3, "a team's own name"],
    ])
  })

  it("leaves the project's public address alone, not the rest of its line", () => {
    const names = readNames(JSON.stringify([{ pattern: "initech" }]))
    expect(findNames("https://github.com/initech/tool/issues", names, ["initech/tool"])).toEqual([])
    expect(findNames("https://github.com/initech/tool for initech", names, ["initech/tool"])).toHaveLength(1)
  })

  it("reads the address from package.json", () => {
    expect(repoSlug({ repository: { url: "https://github.com/initech/tool.git" } })).toBe("initech/tool")
    expect(repoSlug({ repository: "initech/tool" })).toBe("initech/tool")
    expect(repoSlug({})).toBeUndefined()
  })
})
