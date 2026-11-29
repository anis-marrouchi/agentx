import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { ORB_APP, ORB_BUNDLE_ID } from './orb-switch'

// Which build of the desktop app (apps/desktop) is installed, and whether a
// release carries another one. Every build stamps build-info.json into the
// app; `agentx daemon upgrade` compares that stamp with the release's
// sources and rebuilds a stale app, and /health shows it, so an app left
// behind by an upgrade is visible (#2605 follow-up).

/** The stamp's file name, in apps/desktop/resources (so inside the app at
 *  Contents/Resources/resources/build-info.json). Never in git. */
export const BUILD_INFO = 'build-info.json'

export interface DesktopBuildInfo {
  /** The AgentX release the app was built from. */
  version: string
  /** Its commit, '' when unknown. */
  commit: string
  builtAt: string
  /** desktopSourceHash of the sources it was built from. */
  sourceHash: string
}

/** What in apps/desktop goes into the app. Tests, docs and build output do not. */
export const DESKTOP_SOURCES = ['src', 'resources', 'build', 'package.json', 'package-lock.json', 'tsconfig.json']

function filesUnder(path: string): string[] {
  if (!existsSync(path)) return []
  if (!statSync(path).isDirectory()) return [path]
  return readdirSync(path).flatMap(name => filesUnder(join(path, name)))
}

/** One hash of the app's sources in `desktopDir` (an apps/desktop folder),
 *  or null when there is none. Release folders have no git, so the content
 *  is hashed: the same sources give the same hash on any machine. */
export function desktopSourceHash(desktopDir: string): string | null {
  if (!existsSync(join(desktopDir, 'package.json'))) return null
  const files = DESKTOP_SOURCES.flatMap(name => filesUnder(join(desktopDir, name)))
    .map(file => relative(desktopDir, file).split('\\').join('/'))
    .filter(rel => rel !== `resources/${BUILD_INFO}`)
    .sort()
  const hash = createHash('sha256')
  for (const rel of files) {
    hash.update(rel).update('\0').update(readFileSync(join(desktopDir, rel))).update('\0')
  }
  return hash.digest('hex')
}

/** Where a staged apps/desktop gets its stamp before electron-builder runs. */
export function stagedBuildInfo(stage: string): string {
  return join(stage, 'resources', BUILD_INFO)
}

/** Where an installed macOS app keeps it (extraResources: resources → resources). */
export function installedBuildInfo(app: string): string {
  return join(app, 'Contents/Resources/resources', BUILD_INFO)
}

/** A stamp read back, or null when it is missing or not a stamp (an app
 *  built before stamps existed). */
export function parseBuildInfo(text: string | null): DesktopBuildInfo | null {
  if (!text) return null
  try {
    const d = JSON.parse(text)
    if (!d || typeof d.sourceHash !== 'string' || !d.sourceHash) return null
    return { version: String(d.version ?? ''), commit: String(d.commit ?? ''), builtAt: String(d.builtAt ?? ''), sourceHash: d.sourceHash }
  } catch { return null }
}

export function readBuildInfo(file: string): DesktopBuildInfo | null {
  try { return parseBuildInfo(readFileSync(file, 'utf8')) } catch { return null }
}

/** Copies a built .app bundle. Symlinks stay as they are (verbatimSymlinks):
 *  Node otherwise rewrites the Electron framework's relative links into
 *  absolute paths into the build folder, which is deleted, so the copied
 *  app would not start (#2624 review). */
export function copyAppBundle(from: string, to: string) {
  cpSync(from, to, { recursive: true, verbatimSymlinks: true })
}

export function bundleId(app: string): string | null {
  try { return execFileSync('plutil', ['-extract', 'CFBundleIdentifier', 'raw', join(app, 'Contents/Info.plist')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() }
  catch { return null /* no Info.plist or no id */ }
}

/** Whether `app` is our orb app, by its bundle id. */
export const isOurOrbApp = (app: string) => bundleId(app) === ORB_BUNDLE_ID

/** Where the app may be installed, in the order looked at. The orb switch
 *  puts it in ~/Applications; a hand install puts it in /Applications. */
export function orbAppPlaces(home: string): string[] {
  return [join(home, 'Applications', ORB_APP), join('/Applications', ORB_APP)]
}

/** current: the app was built from the release's sources. stale: it was
 *  not, or carries no stamp (built before stamps). */
export function appVerdict(releaseHash: string, installed: DesktopBuildInfo | null): 'current' | 'stale' {
  return installed?.sourceHash === releaseHash ? 'current' : 'stale'
}

/** What /health says about the desktop app on this machine. stale: true when
 *  it was not built from this daemon's release (or carries no stamp), null
 *  when that can't be told (the release has no apps/desktop). */
export interface DesktopAppHealth {
  app: string
  version: string | null
  commit: string | null
  builtAt: string | null
  stale: boolean | null
}

const HEALTH_CACHE_MS = 60_000
const releaseHashes = new Map<string, string | null>()
let healthCache: { at: number; key: string; value: DesktopAppHealth | null } | null = null

/** The installed app's build next to this release's sources; null when no
 *  app of ours is installed. Hashing the sources runs once per release; the app's
 *  stamp is read at most once a minute. */
export function desktopAppHealth(rootOf: () => string | null, home: string, now = Date.now(), places = orbAppPlaces(home), isOurs: (app: string) => boolean = isOurOrbApp): DesktopAppHealth | null {
  if (healthCache && healthCache.key === home && now - healthCache.at < HEALTH_CACHE_MS) return healthCache.value
  const root = rootOf()
  // Only our app (bundle id): another app named AgentX.app says nothing.
  const app = places.find(p => existsSync(p) && isOurs(p)) ?? null
  let value: DesktopAppHealth | null = null
  if (app) {
    if (root && !releaseHashes.has(root)) releaseHashes.set(root, desktopSourceHash(join(root, 'apps/desktop')))
    const hash = root ? releaseHashes.get(root) ?? null : null
    const info = readBuildInfo(installedBuildInfo(app))
    value = { app, version: info?.version || null, commit: info?.commit || null, builtAt: info?.builtAt || null, stale: hash ? appVerdict(hash, info) === 'stale' : null }
  }
  healthCache = { at: now, key: home, value }
  return value
}
