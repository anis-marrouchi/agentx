// --- What the Queue page says about a run (#3267) ---
//
// Built where the run enters the queue, so the page never guesses it from
// a channel name: what the run is doing, who asked and which issue or PR
// it is about. Display only; nothing here decides anything.
import { homeRefsOf, normalizeHome } from "../a2a/home"
import { redactSecrets } from "../agents/memory-trust"
import { ltRequestId, ltTitle } from "../daemon/ui/pages/wall-tree"
import { askedFirstOfRoot } from "../jobs/asked-first"
import { carriedOriginOf, isInsideDelegation } from "../a2a/initiator"
import { askOf, headlineOf, HEADLINE_MAX } from "../jobs/headline"

/** What the code that starts a run knows better than its message does,
 *  carried as `context.queueCard`: a hand-off's headline, a job's. */
export interface QueueCardHint { headline?: string; requester?: string; home?: string }

/** The issue or PR a run is about; `url` when a link to it is known. */
export interface RunHome { ref: string; url?: string }

/** What a queue entry says about its run besides the headline. */
export interface RunFacts {
  /** Who asked: an agent id, or a person's name. */
  requester?: string
  /** Who started the chain (#3341), when not the one who asked here. */
  askedFirst?: string
  home?: RunHome
  /** The request it works on, which has its own Task page. */
  requestId?: string
  /** The run itself, once it has started. */
  runId?: string
  /** The plan step it is on, "Run the tests (2/4)". */
  step?: string
}

export interface CardTask {
  message?: string
  workKey?: string
  context?: { channel?: string; chatId?: string; sender?: string; home?: unknown; queueCard?: unknown }
}

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined)

function clip(s: string): string {
  const flat = redactSecrets(s).replace(/\s+/g, " ").trim()
  return flat.length > HEADLINE_MAX ? `${flat.slice(0, HEADLINE_MAX - 1).trimEnd()}…` : flat
}

function homeOf(named: string | undefined, ask: string): RunHome | undefined {
  const links = (s: string) => s.match(/https?:\/\/[^\s<>()"']+[^\s<>()"'.,;:]/g) ?? []
  const ref = [normalizeHome(named), ...homeRefsOf(ask)].find((r) => r && /[#!]\d+$/.test(r) && !r.includes("://"))
  if (!ref) return undefined
  const url = [...links(named ?? ""), ...links(ask)].find((l) => normalizeHome(l) === ref)
  return { ref, ...(url ? { url } : {}) }
}

/** The headline and facts of a run about to enter the queue.
 *  `preview` is its short text (registry runPreview); `person` the name of
 *  the person behind the turn, when known. */
export function runCard(task: CardTask, preview: string, person?: string): { headline: string; facts: RunFacts } {
  const ctx = task.context ?? {}
  const hint = (ctx.queueCard && typeof ctx.queueCard === "object" ? ctx.queueCard : {}) as QueueCardHint
  const ask = askOf(task.message ?? "")
  const run = { id: "", messagePreview: preview, channel: ctx.channel, chatId: ctx.chatId, sender: ctx.sender }

  const sender = text(ctx.sender)
  const agent = sender?.startsWith("agent:") ? sender.slice("agent:".length)
    : /^a2a:([^:?]+):/.exec(ctx.chatId ?? "")?.[1]
  const named = sender && !/^(system:|agent$|operator$)/.test(sender) ? sender : undefined
  const requester = text(hint.requester) ?? agent ?? person ?? named

  const root = carriedOriginOf(task.context)
  // A turn that started its own chain has no one before it to name.
  const passedOn = root && (root.chatId !== ctx.chatId || isInsideDelegation(ctx))
  const first = passedOn ? askedFirstOfRoot(root)?.name : undefined
  const askedFirst = first && first !== requester && first !== person ? first : undefined

  const home = homeOf(text(hint.home) ?? text(ctx.home), ask)
  const requestId = text(task.workKey) ?? text(ltRequestId(run))
  return {
    headline: clip(headlineOf(hint.headline, ask) ?? ltTitle(run, null)),
    facts: { ...(requester ? { requester } : {}), ...(askedFirst ? { askedFirst } : {}), ...(home ? { home } : {}), ...(requestId ? { requestId } : {}) },
  }
}
