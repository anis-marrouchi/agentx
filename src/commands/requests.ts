import { labelLines } from "@/requests/label-store"
import { Command } from "commander"
import { existsSync, readFileSync } from "fs"
import chalk from "chalk"
import { openDb } from "@/storage/sqlite"
import { CLOSED_STATES, OPEN_STATES, OWED_TO_OWNER, OWNER_ASKED, OWNER_BY, RequestStore, type RequestRecord } from "@/requests/store"
import { doerOf, dueWords } from "@/requests/due-words"
import { JobStore } from "@/jobs/store"
import type { OriginView } from "@/jobs/asked-first"
import { LIST_MAX } from "@/requests/daemon-api"
import { startOfDay, todayRows } from "@/requests/today"
import { DEFAULT_FLOW, describeFlow, FLOW_DAYS_MAX, flowReport } from "@/requests/flow"
import { DEFAULT_RESEND } from "@/requests/resend"
import { readRequestSettings, updateRequestSettings, type RequestSettingsPatch } from "@/requests/settings"
import { findConfigPath } from "@/daemon/config-mutator"
import { PlanStore, waitsText, type PlanStep } from "@/requests/plan-store"
import { ownerStepAction, reassignStep, type OwnerStepAction } from "@/requests/plan-sweep"
import { DEFAULT_PLAN_SETTINGS } from "@/requests/plans"
import { CHECK_KINDS, DEFAULT_CHECKER_SETTINGS, describeCloseWhen, type CheckKind } from "@/requests/checkers"
import { activeStepAgentOf, parseDue, STALL_GROUPS, stalledLoops, waitsOnWords } from "@/requests/loops"
import { setDueTime, type DueWake } from "@/requests/promise"
import { drift } from "./requests-drift"
import { sprints } from "./requests-sprints"
import { contract } from "./requests-contract"
import { estimatesCommand, learnCommand } from "./requests-estimates"
import { awaitingQa, describeQa, QA_FILTERS, type QaFilter } from "@/requests/qa"
import { normalizeProject, NO_PROJECT } from "@/requests/project"
import { standingLine, standingRefusal, standingView } from "@/requests/standing"
import { NumberStore } from "@/numbers/store"
import { hasNumbersTable } from "@/numbers/hub-api"

// --- agentx requests — what you asked for that is not finished (#356) ---
//
// Reads and closes requests in .agentx/db.sqlite, the same file the daemon
// writes. Run it from the folder that holds agentx.json. This is an owner
// surface: it can drop a request, which agents cannot.

export const requests = new Command("requests")
  .description("what you asked agents for that is not finished, oldest first")
  .addCommand(drift)
  .addCommand(sprints)
  .addCommand(contract)
  .addCommand(learnCommand)
  .addCommand(estimatesCommand)

const STATE_LABEL: Record<string, string> = {
  in_progress: "in progress",
  waiting_owner: "waiting on you",
  waiting_other: "waiting on another agent",
  needs_attention: "needs attention",
  done: "done",
  declined: "declined",
  dropped: "dropped",
}

/** The plans beside the requests: opened only after store() said this is a node's folder. */
function planStore(): PlanStore | null {
  const db = openDb({ quiet: true })
  return db ? new PlanStore(db) : null
}

const STEP_COLOUR: Record<string, (s: string) => string> = {
  done: chalk.green, skipped: chalk.dim, blocked: chalk.red, active: chalk.cyan, pending: chalk.dim,
}

function printSteps(steps: PlanStep[]): void {
  for (const s of steps) {
    const colour = STEP_COLOUR[s.state] ?? chalk.dim
    const approval = s.needsApproval ? chalk.dim(` · approval ${s.approval}`) : ""
    const nudges = s.nudges ? chalk.dim(` · ${s.nudges} nudge${s.nudges === 1 ? "" : "s"}`) : ""
    const waits = waitsText(s) ? chalk.dim(` ·${waitsText(s)}`) : ""
    console.log(`    ${s.idx}. ${s.name} ${chalk.dim(`(${s.agentId}, ${s.kind})`)} ${colour(`[${s.state}]`)}${approval}${nudges}${waits}`)
    console.log(chalk.dim(`       done when: ${s.doneWhen}`))
    if (s.evidence) console.log(chalk.green(`       ${s.evidence}`))
    if (s.note && (s.state === "blocked" || s.state === "skipped")) console.log(colour(`       ${s.note}`))
  }
}

function store(): RequestStore | null {
  // openDb creates the file: never do that in a folder that is not a node's.
  // The database file does not prove it is one: the usage recorder creates
  // it in a subfolder of an install before this runs. The config does.
  if (!existsSync(findConfigPath())) { console.error(chalk.red("  no agentx.json here: run this from the install folder, the one that holds agentx.json")); process.exitCode = 1; return null }
  const db = openDb()
  if (!db) { process.exitCode = 1; return null }
  return new RequestStore(db)
}

const when = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC"

/** "code, about 90 minute(s)": what an agent declared on accept (#1048). */
function workLabel(work: string | null, minutes: number | null): string {
  return [work ?? "", minutes !== null ? `about ${Math.round(minutes)} minute(s)` : ""].filter(Boolean).join(", ")
}

/** The tracked numbers a standing order's line reads (#2383), from the
 *  database store() already opened. */
function numbers(): NumberStore | null {
  const db = openDb({ quiet: true })
  return db && hasNumbersTable(db) ? new NumberStore(db) : null
}

function printRequest(r: RequestRecord): void {
  const colour = r.state === "needs_attention" ? chalk.red : r.state === "waiting_owner" ? chalk.yellow : chalk.dim
  console.log(`  ${chalk.cyan(r.id)}  ${colour(`[${STATE_LABEL[r.state] ?? r.state}]`)} ${chalk.dim(`${when(r.createdAt)} · ${r.channel} · ${r.agentId}`)}`)
  // What it is first, the owner's words below it (#1126).
  if (r.headline) console.log(`    ${chalk.bold(r.headline)}${r.headlineBy === "model" ? chalk.dim(" (written by AgentX)") : ""}`)
  console.log(`    ${r.headline ? chalk.dim("You said: ") : ""}${r.text.replace(/\s+/g, " ").trim().slice(0, 240)}`)
  if (r.need) console.log(chalk.dim(`    Needed from you: ${r.need}`))
  if (r.state === "waiting_owner") {
    const detail = r.attentionReason ?? (r.question ? `Question: ${r.question}` : null)
    if (detail) console.log(chalk.yellow(`    ${detail}`))
  }
  if (r.state === "needs_attention" && r.attentionReason) console.log(chalk.red(`    ${r.attentionReason}`))
  if (r.work || r.estimateMinutes !== null) {
    const first = workLabel(r.firstWork, r.firstEstimateMinutes)
    const now = workLabel(r.work, r.estimateMinutes)
    console.log(chalk.dim(`    Work: ${now}${first && first !== now ? ` (first declared: ${first})` : ""}`))
  }
  if (r.promise && r.owedTo) console.log(chalk.dim(`    Promised to ${r.owedTo}`))
  if (r.dueAt || (r.promise && r.closedAt === null)) {
    const late = r.dueAt !== null && r.closedAt === null && Date.now() > r.dueAt
    console.log((late ? chalk.red : chalk.dim)(`    ${dueWords(r, when).replace(/^./, (c) => c.toUpperCase())}`))
  }
  if (r.standing) console.log(chalk.cyan(`    ${standingLine(standingView(r.standing, numbers()))}`))
  if (r.closeWhen) {
    const v = r.verifyState ? ` [${r.verifyState}${r.verifyDetail ? `: ${r.verifyDetail}` : ""}]` : ""
    console.log((r.verifyState && r.verifyState !== "verified" ? chalk.yellow : chalk.dim)(`    ${r.closeWhen.kind === "checks" ? "Wakes its agent" : "Closes"} when ${describeCloseWhen(r.closeWhen)}${v}`))
  }
  // QA sign-off (#1188): the latest verdict, or that one is awaited.
  if (awaitingQa(r)) console.log(chalk.yellow(`    Awaiting QA${r.qa ? ` (last: ${describeQa(r.qa)})` : ""}`))
  else if (r.qa) console.log((r.qa.verdict === "block" ? chalk.red : r.qa.verdict === "risk" ? chalk.yellow : chalk.green)(`    QA: ${describeQa(r.qa)}`))
  if (r.evidence) console.log(chalk.green(`    Evidence: ${r.evidence}`))
  if (r.closeReason) console.log(chalk.dim(`    Reason: ${r.closeReason}`))
  if (r.closeKind === "superseded" && r.proof) console.log(chalk.dim(`    Superseded by: ${r.proof.value}`))
  if (r.closedBy) console.log(chalk.dim(`    Closed by: ${r.closedBy}`))
  // What checked the close (#2467); with a check set, its line above says it.
  if (r.state === "done" && !r.closeWhen && r.verifyState) console.log(chalk.dim(`    Verification: ${r.verifyState}${r.verifyDetail ? ` (${r.verifyDetail})` : ""}`))
  console.log(chalk.dim(`    Project: ${r.project ?? NO_PROJECT}`))
  if (r.ownerCheck) console.log((r.ownerCheck === "mismatch" ? chalk.red : chalk.dim)(`    Owner-words check: ${r.ownerCheck}${r.ownerCheckNote ? ` (${r.ownerCheckNote})` : ""}`))
}

requests
  .command("list", { isDefault: true })
  .alias("ls")
  .description("open requests, oldest first")
  .option("--json", "machine-readable output")
  .option("--stalled", "only the stalled ones (past their due time, or quiet too long), grouped by what they wait on")
  .option("--qa <filter>", "by QA sign-off, open or closed: awaiting (no verdict yet), block, risk or pass")
  .option("--project <key>", "only this project's open requests (#2587); \"none\" for the ones with no project")
  .option("--projects", "how many open requests each project has")
  .action((opts: { json?: boolean; stalled?: boolean; qa?: string; project?: string; projects?: boolean }) => {
    const s = store()
    if (!s) return
    if (opts.stalled) { printStalled(s, !!opts.json); return }
    if (opts.projects) { printProjects(s, !!opts.json); return }
    if (opts.qa !== undefined && !(QA_FILTERS as readonly string[]).includes(opts.qa)) {
      console.error(chalk.red(`  --qa takes ${QA_FILTERS.join(", ")}`)); process.exitCode = 1; return
    }
    const project = opts.project === undefined ? undefined : normalizeProject(opts.project)
    if (project && typeof project === "object") { console.error(chalk.red(`  ${project.error}`)); process.exitCode = 1; return }
    const items = opts.qa
      ? s.query({ states: [...OPEN_STATES, ...CLOSED_STATES], qa: opts.qa as QaFilter, ...(project !== undefined ? { project } : {}), limit: LIST_MAX }).items
      : project !== undefined ? s.query({ states: OPEN_STATES, project, limit: LIST_MAX }).items
      : s.listOpen()
    if (opts.json) { console.log(JSON.stringify(items, null, 2)); return }
    if (!readRequestSettings().enabled) console.log(chalk.dim("  requests are off: turn them on with `agentx requests settings --enabled on`"))
    if (items.length === 0) { console.log(chalk.dim(opts.qa ? `  no requests with QA ${opts.qa}` : "  no open requests")); return }
    for (const r of items) printRequest(r)
    if (opts.qa) { console.log(chalk.dim(`\n  ${items.length} with QA ${opts.qa}.`)); return }
    console.log(chalk.dim(`\n  ${items.length} open. Close one: agentx requests done <id> --evidence <link> · agentx requests drop <id>`))
  })

requests
  .command("today")
  .description("what you asked since midnight and where each one landed; no home first, in red")
  .option("--json", "machine-readable output, for the Desk and voice")
  .action((opts: { json?: boolean }) => {
    const s = store()
    if (!s) return
    const zone = (readRequestSettings().flow ?? DEFAULT_FLOW).timeZone
    const since = startOfDay(Date.now(), zone)
    const { items, total } = s.query({ states: [...OPEN_STATES, ...CLOSED_STATES], since, limit: LIST_MAX, newest: true })
    const plans = planStore()
    const rows = todayRows(items.map((r) => ({ ...r, links: s.links(r.id) })), { hasPlan: (id) => !!plans?.get(id), zone })
    const counts = {
      total, noHome: rows.filter((r) => r.noHome).length,
      open: rows.filter((r) => (OPEN_STATES as readonly string[]).includes(r.state)).length,
      done: rows.filter((r) => r.state === "done").length,
    }
    if (opts.json) { console.log(JSON.stringify({ since, counts, truncated: total > items.length, rows }, null, 2)); return }
    console.log(`  Since 00:00 (${zone}): ${counts.total} request(s), ${counts.open} open, ${counts.done} done, ` +
      (counts.noHome ? chalk.red(`${counts.noHome} with no home`) : "all with a home"))
    if (total > items.length) console.log(chalk.dim(`  only the newest ${items.length} are listed`))
    for (const r of rows) {
      const where = r.noHome ? chalk.red("no home") : chalk.dim(r.landed.map((l) => `${l.kind} ${l.ref}`).join(" · "))
      console.log(`  ${(r.noHome ? chalk.red : chalk.white)(r.time)}  ${chalk.dim(`[${STATE_LABEL[r.state] ?? r.state}] ${r.owner}`)}  ${r.words}`)
      console.log(`         → ${where}  ${chalk.dim(r.id)}`)
    }
  })

requests
  .command("flow")
  .description("the daily flow rate: requests closed (done or dropped) out of those asked, today first, then per day")
  .option("--days <n>", `how many days, today last (1 to ${FLOW_DAYS_MAX}; default requests.flow.days)`)
  .option("--json", "machine-readable output")
  .action((opts: { days?: string; json?: boolean }) => {
    const flow = readRequestSettings().flow ?? DEFAULT_FLOW
    const days = opts.days === undefined ? flow.days : Number(opts.days)
    if (!Number.isInteger(days) || days < 1 || days > FLOW_DAYS_MAX) {
      console.error(chalk.red(`  --days must be a whole number from 1 to ${FLOW_DAYS_MAX}`)); process.exitCode = 1; return
    }
    const s = store()
    if (!s) return
    const report = flowReport(s, { days, zone: flow.timeZone })
    if (opts.json) { console.log(JSON.stringify(report, null, 2)); return }
    console.log(describeFlow(report).split("\n").map((l) => `  ${l}`).join("\n"))
  })

/** This node's agent ids, from agentx.json. Empty when it cannot be read. */
function agentIds(): Set<string> {
  try { return new Set(Object.keys(JSON.parse(readFileSync(findConfigPath(), "utf-8"))?.agents ?? {})) } catch { return new Set() }
}

function printStalled(s: RequestStore, json: boolean): void {
  const agents = agentIds()
  const groups = stalledLoops(s.listOpen(), readRequestSettings().staleAfterHours, Date.now(), {
    isAgent: (id) => agents.has(id), activeStepAgent: activeStepAgentOf(planStore()),
  })
  if (json) {
    console.log(JSON.stringify(Object.fromEntries(STALL_GROUPS.map((g) => [g, groups[g].map((l) => ({ ...l.request, waitsOn: l.who, why: l.why }))])), null, 2))
    return
  }
  const title: Record<string, string> = { owner: "Waiting on you", agent: "Waiting on an agent", person: "Waiting on an outside person" }
  let n = 0
  for (const g of STALL_GROUPS) {
    if (!groups[g].length) continue
    console.log(chalk.bold(`\n  ${title[g]} (${groups[g].length})`))
    for (const l of groups[g]) {
      printRequest(l.request)
      console.log(chalk.red(`    Stalled: ${l.why}${g === "owner" ? "" : ` · waiting on ${waitsOnWords(g, l.who)}`}`))
      n++
    }
  }
  if (!n) { console.log(chalk.dim("  nothing is stalled")); return }
  console.log(chalk.dim(`\n  ${n} stalled. Close one by hand: agentx requests done <id> --reason <text> · agentx requests drop <id>`))
}

/** Who asked first and the chain to this item, for an opened one (#3341). */
export function originLines(o: OriginView | null): string[] {
  const first = o?.askedFirst
  return [
    `Asked first by ${first ? `${first.name} (${first.kind})` : "not recorded"}${o?.channel ? ` on ${o.channel}` : ""}`,
    ...(o && o.chain.length > 1 ? [`Chain: ${o.chain.map((c) => c.name).join(" → ")}`] : []),
    ...(o?.rootId ? [`Root id: ${o.rootId}`] : []),
  ]
}

requests
  .command("show <id>")
  .description("one request or job: who asked first, the chain, and the runs, delegations and cards linked to it")
  .action((id: string) => {
    const s = store()
    if (!s) return
    const jobs = new JobStore(openDb()!)
    const r = s.get(id)
    // A job (a hand-off, a schedule run) is no request: its name, its state and who asked first (#3341).
    const job = r ? null : jobs.get(id)
    if (job) {
      console.log(`  ${job.headline ?? job.text.split("\n")[0].slice(0, 80)} ${chalk.dim(`[${job.state}] ${job.assignee}`)}`)
      for (const line of [...originLines(jobs.originView(id)), ...labelLines(openDb()!, id)]) console.log(chalk.dim(`    ${line}`))
      return
    }
    if (!r || r.state === "candidate") { console.error(chalk.red(`  no request "${id}"`)); process.exitCode = 1; return }
    printRequest(r)
    console.log(chalk.dim(`    Last activity ${when(r.updatedAt)}${r.closedAt ? ` · closed ${when(r.closedAt)}` : ""}`))
    for (const line of [...originLines(jobs.originView(id)), ...labelLines(openDb()!, id)]) console.log(chalk.dim(`    ${line}`))
    for (const l of s.links(id)) console.log(chalk.dim(`    ${l.kind} ${l.ref} (${when(l.at)})`))
    // Times written before the current one, and guesses beside it (#3340).
    const due = s.dueHistory(id)
    if (due.length > 1) for (const d of due) console.log(chalk.dim(`    due time ${d.dueAt === null ? "taken away" : when(d.dueAt)} by ${d.by ?? "author not recorded"}${d.guess ? " (guess)" : ""}${d.setAt === null ? "" : `, written ${when(d.setAt)}`}`))
    const verdicts = s.verdicts(id)
    if (verdicts.length > 1) for (const v of verdicts) console.log(chalk.dim(`    qa ${describeQa(v)}`))
    const plans = planStore()
    const plan = plans?.get(id)
    if (!plans || !plan) return
    console.log(`\n  Plan ${chalk.dim(`[${plan.state}] by ${plan.createdBy}, ${when(plan.createdAt)}`)}`)
    printSteps(plans.steps(id))
    console.log("\n  Log")
    for (const e of plans.events(id)) console.log(chalk.dim(`    ${when(e.at)}  ${e.step ? `step ${e.step} ` : ""}${e.kind}: ${e.detail}`))
  })

requests
  .command("step <id> <step>")
  .description("move a step of a request's plan on: --retry, --skip, --done, or --agent to give it to another agent")
  .option("--retry", "hand the step to its agent again, with a fresh count of nudges (approves a message whose card expired)")
  .option("--skip", "leave the step out; the plan goes on with the next one")
  .option("--done", "mark the step done yourself")
  .option("--agent <agentId>", "give the step to another agent of this node (needs --note); the old agent is told")
  .option("--note <text>", "why, or the evidence for --done")
  .action((id: string, step: string, opts: { retry?: boolean; skip?: boolean; done?: boolean; agent?: string; note?: string }) => {
    const chosen = (["retry", "skip", "done", "agent"] as const).filter((k) => opts[k])
    if (chosen.length !== 1) { console.error(chalk.red("  give one of --retry, --skip, --done or --agent")); process.exitCode = 1; return }
    const s = store()
    if (!s) return
    const plans = planStore()
    if (!plans) { process.exitCode = 1; return }
    const n = Number(step)
    if (opts.agent) {
      if (!opts.note?.trim()) { console.error(chalk.red("  --agent needs --note: why the step moves")); process.exitCode = 1; return }
      const agents = agentIds()
      const moved = reassignStep(s, plans, { requestId: id, step: n, to: opts.agent, by: "operator", note: opts.note, hasAgent: (a) => agents.has(a) }, Date.now())
      if (moved) { console.error(chalk.red(`  ${moved}`)); process.exitCode = 1; return }
      console.log(chalk.green(`  ✓ step ${n} of ${id}: now ${opts.agent}'s`) + chalk.dim(" (the daemon hands it over and tells the old agent within a minute)"))
      printSteps(plans.steps(id))
      return
    }
    const err = ownerStepAction(s, plans, { requestId: id, step: n, action: chosen[0] as OwnerStepAction, detail: opts.note }, Date.now())
    if (err) { console.error(chalk.red(`  ${err}`)); process.exitCode = 1; return }
    console.log(chalk.green(`  ✓ step ${n} of ${id}: ${chosen[0] === "retry" ? "handed over again" : chosen[0] === "skip" ? "skipped" : "done"}`) + chalk.dim(" (the daemon goes on within a minute)"))
    printSteps(plans.steps(id))
  })

function closeCommand(name: "done" | "drop", description: string, flag: string, missing: string): void {
  const cmd = requests
    .command(`${name} <id>`)
    .description(description)
    .option(flag, name === "done" ? "link to the proof: PR, issue, message, deploy" : "why it is dropped")
  if (name === "done") cmd.option("--reason <text>", "close it by hand without a link, saying why (\"checked by hand\"); also closes a loop its check cannot verify")
  else cmd.option("--superseded-by <link>", "newer work or a later instruction of the owner replaced it: the link to that (#2082)")
  cmd.action((id: string, opts: { evidence?: string; reason?: string; supersededBy?: string }) => {
      const s = store()
      if (!s) return
      // The owner's hand close (#1039): the record says it skipped any check.
      const detail = name === "done"
        ? opts.evidence ?? (opts.reason ? `closed by owner: ${opts.reason}` : undefined)
        : opts.reason ?? (opts.supersededBy ? `superseded by ${opts.supersededBy}` : "dropped by the owner")
      if (!detail) { console.error(chalk.red(`  ${missing}`)); process.exitCode = 1; return }
      const link = opts.supersededBy?.trim()
      if (link !== undefined && !/^https?:\/\/\S+$/i.test(link)) {
        console.error(chalk.red("  --superseded-by needs an http or https link")); process.exitCode = 1; return
      }
      const r = s.get(id)
      if (!r || r.state === "candidate") { console.error(chalk.red(`  no request "${id}"`)); process.exitCode = 1; return }
      // Run from an agent's own shell, it is that agent's close, and the
      // owner-words check reads it like any other agent close.
      const by = process.env.AGENTX_AGENT_ID?.trim() || OWNER_BY
      // While the owner is asked whether a close as superseded stands
      // (#2082), only the owner moves it: the same guard as the API. A
      // promise owed to an agent is answered by that agent too (#2835).
      const owedAgent = r.promise && r.owedTo === by && r.agentId !== by
      if (by !== OWNER_BY && !owedAgent && r.state === "waiting_owner" && r.ownerCheck === OWNER_ASKED) {
        console.error(chalk.red(`  Not changed: the owner is asked about your close as superseded ("${r.question ?? "Agree?"}"). Their close is the yes; their reply sends it back to you.`))
        process.exitCode = 1; return
      }
      // A standing order is the owner's to end (#2383): say so,
      // not "already closed", which store.close's refusal reads as.
      if (by !== OWNER_BY && r.standing && r.closedAt === null) {
        console.error(chalk.red(`  ${standingRefusal(r.standing)}`)); process.exitCode = 1; return
      }
      const now = Date.now()
      const proof = link ? { kind: "link" as const, value: link.slice(0, 500), ranAt: now } : null
      if (!s.close(id, name === "done" ? "done" : "dropped", detail, now, proof, by, link ? "superseded" : null)) {
        console.error(chalk.red(`  ${id} is already closed (${STATE_LABEL[r.state] ?? r.state})`)); process.exitCode = 1; return
      }
      // The agent it is owed to agreed (#2835): not judged again.
      if (owedAgent && r.ownerCheck === OWNER_ASKED) s.setOwnerCheck(id, "match", `agreed by ${by}, the agent it is owed to`, now)
      console.log(chalk.green(`  ✓ ${id} ${name === "done" ? "closed as done" : link ? `dropped, superseded by ${link}` : "dropped"}`))
    })
}
closeCommand("done", "close a request as finished, with a link to the evidence or the reason", "--evidence <link>", "a finished request needs --evidence <link> or --reason <text>")
closeCommand("drop", "drop a request you no longer want", "--reason <text>", "")

// A job no run can close any more (#2318): its chat is gone, so
// agentx_job_state cannot reach it. Its requester or assignee closes it
// here, with a proof line; the row keeps who, when and the proof.
requests
  .command("close-job <jobId>")
  .description("close a job whose chat is gone, as its requester or assignee, with a proof line")
  .requiredOption("--proof <text>", "what shows it is finished, or why it is dropped (a link where there is one)")
  .option("--drop", "close it as dropped, not done")
  .action((jobId: string, opts: { proof: string; drop?: boolean }) => {
    const s = store()
    if (!s) return
    const db = openDb({ quiet: true })
    if (!db) { process.exitCode = 1; return }
    const by = process.env.AGENTX_AGENT_ID?.trim() || OWNER_BY
    const state = opts.drop ? "dropped" : "done"
    const refused = new JobStore(db).closeFromOutside(jobId, { state, proof: opts.proof, by, now: Date.now() })
    if (refused) { console.error(chalk.red(`  Not closed: ${refused}`)); process.exitCode = 1; return }
    console.log(chalk.green(`  ✓ ${jobId} closed as ${state} by ${by}`))
  })

function printProjects(s: RequestStore, json: boolean): void {
  const counts = s.projectCounts(OPEN_STATES)
  if (json) { console.log(JSON.stringify(counts, null, 2)); return }
  if (!counts.length) { console.log(chalk.dim("  no open requests")); return }
  for (const c of counts) console.log(`  ${String(c.count).padStart(4)}  ${c.project ?? chalk.dim(NO_PROJECT)}`)
}

// Move a request to a project, or to No project (#2587). Anyone may:
// the owner from here, an agent from its shell or with agentx_request.
requests
  .command("project <id> <project>")
  .description("move a request to a project (its key, such as group/project), or to No project with \"none\"")
  .action((id: string, raw: string) => {
    const project = normalizeProject(raw)
    if (project && typeof project === "object") { console.error(chalk.red(`  ${project.error}`)); process.exitCode = 1; return }
    const s = store()
    if (!s) return
    if (!s.setProject(id, project)) { console.error(chalk.red(`  no request "${id}"`)); process.exitCode = 1; return }
    console.log(chalk.green(`  ✓ ${id} is under ${project ?? NO_PROJECT}`))
  })

const DUE_WAKE_WORDS: Record<DueWake, string> = {
  armed: "its agent is woken at that time",
  moved: "its wake moved to that time",
  kept: "an earlier wake already stands before it",
  none: "nothing wakes at it (the owner owes it, or this request takes no wake)",
}

// Set or change a due time after the run that made the request ended
// (#2081): the agentx_request tool works only inside a run.
requests
  .command("due <id> <time>")
  .description("set or change the due time of an open request, and arm the wake that checks it then; a time from anyone but the one who owes it is kept as a guess")
  .action((id: string, time: string) => {
    const now = Date.now()
    const at = parseDue(time, now)
    if (typeof at !== "number") { console.error(chalk.red(`  ${at ?? "give a due time: an ISO date (2030-01-31T17:00:00Z)"}`)); process.exitCode = 1; return }
    const s = store()
    if (!s) return
    // Inside a run the agent speaks, at a terminal the owner (#3340).
    const by = process.env.AGENTX_AGENT_ID?.trim() || OWED_TO_OWNER
    const out = setDueTime(s, id, at, by, now)
    if (typeof out === "string") { console.error(chalk.red(`  ${out}`)); process.exitCode = 1; return }
    const r = s.get(id)!
    if (out.kept) {
      console.log(chalk.yellow(`  ${id} stays due ${when(r.dueAt!)}`) + chalk.dim(`: ${doerOf(r)} set that time. Yours is kept as a guess in its history; ask ${doerOf(r)} to change it`))
      return
    }
    console.log(chalk.green(`  ✓ ${id} ${dueWords(r, when)}`) + chalk.dim(`: ${DUE_WAKE_WORDS[out.wake]}`))
  })

requests
  .command("settings")
  .description("show or change the requests settings")
  .option("--enabled <on|off>", "record and follow your requests")
  .option("--from <id,...>", "who counts as you on channels other people can reach, as channel:id (your login on GitLab and GitHub, your sender id elsewhere); \"none\" to clear")
  .option("--channels <name,...>", "channels to record on; \"all\" for every channel a person writes on")
  .option("--stale-hours <n>", "hours without activity before an open request comes back to you")
  .option("--retention-days <n>", "days a closed request is kept")
  .option("--headlines <on|off>", "write a headline for a request its agent did not describe (one small model call each)")
  .option("--catch <on|off>", "read the reply of each of your turns for a promise or a question to you (one small model call each)")
  .option("--catch-cap <n>", "model calls a day the promise catch may make")
  .option("--settle <on|off>", "close a quiet request whose handed work all came back done, instead of bringing it back to you")
  .option("--home-closes <on|off>", "close a request once its issue or merge request home is merged or closed as completed")
  .option("--plans <on|off>", "follow requests of two or more steps as tracked plans")
  .option("--stall-minutes <n>", "minutes without progress before a plan step's agent is nudged")
  .option("--max-nudges <n>", "nudges per step before it counts as blocked and you are told")
  .option("--approve-kinds <kind,...>", "step kinds you approve once when the plan is made; \"none\" to clear")
  .option("--plans-off-for <agent,...>", "agents that may not open a plan; \"none\" to clear")
  .option("--plan-for <work,...>", "kinds of work an agent must plan before it starts (default code); \"none\" to clear")
  .option("--plan-over <minutes>", "work estimated over this many minutes needs a plan (default 30); 0 turns it off")
  .option("--checks <kind,...>", `checks agents may use to close a loop (${CHECK_KINDS.join(", ")}); "none" to turn them all off`)
  .option("--check-every <minutes>", "how often each open loop's check runs")
  .option("--auto-resend <on|off>", "send a request stopped by a usage limit or a restart back to its agent once, on its own")
  .option("--resend-after <minutes>", "minutes after it stopped before it is resent (a limit also waits for its reset)")
  .option("--resend-hold-hours <n>", "hours your notice waits for the resend before you are told anyway")
  .option("--flow-zone <zone>", "the time zone whose day the flow rate counts by, for example Europe/Paris")
  .action(async (opts: Record<string, string | undefined>) => {
    const patch: RequestSettingsPatch = {}
    try {
      const num = (flag: string, v: string | undefined) => {
        if (v === undefined) return undefined
        const n = Number(v)
        if (!(n > 0)) throw new Error(`${flag} must be a positive number`)
        return n
      }
      const list = (v: string | undefined, empty: string) =>
        v === undefined ? undefined : v === empty ? [] : v.split(",").map((x) => x.trim()).filter(Boolean)
      if (opts.enabled !== undefined) {
        if (opts.enabled !== "on" && opts.enabled !== "off") throw new Error("--enabled takes on or off")
        patch.enabled = opts.enabled === "on"
      }
      patch.from = list(opts.from, "none")
      patch.channels = list(opts.channels, "all")
      patch.staleAfterHours = num("--stale-hours", opts.staleHours)
      patch.retentionDays = num("--retention-days", opts.retentionDays)
      if (opts.headlines !== undefined) {
        if (opts.headlines !== "on" && opts.headlines !== "off") throw new Error("--headlines takes on or off")
        patch.headlines = { enabled: opts.headlines === "on" }
      }
      if (opts.catch !== undefined || opts.catchCap !== undefined) {
        if (opts.catch !== undefined && opts.catch !== "on" && opts.catch !== "off") throw new Error("--catch takes on or off")
        const cap = num("--catch-cap", opts.catchCap)
        if (cap !== undefined && !Number.isInteger(cap)) throw new Error("--catch-cap must be a whole number")
        patch.catchPromises = { ...(opts.catch !== undefined ? { enabled: opts.catch === "on" } : {}), ...(cap !== undefined ? { dailyCap: cap } : {}) }
      }
      if (opts.settle !== undefined) {
        if (opts.settle !== "on" && opts.settle !== "off") throw new Error("--settle takes on or off")
        patch.settleHandedBack = opts.settle === "on"
      }
      if (opts.homeCloses !== undefined) {
        if (opts.homeCloses !== "on" && opts.homeCloses !== "off") throw new Error("--home-closes takes on or off")
        patch.homeCloses = opts.homeCloses === "on"
      }
      const plans: NonNullable<RequestSettingsPatch["plans"]> = {}
      if (opts.plans !== undefined) {
        if (opts.plans !== "on" && opts.plans !== "off") throw new Error("--plans takes on or off")
        plans.enabled = opts.plans === "on"
      }
      plans.stallMinutes = num("--stall-minutes", opts.stallMinutes)
      if (opts.maxNudges !== undefined) {
        const n = Number(opts.maxNudges)
        if (!Number.isInteger(n) || n < 0) throw new Error("--max-nudges must be a whole number, 0 or more")
        plans.maxNudges = n
      }
      plans.approveKinds = list(opts.approveKinds, "none")
      plans.disabledAgents = list(opts.plansOffFor, "none")
      plans.requireForWork = list(opts.planFor, "none")
      if (opts.planOver !== undefined) {
        const n = Number(opts.planOver)
        if (!(n >= 0)) throw new Error("--plan-over must be a number of minutes, 0 or more")
        plans.requireOverMinutes = n
      }
      if (Object.values(plans).some((v) => v !== undefined)) patch.plans = plans
      const checkers: NonNullable<RequestSettingsPatch["checkers"]> = {}
      const kinds = list(opts.checks, "none")
      if (kinds) {
        const bad = kinds.filter((k) => !(CHECK_KINDS as readonly string[]).includes(k))
        if (bad.length) throw new Error(`unknown check ${bad.join(", ")}: use ${CHECK_KINDS.join(", ")}`)
        checkers.enabled = kinds as CheckKind[]
      }
      checkers.checkEveryMinutes = num("--check-every", opts.checkEvery)
      if (Object.values(checkers).some((v) => v !== undefined)) patch.checkers = checkers
      const resend: NonNullable<RequestSettingsPatch["autoResend"]> = {}
      if (opts.autoResend !== undefined) {
        if (opts.autoResend !== "on" && opts.autoResend !== "off") throw new Error("--auto-resend takes on or off")
        resend.enabled = opts.autoResend === "on"
      }
      if (opts.resendAfter !== undefined) {
        const n = Number(opts.resendAfter)
        if (!(n >= 0)) throw new Error("--resend-after must be a number of minutes, 0 or more")
        resend.afterMinutes = n
      }
      resend.holdMaxHours = num("--resend-hold-hours", opts.resendHoldHours)
      if (Object.values(resend).some((v) => v !== undefined)) patch.autoResend = resend
      if (opts.flowZone !== undefined) patch.flow = { timeZone: opts.flowZone }
    } catch (e: any) {
      console.error(chalk.red(`  ${e.message}`)); process.exitCode = 1; return
    }
    if (Object.values(patch).some((v) => v !== undefined)) {
      const r = await updateRequestSettings(patch)
      if (!r.success) { console.error(chalk.red(`  ${r.error}`)); process.exitCode = 1; return }
      console.log(chalk.green("  ✓ saved") + (r.reloaded ? chalk.dim(" (daemon reloaded)") : ""))
    }
    const s = readRequestSettings()
    console.log(`  Requests                ${s.enabled ? "on" : "off"}`)
    console.log(`  Channels                ${s.channels.length ? s.channels.join(", ") : "every channel a person writes on"}`)
    console.log(`  Counts as you           ${s.from.length ? s.from.join(", ") : "only voice, the app and the dashboard on this machine"}`)
    console.log(`  Comes back after        ${s.staleAfterHours} hour(s) without activity`)
    console.log(`  Closed requests kept    ${s.retentionDays} day(s)`)
    console.log(`  Headlines               ${s.headlines?.enabled === false ? "off: titled with the start of your words" : "on: written when the agent gave none"}`)
    const caught = s.catchPromises
    console.log(`  Catch promises          ${caught?.enabled ? `on: each of your turns' reply is read, up to ${caught.dailyCap} call(s) a day` : "off"}`)
    console.log(`  Handed work came back   ${s.settleHandedBack === false ? "comes back to you when quiet" : "closed when quiet with its link; asks for one without"}`)
    console.log(`  Home closed             ${s.homeCloses === false ? "left open" : "closes the request: merged, or closed as completed"}`)
    const p = s.plans ?? DEFAULT_PLAN_SETTINGS
    console.log(`  Plans                   ${p.enabled ? "on" : "off"}`)
    console.log(`  Nudge a quiet step      after ${p.stallMinutes} minute(s), up to ${p.maxNudges} time(s)`)
    console.log(`  You approve up front    ${p.approveKinds.length ? p.approveKinds.join(", ") : "nothing"}`)
    console.log(`  Plans off for           ${p.disabledAgents.length ? p.disabledAgents.join(", ") : "no agent"}`)
    const over = p.requireOverMinutes ?? DEFAULT_PLAN_SETTINGS.requireOverMinutes
    const kinds = p.requireForWork ?? DEFAULT_PLAN_SETTINGS.requireForWork
    console.log(`  Plan before starting    ${[kinds.length ? `${kinds.join(", ")} work` : "", over > 0 ? `work over ${over} minute(s)` : ""].filter(Boolean).join("; ") || "never required"}`)
    const a = s.autoResend ?? DEFAULT_RESEND
    console.log(`  Resend once             ${a.enabled ? `on: after a usage limit resets or a restart, ${a.afterMinutes} minute(s) on; you are told after ${a.holdMaxHours} hour(s) or a second stop` : "off"}`)
    console.log(`  Flow rate counts by     ${(s.flow ?? DEFAULT_FLOW).timeZone} days`)
    const c = s.checkers ?? DEFAULT_CHECKER_SETTINGS
    console.log(`  Loop checks             ${c.enabled.length ? c.enabled.join(", ") : "off"}, every ${c.checkEveryMinutes} minute(s)`)
    const repos = Object.keys(c.repos)
    console.log(`  Repos for git-ancestor  ${repos.length ? repos.join(", ") : "none (requests.checkers.repos in agentx.json)"}`)
  })
