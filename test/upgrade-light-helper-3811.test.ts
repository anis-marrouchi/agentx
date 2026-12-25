import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { dirname, join } from "path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { carryLightHelper } from "../src/daemon/upgrade-helper"

const BIN = `bin/mcp-helper/${process.platform}-${process.arch}/agentx-mcp-helper`
let root: string
let lines: string[]
const at = (dir: string, file: string) => join(root, dir, file)
const put = (dir: string, file: string, text: string, mode = 0o644) => {
  mkdirSync(dirname(at(dir, file)), { recursive: true })
  writeFileSync(at(dir, file), text, { mode })
}
const release = (dir: string, source = "v1") => {
  for (const f of ["src/main.rs", "Cargo.toml", "Cargo.lock"]) put(dir, `apps/mcp-helper/${f}`, source)
}
const carry = () => carryLightHelper(join(root, "old"), join(root, "new"), (s) => lines.push(s))

beforeEach(() => { root = mkdtempSync(join(tmpdir(), "ax-helper-")); lines = []; release("old"); release("new") })
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe("the light helper across an upgrade (#3811)", () => {
  it("is copied, executable, when the helper source is the same", () => {
    put("old", BIN, "helper", 0o755)
    expect(carry()).toBeNull()
    expect(readFileSync(at("new", BIN), "utf8")).toBe("helper")
    expect(statSync(at("new", BIN)).mode & 0o111).toBe(0o111)
    expect(lines).toHaveLength(1)
  })

  it("is not copied when the helper source changed, and says so", () => {
    put("old", BIN, "helper", 0o755)
    release("new", "v2")
    expect(carry()).toContain("NOT carried over")
    expect(() => statSync(at("new", BIN))).toThrow()
  })

  it("leaves the new release's own helper alone", () => {
    put("old", BIN, "helper", 0o755)
    put("new", BIN, "shipped", 0o755)
    expect(carry()).toBeNull()
    expect(readFileSync(at("new", BIN), "utf8")).toBe("shipped")
  })

  it("says nothing when the old release had none", () => {
    expect(carry()).toBeNull()
    expect(lines).toEqual([])
  })
})
