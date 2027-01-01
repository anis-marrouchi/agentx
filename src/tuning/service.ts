// --- One tuning call per run, and the briefing it gives (#2490) ---
//
// Bounds: one call per run; the daemon's facts first, an agent only for
// what it alone knows; an agent is asked only when it worked on the same
// home since the last run and that run is at least ASK_AFTER_MS old, so a
// frequent schedule never costs a model call; a reply never starts
// another call; whoever has nothing newer stays silent. Nothing here may
// stop a run: a fact that cannot be read is left out and logged.

import { homeRefsOf, normalizeHome } from "@/a2a/home"
import { localFacts, type FactDeps, type LocalFacts } from "./facts"
import type { HomeReader } from "./forge"
import {
  callSummary, FACTS_WINDOW_MS, MAX_CHANGES, MAX_HOMES, MAX_REPLY_WINDOW_MS, oneLine, parseReply, replySummary, TUNING_CALL, TUNING_PATH, TUNING_REPLY,
  type TuningCall, type TuningChange, type TuningReply, type TuningTrigger,
} from "./call"
import { situationText } from "./situation"

export interface TuningSettings { enabled: boolean; askAgents: boolean; replyWindowSeconds: number; maxAgents: number }

/** A job that ran more recently than this asks no agent. */
export const ASK_AFTER_MS = 12 * 3_600_000
/** Less time than this is not enough for an agent's turn. */
const MIN_ASK_MS = 20_000
/** Kept back from the window so a peer's answer still arrives in it. */
const PEER_MARGIN_MS = 5_000
const MAX_ASKS_AT_ONCE = 3

export interface TuningDeps extends FactDeps {
  node: () => string
  settings: () => TuningSettings
  release: () => string | null
  /** One event on this node's bus. */
  emit: (name: string, summary: string, ref: string, expiresAt: string) => void
  /** Healthy mesh peers. */
  peers: () => string[]
  post: (peer: string, path: string, body: Record<string, unknown>, timeoutMs: number) => Promise<{ status: number; body: unknown }>
  /** One read-only turn of an agent on this node; its answer, or null. */
  ask: (agentId: string, text: string, callId: string, timeoutMs: number) => Promise<string | null>
  /** It is on this node and can be held to read-only for the answer. */
  canAsk: (agentId: string) => boolean
  home?: HomeReader
  /** Runs that ended in the chat a job posts to. */
  chatRuns?: (channel: string, chatId: string, since: number) => number
  log: (msg: string) => void
  now?: () => number
  id: () => string
}

export interface BriefInput {
  agent: string
  job: string
  trigger: TuningTrigger
  /** What the run is asked to do: read for links and the one-line plan. */
  text: string
  home?: string
  goal?: string
  taskType?: string
  /** End of the last successful run, ms. */
  lastRunAt?: number
  /** The chat the job posts to. */
  postsTo?: { channel: string; chatId: string }
  standing?: boolean
  marker?: boolean
  /** A second try of the same run: facts again, but no second call. */
  again?: boolean
  /** The run cannot wait for an agent's answer. */
  hurry?: boolean
}

export class TuningService {
  private asking = 0

  constructor(private readonly deps: TuningDeps) {}

  private now(): number { return this.deps.now?.() ?? Date.now() }

  /** The text for the top of the run; undefined when turned off or when
   *  it could not be made (the run then goes ahead without it). */
  async brief(input: BriefInput): Promise<string | undefined> {
    const s = this.deps.settings()
    if (!s.enabled) return undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const late = new Promise<never>((_, no) => {
        timer = setTimeout(() => no(new Error("it took too long")), Math.min(s.replyWindowSeconds * 1000, MAX_REPLY_WINDOW_MS) + FACTS_WINDOW_MS * 2)
      })
      return await Promise.race([this.build(input, s), late])
    } catch (e: any) {
      this.deps.log(`[tuning] ${input.job}: no situation check: ${e?.message ?? e}`)
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }

  private async build(input: BriefInput, s: TuningSettings): Promise<string> {
    const now = this.now()
    const ask = s.askAgents && !input.again && !input.hurry && input.lastRunAt !== undefined && now - input.lastRunAt >= ASK_AFTER_MS
    const windowMs = ask ? Math.min(s.replyWindowSeconds * 1000, MAX_REPLY_WINDOW_MS) : FACTS_WINDOW_MS
    const call = this.callOf(input, now, now + windowMs)
    if (!input.again) this.emit(TUNING_CALL, callSummary(call), call)

    const aboutSomething = call.subject.homes.length > 0 || call.subject.topics.some((t) => t.startsWith("goal:"))
    const [mine, home, peers] = await Promise.all([
      this.gather(call, ask),
      this.homeNow(call, input.text),
      input.again || !aboutSomething ? [] : this.askPeers(call, windowMs),
    ])
    const replies = [...mine.replies]
    const extra: TuningChange[] = [...home.changes]
    if (input.postsTo && input.lastRunAt !== undefined && this.deps.chatRuns) {
      const n = this.deps.chatRuns(input.postsTo.channel, input.postsTo.chatId, input.lastRunAt)
      if (n) extra.push({ what: `${n >= 100 ? "100 or more" : n} agent answer(s) in the chat this job posts to` })
    }
    if (extra.length) replies.unshift({ callId: call.id, from: this.deps.node(), changes: extra, concern: "none" })
    const release = this.deps.release()
    return situationText({
      ...(call.lastRunAt ? { lastRunAt: call.lastRunAt } : {}),
      current: [...(release ? [`AgentX release ${release} on ${this.deps.node()}`] : []), ...home.current],
      acting: [...mine.facts.acting, ...peers.flatMap((p) => p.acting)],
      replies: [...replies, ...peers.flatMap((p) => p.replies)],
      ...(input.standing ? { standing: true } : {}),
      ...(input.marker ? { marker: true } : {}),
    })
  }

  private callOf(input: BriefInput, now: number, replyBy: number): TuningCall {
    const own = normalizeHome(input.home)
    return {
      id: this.deps.id(),
      agent: input.agent,
      job: input.job,
      trigger: input.trigger,
      subject: {
        homes: [...new Set([...(own ? [own] : []), ...homeRefsOf(input.text)])].slice(0, MAX_HOMES),
        topics: [...(input.goal ? [`goal:${input.goal}`] : []), ...(input.taskType ? [input.taskType] : [])],
        artifacts: [...new Set(input.text.match(/https?:\/\/[^\s<>()"']+/g) ?? [])].filter((l) => !homeRefsOf(l).length).slice(0, 5),
      },
      ...(input.lastRunAt !== undefined ? { lastRunAt: new Date(Math.min(input.lastRunAt, now)).toISOString() } : {}),
      plan: oneLine(input.text.split("\n").find((l) => l.trim()) ?? "", 200),
      needs: ["current release", "recent work on the subject", "who is on it now"],
      replyBy: new Date(replyBy).toISOString(),
    }
  }

  /** What a peer is told about its call: this node's facts, then the
   *  agents here that know more. No event of theirs is called back. */
  async answer(call: TuningCall): Promise<{ replies: TuningReply[]; acting: string[] }> {
    const s = this.deps.settings()
    if (!s.enabled) return { replies: [], acting: [] }
    this.emit(TUNING_CALL, callSummary(call), call)
    const old = call.lastRunAt !== undefined && this.now() - Date.parse(call.lastRunAt) >= ASK_AFTER_MS
    const r = await this.gather(call, s.askAgents && old, PEER_MARGIN_MS)
    return { replies: r.replies, acting: r.facts.acting }
  }

  private async gather(call: TuningCall, ask: boolean, marginMs = 0): Promise<{ facts: LocalFacts; replies: TuningReply[] }> {
    const facts = await localFacts(call, this.deps.node(), this.deps).catch((e: any): LocalFacts => {
      this.deps.log(`[tuning] ${call.job}: facts not read: ${e?.message ?? e}`)
      return { changes: [], acting: [], agents: [] }
    })
    const replies: TuningReply[] = []
    if (facts.changes.length) replies.push({ callId: call.id, from: this.deps.node(), changes: facts.changes.slice(0, MAX_CHANGES), concern: "none" })
    if (ask) {
      const left = Math.min(Date.parse(call.replyBy) - this.now(), MAX_REPLY_WINDOW_MS) - marginMs
      const who = left >= MIN_ASK_MS ? facts.agents.filter((a) => a !== call.agent && this.deps.canAsk(a)).slice(0, this.deps.settings().maxAgents) : []
      const said = await Promise.all(who.map((a) => this.askAgent(a, call, facts, left)))
      replies.push(...said.filter((r): r is TuningReply => !!r))
    }
    for (const r of replies) this.emit(TUNING_REPLY, replySummary(r), call)
    return { facts, replies }
  }

  private async askAgent(agentId: string, call: TuningCall, facts: LocalFacts, ms: number): Promise<TuningReply | null> {
    if (this.asking >= MAX_ASKS_AT_ONCE) return null
    this.asking++
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const late = new Promise<null>((r) => { timer = setTimeout(() => r(null), ms) })
      const text = await Promise.race([this.deps.ask(agentId, askText(call, facts), call.id, ms), late])
      return text ? replyOf(text, call.id, `${agentId}@${this.deps.node()}`) : null
    } catch (e: any) {
      this.deps.log(`[tuning] ${call.job}: ${agentId} not asked: ${e?.message ?? e}`)
      return null
    } finally {
      clearTimeout(timer)
      this.asking--
    }
  }

  private async askPeers(call: TuningCall, windowMs: number): Promise<Array<{ replies: TuningReply[]; acting: string[] }>> {
    return Promise.all(this.deps.peers().map(async (peer) => {
      try {
        const r = await this.deps.post(peer, TUNING_PATH, call as unknown as Record<string, unknown>, windowMs)
        // 404: a peer on an older release. It simply does not answer.
        if (r.status !== 200) return { replies: [], acting: [] }
        const b = (r.body ?? {}) as { replies?: unknown; acting?: unknown }
        const replies = (Array.isArray(b.replies) ? b.replies.slice(0, 5) : [])
          .map((x) => parseReply(x, call.id)).filter((x): x is TuningReply => !!x)
          // Named after the peer that answered, whatever it calls itself.
          .map((x) => ({ ...x, from: x.from.includes("@") ? `${x.from.split("@")[0]}@${peer}` : peer }))
        for (const x of replies) this.emit(TUNING_REPLY, replySummary(x), call)
        return { replies, acting: (Array.isArray(b.acting) ? b.acting : []).slice(0, 5).map((x) => oneLine(x, 200)).filter(Boolean) }
      } catch (e: any) {
        this.deps.log(`[tuning] ${call.job}: ${peer} did not answer: ${e?.message ?? e}`)
        return { replies: [], acting: [] }
      }
    }))
  }

  private async homeNow(call: TuningCall, text: string): Promise<{ current: string[]; changes: TuningChange[] }> {
    const current: string[] = []
    const changes: TuningChange[] = []
    const since = call.lastRunAt ? Date.parse(call.lastRunAt) : undefined
    const read = this.deps.home
    if (!read) return { current, changes }
    await Promise.all(call.subject.homes.map(async (home) => {
      const h = await read(home, text).catch((e: any) => ({ error: String(e?.message ?? e) }))
      if (!h) return
      if ("error" in h) { current.push(`${home} could not be read (${oneLine(h.error, 120)})`); return }
      const prs = h.openPrs.map((p) => p.link ?? p.ref).join(", ")
      current.push(`${home} is ${h.state}${prs ? `, open change(s) naming it: ${prs}` : ""}`)
      if (since !== undefined && h.movedAt && h.movedAt > since) changes.push({ what: `${home} moved`, since: new Date(h.movedAt).toISOString() })
    }))
    return { current, changes }
  }

  private emit(name: string, summary: string, call: TuningCall): void {
    try { this.deps.emit(name, summary, call.id, call.replyBy) } catch (e: any) { this.deps.log(`[tuning] event not sent: ${e?.message ?? e}`) }
  }
}

export function askText(call: TuningCall, facts: LocalFacts): string {
  const about = [...call.subject.homes, ...call.subject.topics].join(", ")
  return [
    `[Tuning call] ${call.agent} is about to run "${call.job}" about ${about}. Its last run was ${call.lastRunAt}. Its plan, in its words: "${call.plan}"`,
    "You worked on this since then. Do you know of a change that matters to that plan and is not listed here?",
    ...(facts.changes.length ? ["Already known:", ...facts.changes.map((c) => `- ${c.what}`)] : []),
    "Answer from what you know; do not start work, message anyone or do the job yourself.",
    "Nothing to add: reply NOTHING. Otherwise reply with at most 3 lines, each starting with \"- \", and, only if the job should not go ahead as planned, one more line: CONCERN=hold or CONCERN=stop, then why.",
  ].join("\n")
}

/** An agent's answer as a reply: its "- " lines and its concern. Anything
 *  else it wrote is left out, so a chatty "nothing new" stays silence. */
export function replyOf(text: string, callId: string, from: string): TuningReply | null {
  const all = text.split("\n").map((l) => l.trim())
  const c = all.map((l) => /^[*_`]*CONCERN=(hold|stop)\b[*_`\s:,.—–-]*(.*)$/i.exec(l)).find(Boolean)
  return parseReply({
    callId, from,
    changes: all.filter((l) => /^[-*] \S/.test(l)).slice(0, 3).map((l) => ({ what: l.slice(2) })),
    concern: c ? c[1].toLowerCase() : "none",
    note: c?.[2],
  }, callId)
}
