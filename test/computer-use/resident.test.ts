import { describe, it, expect, afterEach } from "vitest"
import { spawn } from "child_process"
import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { NO_SERVE_VERB, ResidentHelper, SERVED } from "../../src/computer-use/resident"
import type { HelperReply } from "../../src/computer-use/act"

// #3626: key, click and point go through one warm helper. A fake helper in
// Node speaks the same lines as `agentx-mac-helper serve`.

const dirs: string[] = []
const helpers: ResidentHelper[] = []
afterEach(() => { for (const h of helpers.splice(0)) h.close(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

/** mode: "serve" answers each line; "old" refuses the verb like a helper
 *  without serve; "die" is ready, then leaves on the first line; "keys"
 *  serves key, click and point only, like a helper from before #3635. */
function fake(mode: "serve" | "old" | "die" | "keys") {
  const dir = mkdtempSync(join(tmpdir(), "resident-"))
  dirs.push(dir)
  const script = join(dir, "helper.js")
  writeFileSync(script, `
    const mode = ${JSON.stringify(mode)}
    if (mode === "old") { process.stdout.write(JSON.stringify({ ok: false, error: "unknown verb: serve" }) + "\\n"); process.exit(1) }
    process.stdout.write('{"event":"ready"}\\n')
    let buf = ""
    process.stdin.on("data", (d) => {
      buf += d; const lines = buf.split("\\n"); buf = lines.pop()
      for (const l of lines) {
        const { id, argv } = JSON.parse(l)
        if (mode === "die") process.exit(3)
        if (mode === "keys" && !["key", "click", "point"].includes(argv[0])) {
          process.stdout.write(JSON.stringify({ ok: false, error: 'serve answers key, click, point and window; run "' + argv[0] + '" on its own', id }) + "\\n")
          continue
        }
        if (argv.includes("--test-hang")) continue
        if (argv.includes("test-die")) process.exit(3)
        if (argv.includes("test-released")) process.stdout.write('{"event":"released","why":"another app came to the front"}\\n')
        const reply = argv[0] === "click" && argv.includes("--refuse") ? { ok: false, error: "nothing to click there" } : { ok: true, verb: argv[0], changed: true }
        process.stdout.write(JSON.stringify({ ...reply, id }) + "\\n")
      }
    })
    process.stdin.on("end", () => process.exit(0))
  `)
  const spawned: string[][] = []
  const oneShots: string[][] = []
  const h = new ResidentHelper(
    process.execPath,
    async (argv): Promise<HelperReply> => { oneShots.push(argv); return { error: null, out: { ok: true, oneShot: argv[0] } } },
    (path, argv) => { spawned.push(argv); return spawn(path, [script, ...argv]) as never },
    () => {},
  )
  helpers.push(h)
  return { h, spawned, oneShots }
}

describe("resident helper (#3626)", () => {
  it("serves key, click and point from one process, in order", async () => {
    const { h, spawned, oneShots } = fake("serve")
    const replies = await Promise.all([h.call(["key", "--name", "f19", "--check"]), h.call(["click", "--settle", "0.1"]), h.call(["point", "--x", "1"])])
    expect(replies.map((r) => r.out.verb)).toEqual(["key", "click", "point"])
    expect(replies.every((r) => r.error === null && r.out.changed === true && !("id" in r.out))).toBe(true)
    expect(spawned).toEqual([["serve", "--parent", String(process.pid), "--idle", "600"]])
    expect(oneShots).toEqual([])
  })

  it("serves the tree read and scroll too (#3635)", async () => {
    const { h, oneShots } = fake("serve")
    const [read, scroll] = await Promise.all([h.call(["read", "--max", "400"]), h.call(["scroll", "--dx", "0", "--dy", "-120"])])
    expect([read.out.verb, scroll.out.verb]).toEqual(["read", "scroll"])
    expect(oneShots).toEqual([])
  })

  it("runs a verb an older serve refuses on its own, that call and after (#3635)", async () => {
    const { h, spawned, oneShots } = fake("keys")
    expect(await h.call(["read", "--max", "400"])).toMatchObject({ error: null, out: { oneShot: "read" } })
    expect(await h.call(["read", "--max", "400"])).toMatchObject({ out: { oneShot: "read" } })
    expect(await h.call(["key", "--name", "f19"])).toMatchObject({ error: null, out: { verb: "key" } })
    expect(oneShots.map((a) => a[0])).toEqual(["read", "read"])
    expect(spawned.length).toBe(1)
  })

  it("glide and front never start a process of their own (#3633)", async () => {
    const served = fake("serve")
    expect(await served.h.call(["glide", "--dy", "-320"])).toMatchObject({ error: null, out: { verb: "glide" } })
    for (const mode of ["keys", "old"] as const) {
      const { h, oneShots } = fake(mode)
      expect((await h.call(["glide", "--dy", "-320"])).error).toBe(NO_SERVE_VERB)
      expect((await h.call(["front"])).error).toBe(NO_SERVE_VERB)
      expect((await h.call(["held", "--do", "down", "--keys", "w"])).error).toBe(NO_SERVE_VERB)
      expect(oneShots).toEqual([])
    }
  })

  it("tells when the helper let go by itself, and when it died (#3718)", async () => {
    const { h } = fake("serve")
    const why: string[] = []
    h.onLetGo = (w) => why.push(w)
    expect(await h.call(["held", "--do", "down", "--keys", "w+d"])).toMatchObject({ error: null, out: { verb: "held" } })
    await h.call(["held", "--do", "test-released"])
    expect(why).toEqual(["another app came to the front"])
    expect((await h.call(["held", "--do", "test-die"])).error).toMatch(/the helper stopped/)
    expect(why.at(-1)).toBe("the helper is gone")
  })

  it("a helper that does not answer a stop is ended, so nothing stays down (#3718)", async () => {
    const { h, spawned } = fake("serve")
    const why: string[] = []
    h.onLetGo = (w) => why.push(w)
    await h.call(["held", "--do", "down", "--keys", "w"])
    expect((await h.call(["held", "--do", "stop", "--test-hang"])).error).toMatch(/did not answer/)
    expect(why).toEqual(["the helper is gone"])
    // The next call starts a new helper.
    expect((await h.call(["key", "--name", "a"])).error).toBeNull()
    expect(spawned).toHaveLength(2)
  })

  it("asks a new serve process again: the helper may be newer (#3633)", async () => {
    const { h, spawned, oneShots } = fake("keys")
    await h.call(["read"])
    h.close()
    await h.call(["read"])
    expect(spawned.length).toBe(2)
    expect(oneShots.length).toBe(2)
  })

  it("passes a refusal back as the error", async () => {
    const { h } = fake("serve")
    expect(await h.call(["click", "--refuse"])).toMatchObject({ error: "nothing to click there" })
  })

  it("runs every other verb on its own", async () => {
    const { h, spawned, oneShots } = fake("serve")
    await h.call(["type", "--text", "hi"])
    await h.call(["keys", "--names", "a,b"])
    expect(SERVED.has("type")).toBe(false)
    expect(oneShots.map((a) => a[0])).toEqual(["type", "keys"])
    expect(spawned).toEqual([])
  })

  it("falls back to one process per action on a helper without serve", async () => {
    const { h, spawned, oneShots } = fake("old")
    expect(await h.call(["key", "--name", "f19"])).toMatchObject({ error: null, out: { oneShot: "key" } })
    expect(await h.call(["click"])).toMatchObject({ out: { oneShot: "click" } })
    expect(spawned.length).toBe(1)
    expect(oneShots.map((a) => a[0])).toEqual(["key", "click"])
  })

  it("does not press twice when the helper stops mid-action, and starts again next time", async () => {
    const { h, spawned, oneShots } = fake("die")
    expect((await h.call(["key", "--name", "f19"])).error).toMatch(/helper stopped .* during key/)
    expect(oneShots).toEqual([])
    expect((await h.call(["click"])).error).toMatch(/helper stopped/)
    expect(spawned.length).toBe(2)
  })
})
