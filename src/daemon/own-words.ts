import type { DaemonConfig } from "./config"

// --- A team's own names, from its agentx.json (#3882) ---
//
// The Hub groups what waits on the owner by the names in each title. The
// owner, the agents, the roles and the company are in most titles, so they
// name no topic. They come from the config, never from a list in the core.

/** Lower-case words of the owner's people, agents, roles and company, plus
 *  `dashboard.hub.ignoreWords`. */
export function ownWords(cfg: Pick<DaemonConfig, "people" | "agents" | "business" | "dashboard">): string[] {
  const out = new Set<string>()
  const add = (w?: string) => { const x = w?.trim().toLowerCase(); if (x) out.add(x) }
  const addEach = (text?: string) => { for (const w of text?.match(/[\p{L}\p{N}-]+/gu) ?? []) add(w) }
  for (const p of cfg.people ?? []) { add(p.id); addEach(p.name) }
  for (const [id, a] of Object.entries(cfg.agents ?? {})) {
    add(id)
    add(id.replace(/-agent$/, ""))
    // A name of two words or more ("Billing Studio") may hold a product's
    // name, which is a topic: only a one-word name is the agent's alone.
    if (a.name && !/\s/.test(a.name.trim())) add(a.name)
  }
  for (const id of Object.keys(cfg.business?.roles ?? {})) add(id)
  addEach(cfg.business?.name)
  for (const w of cfg.dashboard?.hub?.ignoreWords ?? []) add(w)
  return [...out]
}
