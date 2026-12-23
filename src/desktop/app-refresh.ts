import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { release, tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { appVerdict, bundleId, copyAppBundle, desktopSourceHash, isOurOrbApp, installedBuildInfo, orbAppPlaces, readBuildInfo, stagedBuildInfo, type DesktopBuildInfo } from './app-build'
import { isMacOS } from '@/native/macos/platform'
import { macChip } from './install'
import { builtOrbApp, orbBuildArgs } from './orb-switch'

export { bundleId }

// Building the desktop app with the orb and putting a new build in place of
// an installed one. `agentx desktop orb` builds and installs it the first
// time; `agentx daemon upgrade` calls refreshDesktopApp so the app follows
// every release that changes apps/desktop (#2605 follow-up).

/** A build may take this long (npm ci downloads Electron the first time). */
const BUILD_LIMIT_MS = 20 * 60_000

/** Builds the app from `root`/apps/desktop in a temporary folder, stamped
 *  with `stamp`. Returns the folder (the caller removes it) and the app in it. */
export function buildOrbApp(root: string, stamp: Omit<DesktopBuildInfo, 'sourceHash' | 'builtAt'>, stdio: 'inherit' | 'pipe' = 'inherit'): { stage: string; built: string } {
  const sourceHash = desktopSourceHash(join(root, 'apps/desktop'))
  if (!sourceHash) throw new Error(`${join(root, 'apps/desktop')} has no package.json`)
  const stage = mkdtempSync(join(tmpdir(), 'agentx-orb-'))
  try {
    cpSync(join(root, 'apps/desktop'), stage, { recursive: true, filter: source => !/\/(node_modules|release|dist)(\/|$)/.test(source.slice(root.length)) })
    const chip = macChip()
    const opts = { cwd: stage, stdio, timeout: BUILD_LIMIT_MS } as const
    execFileSync('npm', ['ci', '--no-audit', '--no-fund'], opts)
    execFileSync('npx', ['--no-install', 'tsc', '-p', 'tsconfig.json'], opts)
    const info: DesktopBuildInfo = { ...stamp, builtAt: new Date().toISOString(), sourceHash }
    writeFileSync(stagedBuildInfo(stage), JSON.stringify(info, null, 2) + '\n')
    execFileSync('npx', ['--no-install', ...orbBuildArgs(chip, release())], opts)
    const built = builtOrbApp(stage, chip)
    if (!existsSync(built)) throw new Error(`The build left no app at ${built}.`)
    // Electron for Apple Silicon comes signed ad hoc; the Intel one has no
    // signature at all, and macOS ties the microphone permission to one.
    if (chip === 'x64') execFileSync('codesign', ['--force', '--deep', '--sign', '-', built], opts)
    return { stage, built }
  } catch (e) {
    rmSync(stage, { recursive: true, force: true })
    throw e
  }
}

function orbRunning(app: string): boolean {
  try { execFileSync('pgrep', ['-f', join(app, 'Contents/MacOS/AgentX')], { stdio: 'pipe' }); return true }
  catch { return false }
}

/** Quits the installed orb app, matched by its full executable path so the
 *  Electron helpers and AgentX Voice are left alone, and waits until it is gone. */
export async function quitOrbApp(dest: string) {
  const exe = join(dest, 'Contents/MacOS/AgentX')
  try { execFileSync('pkill', ['-f', exe], { stdio: 'pipe' }) } catch { return /* not running */ }
  for (let i = 0; i < 25; i++) {
    try { execFileSync('pgrep', ['-f', exe], { stdio: 'pipe' }) } catch { return }
    await sleep(200)
  }
  throw new Error(`${dest} did not quit. Quit AgentX from its menu, then retry.`)
}

/** The installed orb app (ours, by bundle id), or null. */
export function installedOrbApp(home: string, isOurs: (app: string) => boolean = isOurOrbApp): string | null {
  return orbAppPlaces(home).find(app => existsSync(app) && isOurs(app)) ?? null
}

export interface DesktopRefresh {
  /** rebuilt: a new build is in place (and running again if it ran).
   *  unchanged: the app was already built from these sources. not-installed:
   *  no app on this Mac; the upgrade does not install one (`agentx desktop orb` does).
   *  skipped: not macOS, or the release has no apps/desktop. failed: the old app stays. */
  result: 'rebuilt' | 'unchanged' | 'not-installed' | 'skipped' | 'failed'
  app?: string
  from?: DesktopBuildInfo | null
  to?: { version: string; commit: string; sourceHash: string; builtAt?: string }
  restarted?: boolean
  detail?: string
}

export interface RefreshDeps {
  /** This machine is macOS: the only place the app is rebuilt for now. */
  mac: boolean
  home: string
  log: (s: string) => void
  /** The installed app, or null (installedOrbApp). */
  findApp: (home: string) => string | null
  build: typeof buildOrbApp
  running: (app: string) => boolean
  quit: (app: string) => Promise<void>
  open: (app: string) => void
}

const realDeps = (log: (s: string) => void): RefreshDeps => ({
  mac: isMacOS(),
  home: process.env.HOME ?? '',
  log,
  findApp: home => installedOrbApp(home),
  build: buildOrbApp,
  running: orbRunning,
  quit: quitOrbApp,
  open: app => execFileSync('open', [app], { stdio: 'pipe' }),
})

/** Puts a build of `releaseDir`'s apps/desktop in place of the installed app
 *  when that app was built from other sources, and starts it again if it was
 *  running. Never throws: on any failure the old app is kept as it was. */
export async function refreshDesktopApp(o: { releaseDir: string; version: string; commit: string | null; log: (s: string) => void }, over: Partial<RefreshDeps> = {}): Promise<DesktopRefresh> {
  const d = { ...realDeps(o.log), ...over }
  if (!d.mac) return { result: 'skipped', detail: 'not macOS' }
  const sourceHash = desktopSourceHash(join(o.releaseDir, 'apps/desktop'))
  if (!sourceHash) return { result: 'skipped', detail: 'the release has no apps/desktop' }
  const app = d.findApp(d.home)
  if (!app) return { result: 'not-installed', detail: 'no AgentX.app on this Mac (agentx desktop orb installs it)' }
  const from = readBuildInfo(installedBuildInfo(app))
  const to: NonNullable<DesktopRefresh['to']> = { version: o.version, commit: o.commit ?? '', sourceHash }
  if (appVerdict(sourceHash, from) === 'current') return { result: 'unchanged', app, from, to }
  d.log(`desktop app ${app} was built ${from ? `from ${from.version} ${from.commit.slice(0, 8)}` : 'before build stamps'}; rebuilding it from ${o.version}`)
  let stage: string | null = null
  const aside = `${app}.upgrading`
  try {
    const b = d.build(o.releaseDir, { version: o.version, commit: o.commit ?? '' }, 'pipe')
    stage = b.stage
    const wasRunning = d.running(app)
    if (wasRunning) await d.quit(app)
    rmSync(aside, { recursive: true, force: true })
    renameSync(app, aside)
    try { copyAppBundle(b.built, app) }
    catch (e) {
      rmSync(app, { recursive: true, force: true })
      renameSync(aside, app)
      if (wasRunning) d.open(app)
      throw e
    }
    rmSync(aside, { recursive: true, force: true })
    const builtAt = readBuildInfo(installedBuildInfo(app))?.builtAt
    if (builtAt) to.builtAt = builtAt
    if (wasRunning) d.open(app)
    d.log(`desktop app rebuilt from ${o.version}${wasRunning ? ' and started again' : ' (it was not running; not started)'}`)
    return { result: 'rebuilt', app, from, to, restarted: wasRunning }
  } catch (e: any) {
    const why = String(e?.message ?? e).split('\n')[0].slice(0, 300)
    d.log(`desktop app NOT rebuilt, the old one stays: ${why}`)
    return { result: 'failed', app, from, to, detail: why }
  } finally {
    if (stage) rmSync(stage, { recursive: true, force: true })
  }
}
