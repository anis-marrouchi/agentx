import { evaluateBranch, getByPath } from "../engine"
import { classifyHandler } from "./classify"
import { renderParams, render } from "../template"
import { nodeConcurrencyGate, nodeKey } from "../node-concurrency"
import { wakeConfig } from "../wake"
import type { NodeContext, NodeHandler, NodeResult } from "./types"
import { FOLLOW_UP_HANDLERS, isSupervised, supervisedResult, supervisedSuffix } from "./follow-up"
import { sendToChat } from "@/situations/send-to-chat"
import { leaseHomeOfText } from "@/agents/work-lane"
import { failOrContinue, heldText, queueConfigOf, queueTimeoutText, StepWait } from "./agent-queue"

// --- Node handlers (Phase 1 set) ---
//
// Phase 1 ships: trigger.* (passthrough), agent, branch, action.send,
// action.createIssue, end. Phase 2 adds checkpoint + label verbs.
// Phase 3 adds react / editMessage / logTime / callHTTP / createCard /
// trigger.cron / trigger.hook / trigger.manual specialisations.
//
// Each handler validates the shape of `node.config` locally and narrows the
// channel adapter it needs to just the method it calls. Failures log and
// return { error }; the dispatcher converts that into a failed-run state.

/** Trigger nodes' output is pre-seeded into `run.context[triggerId]` by the
 *  dispatcher when the run is created — they never actually "execute" here.
 *  This handler is just a passthrough for completeness. */
const triggerHandler: NodeHandler = async (ctx) => {
  const output = ctx.run.context[ctx.node.id] ?? {}
  return { output }
}

const agentHandler: NodeHandler = async (ctx) => {
  const cfg = ctx.node.config
  // A template may name the agent from the run's inputs ("{{start.agent}}",
  // the situation-close workflow, #1892 phase 4).
  const rawAgent = String(cfg.agentId ?? "")
  const agentId = rawAgent.includes("{{") ? render(rawAgent, ctx.run.context as unknown as Record<string, unknown>).trim() : rawAgent
  const promptTemplate = String(cfg.prompt ?? "")
  if (!agentId) return { error: `agent node "${ctx.node.id}" missing config.agentId` }

  // A followed step (#788) tells the agent how to say it is done.
  const supervised = isSupervised(ctx)
  // Re-entered by a resume signal (#870): the agent's resume plan first.
  const resumed = resumeNoteFor(ctx)
  const prompt = (resumed ? `${resumed}\n\n` : "") + render(promptTemplate, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow })
    + (supervised ? supervisedSuffix(ctx.run, ctx.node.id) : "")
  const timeoutMinutes = typeof cfg.timeoutMinutes === "number" ? cfg.timeoutMinutes : undefined
  // Step autonomy. An unrecognised value fails the step rather than
  // silently running it at full power.
  const autonomy = cfg.autonomy === undefined || cfg.autonomy === null ? undefined : String(cfg.autonomy)
  if (autonomy !== undefined && autonomy !== "report" && autonomy !== "propose" && autonomy !== "act") {
    return { error: `agent node "${ctx.node.id}" has invalid autonomy "${autonomy}" (expected report, propose or act)` }
  }

  // Waiting for room on the node (#2334). An unknown value fails the step
  // rather than running it at a priority nobody asked for.
  const queueCfg = queueConfigOf(cfg, timeoutMinutes)
  if ("error" in queueCfg) return { error: `agent node "${ctx.node.id}" ${queueCfg.error}` }
  const q = queueCfg

  // The step's home (#2084): one run of the agent at a time on it. Empty
  // after rendering: no home. A bare `#12` or `!12` names different work
  // in every repository, so it fails the step instead of locking nothing.
  const rawHome = cfg.home === undefined || cfg.home === null ? "" : render(String(cfg.home), ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow }).trim()
  const home = rawHome ? leaseHomeOfText(rawHome) : null
  if (rawHome && !home) {
    return { error: `agent node "${ctx.node.id}" has home "${rawHome.slice(0, 120)}", which is not a project issue or merge request (group/project#12, group/project!12 or a link)` }
  }

  // Optional per-node concurrency cap. When N runs of this workflow all
  // arrive at the same hot node, the gate serializes execution past N
  // active. Prevents the scenario where a burst of triggers fans out
  // every concurrent run to the same agent and multiplies token spend.
  const maxConcurrent = typeof cfg.maxConcurrent === "number" && cfg.maxConcurrent > 0
    ? cfg.maxConcurrent
    : null
  const gateKey = maxConcurrent ? nodeKey(ctx.workflow.id, ctx.node.id) : null

  // The step's queue clock (#2334) starts here, before the node's own cap:
  // every minute the step waits to start counts, wherever it waits.
  const queuedAt = Date.now()
  const wait = new StepWait(q.queueLimitMs)
  let gateHeld = false
  try {
    if (gateKey && maxConcurrent) {
      const before = nodeConcurrencyGate.stats(gateKey)
      if (before.active >= maxConcurrent) {
        ctx.log(`[node:${ctx.node.id}] gated: ${before.active} active (cap ${maxConcurrent}), ${before.waiting + 1} waiting`)
      }
      const acquired = nodeConcurrencyGate.acquire(gateKey, maxConcurrent)
      gateHeld = await wait.race(acquired)
      // Out of time first: the slot it gets later is given straight back.
      if (!gateHeld) void acquired.then(() => nodeConcurrencyGate.release(gateKey))
    }
    if (wait.timedOut) return failOrContinue(ctx, agentId, q.onError, "queue_timeout", queueTimeoutText(ctx.node.id, Date.now() - queuedAt, q.queueLimitMs, [`the step's own cap: ${maxConcurrent} at a time`]))
    return await runAgentStep()
  } finally {
    wait.stop()
    if (gateKey && gateHeld) nodeConcurrencyGate.release(gateKey)
  }

  async function runAgentStep(): Promise<NodeResult> {
    let heldBy: string[] = []
    const start = Date.now()
    try {
      const resp = await ctx.agents.execute({
        agentId,
        message: prompt,
        workflowRunId: ctx.run.id,
        workflowId: ctx.run.workflowId,
        timeoutMinutes,
        ...(autonomy ? { autonomy: autonomy as "report" | "propose" | "act" } : {}),
        ...(home ? { home } : {}),
        ...(q.priority ? { priority: q.priority } : {}),
        ...(wait.signal ? { signal: wait.signal } : {}),
        onStarted: () => wait.stop(),
        ...(q.heldNoticeMs > 0 ? {
          heldNoticeMs: q.heldNoticeMs,
          onHeld: (w: { waitedMs: number; blockedBy: string[]; position?: number; of?: number }) => {
            heldBy = w.blockedBy
            ctx.held?.(heldText(ctx.node.id, agentId, Date.now() - queuedAt, w))
          },
        } : {}),
      })
      const durationMs = Date.now() - start
      // Out of queue time before the turn started (#2334): its own kind, so
      // the workflow can route it. A turn that started anyway is kept.
      if (resp.error && wait.timedOut && !wait.started) {
        return failOrContinue(ctx, agentId, q.onError, "queue_timeout", queueTimeoutText(ctx.node.id, Date.now() - queuedAt, q.queueLimitMs, heldBy))
      }
      // A stop signal (#870): the run pauses at this step, it does not fail.
      // A resume signal re-enters the step with the agent's plan.
      // The daemon stopped before the turn started (#2436): nothing ran, so
      // the run pauses here and the next daemon runs the step again.
      if (resp.error && resp.queueClosed) {
        ctx.log(`[node:${ctx.node.id}] agent "${agentId}" not started: the daemon is restarting; run paused at this step until the next start`)
        return { paused: true, pausedAt: { kind: "queueClosed", nodeId: ctx.node.id, agentId } }
      }
      if (resp.error && resp.errorKind === "stopped") {
        ctx.log(`[node:${ctx.node.id}] agent "${agentId}" stopped by a signal; run paused at this step`)
        return {
          paused: true,
          pausedAt: { kind: "agentStop", nodeId: ctx.node.id, agentId, ...(resp.runTaskId ? { taskId: resp.runTaskId } : {}) },
        }
      }
      if (resp.error) {
        const kind = resp.errorKind ?? "unknown"
        ctx.log(`[node:${ctx.node.id}] agent "${agentId}" failed (${kind}): ${resp.error}`)
        // Followed: a failed turn is a stall, nudged like any other.
        if (supervised) return supervisedResult(ctx, agentId, { error: `[${kind}] ${resp.error}`, output: { error: `[${kind}] ${resp.error}` } })
        // Prefix the kind onto the run-level error string so the workflow
        // execution log and dashboard surface a stable, parseable token.
        // The friendly message follows verbatim for operators reading the log.
        return failOrContinue(ctx, agentId, q.onError, kind, resp.error)
      }
      const parser = String(cfg.resultParser ?? "acme-result-token")
      const parsed = parser === "json" ? extractJsonBlock(resp.content) : parseResultToken(resp.content)
      const output = {
        reply: resp.content,
        result: parsed.result,
        json: parsed.json,
        taskId: resp.taskId,
        durationMs,
        ...(resp.autonomyBlocks?.length ? { autonomyBlocks: resp.autonomyBlocks } : {}),
      }
      if (supervised) return supervisedResult(ctx, agentId, { output, result: parsed.result, reply: resp.content })
      return { output }
    } catch (e: any) {
      ctx.log(`[node:${ctx.node.id}] agent "${agentId}" threw: ${e.message}`)
      return { error: e.message }
    }
  }
}

/** The resume note a resume signal left for this step (#870): the newest
 *  history entry of the node is its `resumed` entry, so the note is used
 *  once, by the turn that re-enters the step. */
function resumeNoteFor(ctx: NodeContext): string | undefined {
  const last = [...(ctx.run.history ?? [])].reverse().find((h) => h.nodeId === ctx.node.id)
  const note = last?.status === "resumed" ? last.output?.resumeNote : undefined
  return typeof note === "string" && note ? note : undefined
}

const branchHandler: NodeHandler = async (ctx) => {
  const port = evaluateBranch(ctx.node, ctx.run.context as unknown as Record<string, unknown>)
  if (!port) {
    ctx.log(`[node:${ctx.node.id}] branch matched no case and no default port`)
    return { output: { port: null } }
  }
  return { output: { port }, port }
}

/** Send a message via any channel adapter with a `send()` method.
 *
 *  Account inheritance: when `accountId` isn't set on this node, fall back to
 *  the trigger's `accountId` so workflow replies go out on the SAME bot the
 *  message arrived on. Without this, multi-account adapters (Telegram) would
 *  resolve the token via `chatAccountMap` — last bot to chat with the user —
 *  and the same agent's reply could leak through any of N bots depending on
 *  who messaged first. Authors can still override by setting `accountId`
 *  explicitly in the node config. */
const sendHandler: NodeHandler = async (ctx) => {
  const rendered = renderParams(ctx.node.config, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow })
  const channel = String(rendered.channel ?? "")
  const chatId = String(rendered.chatId ?? "")
  const text = String(rendered.text ?? "")
  if (!channel || !chatId) {
    // Surface which template source was empty — usually the culprit is an
    // unallowed env var or a typo in a {{node.path}} reference. Without
    // this the author sees only "needs channel + chatId" and has to dig.
    const rawChat = String((ctx.node.config as Record<string, unknown>).chatId ?? "")
    const rawChan = String((ctx.node.config as Record<string, unknown>).channel ?? "")
    const hints: string[] = []
    if (!channel) hints.push(`channel config="${rawChan}" rendered=""`)
    if (!chatId)  hints.push(`chatId config="${rawChat}" rendered=""`)
    if (/\{\{\s*env\./.test(rawChat) || /\{\{\s*env\./.test(rawChan)) {
      hints.push(`(env.* templates only resolve for names listed in workflow.envAllow and actually set in process.env)`)
    }
    return { error: `action.send "${ctx.node.id}" needs channel + chatId — ${hints.join("; ")}` }
  }

  const accountId = resolveAccountId(ctx, rendered.accountId)

  const adapter = ctx.channels[channel] as { name?: string; send?: (m: { channel: string; chatId: string; text: string; accountId?: string }) => Promise<string | void> } | undefined

  // Local-first: if this node hosts the channel, send through the live
  // adapter. Otherwise fall back to the mesh forwarder (the channel may live
  // on a peer — workflow on macbook, whatsapp on peer-server, etc.). Without
  // either, we hard-error rather than silently dropping.
  // A workflow's message in the conversation counts as a reply (#1892).
  if (adapter?.send) {
    try {
      const messageId = await sendToChat({ name: adapter.name ?? channel, send: adapter.send.bind(adapter) }, { channel, chatId, text, ...(accountId ? { accountId } : {}) }, { countsAsReply: true })
      return { output: { messageId: messageId ?? null } }
    } catch (e: any) {
      return { error: `action.send failed: ${e.message}` }
    }
  }

  if (ctx.forwardChannelSend) {
    try {
      const r = await ctx.forwardChannelSend({ channel, chatId, text, accountId, countsAsReply: true })
      return { output: { messageId: r.messageId, viaMesh: true } }
    } catch (e: any) {
      ctx.log(`[node:${ctx.node.id}] mesh-forward of "${channel}" send failed: ${e.message}`)
      return { error: `action.send via mesh failed: ${e.message}` }
    }
  }

  ctx.log(`[node:${ctx.node.id}] adapter "${channel}" not available locally and no mesh forwarder`)
  return { error: `channel "${channel}" not available (no local adapter, no mesh route)` }
}

/** Create an issue via the GitLab adapter's createIssue method. */
const createIssueHandler: NodeHandler = async (ctx) => {
  const rendered = renderParams(ctx.node.config, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow })
  const channel = String(rendered.channel ?? "gitlab")
  const project = String(rendered.project ?? "")
  const title = String(rendered.title ?? "")
  const description = String(rendered.description ?? "")
  const labels = Array.isArray(rendered.labels) ? (rendered.labels as string[]).map(String) : []
  const assignees = Array.isArray(rendered.assignees) ? (rendered.assignees as string[]).map(String) : []
  // New in #2085: "current", "none" or an id. Left out, the adapter's
  // issue-complete gate fills the month's milestone and logs it as fixed.
  const milestone = rendered.milestone == null || rendered.milestone === "" ? undefined : String(rendered.milestone)
  if (!project || !title) return { error: `action.createIssue "${ctx.node.id}" needs project + title` }

  // Resolve the originating agent id (if any) from the most recent upstream
  // agent-node execution, so per-agent token identity is preserved.
  const agentId = findUpstreamAgentId(ctx)

  const adapter = ctx.channels[channel] as {
    createIssue?: (args: {
      project: string; title: string; description?: string;
      labels?: string[]; assignees?: string[]; agentId?: string; milestone?: string
    }) => Promise<{ iid: number; url: string } | null>
  } | undefined
  if (!adapter?.createIssue) {
    return { error: `channel "${channel}" does not support createIssue` }
  }
  try {
    const result = await adapter.createIssue({ project, title, description, labels, assignees, agentId, milestone })
    if (!result) return { error: "createIssue returned null (see adapter log)" }
    return {
      output: {
        issue: {
          iid: result.iid,
          url: result.url,
          webUrl: result.url,
        },
      },
    }
  } catch (e: any) {
    return { error: `action.createIssue failed: ${e.message}` }
  }
}

const endHandler: NodeHandler = async () => ({ output: {} })

/** Checkpoint: pauses the run with a named state + a resume filter.  When an
 *  event matching the filter arrives later (webhook, manual), the dispatcher
 *  resumes the run by enqueueing the checkpoint's successors and seeding the
 *  incoming event as this node's output. */
const checkpointHandler: NodeHandler = async (ctx) => {
  const cfg = ctx.node.config
  const name = String(cfg.name ?? ctx.node.id)
  const waitFor = (cfg.waitFor ?? {}) as Record<string, unknown>
  const resumeMatch = (cfg.resumeMatch ?? {}) as Record<string, unknown>
  return {
    paused: true,
    pausedAt: {
      kind: "checkpoint",
      nodeId: ctx.node.id,
      checkpointName: name,
      // Consolidate waitFor + resumeMatch: when a future event arrives on
      // this run's entity, it's compared to both. waitFor is the canonical
      // shape (it mirrors a trigger.channel filter); resumeMatch is an
      // escape hatch for custom matches on event payload fields.
      resumeMatch: { ...waitFor, ...resumeMatch },
    },
  }
}

/** Action.setLabel: add / remove labels on a GitLab issue or MR. Looks up
 *  the project + iid from the config; defaults to `{{trigger.project}}` +
 *  `{{trigger.issue.iid}}` when those exist in the run context. */
const setLabelHandler: NodeHandler = async (ctx) => {
  const rendered = renderParams(ctx.node.config, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow })
  const channel = String(rendered.channel ?? "gitlab")
  const project = String(rendered.project ?? "")
  const iid = String(rendered.iid ?? "")
  const add = Array.isArray(rendered.add) ? (rendered.add as string[]).map(String) : []
  const remove = Array.isArray(rendered.remove) ? (rendered.remove as string[]).map(String) : []
  if (!project || !iid) return { error: `action.setLabel "${ctx.node.id}" needs project + iid (try {{trigger.project}} / {{trigger.issue.iid}})` }
  if (add.length === 0 && remove.length === 0) return { output: { skipped: true, reason: "no labels to add or remove" } }

  const adapter = ctx.channels[channel] as {
    setLabels?: (a: { project: string; kind?: "issue" | "merge_request"; iid: string; add?: string[]; remove?: string[]; agentId?: string }) => Promise<string[] | null>
  } | undefined
  if (!adapter?.setLabels) return { error: `channel "${channel}" does not support setLabels` }

  const agentId = findUpstreamAgentId(ctx)
  const kind = (rendered.kind === "merge_request" ? "merge_request" : "issue") as "issue" | "merge_request"
  try {
    const labels = await adapter.setLabels({ project, kind, iid, add, remove, agentId })
    if (!labels) return { error: "action.setLabel failed: the label change did not apply (see adapter log)" }
    return { output: { labels, add, remove } }
  } catch (e: any) { return { error: `action.setLabel failed: ${e.message}` } }
}

/** Action.readLabel: fetch the current labels on an issue/MR so downstream
 *  nodes can branch on them. Emits `{ labels: string[] }` to the run context. */
const readLabelHandler: NodeHandler = async (ctx) => {
  const rendered = renderParams(ctx.node.config, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow })
  const channel = String(rendered.channel ?? "gitlab")
  const project = String(rendered.project ?? "")
  const iid = String(rendered.iid ?? "")
  if (!project || !iid) return { error: `action.readLabel "${ctx.node.id}" needs project + iid` }

  const adapter = ctx.channels[channel] as {
    getLabels?: (a: { project: string; kind?: "issue" | "merge_request"; iid: string }) => Promise<string[] | null>
  } | undefined
  if (!adapter?.getLabels) return { error: `channel "${channel}" does not support getLabels` }

  const kind = (rendered.kind === "merge_request" ? "merge_request" : "issue") as "issue" | "merge_request"
  const labels = await adapter.getLabels({ project, kind, iid })
  return { output: { labels: labels ?? [] } }
}

/** Action.react: add an emoji reaction via the adapter's `react()` method.
 *  Telegram + WhatsApp implement it; others return "not supported". */
const reactHandler: NodeHandler = async (ctx) => {
  const rendered = renderParams(ctx.node.config, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow })
  const channel = String(rendered.channel ?? "")
  const chatId = String(rendered.chatId ?? "")
  const messageId = String(rendered.messageId ?? "")
  const emoji = String(rendered.emoji ?? "👀")
  if (!channel || !chatId || !messageId) return { error: `action.react "${ctx.node.id}" needs channel + chatId + messageId` }

  const accountId = resolveAccountId(ctx, rendered.accountId)
  const adapter = ctx.channels[channel] as { react?: (chatId: string, messageId: string, emoji?: string, accountId?: string) => Promise<void> } | undefined
  if (!adapter?.react) return { error: `channel "${channel}" does not support react` }
  try { await adapter.react(chatId, messageId, emoji, accountId); return { output: { emoji } } }
  catch (e: any) { return { error: `action.react failed: ${e.message}` } }
}

/** Action.editMessage: edit a previously-sent message in place. */
const editMessageHandler: NodeHandler = async (ctx) => {
  const rendered = renderParams(ctx.node.config, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow })
  const channel = String(rendered.channel ?? "")
  const chatId = String(rendered.chatId ?? "")
  const messageId = String(rendered.messageId ?? "")
  const text = String(rendered.text ?? "")
  const parseMode = rendered.parseMode ? String(rendered.parseMode) : undefined
  if (!channel || !chatId || !messageId || !text) return { error: `action.editMessage "${ctx.node.id}" needs channel + chatId + messageId + text` }

  const accountId = resolveAccountId(ctx, rendered.accountId)
  const adapter = ctx.channels[channel] as { editMessage?: (chatId: string, messageId: string, text: string, parseMode?: string, accountId?: string) => Promise<boolean> } | undefined
  if (!adapter?.editMessage) return { error: `channel "${channel}" does not support editMessage` }
  try {
    const ok = await adapter.editMessage(chatId, messageId, text, parseMode, accountId)
    return { output: { edited: ok } }
  } catch (e: any) { return { error: `action.editMessage failed: ${e.message}` } }
}

/** Action.logTime: record time spent. Currently GitLab only — wraps the
 *  adapter's logTimeSpent(chatId, durationMs, agentId?). The chatId
 *  convention is "project:issue:iid" or "project:merge_request:iid". */
const logTimeHandler: NodeHandler = async (ctx) => {
  const rendered = renderParams(ctx.node.config, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow })
  const channel = String(rendered.channel ?? "gitlab")
  const chatId = String(rendered.chatId ?? "")
  const durationMs = Number(rendered.durationMs ?? 0)
  if (!chatId || !durationMs) return { error: `action.logTime "${ctx.node.id}" needs chatId + durationMs` }

  const adapter = ctx.channels[channel] as { logTimeSpent?: (chatId: string, durationMs: number, agentId?: string) => Promise<void> } | undefined
  if (!adapter?.logTimeSpent) return { error: `channel "${channel}" does not support logTimeSpent` }
  const agentId = findUpstreamAgentId(ctx)
  try {
    await adapter.logTimeSpent(chatId, durationMs, agentId)
    return { output: { durationMs } }
  } catch (e: any) { return { error: `action.logTime failed: ${e.message}` } }
}

/** Action.callHTTP: generic outbound request with templated params. Body is
 *  rendered as a string (authors write JSON templates) or passed straight
 *  if already an object. Response body is captured as `{ status, body }`
 *  so downstream nodes can branch on it. */
const callHTTPHandler: NodeHandler = async (ctx) => {
  const rendered = renderParams(ctx.node.config, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow })
  const url = String(rendered.url ?? "")
  if (!url) return { error: `action.callHTTP "${ctx.node.id}" needs url` }
  const method = String(rendered.method ?? "POST").toUpperCase()
  const headers = (rendered.headers && typeof rendered.headers === "object")
    ? rendered.headers as Record<string, string>
    : { "Content-Type": "application/json" }
  let body: string | undefined
  if (rendered.body !== undefined) {
    body = typeof rendered.body === "string" ? rendered.body : JSON.stringify(rendered.body)
  }

  try {
    const res = await fetch(url, { method, headers, body })
    // Prefer parsed JSON, fall back to text.
    const rawText = await res.text()
    let parsed: unknown = rawText
    try { parsed = JSON.parse(rawText) } catch { /* leave as text */ }
    return {
      output: {
        ok: res.ok,
        status: res.status,
        body: parsed,
      },
    }
  } catch (e: any) {
    return { error: `action.callHTTP failed: ${e.message}` }
  }
}

/** Action.run: invoke a registered action from .agentx/actions/<id>.json
 *  with templated inputs. Output is the full ActionRunResult so downstream
 *  nodes can branch on `.ok`, `.status`, or read `.output` text. */
const actionRunHandler: NodeHandler = async (ctx) => {
  const rendered = renderParams(ctx.node.config, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow })
  const actionId = String(rendered.actionId ?? rendered.id ?? "")
  if (!actionId) return { error: `action.run "${ctx.node.id}" needs actionId` }
  // onError "continue" (#3204): a failed action does not fail the run; the
  // step ends with `ok: false` so a branch can route it, as on agent steps.
  const onError = ctx.node.config.onError
  if (onError !== undefined && onError !== null && onError !== "continue" && onError !== "fail") {
    return { error: `action.run "${ctx.node.id}" has invalid onError "${String(onError)}" (expected continue or fail)` }
  }
  const inputs = (rendered.inputs && typeof rendered.inputs === "object")
    ? rendered.inputs as Record<string, unknown>
    : {}
  const { ActionStore } = await import("../../actions/store")
  const { runAction } = await import("../../actions/runner")
  const action = new ActionStore().get(actionId)
  if (!action) return { error: `action.run "${ctx.node.id}": no action "${actionId}" in registry` }
  // The step's proof (#1849) lives while the action runs, and not past
  // its timeout. It is handed to the action only, never to the output.
  const { STEP_PROOF_GRACE_MS } = await import("../step-proof")
  const proof = ctx.stepProof?.(action.timeoutMs + STEP_PROOF_GRACE_MS) ?? null
  try {
    const result = await runAction(action, inputs, proof ? { stepProof: proof.token } : {})
    const output: Record<string, unknown> = {
      ok: result.ok,
      output: result.output,
      status: result.status,
      durationMs: result.durationMs,
    }
    if (result.errors !== undefined) output.errors = result.errors
    if (result.ok) return { output }
    if (onError === "continue") {
      ctx.log(`[node:${ctx.node.id}] action "${actionId}" failed (status=${result.status}); continuing (onError: continue)`)
      return { output }
    }
    return { output, error: `action "${actionId}" failed (status=${result.status})` }
  } catch (e: any) {
    if (onError === "continue") {
      ctx.log(`[node:${ctx.node.id}] action.run threw: ${e.message}; continuing (onError: continue)`)
      return { output: { ok: false, output: "", status: "error", errors: String(e.message) } }
    }
    return { error: `action.run failed: ${e.message}` }
  } finally {
    proof?.revoke()
  }
}

/** Action.builtin: call a daemon-shipped typed built-in action by name
 *  (improvement plan #6 + #9). Closes the loop on the typed-workflow-DSL
 *  story — workflow YAMLs can compose http.fetch / extract.structured /
 *  file.read_lines / mesh.delegate / etc. without operator-defined action
 *  records. Input is templated against the run context the same way
 *  action.run handles its `inputs` field.
 *
 *  Config shape:
 *    {
 *      kind: "action.builtin",
 *      config: {
 *        name: "http.fetch",          // built-in name (dotted)
 *        input: { url: "{{previousNodeId.url}}" }   // any templatable object
 *      }
 *    }
 *
 *  Output: the built-in's typed response, exposed under the run context
 *  as `<nodeId>` so downstream nodes can reference it via templates.
 *  On error (Zod validation, timeout, handler throw) returns
 *  `{ error: ... }` so branch / rule nodes can react.
 */
const actionBuiltinHandler: NodeHandler = async (ctx) => {
  const rendered = renderParams(ctx.node.config, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow })
  const name = String(rendered.name ?? "")
  if (!name) return { error: `action.builtin "${ctx.node.id}" needs a "name" (e.g. "http.fetch")` }
  const input = (rendered.input && typeof rendered.input === "object")
    ? rendered.input as Record<string, unknown>
    : {}
  const { runBuiltin, getBuiltin } = await import("../../actions/builtin")
  if (!getBuiltin(name)) {
    return { error: `action.builtin "${ctx.node.id}": unknown built-in "${name}"` }
  }
  const onlyIn = getBuiltin(name)?.onlyIn
  if (onlyIn && !onlyIn.includes(ctx.workflow.id)) {
    return { error: `action.builtin "${name}" runs only in ${onlyIn.join(", ")}` }
  }
  try {
    const output = await runBuiltin(name, input)
    return { output: output as Record<string, unknown> }
  } catch (e: any) {
    // ZodError surfaces as a validation failure with a path-aware
    // message. Other errors (network, timeout, handler throw) come
    // through with their own message. Either way, return as a node
    // error so the engine can branch / surface in the run log.
    const msg = e?.name === "ZodError" ? `validation: ${e.message}` : (e?.message || String(e))
    return { error: `action.builtin "${name}" failed: ${msg}` }
  }
}

/** Transform: derive a bundle from upstream context. V2 scope is tight — we
 *  support two modes:
 *    1. `path`: pick a value from context by dotted path, expose as {value}
 *    2. `template`: render each key via the template engine so authors can
 *       reshape + combine upstream outputs for the next node. */
const transformHandler: NodeHandler = async (ctx) => {
  const cfg = ctx.node.config
  const ctxObj = ctx.run.context as unknown as Record<string, unknown>
  if (typeof cfg.path === "string" && cfg.path) {
    return { output: { value: getByPath(ctxObj, cfg.path) } }
  }
  if (cfg.template && typeof cfg.template === "object") {
    const rendered = renderParams(cfg.template as Record<string, unknown>, ctxObj, { envAllow: ctx.workflow.envAllow })
    return { output: rendered }
  }
  return { output: {} }
}

/** Convert an ISO-8601 duration ("PT2H", "P1D") or a plain number-of-minutes
 *  into an absolute dueAt timestamp. Accepts { minutes: N } too for convenience. */
function computeDueAt(dueIn: unknown): string | undefined {
  if (dueIn === undefined || dueIn === null) return undefined
  if (typeof dueIn === "number") return new Date(Date.now() + dueIn * 60_000).toISOString()
  if (typeof dueIn === "object" && dueIn && "minutes" in dueIn) {
    const m = Number((dueIn as { minutes: unknown }).minutes)
    if (Number.isFinite(m)) return new Date(Date.now() + m * 60_000).toISOString()
  }
  if (typeof dueIn === "string") {
    const match = /^P(?:([0-9]+)D)?(?:T(?:([0-9]+)H)?(?:([0-9]+)M)?(?:([0-9]+)S)?)?$/.exec(dueIn)
    if (match) {
      const days = Number(match[1] ?? 0)
      const hours = Number(match[2] ?? 0)
      const minutes = Number(match[3] ?? 0)
      const seconds = Number(match[4] ?? 0)
      const ms = ((days * 24 + hours) * 60 + minutes) * 60_000 + seconds * 1000
      if (ms > 0) return new Date(Date.now() + ms).toISOString()
    }
  }
  return undefined
}

/** subProcess: spawn a child workflow run, pause the parent until the child
 *  run ends (completed, failed or canceled) or `timeoutMin` passes. Enforces workflow.maxChildDepth safety rail at spawn time.
 *  Actual spawn is performed by the dispatcher (walk loop observes
 *  `spawnChild` on the result and creates + kicks the child run). */
const subProcessHandler: NodeHandler = async (ctx) => {
  const cfg = ctx.node.config
  const rendered = renderParams(cfg as Record<string, unknown>, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow })

  const childWorkflowId = String(rendered.workflowId ?? "")
  if (!childWorkflowId) return { error: `subProcess "${ctx.node.id}" missing config.workflowId` }

  // Depth safety rail: parent at depth D may spawn children up to
  // maxChildDepth - 1. I.e. a cap of 5 allows depths 0..4 to spawn 1..5.
  const parentDepth = ctx.run.depth ?? 0
  const cap = ctx.workflow.maxChildDepth ?? 5
  if (parentDepth + 1 >= cap) {
    return { error: `max child workflow depth ${cap} exceeded at ${ctx.workflow.id} → ${childWorkflowId} (parent depth ${parentDepth})` }
  }

  // Compute the child's initial context from inputMap. Map top-level keys
  // are child-context keys (typically the child's trigger node id); values
  // are objects whose leaves are rendered via the template engine.
  const rawInputMap = cfg.inputMap as unknown
  let inputBundle: Record<string, Record<string, unknown>> = {}
  if (rawInputMap === "*") {
    inputBundle = { ...(ctx.run.context as Record<string, Record<string, unknown>>) }
  } else if (rawInputMap && typeof rawInputMap === "object") {
    for (const [k, v] of Object.entries(rawInputMap as Record<string, unknown>)) {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        inputBundle[k] = renderParams(v as Record<string, unknown>, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow })
      } else if (typeof v === "string") {
        inputBundle[k] = { value: render(v, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow }) }
      }
    }
  }

  // Optional limit on the wait (#1905). Without one the parent waits until
  // the child run ends, however it ends.
  let timeoutAt: string | undefined
  const rawTimeout = rendered.timeoutMin
  if (rawTimeout !== undefined && rawTimeout !== null && rawTimeout !== "") {
    const minutes = Number(rawTimeout)
    if (!Number.isFinite(minutes) || minutes <= 0) {
      return { error: `subProcess "${ctx.node.id}": timeoutMin must be a number of minutes above 0` }
    }
    timeoutAt = new Date(Date.now() + minutes * 60_000).toISOString()
  }

  return {
    paused: true,
    pausedAt: {
      kind: "subProcess",
      nodeId: ctx.node.id,
      childRunId: "",         // populated by dispatcher after spawn
      childWorkflowId,
      ...(timeoutAt ? { timeoutAt } : {}),
    },
    spawnChild: { workflowId: childWorkflowId, input: inputBundle },
  }
}

/** trigger.form: same passthrough semantics as other triggers — the
 *  dispatcher seeds the trigger node's output from the incoming form
 *  submission when a run is created. */
const triggerFormHandler: NodeHandler = triggerHandler

/** signal.emit: side-effect node — post a signal to the bus. Walk loop
 *  reads `emitSignal` from the result and dispatches it before continuing. */
const signalEmitHandler: NodeHandler = async (ctx) => {
  const cfg = ctx.node.config
  const rendered = renderParams(cfg as Record<string, unknown>, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow })
  const name = String(rendered.name ?? "")
  if (!name) return { error: `signal.emit "${ctx.node.id}" missing config.name` }
  const scope = rendered.scope === "global" ? "global" : "workflow"
  const payload = (rendered.payload && typeof rendered.payload === "object") ? rendered.payload as Record<string, unknown> : {}
  return {
    output: { emittedAt: new Date().toISOString(), name, scope, payload },
    emitSignal: { name, scope, payload },
  }
}

/** signal.wait: pause the run until a matching signal arrives. */
const signalWaitHandler: NodeHandler = async (ctx) => {
  const cfg = ctx.node.config
  const rendered = renderParams(cfg as Record<string, unknown>, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow })
  const name = String(rendered.name ?? "")
  if (!name) return { error: `signal.wait "${ctx.node.id}" missing config.name` }
  const scope = rendered.scope === "global" ? "global" : "workflow"
  // Rendered (#3122): a run waits on its own entity, e.g. { mr: "{{start.mr}}" }.
  const match = (rendered.match && typeof rendered.match === "object" && !Array.isArray(rendered.match)) ? rendered.match as Record<string, unknown> : {}
  return {
    paused: true,
    pausedAt: {
      kind: "signalWait",
      nodeId: ctx.node.id,
      signalName: name,
      match,
      scope,
    },
  }
}

/** timer.boundary: pause the run until `after` elapses. The timer
 *  subsystem fires a resume event on fireAt. Used both for SLA escalation
 *  (attached to a prior node) and for intermediate waits. */
const timerBoundaryHandler: NodeHandler = async (ctx) => {
  const cfg = ctx.node.config
  const rendered = renderParams(cfg as Record<string, unknown>, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow })
  const due = computeDueAt(rendered.after ?? cfg.after)
  if (!due) return { error: `timer.boundary "${ctx.node.id}" needs config.after (duration or minutes)` }
  // Rendered on every pause: refs that appear later in the run (a merge
  // request, a test issue) join the watch list on the next pause.
  const wake = wakeConfig(rendered.wake)
  return {
    paused: true,
    pausedAt: {
      kind: "timerWait",
      nodeId: ctx.node.id,
      fireAt: due,
      ...(wake ? { wake } : {}),
    },
  }
}

/** gateway.parallel: v1 is a passthrough. Multi-branch join semantics
 *  land in Phase 2 when the walk driver upgrades to concurrent-pending. */
const gatewayParallelHandler: NodeHandler = async () => ({ output: {} })

/** DMN-style decision-table rule node.
 *
 *  Config shape:
 *    {
 *      inputs: ["{{path.a}}", "{{path.b}}", ...]   // N templated values
 *      rules:  [
 *        { when: ["*", "gold", ">100"], to: "vip",    output: { tier: "gold" } },
 *        { when: ["nike", "*", "*"],     to: "oem",    output: { brand: "nike" } },
 *        ...
 *      ],
 *      default: { to: "fallback", output: {} }
 *    }
 *
 *  Each `when` cell matches the corresponding input by one of:
 *    - "*"            → wildcard (matches anything)
 *    - "value"        → exact string equality
 *    - ">N" / "<N"    → numeric comparison
 *    - ">=N" / "<=N"  → numeric comparison
 *    - "!=value"      → inequality
 *    - "/regex/"      → regex match
 *
 *  First matching row wins. Falls through to `default` when no rule matches. */
const ruleHandler: NodeHandler = async (ctx) => {
  const cfg = ctx.node.config as {
    inputs?: unknown
    rules?: Array<{ when?: unknown; to?: string; output?: Record<string, unknown> }>
    default?: { to?: string; output?: Record<string, unknown> }
  }
  const inputTemplates = Array.isArray(cfg.inputs) ? cfg.inputs as unknown[] : []
  const inputs = inputTemplates.map((raw) =>
    typeof raw === "string"
      ? render(raw, ctx.run.context as unknown as Record<string, unknown>, { envAllow: ctx.workflow.envAllow })
      : raw
  )
  const rules = Array.isArray(cfg.rules) ? cfg.rules : []
  for (const rule of rules) {
    const when = Array.isArray(rule.when) ? rule.when as unknown[] : []
    if (when.length !== inputs.length) continue
    let all = true
    for (let i = 0; i < when.length; i++) {
      if (!matchCell(when[i], inputs[i])) { all = false; break }
    }
    if (all) {
      return {
        output: { ...(rule.output ?? {}), matchedPort: rule.to ?? "" },
        port: rule.to,
      }
    }
  }
  const def = cfg.default
  return {
    output: { ...(def?.output ?? {}), matchedPort: def?.to ?? "" },
    port: def?.to,
  }
}

function matchCell(when: unknown, input: unknown): boolean {
  if (when === undefined || when === null || when === "*") return true
  const w = String(when)
  const v = typeof input === "number" ? input : String(input ?? "")
  // Numeric comparators
  const numMatch = /^(>=|<=|>|<)\s*(-?\d+(?:\.\d+)?)$/.exec(w)
  if (numMatch) {
    const op = numMatch[1], n = Number(numMatch[2])
    const vNum = typeof v === "number" ? v : Number(v)
    if (Number.isNaN(vNum)) return false
    switch (op) {
      case ">":  return vNum > n
      case "<":  return vNum < n
      case ">=": return vNum >= n
      case "<=": return vNum <= n
    }
  }
  if (w.startsWith("!=")) return String(v) !== w.slice(2)
  if (w.startsWith("/") && w.endsWith("/") && w.length > 2) {
    try { return new RegExp(w.slice(1, -1)).test(String(v)) } catch { return false }
  }
  return String(v) === w
}

// --- Registry ---

export const NODE_HANDLERS: Record<string, NodeHandler> = {
  "trigger.channel": triggerHandler,
  "trigger.manual":  triggerHandler,
  "trigger.cron":    triggerHandler,
  "trigger.hook":    triggerHandler,
  "trigger.form":    triggerFormHandler,
  "trigger.poll":    triggerHandler,
  "agent":           agentHandler,
  // A branch in its own right: it fires the port named after the label
  // it picked, or `unsure`. No RESULT token, no separate branch node.
  "classify":        classifyHandler,
  "branch":          branchHandler,
  "transform":       transformHandler,
  "gateway.parallel": gatewayParallelHandler,
  "rule":            ruleHandler,
  "action.send":        sendHandler,
  "action.createIssue": createIssueHandler,
  "action.setLabel":    setLabelHandler,
  "action.readLabel":   readLabelHandler,
  "action.react":       reactHandler,
  "action.editMessage": editMessageHandler,
  "action.logTime":     logTimeHandler,
  "action.callHTTP":    callHTTPHandler,
  "action.run":         actionRunHandler,
  "action.builtin":     actionBuiltinHandler,
  "subProcess":      subProcessHandler,
  "signal.emit":     signalEmitHandler,
  "signal.wait":     signalWaitHandler,
  "timer.boundary":  timerBoundaryHandler,
  "checkpoint":      checkpointHandler,
  "end":             endHandler,
  ...FOLLOW_UP_HANDLERS,
}

export function resolveHandler(type: string): NodeHandler | undefined {
  return NODE_HANDLERS[type]
}

// --- Helpers ---

/** Resolve the accountId for a channel-action node. Explicit config wins; if
 *  unset, inherit from the trigger payload so workflow replies stay on the
 *  same bot/account that received the inbound message. Returns undefined when
 *  neither is available — adapters that don't care about accountId (single-
 *  account channels) handle it transparently. */
function resolveAccountId(ctx: NodeContext, explicit: unknown): string | undefined {
  if (typeof explicit === "string" && explicit) return explicit
  const triggerNode = ctx.workflow.nodes.find((n) => n.type.startsWith("trigger."))
  if (!triggerNode) return undefined
  const trigger = ctx.run.context[triggerNode.id] as { accountId?: unknown } | undefined
  const fromTrigger = trigger?.accountId
  return typeof fromTrigger === "string" && fromTrigger ? fromTrigger : undefined
}

/** Look back through the run's history for the most recently-executed
 *  `agent` node and return its agentId. Used to attribute downstream
 *  side effects (issue creation, labels, time logs) to the same agent. */
function findUpstreamAgentId(ctx: NodeContext): string | undefined {
  for (let i = ctx.run.history.length - 1; i >= 0; i--) {
    const entry = ctx.run.history[i]
    const node = ctx.workflow.nodes.find((n) => n.id === entry.nodeId)
    if (node?.type === "agent") {
      const id = (node.config.agentId as string | undefined) ?? undefined
      return id?.includes("{{") ? render(id, ctx.run.context as unknown as Record<string, unknown>).trim() || undefined : id
    }
  }
  return undefined
}

/** Agent contract: the reply MAY include a line like `RESULT: approved` or
 *  `[APPROVED]` to signal a workflow result. Same parser as the V1 engine
 *  (src/daemon/index.ts::parseAgentResult), lifted here so node handlers
 *  don't depend on daemon code. */
export function parseResultToken(content: string | undefined): { result?: string; json?: unknown } {
  if (!content) return {}
  const explicit = content.match(/\bRESULT:\s*([a-z][a-z0-9_-]*)/i)
  if (explicit) return { result: explicit[1].toLowerCase() }
  const bracket = content.match(/\[(APPROVED|REJECTED|CHANGES[-_]REQUESTED|DONE|FAILED|SKIPPED)\]/i)
  if (bracket) return { result: bracket[1].toLowerCase().replace("_", "-") }
  return {}
}

/** Extract the first fenced ```json ... ``` block and the RESULT: token.
 *  Used when a workflow asks the agent for structured output (e.g. draft
 *  issue title + body alongside a classification). */
function extractJsonBlock(content: string | undefined): { result?: string; json?: unknown } {
  const { result } = parseResultToken(content)
  if (!content) return { result }
  const m = content.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (!m) return { result }
  try { return { result, json: JSON.parse(m[1]) } } catch { return { result } }
}
