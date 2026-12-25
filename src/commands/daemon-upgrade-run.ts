import { spawnSync } from "child_process"
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "fs"
import { basename, resolve } from "path"
import { waitForIdle } from "@/daemon/restart"
import { launchdDomain, launchdPlistPath } from "@/daemon/restart-host"
import { jobPid, loadedJobsNaming, plistValid, readPlistJson, reloadJob, type LaunchdJob } from "@/native/macos/launchd"
import { writeShutdownRequest } from "@/daemon/shutdown"
import { ensureNativeModules } from "@/daemon/upgrade-native"
import { MAX_HOLD_MINUTES } from "@/daemon/restart-api"
import { loadOperatorKey, OPERATOR_HEADER } from "@/requests/operator"
import { QUEUE_AT_CLOSE_FILE, readQueueAtClose } from "@/daemon/upgrade-queue-record"
import { readWidgetKeep } from "@/daemon/upgrade-keep"
import { loadDaemonConfig } from "@/daemon/config"
import {
  chatRouteOk, checksSummary, daemonNodeFromArgs, healthIsUpgraded, hubPageOk, peerSkew, releaseDirFromArgs, retargetPlist, runsToCut,
  upgradeJobLabel, type HubProbe, type PeerSkew, type UpgradeOutcome,
} from "@/daemon/upgrade"
import { installRunnerStopHandlers, type RunnerStopState } from "@/daemon/upgrade-stop"
import { linkDirs, listLinks, moveReleaseLinks, pruneReleases } from "@/daemon/upgrade-prune"
import { refreshDesktopApp } from "@/desktop/app-refresh"
import { dashboardBaseUrl } from "./start-plan"
import { daemonBase, drainLimitMs, getJson, postJson, readHolding, readInflight, readRunning } from "./daemon-http"
import { sleep } from "@/utils/sleep"

// The upgrade itself, run inside the one-shot launchd job that
// `agentx daemon upgrade` starts. Everything goes to stdout, which launchd
// writes to the upgrade log. The outcome goes to .agentx/upgrade/last.json.

export interface UpgradeRunOptions {
  dir: string
  configPath?: string
  expectVersion?: string
  timeoutMin: number
  force: boolean
  bootTimeoutMin: number
  /** Wait only for runs a person is waiting on (see holdsUpgrade). */
  peopleOnly?: boolean
  /** How long the Hub page may take to load after the reload (tests). */
  hubWaitMs?: number
  /** Release folders kept after an ok upgrade, live and rollback included;
   *  0 keeps them all (#2495). */
  keepReleases?: number
  /** Rebuild the installed desktop app when the release changes
   *  apps/desktop (default on; --no-desktop-app turns it off). */
  desktopApp?: boolean
}

/** The version a release folder's CLI reports, or null when it does not run. */
export function releaseVersion(dir: string): string | null {
  const cli = resolve(dir, "dist/cli.js")
  if (!existsSync(cli)) return null
  const r = spawnSync(process.execPath, [cli, "--version"], { encoding: "utf-8", timeout: 60_000 })
  const v = r.status === 0 ? r.stdout.trim().split("\n").pop()?.trim() : ""
  return v || null
}

/** Per-check wait and checks missed in a row before the daemon counts as
 *  gone while waiting for idle. A loaded daemon answers slowly; an upgrade
 *  was refused after six 3 s misses (about a minute) on a busy node. */
export const IDLE_READ_TIMEOUT_MS = 15_000
export const IDLE_MAX_MISSES = 24

/** The start hold outlasts the idle wait by this much, so it covers the
 *  switch; past it the daemon reopens starts by itself (#2360). */
export const HOLD_MARGIN_MIN = 10

const log = (s: string) => console.log(`${new Date().toISOString()} ${s}`)

/** Wait until /health matches; null when it never does within `ms`. */
async function waitHealth(base: string, ms: number, ok: (h: any) => boolean): Promise<any | null> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const h = await getJson(`${base}/health`, 5000)
    if (ok(h)) return h
    await sleep(2000)
  }
  return null
}

/** One GET with status, content type and size; status null and the error
 *  message when no answer. */
async function probe(url: string, timeoutMs: number, headers: Record<string, string> = {}): Promise<{ status: number | null; type: string; bytes: number; body: string; error?: string }> {
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
    const body = await r.text()
    return { status: r.status, type: r.headers.get("content-type") ?? "", bytes: Buffer.byteLength(body), body }
  } catch (e) {
    // fetch says only "fetch failed"; the cause has ECONNREFUSED and the like.
    const cause = (e as { cause?: { message?: string } })?.cause?.message
    return { status: null, type: "", bytes: 0, body: "", error: `${e instanceof Error ? e.message : String(e)}${cause ? `: ${cause}` : ""}` }
  }
}

/** How long the Hub may take to serve its page after its job reloads. */
export const HUB_WAIT_MS = 90_000

/** After the new daemon answers /health (#2227): compare every mesh peer's
 *  /health version and commit with ours, and load the real Hub page and the
 *  chat route of the local dashboard. */
async function postUpgradeChecks(configPath: string | undefined, up: any, hubWaitMs: number): Promise<{ self: { version: string | null; commit: string | null }; peerSkew: PeerSkew[]; hub: HubProbe[]; checksSkipped?: string }> {
  const self = { version: typeof up?.version === "string" ? up.version : null, commit: typeof up?.commit === "string" ? up.commit : null }
  let config: ReturnType<typeof loadDaemonConfig>
  try { config = loadDaemonConfig(configPath) } catch (e) {
    // Without agentx.json there are no peers or dashboard to check; say so
    // instead of passing as "dashboard not enabled".
    const checksSkipped = `agentx.json did not load: ${e instanceof Error ? e.message : String(e)}`
    log(`peer and Hub checks skipped: ${checksSkipped}`)
    return { self, peerSkew: [], hub: [], checksSkipped }
  }

  const peers = (config.mesh?.enabled ? config.mesh.peers : []) ?? []
  const answers = await Promise.all(peers.map(async (p) => {
    const url = p.url.replace(/\/+$/, "")
    const r = await probe(`${url}/health`, 10_000, p.token ? { Authorization: `Bearer ${p.token}` } : {})
    let health: any = null
    try { health = r.status === 200 ? JSON.parse(r.body) : null } catch { /* not JSON */ }
    return { peer: p.name ?? url, url, health }
  }))
  const skew = peerSkew(self, answers)
  for (const a of answers) {
    const s = skew.find((x) => x.url === a.url)
    log(s ? `VERSION SKEW: peer ${a.peer} runs ${s.version ?? "no answer"} ${s.commit?.slice(0, 8) ?? ""}, this node ${self.version} ${self.commit?.slice(0, 8) ?? ""}; tell DevOps`
      : `peer ${a.peer}: same version ${self.version} ${self.commit?.slice(0, 8) ?? ""}`)
  }

  const hub: HubProbe[] = []
  if (config.dashboard?.enabled) {
    // Same address `agentx start` opens: 0.0.0.0 and :: become 127.0.0.1.
    const hubUrl = dashboardBaseUrl(config)
    // The dashboard job was reloaded a moment ago; give it time to listen.
    const t0 = Date.now()
    let page = await probe(`${hubUrl}/`, 15_000)
    while (!hubPageOk(page.status, page.type, page.bytes) && Date.now() - t0 < hubWaitMs) {
      await sleep(3000)
      page = await probe(`${hubUrl}/`, 15_000)
    }
    hub.push({ name: "Hub page", url: `${hubUrl}/`, status: page.status, ok: hubPageOk(page.status, page.type, page.bytes),
      ...(hubPageOk(page.status, page.type, page.bytes) ? {} : { detail: page.error ?? `${page.type || "no type"}, ${page.bytes} bytes` }) })
    const chat = await probe(`${hubUrl}/api/app/conversations`, 15_000)
    hub.push({ name: "chat route", url: `${hubUrl}/api/app/conversations`, status: chat.status, ok: chatRouteOk(chat.status, chat.type),
      ...(chatRouteOk(chat.status, chat.type) ? {} : { detail: chat.error ?? (chat.type || "no type") }) })
    for (const h of hub) log(`${h.name} ${h.url}: ${h.status ?? "no answer"} ${h.ok ? "ok" : `FAILED${h.detail ? ` (${h.detail})` : ""}`}`)
  } else log("Hub check skipped: dashboard not enabled in agentx.json")
  return { self, peerSkew: skew, hub }
}

export async function runUpgrade(o: UpgradeRunOptions): Promise<number> {
  const startedAt = new Date().toISOString()
  const base = daemonBase(o.configPath)
  const info = await getJson(`${base}/daemon/restart`, 10_000)
  const cwd: string = info?.cwd ?? process.cwd()
  const upDir = resolve(cwd, ".agentx/upgrade")
  mkdirSync(upDir, { recursive: true })
  const outcome: UpgradeOutcome = {
    result: "refused", from: { dir: "", version: null }, to: { dir: o.dir, version: "" }, jobs: [], startedAt, endedAt: "",
  }
  const finish = (result: UpgradeOutcome["result"], reason?: string): number => {
    outcome.result = result
    if (reason) outcome.reason = reason
    outcome.endedAt = new Date().toISOString()
    writeFileSync(resolve(upDir, "last.json"), JSON.stringify(outcome, null, 2) + "\n")
    log(`RESULT ${result}${reason ? `: ${reason}` : ""}`)
    return result === "ok" ? 0 : 1
  }
  // A stop signal still leaves a RESULT line and last.json (#2697), and says
  // where the settings files point; after the switch it restores them (#2704).
  const stop: RunnerStopState = { stage: "before-switch", label: info?.service?.label, newDir: o.dir }
  installRunnerStopHandlers(stop, finish)

  log(`upgrade to ${o.dir} (runner PID ${process.pid})`)
  const version = releaseVersion(o.dir)
  if (!version) return finish("refused", `${o.dir}/dist/cli.js is missing or does not run`)
  outcome.to.version = version
  if (o.expectVersion && version !== o.expectVersion) return finish("refused", `release is ${version}, not ${o.expectVersion}`)
  if (info?.service?.kind !== "launchd") return finish("refused", "daemon not answering or not run by launchd")

  const domain: string = info.service.domain ?? launchdDomain()
  const daemon: LaunchdJob = { label: info.service.label, domain }
  const health = await getJson(`${base}/health`, 10_000)
  const oldPid: number | null = info.pid ?? jobPid(daemon)
  outcome.from.version = health?.version ?? null
  const daemonPlist = launchdPlistPath(daemon)
  const programArgs = daemonPlist ? readPlistJson(daemonPlist)?.ProgramArguments : null
  const oldDir = releaseDirFromArgs(programArgs)
  if (!daemonPlist || !oldDir) return finish("refused", "daemon settings file does not run a release folder")
  outcome.from.dir = oldDir
  stop.oldDir = oldDir
  if (oldDir === o.dir) return finish("refused", `already on ${o.dir}`)
  log(`daemon ${daemon.label} PID ${oldPid ?? "?"} runs ${oldDir} (${outcome.from.version ?? "?"})`)

  // 0. Native modules must load with the Node launchd runs the daemon with,
  // not the Node that staged the folder (#2227: /health stayed ok while
  // every openDb failed).
  const daemonNode = daemonNodeFromArgs(programArgs) ?? process.execPath
  const native = ensureNativeModules(o.dir, daemonNode, log)
  if (!native.ok) return finish("refused", `${native.detail}; nothing changed`)
  log(`better-sqlite3 with ${daemonNode}: ${native.detail}`)
  // Loaded here: it would slow the start of every `daemon` command.
  const { carryLightHelper } = await import("@/daemon/upgrade-helper")
  const helperLost = carryLightHelper(oldDir, o.dir, log)

  // 1. Drain (#2360): hold new run starts, so the running count can reach 0
  // on a busy node. Queued runs stay queued. An older daemon cannot hold;
  // then this is the plain wait for idle. The hold paths need the operator
  // key; past MAX_HOLD_MINUTES the daemon reopens starts and the wait goes on.
  const opKey = loadOperatorKey(cwd)
  const opHeaders: Record<string, string> = opKey ? { [OPERATOR_HEADER]: opKey } : {}
  const holdMin = Math.min(o.timeoutMin + HOLD_MARGIN_MIN, MAX_HOLD_MINUTES)
  const hold = await postJson(`${base}/daemon/upgrade/hold`, { minutes: holdMin, by: "agentx daemon upgrade" }, 10_000, opHeaders)
  const drainT0 = Date.now()
  if (typeof hold?.waiting === "number") {
    outcome.drain = { startedAt: new Date(drainT0).toISOString(), heldAtStart: hold.waiting }
    log(`new run starts held until ${hold.until}; ${hold.waiting} queued run(s) kept, ${hold.running} running`)
  } else log(`this daemon ${opKey ? "cannot" : "was not shown the operator key, so it does not"} hold new run starts; waiting for idle as before`)
  /** Reopens starts on this daemon; best effort, the hold also ends by itself. */
  const reopen = async () => {
    if (!outcome.drain) return
    const r = await postJson(`${base}/daemon/upgrade/hold/release`, {}, 10_000, opHeaders)
    if (typeof r?.waiting === "number") outcome.drain.heldAtEnd = r.waiting
    outcome.drain.reopenedAt = new Date().toISOString()
    log(`new run starts reopened${typeof r?.waiting === "number" ? `; ${r.waiting} queued run(s) can start` : ""}`)
  }
  const refuse = async (reason: string) => { await reopen(); return finish("refused", reason) }

  // With --people-only, only runs a person is waiting on count.
  const what = o.peopleOnly ? "run(s) with a person waiting" : "task(s) running"
  const idle = await waitForIdle({
    // A busy daemon can take well over 3 s to answer, or miss a few checks in
    // a row; only ~10 minutes of silence means it is really gone.
    read: () => (o.peopleOnly ? readHolding(base, IDLE_READ_TIMEOUT_MS) : readInflight(base, IDLE_READ_TIMEOUT_MS)),
    intervalMs: 10_000, timeoutMs: o.timeoutMin * 60_000, maxUnreachable: IDLE_MAX_MISSES,
    onCheck: (n) => { if (n) log(`waiting: ${n} ${what}`) },
  })
  if (idle.outcome === "unreachable") return refuse(`daemon did not answer ${IDLE_MAX_MISSES} checks in a row (about ${Math.round(IDLE_MAX_MISSES * (10_000 + IDLE_READ_TIMEOUT_MS) / 60_000)} min) while waiting for idle; nothing changed`)
  if (idle.outcome === "timeout") {
    if (!o.force) return refuse(`still ${idle.inflight ?? "some"} ${what} after ${o.timeoutMin} min; nothing changed (use --force)`)
    log(`still ${idle.inflight ?? "some"} ${what}; restarting anyway (--force), they get the usual drain time`)
  } else {
    log(o.peopleOnly ? "no person is waiting on a run" : "no tasks running")
    if (outcome.drain) outcome.drain.idleAfterSeconds = Math.round((Date.now() - drainT0) / 1000)
  }
  if (outcome.drain) {
    const held = (await getJson(`${base}/daemon/restart`, IDLE_READ_TIMEOUT_MS))?.startHold?.waiting
    if (typeof held === "number") outcome.drain.heldAtEnd = held
    log(`switching with ${outcome.drain.heldAtEnd ?? "?"} queued run(s) held`)
  }
  if (o.peopleOnly) {
    const cut = runsToCut((await readRunning(base)) ?? [])
    outcome.cut = cut
    for (const r of cut) log(`not waited for: ${r.agentId} on ${r.channel} (task ${r.taskId}); it gets the usual drain time, then is cut`)
  }

  // 2. Switch settings files, with backups.
  const self = upgradeJobLabel(daemon.label)
  const others = loadedJobsNaming(oldDir, domain).filter((j) => j.label !== daemon.label && j.label !== self)
  const jobs = [{ ...daemon, plist: daemonPlist }, ...others]
  outcome.jobs = jobs.map((j) => j.label)
  const bak = resolve(upDir, `backup-${startedAt.replace(/[:.]/g, "-")}`)
  mkdirSync(bak, { recursive: true })
  for (const j of jobs) copyFileSync(j.plist, resolve(bak, basename(j.plist)))
  const restore = () => { for (const j of jobs) copyFileSync(resolve(bak, basename(j.plist)), j.plist) }
  Object.assign(stop, { stage: "switched", backupDir: bak, restore })
  for (const j of jobs) {
    const r = retargetPlist(readFileSync(j.plist, "utf-8"), oldDir, o.dir)
    writeFileSync(j.plist, r.text)
    if (!plistValid(j.plist)) { restore(); stop.stage = "before-switch"; return refuse(`${j.plist} invalid after the switch; restored, nothing restarted`) }
    log(`${j.label}: ${r.count} path(s) → ${o.dir}`)
  }
  log(`backups in ${bak}`)

  // 3. Daemon first, then the jobs that follow it.
  stop.stage = "restarting"
  try { writeShutdownRequest(resolve(cwd, ".agentx"), { by: "agentx daemon upgrade", pid: process.pid, at: new Date().toISOString() }) } catch { /* best effort */ }
  const drain = drainLimitMs()
  const bootMs = o.bootTimeoutMin * 60_000
  const t0 = Date.now()
  const loaded = await reloadJob(daemon, daemonPlist, { drainLimitMs: drain, log })
  const up = loaded ? await waitHealth(base, bootMs, (h) => healthIsUpgraded(h, { version, oldPid })) : null
  if (up) {
    Object.assign(stop, { stage: "upgraded", version })
    log(`daemon answers: ${version} PID ${up.pid ?? "?"} after ${Math.round((Date.now() - t0) / 1000)}s`)
    // The old daemon wrote this under its own process.cwd(), which `cwd`
    // is: GET /daemon/restart reported it (a daemon that did not answer
    // was refused above).
    if (outcome.drain) {
      const agentxDir = resolve(cwd, ".agentx")
      const atClose = readQueueAtClose(agentxDir, outcome.drain.startedAt)
      if (atClose) {
        outcome.drain.keptAtSwitch = atClose.kept
        outcome.drain.refusedAtSwitch = atClose.refused
        outcome.drain.carriedAtSwitch = atClose.parked ?? 0
        log(`old daemon's queue at the switch: ${atClose.kept} chat message(s) kept for replay, ${atClose.parked ?? 0} run(s) carried to the new daemon, ${atClose.refused} other run(s) refused`)
      } else log(`no record of the old daemon's queue at the switch in ${resolve(agentxDir, "upgrade", QUEUE_AT_CLOSE_FILE)}; keptAtSwitch/refusedAtSwitch not recorded`)
      // Widget messages kept during the drain and sent by the new daemon (#2502).
      const widget = readWidgetKeep(agentxDir, outcome.drain.startedAt)
      outcome.drain.widgetKept = widget?.kept ?? 0
      outcome.drain.widgetReplayed = widget?.replayed ?? 0
      if (widget?.kept || widget?.replayed) log(`widget messages: ${widget.kept ?? 0} kept during the drain, ${widget.replayed ?? 0} sent by the new daemon`)
    }
    const failed: string[] = []
    for (const j of others) if (!(await reloadJob(j, j.plist, { drainLimitMs: 60_000, log }))) failed.push(j.label)
    // 3b. Checks past /health (#2227): peers on the same version, Hub serves.
    // A failed Hub check leaves the upgrade in place ("degraded"); only a
    // failed /health rolls back.
    const checks = await postUpgradeChecks(o.configPath, up, o.hubWaitMs ?? HUB_WAIT_MS)
    Object.assign(outcome, checks)
    const summary = checksSummary(checks.peerSkew, checks.hub)
    const skipped = checks.checksSkipped ? `peer and Hub checks skipped (${checks.checksSkipped})` : ""
    const reasons = [failed.length ? `could not reload ${failed.join(", ")}` : "", summary, skipped, helperLost ?? ""].filter(Boolean)
    const hubBroken = checks.hub.some((h) => !h.ok)
    // 3c. After a fully ok upgrade the global CLI link follows the live
    // release, then old release folders go (#2495).
    if (!hubBroken) {
      const moved = moveReleaseLinks(o.dir, listLinks(linkDirs()), log)
      if (moved.length) outcome.cliLinks = moved
      if (o.keepReleases) outcome.releases = pruneReleases({ live: o.dir, rollback: oldDir, keep: o.keepReleases }, log)
    }
    // 3d. The desktop app follows the release: a daemon upgrade alone left
    // every orb fix out of the running app (#2605 follow-up). Its result
    // never rolls the daemon back; a failed rebuild keeps the old app.
    if (o.desktopApp !== false) {
      const desktop = await refreshDesktopApp({ releaseDir: o.dir, version, commit: checks.self.commit, log })
      outcome.desktop = desktop
      log(`desktop app: ${desktop.result}${desktop.detail ? ` (${desktop.detail})` : ""}`)
      if (desktop.result === "rebuilt") reasons.push(`desktop app rebuilt${desktop.to?.builtAt ? ` (built ${desktop.to.builtAt.slice(0, 16).replace("T", " ")}Z)` : ""}${desktop.restarted ? " and restarted" : ""}`)
      if (desktop.result === "failed") reasons.push(`desktop app NOT rebuilt, still the old build: ${desktop.detail}`)
    } else log("desktop app: left as it is (--no-desktop-app)")
    return finish(hubBroken ? "degraded" : "ok", reasons.length ? `daemon upgraded; ${reasons.join("; ")}` : undefined)
  }

  // 4. Roll back.
  log(loaded ? `${version} did not answer within ${o.bootTimeoutMin} min; rolling back` : "daemon could not be loaded; rolling back")
  restore()
  stop.stage = "rolling-back"
  await reloadJob(daemon, daemonPlist, { drainLimitMs: drain, log })
  const back = await waitHealth(base, bootMs, (h) => !!h && (!outcome.from.version || h.version === outcome.from.version))
  // A restarted daemon starts without a hold; one that never stopped still has it.
  if (back) await reopen()
  // The other jobs were never reloaded; their restored files are enough.
  return back
    ? finish("rolled-back", `${version} did not come up; back on ${outcome.from.version ?? oldDir}`)
    : finish("down", `${version} did not come up and the old release does not answer either; load it with: launchctl bootstrap ${domain} ${daemonPlist}`)
}

