import { Command } from "commander"
import chalk from "chalk"
import { loadDaemonConfig } from "@/daemon/config"
import { formatIncidents, type IncidentsReply } from "@/incidents/format"

// --- agentx incidents — what the sensors raised, and who has it ---
//
//   agentx incidents                   open incidents, unhandled first
//   agentx incidents --closed 10       and the last 10 closed
//   agentx incidents close <name> [why]  close one by hand
//   agentx self-care fix disk          the owner's disk fix (caches, old releases)
//
// Sensors only emit (machine.disk_low, machine.memory_low,
// machine.swap_high, session.limit, queue.held); the agent subscribed to
// the event acts and says so with `agentx events emit incident.handled
// --ref <name>` (or incident.no_fix). Settings: incidentSensors.*.

export function daemonTarget(opts: { config?: string; node?: string }): { baseUrl: string; headers: Record<string, string> } {
  let baseUrl = opts.node || ""
  let token = ""
  try {
    const cfg = loadDaemonConfig(opts.config)
    if (!baseUrl) baseUrl = cfg.dashboard?.daemonUrl || ""
    token = cfg.dashboard?.token || ""
  } catch { /* defaults below */ }
  return {
    baseUrl: (baseUrl || "http://localhost:18800").replace(/\/+$/, ""),
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  }
}

async function call<T>(opts: { config?: string; node?: string }, path: string, init: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
  const { baseUrl, headers } = daemonTarget(opts)
  let res: Response
  try {
    res = await fetch(`${baseUrl}${path}`, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(init.timeoutMs ?? 10_000),
    })
  } catch (e: any) {
    console.log(chalk.red(`  could not reach daemon at ${baseUrl}: ${e?.message || e}`))
    process.exit(1)
  }
  if (!res.ok) {
    const err = await res.json().then((j: any) => j?.error, () => "")
    console.log(chalk.red(`  HTTP ${res.status} from ${baseUrl}${path}${res.status === 404 && !err ? " (the daemon is older than this command)" : err ? `: ${err}` : ""}`))
    process.exit(1)
  }
  return await res.json() as T
}

/** The incidents block `agentx queue` prints under the queue; "" when the daemon has none to give. */
export async function incidentsTail(opts: { config?: string; node?: string }): Promise<string> {
  const { baseUrl, headers } = daemonTarget(opts)
  try {
    const res = await fetch(`${baseUrl}/api/incidents`, { headers, signal: AbortSignal.timeout(5_000) })
    if (!res.ok) return ""
    return formatIncidents(await res.json() as IncidentsReply)
  } catch { return "" }
}

const common = (c: Command) => c
  .option("-c, --config <path>", "daemon config file")
  .option("--node <url>", "daemon URL (default: dashboard.daemonUrl)")

export const incidents = common(new Command()
  .name("incidents")
  .description("show what the sensors raised: open incidents, who owns them, and the unhandled ones"))
  .option("--closed <n>", "also list the last n closed", "0")
  .option("--json", "print the raw JSON")
  .action(async (opts: { config?: string; node?: string; closed: string; json?: boolean }) => {
    const r = await call<IncidentsReply>(opts, "/api/incidents")
    console.log(opts.json ? JSON.stringify(r, null, 2) : formatIncidents(r, { closed: Number(opts.closed) || 0 }))
  })

incidents.addCommand(common(new Command()
  .name("close")
  .description("close an open incident by hand (its name, e.g. machine.disk_low, or its id)")
  .argument("<incident>")
  .argument("[why...]"))
  .action(async (incident: string, why: string[], opts: { config?: string; node?: string }) => {
    const r = await call<{ incident: { id: string } }>(opts, `/api/incidents/${encodeURIComponent(incident)}/close`, { method: "POST", body: { text: why.join(" ") } })
    console.log(`closed ${r.incident.id}`)
  }))

export const selfCareCmd = new Command()
  .name("self-care")
  .description("the daemon's machine care: fixes its owner agent asks for")

selfCareCmd.addCommand(common(new Command()
  .name("fix")
  .description("run a fix now: disk (clear npm/pnpm caches, delete release folders beyond the last 2, then archive if still low)")
  .argument("<what>", "disk"))
  .option("--json", "print the raw JSON")
  .action(async (what: string, opts: { config?: string; node?: string; json?: boolean }) => {
    if (what !== "disk") { console.log(chalk.red(`  unknown fix "${what}": only disk`)); process.exit(1) }
    const r = await call<{ beforeMB: number | null; afterMB: number | null; freed: Array<{ action: string; what: string; freedMB: number }>; topFolders?: Array<{ path: string; mb: number }> }>(
      opts, "/api/self-care/fix", { method: "POST", body: { what }, timeoutMs: 15 * 60_000 })
    if (opts.json) { console.log(JSON.stringify(r, null, 2)); return }
    console.log(`free disk ${r.beforeMB ?? "?"} MB -> ${r.afterMB ?? "?"} MB`)
    for (const f of r.freed) console.log(`  ${f.action}: ${f.what}, freed ${f.freedMB} MB`)
    if (!r.freed.length) console.log("  nothing to free")
    if (r.topFolders?.length) console.log(`still low; biggest folders: ${r.topFolders.map((f) => `${f.path} ${f.mb} MB`).join(", ")}`)
  }))
