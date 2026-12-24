// The second try at a short command, on Apple's on-device model (#3802):
// what is asked, what may be picked, and that every failure is "none".
import { mkdtempSync, rmSync } from "fs"
import { createServer, type Server } from "http"
import { tmpdir } from "os"
import { join } from "path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AppleModel, askable, asPhrase, pickRequest, PHRASES } from "../src/voice/apple-model"
import { careful, instantCommand } from "../src/voice/instant"
import { modelReady } from "../src/native/macos/language-model"

const app = (n: string) => ({ safari: "Safari", notes: "Notes" } as Record<string, string>)[n.toLowerCase()] ?? null
const cleanups: Array<() => void> = []
afterEach(() => { for (const c of cleanups.splice(0)) c() })

/** A stand-in for `fm serve`; `answer` gives the reply's text, null never replies. */
async function serve(answer: (words: string, n: number) => string | null | { status: number }, timeoutMs = 200) {
  const dir = mkdtempSync(join(tmpdir(), "am-")), socketPath = join(dir, "s")
  const asked: any[] = []
  const server: Server = createServer((req, res) => {
    let b = ""
    req.on("data", (d) => { b += d }).on("end", () => {
      const body = JSON.parse(b)
      asked.push(body)
      const a = answer(body.messages.at(-1).content, asked.length)
      if (a === null) return
      if (typeof a !== "string") { res.statusCode = a.status; res.end("low memory"); return }
      res.end(JSON.stringify({ choices: [{ message: { content: a } }] }))
    })
  })
  await new Promise<void>((r) => server.listen(socketPath, r))
  const logs: string[] = []
  const model = new AppleModel({ socketPath, app, timeoutMs, log: (l) => logs.push(l) })
  cleanups.push(() => { model.close(); server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }) })
  return { model, asked, logs, ready: () => vi.waitFor(() => expect(logs.join()).toMatch(/ready in|not used/)) }
}
const pick = (p: string) => JSON.stringify({ pick: p })

describe("#3802 what the model may pick", () => {
  it("only phrases the rules read, none that types, clicks, closes, stops or changes content", () => {
    for (const p of Object.keys(PHRASES)) {
      const c = instantCommand(p, app)
      expect(c, p).not.toBeNull()
      expect(careful(c!), p).toBe(false)
      expect(["key", "scroll", "window"], p).toContain(c!.kind)
      if (c!.kind === "key") expect(["cmd+x", "cmd+v", "cmd+z", "cmd+w", "cmd+q", "cmd+r"], p).not.toContain(c!.keys)
    }
  })

  it("asks the on-device model only, never Apple's cloud one", () => {
    expect(pickRequest("move the page lower", app).body.model).toBe("system")
  })

  it("offers an app only when the words name it and ask for it", () => {
    expect(pickRequest("bring safari to the front", app).choices).toContain("open Safari")
    expect(pickRequest("bring the browser to the front", app).choices.join()).not.toContain("open ")
    expect(pickRequest("check the notes from Friday", app).choices.join()).not.toContain("open ")
  })

  it("offers a tab, page or window move only when the words name one", () => {
    expect(pickRequest("next slide", app).choices).not.toContain("next tab")
    expect(pickRequest("the tab on the right", app).choices).toContain("next tab")
  })

  it.each([
    ["take me lower please", ["bottom of the page", "zoom in", "zoom out"]],
    ["bring the page up a notch", ["zoom in", "zoom out", "top of the page"]],
    ["go higher on the page", ["top of the page"]],
    ["let's go over the tab we owe at the cafe", ["previous tab", "next tab", "first tab", "new tab"]],
    ["صغّر النافذة", ["zoom in", "zoom out"]],
  ])("does not offer what no word of %j asks for", (words, not) => {
    const { choices } = pickRequest(words, app)
    for (const n of not) expect(choices).not.toContain(n)
    expect(choices).toEqual(expect.arrayContaining(["scroll down", "scroll up"]))
  })

  it("does not offer a scroll for something to open", () => {
    expect(pickRequest("ouvre-moi le calendrier", app).choices).toEqual([])
    expect(pickRequest("open another tab", app).choices).toEqual(["new tab"])
  })

  it.each([
    ["take me all the way back up to the top", "top of the page"], ["show me the very end of this", "bottom of the page"],
    ["remonte tout en haut", "top of the page"], ["make the text larger", "zoom in"], ["agrandis un peu la page", "zoom in"],
    ["كبّر الصفحة شوي", "zoom in"], ["the tab before this one", "previous tab"], ["give me another tab", "new tab"],
  ])("still offers it when the words say it: %j", (words, want) => { expect(pickRequest(words, app).choices).toContain(want) })

  it("reads the amount off the words, and refuses a pick that is not on the list", () => {
    const { choices } = pickRequest("move the page a bit lower", app)
    expect(asPhrase("scroll down", "move the page a bit lower", choices, app)).toBe("scroll down a little")
    expect(asPhrase("scroll down", "move the page lower", choices, app)).toBe("scroll down")
    expect(asPhrase("other action", "x", choices, app)).toBeNull()
    expect(asPhrase("close the window", "x", choices, app)).toBeNull()
    expect(asPhrase(undefined, "x", choices, app)).toBeNull()
  })

  it.each([
    "how do I scroll with two fingers?", "don't move the page lower", "she said go lower on the page",
    "the top floor is still empty", "move lower and open the second link", "highlight this whole line",
    "close that page", "copy this, switch to Mail, paste", "lower", "comment descendre dans la page ?", "لا تنزل الصفحة",
    "I would like you to look at all of the pages lower down and write me a report",
    "leave this window as it is", "laisse la page comme ça", "exit full screen", "sors du plein écran",
  ])("never asks about %j", (w) => { expect(askable(w)).toBeNull() })

  it.each(["move the page lower", "Can you take me further down?", "No, move the page higher.", "descends un peu plus la page"])("asks about %j", (w) => {
    expect(askable(w)).not.toBeNull()
  })
})

describe("#3802 the call", () => {
  it("gives the phrase picked, and null for talk", async () => {
    const t = await serve((w) => pick(/lower/.test(w) ? "scroll down" : "talk"))
    await t.ready()
    expect(await t.model.pick("Move the page lower.")).toBe("scroll down")
    expect(await t.model.pick("lovely weather today")).toBeNull()
  })

  it("does not wait while the model still loads", async () => {
    const t = await serve(() => null)
    expect(await t.model.pick("move the page lower")).toBeNull()
  })

  it.each<[string, string | null | { status: number }]>([
    ["no answer in time", null], ["an error such as low memory", { status: 500 }], ["a broken reply", "{"], ["a phrase not on the list", pick("empty the trash")],
  ])("%s is none", async (_n, bad) => {
    const t = await serve((_w, n) => n === 1 ? pick("scroll down") : bad, 60)
    await t.ready()
    expect(await t.model.pick("move the page lower")).toBeNull()
  })

  it("is not used when the model cannot load, and not after the talk", async () => {
    const t = await serve(() => ({ status: 503 }))
    await t.ready()
    expect(await t.model.pick("move the page lower")).toBeNull()
    expect(t.asked).toHaveLength(1)
    t.model.close()
    expect(await t.model.pick("move the page lower")).toBeNull()
  })

  it("never writes the person's words to the log", async () => {
    const t = await serve(() => pick("scroll down"))
    await t.ready()
    await t.model.pick("move the secret page lower")
    expect(t.logs.join()).not.toContain("secret")
  })
})

describe("#3802 whether this Mac has the model", () => {
  it("reads the system line of `fm models`, whatever the cloud model says", () => {
    expect(modelReady("✓ system (AFM 3 Core)\n✗ pcc (not available)\n")).toBe(true)
    expect(modelReady("✗ system (Apple Intelligence is off)\n✓ pcc\n")).toBe(false)
    expect(modelReady("")).toBe(false)
  })
})
