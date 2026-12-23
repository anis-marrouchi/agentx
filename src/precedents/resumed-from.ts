import { redactSecrets } from "@/agents/memory-trust"
import { shortHash } from "./version-ref"
import type { WorkVersion } from "./work-versions"

// --- "Resumed from", on a request's page in the Hub (#3727) ---

export interface ResumedFrom {
  /** The last approved version, else the last one shown. */
  text: string
  /** Every version on record, newest first. */
  versions: { text: string; link: string }[]
}

const day = (at: number) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })
const VERSIONS_MAX = 10

const stateOf = (v: WorkVersion) =>
  v.state === "shown" ? `shown ${day(v.shownAt ?? 0)}, no answer yet` : `${v.state} ${day(v.saidAt ?? 0)}`

function full(v: WorkVersion): string {
  const words = v.state === "shown" ? "" : `: "${redactSecrets(v.words ?? "")}" (${v.saidWhere})`
  return `Version ${shortHash(v.hash)}, ${stateOf(v)}${words}`
}

/** Null when no version is on record. */
export function resumedFrom(versions: readonly WorkVersion[]): ResumedFrom | null {
  if (!versions.length) return null
  const approved = versions.filter((v) => v.state === "approved").sort((a, b) => (b.saidAt ?? 0) - (a.saidAt ?? 0))[0]
  const from = approved ?? versions[0]
  const text = from.state === "shown" ? stateOf(from) : `version ${shortHash(from.hash)}, ${stateOf(from)}`
  return { text, versions: versions.slice(0, VERSIONS_MAX).map((v) => ({ text: full(v), link: v.link })) }
}
