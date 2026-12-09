import { Command } from "commander"

// --- agentx mirage typing — who types changes in a Mirage Studio, and turning it off ---
//
//   agentx mirage typing log [--follow] [--since <ISO>] [--json]
//   agentx mirage typing blocks [--json]
//   agentx mirage typing block --ip|--user|--fp <value> [--reason <text>]
//   agentx mirage typing unblock --ip|--user|--fp <value>
//
// Talks to the Studio's admin API (noqta/mirage#135). MIRAGE_URL is the Studio's
// address; MIRAGE_ADMIN_TOKEN is the same token the Studio server has.

export interface TypedAsk {
  id: number
  at: string
  visitor: string
  ip: string | null
  user: string | null
  fp: string | null
  scene: string | null
  text: string | null
  outcome: string
  held: boolean
}

export interface TypingBlock {
  kind: "ip" | "user" | "fp"
  value: string
  reason: string | null
  at: string
  by: string | null
}

type Fetch = typeof fetch

export interface MirageAdmin {
  log(opts?: { since?: string; limit?: number }): Promise<TypedAsk[]>
  blocks(): Promise<TypingBlock[]>
  block(b: { kind: string; value: string; reason?: string; by?: string }): Promise<void>
  unblock(b: { kind: string; value: string }): Promise<number>
}

/** The Studio's admin API. Throws one plain sentence on a missing setting or a refused call. */
export function mirageAdmin(env: NodeJS.ProcessEnv = process.env, doFetch: Fetch = fetch): MirageAdmin {
  const base = (env.MIRAGE_URL || "").replace(/\/+$/, "")
  const token = env.MIRAGE_ADMIN_TOKEN || ""
  if (!base) throw new Error("Set MIRAGE_URL to the Studio's address, like https://studio.example.com.")
  if (!token) throw new Error("Set MIRAGE_ADMIN_TOKEN to the admin token the Studio server has.")
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await doFetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (res.status === 403) throw new Error("The Studio refused the admin token: check MIRAGE_ADMIN_TOKEN on both sides.")
    if (!res.ok) throw new Error(`The Studio answered ${res.status}: ${String(data.error ?? "no reason given")}`)
    return data
  }
  return {
    async log({ since, limit } = {}) {
      const q = new URLSearchParams()
      if (since) q.set("since", since)
      if (limit) q.set("limit", String(limit))
      return ((await call("GET", `/api/admin/typing${q.size ? `?${q}` : ""}`)).asks ?? []) as TypedAsk[]
    },
    async blocks() {
      return ((await call("GET", "/api/admin/typing/blocks")).blocks ?? []) as TypingBlock[]
    },
    async block(b) {
      await call("POST", "/api/admin/typing/blocks", b)
    },
    async unblock(b) {
      return Number((await call("DELETE", "/api/admin/typing/blocks", b)).removed ?? 0)
    },
  }
}

/** One short line per ask: time, outcome, address, fingerprint, scene, the typed text. */
export function askLine(a: TypedAsk): string {
  const text = a.text ? `"${a.text.replace(/\s+/g, " ").slice(0, 60)}${a.text.length > 60 ? "…" : ""}"` : "(text cleared)"
  return [a.at.slice(0, 19).replace("T", " "), a.outcome.padEnd(7), (a.held ? a.ip ?? "(cleared)" : "studio host").padEnd(15), (a.fp ?? "-").slice(0, 12).padEnd(12), (a.scene ?? "-").padEnd(16), text].join("  ")
}

export function blockLine(b: TypingBlock): string {
  return [b.kind.padEnd(4), b.value.padEnd(32), b.at.slice(0, 10), b.by ?? "-", b.reason ?? ""].join("  ").trimEnd()
}

/** The one kind and value from --ip, --user or --fp; throws when none or more than one is given. */
export function blockTarget(opts: { ip?: string; user?: string; fp?: string }): { kind: "ip" | "user" | "fp"; value: string } {
  const given = (["ip", "user", "fp"] as const).filter((k) => opts[k])
  if (given.length !== 1) throw new Error("Give one of --ip, --user or --fp.")
  return { kind: given[0], value: String(opts[given[0]]) }
}

const fail = (e: unknown): never => {
  process.stderr.write(`agentx mirage: ${e instanceof Error ? e.message : String(e)}\n`)
  process.exit(1)
}

const typing = new Command("typing").description("who types changes in a Mirage Studio, and turning typing off for one of them")

typing
  .command("log")
  .description("the typed asks, newest first")
  .option("--since <ISO>", "only asks after this time")
  .option("--limit <n>", "how many asks", "50")
  .option("-f, --follow", "keep printing new asks as they come (every 5 s)")
  .option("--json", "print the raw JSON")
  .action(async (opts: { since?: string; limit: string; follow?: boolean; json?: boolean }) => {
    try {
      const api = mirageAdmin()
      const asks = await api.log({ since: opts.since, limit: Number(opts.limit) })
      const print = (list: TypedAsk[]) => list.forEach((a) => process.stdout.write(`${opts.json ? JSON.stringify(a) : askLine(a)}\n`))
      if (!opts.follow) {
        if (opts.json) return void process.stdout.write(`${JSON.stringify(asks, null, 2)}\n`)
        if (!asks.length) process.stdout.write("No typed asks.\n")
        return print(asks)
      }
      // Follow: oldest first, then each new ask as it lands.
      print([...asks].reverse())
      let since = asks[0]?.at ?? new Date().toISOString()
      for (;;) {
        await new Promise((r) => setTimeout(r, 5000))
        const fresh = await api.log({ since, limit: 1000 })
        if (fresh.length) {
          since = fresh[0].at
          print([...fresh].reverse())
        }
      }
    } catch (e) {
      fail(e)
    }
  })

typing
  .command("blocks")
  .description("who may not type changes")
  .option("--json", "print the raw JSON")
  .action(async (opts: { json?: boolean }) => {
    try {
      const list = await mirageAdmin().blocks()
      if (opts.json) return void process.stdout.write(`${JSON.stringify(list, null, 2)}\n`)
      process.stdout.write(list.length ? `${list.map(blockLine).join("\n")}\n` : "No blocks.\n")
    } catch (e) {
      fail(e)
    }
  })

typing
  .command("block")
  .description("turn typing off for one address, user or browser fingerprint")
  .option("--ip <address>", "the visitor's address")
  .option("--user <id>", "the signed-in user")
  .option("--fp <fingerprint>", "the browser fingerprint from the log")
  .option("--reason <text>", "why, kept with the block")
  .action(async (opts: { ip?: string; user?: string; fp?: string; reason?: string }) => {
    try {
      const target = blockTarget(opts)
      await mirageAdmin().block({ ...target, reason: opts.reason, by: process.env.AGENTX_AGENT_ID || process.env.USER || "agentx" })
      process.stdout.write(`Typing is off for ${target.kind} ${target.value}.\n`)
    } catch (e) {
      fail(e)
    }
  })

typing
  .command("unblock")
  .description("turn typing back on for one address, user or browser fingerprint")
  .option("--ip <address>", "the visitor's address")
  .option("--user <id>", "the signed-in user")
  .option("--fp <fingerprint>", "the browser fingerprint")
  .action(async (opts: { ip?: string; user?: string; fp?: string }) => {
    try {
      const target = blockTarget(opts)
      const removed = await mirageAdmin().unblock(target)
      process.stdout.write(removed ? `Typing is back on for ${target.kind} ${target.value}.\n` : `No block on ${target.kind} ${target.value}.\n`)
    } catch (e) {
      fail(e)
    }
  })

export const mirage = new Command("mirage").description("a Mirage Studio's typed-change tracker (MIRAGE_URL, MIRAGE_ADMIN_TOKEN)").addCommand(typing)
