// --- The shape every seed module of the fake backend shares (#2665) ---
//
// backend.ts answers the reads the examples drive (chat, feed, Task page,
// Waiting on you). Everything else the Hub reads (Settings, the side pages,
// the menu) comes from the seed modules: seed-settings.ts and seed-pages.ts.
// Each one gets the path, the query and the example's agents, and answers
// with the daemon's own reply shape, or undefined when the path is not its.
// The data is invented (Olive & Co, the agents of the example) and never
// says "demo": the visitor should see a computer that has been in use.

export interface SeedAgent {
  id: string
  name: string
  role?: string
  model?: string
}

export interface SeedCtx {
  /** The example's agents, as its seed lists them. */
  agents: SeedAgent[]
  /** The fixed "now" of every example (2026-11-30 09:41Z), so shots do not change. */
  now: number
  /** The node name the Hub shows for this computer. */
  node: string
}

/** A read: the JSON the daemon would send, or undefined when not this module's. */
export type SeedRead = (path: string, q: URLSearchParams, ctx: SeedCtx) => unknown | undefined

/** A write (POST, PUT, PATCH, DELETE): the reply, or undefined when not this
 *  module's. A write may change what later reads return. */
export type SeedWrite = (method: string, path: string, body: unknown, ctx: SeedCtx) => unknown | undefined
