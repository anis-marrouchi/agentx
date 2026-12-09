import { describe, expect, it } from "vitest"
import { askLine, blockLine, blockTarget, mirage, mirageAdmin, type TypedAsk } from "../src/commands/mirage"

const env = { MIRAGE_URL: "https://studio.example.com/", MIRAGE_ADMIN_TOKEN: "t0k" }

/** A fake fetch that records each call and answers from `reply`. */
function fakeFetch(reply: (url: string, init: RequestInit) => { status: number; body: unknown }) {
  const calls: { url: string; init: RequestInit }[] = []
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    const r = reply(url, init)
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } })
  }) as unknown as typeof fetch
  return { f, calls }
}

const ask: TypedAsk = { id: 1, at: "2026-01-02T10:00:00.000Z", visitor: "abcd", ip: "203.0.113.7", user: null, fp: "0123456789abcdef0123", scene: "demo", text: "make the sidebar blue", outcome: "done", held: true }

describe("agentx mirage typing (noqta/mirage#135)", () => {
  it("has the four subcommands, each described", () => {
    const typing = mirage.commands.find((c) => c.name() === "typing")!
    expect(typing.commands.map((c) => c.name()).sort()).toEqual(["block", "blocks", "log", "unblock"])
    for (const c of typing.commands) expect(c.description().trim()).not.toBe("")
  })

  it("names the missing setting in one sentence", () => {
    expect(() => mirageAdmin({})).toThrow("Set MIRAGE_URL")
    expect(() => mirageAdmin({ MIRAGE_URL: "https://studio.example.com" })).toThrow("Set MIRAGE_ADMIN_TOKEN")
  })

  it("reads the log with the Bearer token and the since filter", async () => {
    const { f, calls } = fakeFetch(() => ({ status: 200, body: { asks: [ask] } }))
    const asks = await mirageAdmin(env, f).log({ since: "2026-01-01T00:00:00Z", limit: 5 })
    expect(asks).toEqual([ask])
    expect(calls[0].url).toBe("https://studio.example.com/api/admin/typing?since=2026-01-01T00%3A00%3A00Z&limit=5")
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer t0k")
  })

  it("blocks and unblocks with one kind and value", async () => {
    const { f, calls } = fakeFetch((_u, init) => ({ status: init.method === "POST" ? 201 : 200, body: init.method === "DELETE" ? { removed: 1 } : { ok: true } }))
    const api = mirageAdmin(env, f)
    await api.block({ kind: "fp", value: "abc", reason: "spam", by: "ops" })
    expect(await api.unblock({ kind: "fp", value: "abc" })).toBe(1)
    expect(calls.map((c) => `${c.init.method} ${c.url}`)).toEqual(["POST https://studio.example.com/api/admin/typing/blocks", "DELETE https://studio.example.com/api/admin/typing/blocks"])
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ kind: "fp", value: "abc", reason: "spam", by: "ops" })
  })

  it("says plainly when the Studio refuses the token or the call", async () => {
    await expect(mirageAdmin(env, fakeFetch(() => ({ status: 403, body: { error: "Admin token needed." } })).f).blocks()).rejects.toThrow("refused the admin token")
    await expect(mirageAdmin(env, fakeFetch(() => ({ status: 400, body: { error: "kind is one of ip, user, fp." } })).f).block({ kind: "x", value: "y" })).rejects.toThrow("answered 400: kind is one of ip, user, fp.")
  })

  it("takes exactly one of --ip, --user, --fp", () => {
    expect(blockTarget({ ip: "203.0.113.7" })).toEqual({ kind: "ip", value: "203.0.113.7" })
    expect(() => blockTarget({})).toThrow("Give one of")
    expect(() => blockTarget({ ip: "a", fp: "b" })).toThrow("Give one of")
  })

  it("prints one short line per ask and per block", () => {
    expect(askLine(ask)).toBe(`2026-01-02 10:00:00  done     203.0.113.7      0123456789ab  demo              "make the sidebar blue"`)
    expect(askLine({ ...ask, ip: null, fp: null, text: null })).toContain("(cleared)")
    expect(askLine({ ...ask, held: false, ip: null })).toContain("studio host")
    expect(blockLine({ kind: "ip", value: "203.0.113.7", reason: "spam", at: "2026-01-02T10:00:00Z", by: "ops" })).toMatch(/^ip\s+203\.0\.113\.7\s+2026-01-02\s+ops\s+spam$/)
  })
})
