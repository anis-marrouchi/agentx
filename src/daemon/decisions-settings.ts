// --- Settings › Decisions (#3962): what the page reads and saves ---
//
// The daemon serves this (GET/POST /decisions/settings, POST /decisions/test):
// it holds the keys, so only it can say which service can answer. Saving a key
// runs in the dashboard, as every key from Settings does: to .env, never sent
// back, logged or put in an error. The names and texts are in
// src/decisions/catalogue.ts, which the page reads itself.
import { getDecisionBackend, listDecisionBackends } from "@/decisions/backend"
import { DECISIONS, DECISION_SERVICES, NO_SECOND, decisionDef, seatServices, serviceLabel } from "@/decisions/catalogue"
import { noul } from "@/decisions/questions"
import { parseSeatMode, seatEnvVar } from "@/decisions/seat"
import type { SeatMode } from "@/decisions/store"
import { LiveKeyError } from "@/voice/live-settings"
import type { ProviderKeyDeps } from "@/voice/providers/keys"
import type { DaemonConfig } from "./config"
import { queueSave, writeConfig, type SaveResult } from "./config-save"

export interface DecisionServiceView {
  id: string
  label: string
  /** False: it needs no key (Claude Haiku signs in with Claude). */
  needsKey: boolean
  keySet: boolean
}

export interface DecisionSeatView {
  seat: string
  mode: SeatMode
  /** Set by an environment variable, which wins over agentx.json. */
  pinned: boolean
  first: string
  second: string | null
  /** True when On changes nothing until another setting is filled in. */
  lacks: boolean
}

export interface DecisionsView {
  enabled: boolean
  services: DecisionServiceView[]
  seats: DecisionSeatView[]
}

export type HasKey = (service: string) => boolean

/** Whether a service can be asked. A name nothing is registered under cannot. */
export const serviceHasKey: HasKey = (id) => listDecisionBackends().includes(id) && getDecisionBackend(id).hasKey?.() !== false

const pinnedMode = (seat: string, env: NodeJS.ProcessEnv) => parseSeatMode(env[seatEnvVar(seat)])

/** True when none of the settings a choice also needs is filled in, such as
 *  the cheaper model to use. */
function lacks(config: DaemonConfig, paths: readonly string[] = []): boolean {
  return paths.length > 0 && !paths.some((path) => {
    const value = path.split(".").reduce<any>((at, key) => at?.[key], config)
    return value && typeof value === "object" ? Object.values(value).some(Boolean) : value !== undefined && value !== null && value !== ""
  })
}

export function decisionsSettingsView(config: DaemonConfig, hasKey: HasKey = serviceHasKey, env: NodeJS.ProcessEnv = process.env): DecisionsView {
  const d = config.decisions
  const seats = DECISIONS.map((def): DecisionSeatView => {
    const saved = d.seats[def.seat]
    const pinned = pinnedMode(def.seat, env)
    return { seat: def.seat, mode: pinned ?? saved?.mode ?? "off", pinned: pinned !== null, ...seatServices(def.seat, saved, d.defaultBackend), lacks: lacks(config, def.needs?.settings) }
  })
  const known: string[] = DECISION_SERVICES.map((s) => s.id)
  // A server of your own shows only where agentx.json already names it.
  const own = [...new Set(seats.flatMap((s) => [s.first, s.second]))].filter((id): id is string => !!id && !known.includes(id))
  return {
    enabled: d.enabled,
    services: [
      ...DECISION_SERVICES.map((s) => ({ id: s.id, label: s.label, needsKey: s.keyEnv !== null, keySet: hasKey(s.id) })),
      ...own.map((id) => ({ id, label: serviceLabel(id), needsKey: false, keySet: hasKey(id) })),
    ],
    seats,
  }
}

export interface DecisionsPatch {
  enabled?: unknown
  seat?: unknown
  mode?: unknown
  service?: unknown
  /** A service, or "none". */
  second?: unknown
}

interface SeatChange { mode?: SeatMode; backend?: string; second?: string }

const refuse = (error: string, status = 400): SaveResult => ({ ok: false, status, error, errors: [] })

/** What a patch changes on its seat, or why it is refused. */
function seatChange(patch: DecisionsPatch, view: DecisionsView): { seat: string; change: SeatChange } | SaveResult {
  const now = view.seats.find((s) => s.seat === patch.seat)
  const def = now && decisionDef(now.seat)
  if (!now || !def) return refuse("There is no such decision.", 404)
  const offered = (id: unknown): id is string => typeof id === "string" && view.services.some((s) => s.id === id)
  const change: SeatChange = {}

  if (patch.mode !== undefined) {
    const mode = parseSeatMode(patch.mode)
    if (!mode) return refuse("Pick Off, Watch only or On.")
    if (now.pinned) return refuse("This one is set where AgentX is started, so it cannot be changed here.", 409)
    if (mode === "active" && def.watchOnly) return refuse("This one can only watch for now.")
    change.mode = mode
  }
  if (patch.service !== undefined) {
    if (!offered(patch.service)) return refuse("There is no such service.")
    if (patch.service !== now.first) change.backend = patch.service
  }
  if (patch.second !== undefined) {
    if (patch.second !== NO_SECOND && !offered(patch.second)) return refuse("There is no such service.")
    if (patch.second === (change.backend ?? now.first)) return refuse("The second choice must be another service.")
    change.second = patch.second as string
  } else if (change.backend && change.backend === now.second) {
    // The second choice moved up: the two change places.
    change.second = now.first
  }

  // Turning it on, or pointing it elsewhere while on, needs one that can answer.
  const mode = change.mode ?? now.mode
  if (mode !== "off" && def.sends !== null) {
    const first = change.backend ?? now.first
    const second = change.second ?? now.second
    const ready = (id: string | null) => !!id && view.services.some((s) => s.id === id && s.keySet)
    if (!ready(first) && !ready(second)) return refuse(`${serviceLabel(first)} has no key yet. Add the key first.`)
  }
  return { seat: now.seat, change }
}

/** Check, write agentx.json, read it back. The caller reloads. */
export function saveDecisionsSettings(patch: DecisionsPatch, config: DaemonConfig, configPath?: string, hasKey: HasKey = serviceHasKey): Promise<SaveResult> {
  return queueSave(async () => {
    if (patch?.seat === undefined) {
      if (typeof patch?.enabled !== "boolean") return refuse("Nothing to save.")
      return writeConfig((raw) => { raw.decisions = { ...raw.decisions, enabled: patch.enabled } }, configPath)
    }
    const r = seatChange(patch, decisionsSettingsView(config, hasKey))
    if ("ok" in r) return r
    return writeConfig((raw) => {
      const seats = ((raw.decisions ??= {}).seats ??= {})
      const seat = { ...seats[r.seat], ...r.change }
      // A model belongs to the service it was chosen for.
      if (r.change.backend) delete seat.model
      seats[r.seat] = seat
    }, configPath)
  })
}

/** Asks a service one small invented question. Works while decisions are
 *  off: nothing of yours is sent. */
export async function testDecisionService(id: unknown, timeoutMs = 15_000): Promise<{ ok: boolean; error?: string }> {
  const service = DECISION_SERVICES.find((s) => s.id === id)
  if (!service) return { ok: false, error: "There is no such service." }
  if (!serviceHasKey(service.id)) return { ok: false, error: "No key yet." }
  try {
    await getDecisionBackend(service.id).decide({
      state: { text: "The shop opens at nine." },
      questions: { opens: noul("Does the text say when the shop opens?") },
      timeoutMs,
    })
    return { ok: true }
  } catch (e: any) {
    return { ok: false, error: whyItFailed(service.label, String(e?.message ?? e)) }
  }
}

/** Plain words for the page. Only the status is read: a service's own
 *  text may repeat part of the key. */
function whyItFailed(label: string, message: string): string {
  const status = Number(/^\S+ answered with status (\d{3})$/.exec(message)?.[1])
  if (status === 401 || status === 403) return `${label} refused the key.`
  if (status === 402) return `${label} says the account has no credit.`
  if (status === 429) return `${label} says there are too many requests. Try again later.`
  if (status) return `${label} answered with error ${status}.`
  if (/^\S+ sent an answer that is not JSON$/.test(message)) return `${label} sent an answer AgentX cannot read.`
  return /timed? ?out|abort/i.test(message) ? `${label} did not answer in time.` : `Could not reach ${label}.`
}

const KEY_MAX = 512

/** Save a service's key to .env under the name agentx.json gives it, then
 *  reload. Returns the variable's name, never the value. */
export async function saveDecisionKey(body: unknown, deps: Pick<ProviderKeyDeps, "readConfig" | "writeSecret" | "reload"> & { setOutside?: (name: string) => boolean }): Promise<{ service: string; name: string; set: true; replaced: boolean }> {
  const b = (body ?? {}) as { service?: unknown; value?: unknown; replace?: unknown }
  const service = DECISION_SERVICES.find((s) => s.id === b.service)
  if (!service) throw new LiveKeyError("There is no such service.", 404)
  if (!service.keyEnv) throw new LiveKeyError(`${service.label} needs no key.`)
  const value = typeof b.value === "string" ? b.value.trim() : ""
  if (!value) throw new LiveKeyError("Paste the key.")
  if (/\s/.test(value) || value.length > KEY_MAX) throw new LiveKeyError("The key must be one word with no spaces.")
  const name = decisionKeyName(deps.readConfig(), service.id)
  // Such a key wins over .env, so a new one saved there would change nothing.
  if (deps.setOutside?.(name)) throw new LiveKeyError("This key is set where AgentX is started. Change it there.", 409)
  const replaced = deps.writeSecret(name, value, b.replace === true)
  await deps.reload()
  return { service: service.id, name, set: true, replaced }
}

/** The .env names of the services' keys, as agentx.json has them. */
export function decisionKeyNames(raw: any): string[] {
  return DECISION_SERVICES.filter((s) => s.keyEnv).map((s) => decisionKeyName(raw, s.id))
}

function decisionKeyName(raw: any, id: string): string {
  const s = DECISION_SERVICES.find((x) => x.id === id)!
  const named = s.block && raw?.decisions?.backends?.[s.block]?.apiKeyEnv
  return typeof named === "string" && named ? named : s.keyEnv!
}
