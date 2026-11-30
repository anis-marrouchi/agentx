// --- The models a CLI offers the signed-in account (#2349 PR 2) ---
//
// Orca's way: the picker shows the catalog's seed list at once, then asks
// for the CLI's own list (`codex debug models`, `opencode models`, `agy
// models`). Only a real answer replaces the seed list.
//
// Rules (design note c7219039239, Hakim's C2 and C3):
// - Runs on demand only: no timer, and never at run start.
// - The engine must be a catalog CLI with listModels; the binary runs with
//   execFile (no shell), 10 s at most.
// - Each id must match ID_RE; others are dropped. Labels are trimmed text.
// - Kept 5 minutes, keyed by engine and the account's resolved folder, so a
//   list is never shown for another account. dropCliModels (account change)
//   bumps the engine's version: a probe still running then is not kept.
// - Two asks for the same key share one probe.
// - A CLI that is not installed says so; it does not show the seed list.
// - Only ids and labels leave here. The env and the raw output are never
//   logged; errors log only their code.

import { execFile } from "node:child_process"
import { homedir } from "node:os"
import { cliEngines, getConventions, type CliProvider, type ListedModel } from "./conventions"
import { seedModels } from "./conventions/seed-models"
import { activeCliAccountName, activeCliDir, readCliAccounts, resolvedCliDir, withCliAccountEnv, DEFAULT_PROFILE, type CliAccounts } from "./cli-accounts"
import { agyAccountEnv } from "./antigravity-cli"
import { findBinary } from "@/voice/transcribe"
import { logger } from "@/utils/logger"

/** listed: the CLI's own list. not-refreshed: the probe failed or was empty,
 *  the seed list shows. not-installed: no binary. seed: the CLI has no list
 *  command (Claude Code), the seed list is the list. */
export type ModelsState = "listed" | "not-refreshed" | "not-installed" | "seed"

export interface EngineModels {
  engine: string
  /** The account the list is for: the active one's name, or default. */
  account: string
  models: ListedModel[]
  state: ModelsState
  /** When the CLI answered (ms), for a listed one. */
  readAt: number | null
}

export const MODELS_TTL_MS = 5 * 60_000
export const PROBE_TIMEOUT_MS = 10_000
/** A model id as a CLI takes it: no leading dash, no spaces or shell signs.
 *  `~` is in opencode's OpenRouter ids (openrouter/~anthropic/…). */
export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+~-]{0,199}$/

export interface ProbeDeps {
  /** Run the binary; reject with an error carrying `code` ("ENOENT", a number, …). */
  run(bin: string, args: string[], env: NodeJS.ProcessEnv): Promise<string>
  findBin(command: string): string | null
  readAccounts(): CliAccounts
  now(): number
}

const defaultDeps: ProbeDeps = {
  run: (bin, args, env) => new Promise((ok, fail) => {
    const child = execFile(bin, args, { env, timeout: PROBE_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, encoding: "utf-8" }, (err, stdout) => {
      if (err) fail(err)
      else ok(stdout)
    })
    // Nothing is typed into a list command: one that waits on input ends now.
    child.stdin?.end()
  }),
  findBin: (c) => findBinary(c),
  readAccounts: () => readCliAccounts(),
  now: () => Date.now(),
}

const cache = new Map<string, EngineModels>()
const inFlight = new Map<string, Promise<EngineModels>>()
const versions = new Map<string, number>()

/** The engines whose CLI signs in with `provider`'s accounts. */
function enginesOf(provider: CliProvider): string[] {
  return cliEngines().filter((e) => e.cli.account?.provider === provider).map((e) => e.tier)
}

/** Forget `provider`'s lists, after its active account changed. */
export function dropCliModels(provider: CliProvider): void {
  for (const engine of enginesOf(provider)) {
    versions.set(engine, (versions.get(engine) ?? 0) + 1)
    for (const k of [...cache.keys()]) if (k.startsWith(`${engine}\0`)) cache.delete(k)
    for (const k of [...inFlight.keys()]) if (k.startsWith(`${engine}\0`)) inFlight.delete(k)
  }
}

/** For tests: start from nothing. */
export function resetCliModels(): void {
  cache.clear(); inFlight.clear(); versions.clear()
}

function seedList(engine: string): ListedModel[] {
  return seedModels(engine).map((m) => ({ id: m.id, ...(m.label ? { label: m.label } : {}) }))
}

function clean(list: ListedModel[]): ListedModel[] {
  const seen = new Set<string>()
  return list.flatMap((m) => {
    if (!ID_RE.test(m.id) || seen.has(m.id)) return []
    seen.add(m.id)
    const label = m.label?.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120)
    return [{ id: m.id, ...(label ? { label } : {}) }]
  })
}

/**
 * The models `engine`'s CLI offers its active account. Throws a 404 error for
 * an engine that is not a catalog CLI.
 */
export async function cliModels(engine: string, deps: ProbeDeps = defaultDeps): Promise<EngineModels> {
  const cli = getConventions(engine)?.cli
  if (!cli || getConventions(engine)?.tier !== engine) throw Object.assign(new Error(`no CLI engine named ${engine}`), { status: 404 })
  const provider = cli.account?.provider as CliProvider | undefined
  const state = provider ? deps.readAccounts() : {}
  const account = provider ? activeCliAccountName(provider, state) : DEFAULT_PROFILE
  if (!cli.listModels) return { engine, account, models: seedList(engine), state: "seed", readAt: null }

  const dir = provider ? resolvedCliDir(activeCliDir(provider, state), process.cwd(), homedir()) : DEFAULT_PROFILE
  const key = `${engine}\0${dir}`
  const hit = cache.get(key)
  if (hit && deps.now() - (hit.readAt ?? 0) < MODELS_TTL_MS) return hit
  const running = inFlight.get(key)
  if (running) return running

  const version = versions.get(engine) ?? 0
  const list = cli.listModels
  const probe = (async (): Promise<EngineModels> => {
    const fallback = (s: ModelsState): EngineModels => ({ engine, account, models: s === "not-installed" ? [] : seedList(engine), state: s, readAt: null })
    const bin = deps.findBin(cli.command)
    if (!bin) return fallback("not-installed")
    let env = withCliAccountEnv({ ...process.env }, [], state as CliAccounts)
    if (provider === "antigravity") env = agyAccountEnv(env)
    try {
      const models = clean(list.parse(await deps.run(bin, list.args, env)))
      if (!models.length) {
        logger.warn({ engine, account }, "cli models: empty list, seed list kept")
        return fallback("not-refreshed")
      }
      const got: EngineModels = { engine, account, models, state: "listed", readAt: deps.now() }
      // An account change while it ran: the answer belongs to the old one.
      if ((versions.get(engine) ?? 0) === version) cache.set(key, got)
      logger.info({ engine, account, count: models.length }, "cli models: listed")
      return got
    } catch (e: any) {
      if (e?.code === "ENOENT") return fallback("not-installed")
      logger.warn({ engine, account, code: e?.code ?? null, signal: e?.signal ?? null }, "cli models: list command failed, seed list kept")
      return fallback("not-refreshed")
    }
  })()
  inFlight.set(key, probe)
  try { return await probe } finally { if (inFlight.get(key) === probe) inFlight.delete(key) }
}
