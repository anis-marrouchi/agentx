import { readFileSync } from "node:fs"
import { join } from "node:path"
import vm from "node:vm"
import { describe, expect, it } from "vitest"
import { LUMEN_LAYOUT_PATH, lumenLayout } from "../scripts/lumen-layout"
import { layered } from "../src/web/workflow-editor/layout"

describe("the diagram layout Lumen's page shares with the workflow canvas (#3995)", () => {
  const copy = readFileSync(join(process.cwd(), LUMEN_LAYOUT_PATH), "utf8")

  it("is the one of the canvas (run pnpm gen:lumen-layout and commit the file)", () => {
    expect(copy).toBe(lumenLayout(process.cwd()))
  })

  it("places the same boxes in the same places", () => {
    const nodes = ["a", "b", "c", "d"].map((id, i) => ({ id, w: 200 + i * 10, h: 80, ports: 1 }))
    const edges = [["a", "b"], ["a", "c"], ["c", "d"], ["d", "a"]].map(([from, to]) => ({ from, to, port: 0 }))
    const page = vm.runInNewContext(`${copy};LAYERS`) as { layered: typeof layered }
    expect(JSON.parse(JSON.stringify(page.layered(nodes, edges)))).toEqual(layered(nodes, edges))
  })
})
