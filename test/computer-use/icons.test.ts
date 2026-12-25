import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { chooseIcon, ICON_WORDS, iconsMeant, macIcons, type IconGuess } from "../../src/computer-use/icons"

const at = (name: string, confidence: number, x = 0): IconGuess => ({ name, confidence, rect: { x, y: 0, width: 20, height: 20 } })
const meant = (s: string) => [...iconsMeant(s)]

describe("icons with no name (#3806)", () => {
  it("has words for every icon the network can name", () => {
    const list = readFileSync("apps/mac-helper/icon-model/classes.py", "utf8")
    const names = [...list.matchAll(/^\s*"([a-z-]+)":/gm)].map((m) => m[1])
    expect(names.length).toBeGreaterThan(50)
    expect(Object.keys(ICON_WORDS).sort()).toEqual(names.sort())
  })

  it("knows an icon by what people call it", () => {
    expect(meant("the gear icon")).toEqual(["settings"])
    expect(meant("click the star")).toEqual(["star"])
    expect(meant("the menu with three lines")).toEqual(["menu"])
    expect(meant("the source control icon")).toEqual(["branch"])
  })

  it("leaves a request alone when any word is not about an icon", () => {
    for (const s of ["delete account", "Archive all", "star wars", "the icon", "send invoice", "show items in columns", ""]) expect(meant(s), s).toEqual([])
  })

  it("acts on one sure guess only", () => {
    expect(chooseIcon("the star", [at("star", 0.95), at("bell", 0.99, 50)])).toEqual({ found: at("star", 0.95) })
    expect(chooseIcon("the star", [at("star", 0.7)])).toEqual({ ask: [at("star", 0.7)] })
    expect(chooseIcon("the star", [at("star", 0.95), at("star", 0.55, 50)])).toEqual({ ask: [at("star", 0.95), at("star", 0.55, 50)] })
    expect(chooseIcon("the star", [at("star", 0.45), at("bell", 0.99)])).toEqual({ ask: [] })
  })

  it("never presses a sun on its own: it may be a gear", () => {
    expect(chooseIcon("the gear icon", [at("sun", 0.96)])).toEqual({ ask: [at("sun", 0.96)] })
    expect(chooseIcon("the sun", [at("sun", 0.96)])).toEqual({ ask: [at("sun", 0.96)] })
  })

  it("takes the one at the place the person chose", () => {
    const two = [at("star", 0.95), at("star", 0.6, 50)]
    expect(chooseIcon("the star", two, two[1].rect)).toEqual({ found: two[1] })
    expect(chooseIcon("the star", two, { x: 500, y: 0, width: 20, height: 20 })).toEqual({ ask: [] })
  })

  it("tells the helper which apps not to look at, and drops a broken answer", async () => {
    const calls: string[][] = []
    const r = await macIcons(["Vault", "Bank"], async (argv) => {
      calls.push(argv)
      return { error: null, out: { app: "Safari", icons: [{ name: "star", confidence: 0.9, x: 1, y: 2, width: 3, height: 4 }, { name: "bell" }, null] } } as any
    })
    expect(calls).toEqual([["icons", "--refuse", "Vault,Bank"]])
    expect(r).toEqual({ app: "Safari", error: null, icons: [{ name: "star", confidence: 0.9, rect: { x: 1, y: 2, width: 3, height: 4 } }] })
    expect(await macIcons([], async () => ({ error: "old helper", out: {} }) as any)).toEqual({ app: "", icons: [], error: "old helper" })
  })
})
