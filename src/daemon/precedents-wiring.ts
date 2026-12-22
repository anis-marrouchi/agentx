import type Database from "better-sqlite3"
import type { AgentRegistry } from "@/agents/registry"
import { createPrecedentGitHub } from "@/precedents/github"
import { PrecedentService, type PrecedentSettings } from "@/precedents/service"
import { PrecedentStore } from "@/precedents/store"
import { WorkVersionStore } from "@/precedents/work-versions"
import type { RequestStore } from "@/requests/store"

// --- Precedent cards in the daemon (#2619) ---
//
// Request closes write their card through the store's close hook; PR merges,
// issues and reviews arrive from the GitHub channel (index.ts). A sweep runs
// shortly after start and then once a day, so a merge or close the daemon
// missed while it was down still gets its card (C2).

const FIRST_SWEEP_MS = 60_000
const SWEEP_EVERY_MS = 24 * 3_600_000

export interface AttachedPrecedents { service: PrecedentService; versions: WorkVersionStore; stop: () => void }

export function attachPrecedents(opts: {
  db: Database.Database
  settings: () => PrecedentSettings
  requests: RequestStore | null
  tokenFor: (repo: string) => Promise<string | undefined>
  registry: AgentRegistry
  log: (msg: string) => void
}): AttachedPrecedents {
  const store = new PrecedentStore(opts.db)
  const requests = opts.requests
  const service = new PrecedentService({
    store,
    github: createPrecedentGitHub(opts.tokenFor),
    closedRequests: requests ? (since, limit) => requests.listClosedSince(since, limit) : null,
    settings: opts.settings,
    log: opts.log,
  })
  const offClosed = requests?.onClosed((r) => service.onRequestClosed(r))
  opts.registry.setPrecedentBrief((input) => service.brief(input))
  const sweep = () => { service.sweep().catch((e) => opts.log(`[precedents] sweep failed (${e?.message ?? e})`)) }
  const first = setTimeout(sweep, FIRST_SWEEP_MS)
  first.unref?.()
  const daily = setInterval(sweep, SWEEP_EVERY_MS)
  daily.unref?.()
  return {
    service,
    versions: new WorkVersionStore(opts.db),
    stop: () => {
      clearTimeout(first)
      clearInterval(daily)
      offClosed?.()
    },
  }
}
