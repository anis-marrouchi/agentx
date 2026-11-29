// Football bench CLI (#2567).
//
//   pnpm bench:football                                   # free-talk vs cue, seed 1, baseline format
//   pnpm bench:football --home cue --away free-talk --seed 7 --ticks 300 --budget 2
//   pnpm bench:football --experiment --seed 7             # same seed, both talk styles, side by side
//   pnpm bench:football --out match.json                  # keep the full record
//   pnpm bench:football --replay match.json               # re-apply the record, check it, rescore
//
// Agent seats (one decision call per player per turn, made in the agent's name):
//
//   pnpm bench:football --format phase1 --home agent:free-talk --away agent:cue \
//     --home-agents a1,a2,a3 --away-agents b1,b2,b3 --broadcast A --out out/match.json
//
// A team whose calls run on a mesh peer (POST /mesh/bench/seat, bench.seatRoute on there):
//
//   MESH_TOKEN=... pnpm bench:football --format phase1 ... --away-peer http://peer:4200 --away-peer-name clawd
//
// The mesh token is read from MESH_TOKEN, never from a flag (flags show in ps).
//
// Scripted policies (policies.ts) never call a model.

import { readFileSync, writeFileSync } from "node:fs"
import { FORMATS } from "./format"
import { measure, type TeamMeasures } from "./measures"
import { POLICIES } from "./policies"
import { playMatch, replayMatch, type MatchLog, type MatchOptions, type TeamPolicy } from "./referee"
import { agentTeam, cliSeatCall, meshSeatCall, type SeatCall, type TalkMode } from "./seats"
import type { TeamId } from "./engine"

const args = process.argv.slice(2)
const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
const fail = (msg: string): never => { process.stderr.write(`${msg}\n`); process.exit(2) }
/** A numeric flag, or its default. Anything that is not a finite number stops the run. */
const num = (name: string, d: number | undefined): number | undefined => {
  const v = flag(name)
  if (v === undefined) return d
  const n = Number(v)
  if (v.trim() === "" || !Number.isFinite(n)) fail(`${name} needs a number, got "${v}"`)
  return n
}

const ROWS: [string, (m: TeamMeasures) => string][] = [
  ["goals", (m) => String(m.goals)],
  ["passes landed / tried", (m) => `${m.passesLanded} / ${m.passesTried}`],
  ["messages (dropped)", (m) => `${m.messages} (${m.dropped})`],
  ["goals per 100 messages", (m) => (m.goalsPer100Messages === null ? "-" : m.goalsPer100Messages.toFixed(2))],
  ["collisions", (m) => String(m.collisions)],
  ["turnovers lost", (m) => String(m.turnoversLost)],
  ["awareness (ticks)", (m) => (m.awarenessTicks === null ? "-" : m.awarenessTicks.toFixed(2))],
]

function table(log: MatchLog): string {
  const m = measure(log)
  const cost = log.cost ?? { A: 0, B: 0 }
  const head = `seed ${log.options.seed}, ${log.ticks.length} ticks, budget ${log.options.messageBudget}/tick` +
    (log.stopped ? `, stopped: ${log.stopped.reason} (${log.stopped.team}) at tick ${log.stopped.tick}` : "")
  const fb = (team: TeamId) => (log.fallbacks ? `${log.fallbacks[team].fallbacks} / ${log.fallbacks[team].turns}` : "-")
  const lines = [head, `| measure | A: ${log.teams.A} | B: ${log.teams.B} |`, "|---|---|---|"]
  for (const [label, f] of ROWS) lines.push(`| ${label} | ${f(m.A)} | ${f(m.B)} |`)
  lines.push(`| cost (USD) | ${cost.A.toFixed(4)} | ${cost.B.toFixed(4)} |`)
  lines.push(`| seat fallbacks / turns | ${fb("A")} | ${fb("B")} |`)
  if (log.invalid) lines.push(`INVALID: fallbacks over 10% of seat turns for ${log.invalid.teams.join(", ")}; play this match again`)
  if (log.stopped) lines.push("STOPPED: not scored")
  return lines.join("\n")
}

/** Where an agent team's seat calls run: this node, or a mesh peer's daemon. */
function seatCall(side: "home" | "away", matchId: string): SeatCall {
  const url = flag(`--${side}-peer`)
  if (!url) return cliSeatCall()
  const peer = flag(`--${side}-peer-name`) ?? new URL(url).hostname
  return meshSeatCall({ url, token: process.env.MESH_TOKEN, peer, matchId, team: side === "home" ? "A" : "B" })
}

const matchId = flag("--match-id") ?? `m${Date.now().toString(36)}`

function team(side: "home" | "away", name: string): TeamPolicy {
  if (name.startsWith("agent:")) {
    const mode = name.slice("agent:".length) as TalkMode
    if (mode !== "free-talk" && mode !== "cue") fail(`unknown talk mode ${mode}; known: free-talk, cue`)
    const ids = (flag(`--${side}-agents`) ?? "").split(",").filter(Boolean)
    if (!ids.length) fail(`--${side}-agents is needed for an agent team (one agent id per player, keeper first)`)
    return agentTeam({ name, mode, call: seatCall(side, matchId), agentFor: (pid) => ids[Number(pid.slice(1)) - 1] ?? ids.at(-1)! })
  }
  const p = POLICIES[name]
  if (!p) fail(`unknown policy ${name}; known: ${Object.keys(POLICIES).join(", ")}, agent:free-talk, agent:cue`)
  return p
}

async function main() {
  const replay = flag("--replay")
  if (replay) {
    const log = JSON.parse(readFileSync(replay, "utf8")) as MatchLog
    const r = replayMatch(log)
    process.stdout.write(`${table(log)}\nreplay: ${r.mismatchAt === null ? "identical" : `differs at tick ${r.mismatchAt}`}\n`)
    process.exit(r.mismatchAt === null ? 0 : 1)
  }
  const formatName = flag("--format") ?? "baseline"
  const format = FORMATS[formatName] ?? fail(`unknown format ${formatName}; known: ${Object.keys(FORMATS).join(", ")}`)
  const broadcast = (flag("--broadcast") ?? "").split(",").filter(Boolean) as TeamId[]
  if (broadcast.some((t) => t !== "A" && t !== "B")) fail("--broadcast takes A, B or A,B")
  const opts: MatchOptions = {
    ...format,
    seed: num("--seed", 1)!,
    ticks: num("--ticks", format.ticks)!,
    messageBudget: num("--budget", format.messageBudget)!,
    teamBudgetUsd: num("--usd", format.teamBudgetUsd ?? undefined) ?? null,
    concurrency: num("--concurrency", format.concurrency ?? 0)!,
    ...(broadcast.length ? { broadcast } : {}),
  }
  if (args.includes("--experiment")) {
    // Same seed, each talk style plays the same opponent from the same side.
    const opponent = team("away", flag("--away") ?? "free-talk")
    for (const home of ["free-talk", "cue"]) process.stdout.write(`${table(await playMatch(team("home", home), opponent, opts))}\n\n`)
    return
  }
  const log = await playMatch(team("home", flag("--home") ?? "free-talk"), team("away", flag("--away") ?? "cue"), opts)
  const out = flag("--out")
  if (out) writeFileSync(out, JSON.stringify(log))
  const r = replayMatch(log)
  process.stdout.write(`${table(log)}\nreplay: ${r.mismatchAt === null ? "identical" : `differs at tick ${r.mismatchAt}`}\n`)
}

main().catch((e) => { process.stderr.write(`${e instanceof Error ? e.stack : String(e)}\n`); process.exit(1) })
