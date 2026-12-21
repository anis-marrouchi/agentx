import type { AgentDef } from "@/daemon/config"

// Capability check before a hand-off (#2467 item 4, P4 "listen before
// playing"). A hand-off that asks for ssh to a named host, or a merge on a
// named repo, is matched against the access its callee declares in
// `agents.<id>.reach`. A callee that declares the kind of access but not
// this host or repo would only answer "I can't reach that" and send the
// work back (the ping-pong HA-002 counted); the gate refuses it at once
// and names an agent on this machine that declares it.
//
// Permissive by default: a callee with no `reach`, or with no list for
// the kind asked (no `hosts`, no `merge`), is not checked. A list with
// "*" covers everything of its kind.

export type AccessNeed = { kind: "ssh"; host: string } | { kind: "merge"; repo: string }

/** Words after "ssh" that are not a host ("ssh key", "ssh into the box"). */
const NOT_HOSTS = new Set([
  "a", "an", "the", "to", "into", "on", "in", "as", "via", "and", "or", "with", "from", "for", "is", "it",
  "key", "keys", "access", "agent", "config", "connection", "session", "port", "tunnel", "login",
  "server", "box", "host", "machine", "command", "user", "there", "that", "this",
])

/** `ssh deploy@web-1`, `ssh -p 2222 web-1`, `ssh to web-1`, `ssh into web-1`.
 *  Group 1 is the `user@` part when there is one, group 2 the host. */
const SSH = /\bssh\s+(?:(?:to|into|on)\s+(?:the\s+)?)?(?:-[a-zA-Z]+(?:\s+(?!-)\S+)?\s+)*([\w.-]+@)?([A-Za-z0-9][\w.-]*[A-Za-z0-9]|[A-Za-z0-9])/gi
/** owner/repo#12, group/sub/repo!7, and PR / MR links, with or without
 *  the `https://`: a first segment with a dot (`github.com/`) is the
 *  forge's host, not part of the repo. */
const REPO_REF = /(?:https?:\/\/[^\s/]+\/|(?<![\w./-])[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\/)?([A-Za-z0-9][\w.-]*(?:\/[A-Za-z0-9][\w.-]*)+?)(?:#\d+|!\d+|\/pull\/\d+|\/-\/merge_requests\/\d+)/g
/** "merge" asked for, not one ruled out or only placed in time: "do not
 *  merge", "don't merge", "never merge", "no merge", "without merging",
 *  "before you merge", "after the merge" are not asks. */
const MERGE = /\bmerg(?:e|ing)\b/gi
const NOT_AN_ASK = /\b(?:do\s+not|does\s+not|don['\u2019]?t|doesn['\u2019]?t|not|never|no|without|before|after|until)\s+(?:[\w'\u2019]+\s+){0,2}$/i

/** A host-like token: has a dot, dash or digit (`web-1`, `db.example.com`,
 *  `host2`), so a plain word after "ssh" ("ssh works on web-1") is not
 *  read as a host. Plain names count when written `user@name` or when an
 *  agent declares them in `reach.hosts`. */
function hostLike(host: string, hadUser: boolean, known: ReadonlySet<string>): boolean {
  return hadUser || /[.\-\d]/.test(host) || known.has(host)
}

function asksToMerge(sentence: string): boolean {
  for (const m of sentence.matchAll(MERGE)) {
    if (!NOT_AN_ASK.test(sentence.slice(0, m.index))) return true
  }
  return false
}

/** What the hand-off text asks the callee to reach. Only explicit asks
 *  count: a host-like name after "ssh", a repo reference in a sentence
 *  that asks for a merge (not "do not merge"). Nothing else is guessed.
 *  `knownHosts` are names some agent declares, read as hosts even when
 *  they are plain words. */
export function needsOf(message: string, knownHosts: Iterable<string> = []): AccessNeed[] {
  const known = new Set([...knownHosts].map((h) => h.toLowerCase()))
  const out: AccessNeed[] = []
  const seen = new Set<string>()
  const add = (n: AccessNeed) => {
    const key = n.kind === "ssh" ? `ssh:${n.host}` : `merge:${n.repo}`
    if (!seen.has(key)) { seen.add(key); out.push(n) }
  }
  for (const m of message.matchAll(SSH)) {
    const host = m[2].toLowerCase().replace(/\.$/, "")
    if (NOT_HOSTS.has(host) || /^\d+$/.test(host)) continue
    if (hostLike(host, !!m[1], known)) add({ kind: "ssh", host })
  }
  for (const sentence of message.split(/(?<=[.!?])\s+|\n+/)) {
    if (!asksToMerge(sentence)) continue
    for (const m of sentence.matchAll(REPO_REF)) add({ kind: "merge", repo: m[1].toLowerCase() })
  }
  return out
}

function listOf(def: AgentDef | undefined, kind: AccessNeed["kind"]): string[] | undefined {
  const reach = def?.reach
  if (!reach) return undefined
  return kind === "ssh" ? reach.hosts : reach.merge
}

function covers(list: string[], value: string): boolean {
  return list.some((v) => v === "*" || v.toLowerCase() === value)
}

/** The needs `def` declares the kind of access for but does not cover. */
export function missingAccess(def: AgentDef | undefined, needs: AccessNeed[]): AccessNeed[] {
  return needs.filter((n) => {
    const list = listOf(def, n.kind)
    return !!list && !covers(list, n.kind === "ssh" ? n.host : n.repo)
  })
}

/** Agents on this machine that declare every one of `needs`. */
export function agentsWithAccess(agents: Record<string, AgentDef>, needs: AccessNeed[], except: string[]): string[] {
  return Object.entries(agents)
    .filter(([id, def]) => !except.includes(id) && needs.every((n) => {
      const list = listOf(def, n.kind)
      return !!list && covers(list, n.kind === "ssh" ? n.host : n.repo)
    }))
    .map(([id]) => id)
    .sort()
}

function label(n: AccessNeed): string {
  return n.kind === "ssh" ? `ssh to ${n.host}` : `merge in ${n.repo}`
}

/**
 * Why a hand-off to `callee` must be refused for missing access, or null.
 * `except` names agents not to suggest (the caller). The note names what
 * is missing and, when one exists, the agent to send it to instead.
 */
export function capabilityRefusal(
  callee: string,
  message: string,
  agents: Record<string, AgentDef>,
  except: string[] = [],
): { why: string; missing: AccessNeed[]; instead: string[] } | null {
  const def = agents[callee]
  if (!def?.reach) return null
  const declared = Object.values(agents).flatMap((a) => a.reach?.hosts ?? []).filter((h) => h !== "*")
  const needs = needsOf(message, declared)
  if (needs.length === 0) return null
  const missing = missingAccess(def, needs)
  if (missing.length === 0) return null
  const instead = agentsWithAccess(agents, needs, [callee, ...except])
  const what = missing.map(label).join(", ")
  const why = `Agent "${callee}" declares no reach for ${what}, so it could not do this. ` +
    (instead.length
      ? `Send it to ${instead.map((a) => `"${a}"`).join(" or ")} instead, which declares it.`
      : "No agent on this machine declares it: ask the owner who can, or do the part that needs it yourself.")
  return { why, missing, instead }
}
