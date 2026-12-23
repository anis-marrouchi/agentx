import { findQuote, type OwnerMessage } from "./owner-words"
import { parseVersion, parseWork, shortHash, type VersionRef } from "./version-ref"
import type { WorkVersion, WorkVersionStore } from "./work-versions"

// --- POST /versions: the daemon side of `agentx_version` (#3727) ---
//
// An agent that heard the owner's answer in a chat or a talk saves it here.
// The agent's word is not enough: the quote has to be in what the owner
// said to it, and the version has to be the only one they could mean.

export interface VersionsDeps {
  store: WorkVersionStore
  /** The running turn the call proves. */
  caller: { agentId: string; owner: boolean; taskId: string } | null
  /** The owner's messages in the chat of that turn, newest first. */
  messages: (taskId: string) => OwnerMessage[]
  /** When an agent was last told to ask which version, by agent and work. */
  asked: Map<string, number>
  now?: () => number
}

export interface VersionsReply { status: number; body: { error: string } | { version: WorkVersion } | { versions: WorkVersion[] } }

const ASKED_MAX = 200
const refuse = (status: number, error: string): VersionsReply => ({ status, body: { error } })
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "")
const day = (at: number | null) => (at ? new Date(at).toISOString().slice(0, 16).replace("T", " ") : "not recorded")

export function handleVersions(input: Record<string, unknown>, deps: VersionsDeps): VersionsReply {
  const { caller, store } = deps
  if (!caller) return refuse(403, "only an agent's running turn can use this")
  const action = text(input.action)
  if (action === "list") {
    const work = parseWork(input.work)
    return work ? { status: 200, body: { versions: store.of([work]) } } : refuse(400, "name the work item: a link to the issue or change, or owner/repo#12")
  }
  if (action !== "shown" && action !== "answer") return refuse(400, "action must be shown, answer or list")
  const named = parseVersion(input)
  if (!named.ok) return refuse(400, named.error)
  const maker = text(input.maker) || caller.agentId
  if (action === "shown") return { status: 201, body: { version: store.shown({ ...named.value, maker, at: (deps.now ?? Date.now)() }) } }
  return saveAnswer(input, named.value, maker, caller, deps)
}

function saveAnswer(input: Record<string, unknown>, named: VersionRef, maker: string, caller: NonNullable<VersionsDeps["caller"]>, deps: VersionsDeps): VersionsReply {
  const { store } = deps
  const answer = text(input.answer).toLowerCase()
  if (answer !== "yes" && answer !== "no") return refuse(400, "answer must be yes or no")
  if (!caller.owner) return refuse(403, "the owner did not start this turn, so it cannot carry their answer. Raise an approval card that names the version")
  const heard = findSaid(deps.messages(caller.taskId), text(input.words))
  if (!heard) return refuse(409, "these words are not in the owner's recorded messages to you in this chat. Quote them exactly, or raise an approval card that names the version")

  const choice = otherVersions(store, named)
  const key = `${caller.agentId}|${named.work}`
  if (choice.length && heard.message.at <= (deps.asked.get(key) ?? Infinity)) {
    remember(deps.asked, key, (deps.now ?? Date.now)())
    return refuse(409, `the owner could mean more than one version of ${named.work}: ${[named, ...choice].map(describe).join("; ")}. Ask the owner which one, then save their new answer`)
  }
  const shownAt = store.get(named.work, named.hash)?.shownAt
  if (shownAt && heard.message.at < shownAt) return refuse(409, `the owner said this before this version was shown to them (${day(shownAt)}). Ask them again`)

  const version = store.answer({
    ...named, maker, approved: answer === "yes", words: heard.quote, saidAt: heard.message.at,
    saidWhere: `${heard.message.channel}, run ${heard.message.taskId}`,
  })
  deps.asked.delete(key)
  return { status: 201, body: { version } }
}

function findSaid(messages: readonly OwnerMessage[], words: string): { message: OwnerMessage; quote: string } | null {
  for (const message of messages) {
    const quote = findQuote(message.words, words)
    if (quote) return { message, quote }
  }
  return null
}

/** The other versions of the same work that wait for an answer too. */
const otherVersions = (store: WorkVersionStore, named: VersionRef) => store.waiting(named.work).filter((v) => v.hash !== named.hash)

const describe = (v: VersionRef & { shownAt?: number | null }) => `${v.link} (${shortHash(v.hash)}${v.shownAt ? `, shown ${day(v.shownAt)}` : ""})`

function remember(asked: Map<string, number>, key: string, at: number): void {
  asked.delete(key)
  asked.set(key, at)
  if (asked.size > ASKED_MAX) asked.delete(asked.keys().next().value!)
}
