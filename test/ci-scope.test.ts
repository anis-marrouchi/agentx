import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { parse } from "yaml"
// @ts-expect-error — plain .mjs script, no type declarations
import { needsFullRun, parseChanges, readsLightFiles } from "../scripts/ci-scope.mjs"

const changed = (...paths: string[]) => paths.map((path) => ({ status: "M", path }))
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8")

describe("needsFullRun (#2227)", () => {
  it("is false for pages, pictures and the apps", () => {
    expect(needsFullRun(changed("docs/dashboard/voice.md", "docs/public/screenshots/voice/a.png", "README.md"))).toBe(false)
    expect(needsFullRun(changed("apps/mac-helper/Sources/AgentXHelper/main.swift", "docs/dashboard/voice.md"))).toBe(false)
  })

  it.each([
    "src/daemon/index.ts", "test/a.test.ts", "scripts/ci-scope.mjs", ".github/workflows/ci.yml", "pnpm-lock.yaml",
    "skills/wiki/SKILL.md", "docs/.vitepress/theme/sim/player.ts", "docs/.scripts/diagrams/kit.mjs", "new-folder/x.md",
  ])("is true when %s is among the files", (path) => {
    expect(needsFullRun(changed("docs/index.md", path))).toBe(true)
  })

  it("is true for a release PR, whose run release.yml counts as the test run", () => {
    expect(needsFullRun(changed(".release-please-manifest.json", "CHANGELOG.md", "package.json"))).toBe(true)
  })

  it("is true for a deleted file, a file moved out of src, and an empty diff", () => {
    expect(needsFullRun(parseChanges("D\0apps/mac-voice/build.sh\0"))).toBe(true)
    expect(needsFullRun(parseChanges("D\0src/a.md\0A\0docs/a.md\0"))).toBe(true)
    expect(needsFullRun(parseChanges(""))).toBe(true)
  })
})

describe("readsLightFiles", () => {
  // Three ways a test reaches these files: by path, through a script, through a constant.
  it.each(["test/docs-story.test.ts", "test/app-icon.test.ts", "test/state-words-swift.test.ts"])("picks %s", (path) => {
    expect(readsLightFiles(read(path))).toBe(true)
  })

  it("leaves out a test that names none of them", () => {
    expect(readsLightFiles('import { a } from "../src/a"')).toBe(false)
  })
})

describe("ci.yml", () => {
  const { jobs } = parse(read(".github/workflows/ci.yml"))

  it("always reports the required check, and gates only the heavy parts", () => {
    expect(jobs.test.if).toBe("${{ always() }}")
    expect(jobs.test.needs).toEqual(["scope", "unit", "build"])
    for (const heavy of ["unit", "build"]) expect(jobs[heavy].if).toBe("needs.scope.outputs.full == 'true'")
  })
})
