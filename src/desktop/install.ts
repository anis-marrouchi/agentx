import { accessSync, closeSync, constants, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cpus, homedir } from 'node:os'
import { installedMacHelper, resolveDesktopHelper } from '@/computer-use/helper'

export const DESKTOP_LABEL = 'tn.acme.agentx.voice'
export const DESKTOP_APP = 'AgentX Voice.app'
/** The name `agentx desktop install` used before the app had one name (#2095). */
export const OLD_DESKTOP_APP = 'AgentX Desktop.app'
export const HELPER_APP = 'AgentX Helper.app'
/** Why AgentX Voice cannot be installed here, in one line, or null. It
 *  builds for Apple Silicon and Intel Macs on macOS 12.3 (Darwin 21.4) or
 *  newer: the helper's ScreenCaptureKit starts there (#3673). */
export function desktopPlatformError(platform: string, _arch: string, release: string): string | null {
  if (platform !== 'darwin') return 'AgentX Voice runs on a Mac only. On this computer, talk to your agents from the dashboard or the AgentX phone app.'
  const [major, minor] = release.split('.').map(Number)
  if (major < 21 || (major === 21 && minor < 4))
    return 'AgentX Voice needs macOS 12.3 or newer. Update macOS, or talk to your agents from the AgentX phone app.'
  return null
}
/** This Mac's own chip. Node for Intel says x64 on Apple Silicon too
 *  (Rosetta), but the processor name still says Apple there. */
export function macChip(arch: string = process.arch, cpu = cpus()[0]?.model ?? ''): 'arm64' | 'x64' {
  return arch === 'arm64' || cpu.includes('Apple') ? 'arm64' : 'x64'
}
/** Why `agentx desktop orb` cannot run here, in one line, or null: macOS 14
 *  on Apple Silicon, macOS 12.3 (Darwin 21.4) on Intel (#3673). */
export function orbPlatformError(platform: string, chip: string, release: string): string | null {
  const [major, minor] = release.split('.').map(Number)
  if (platform === 'darwin' && (chip === 'arm64' ? major >= 23 : major > 21 || (major === 21 && minor >= 4))) return null
  return 'The desktop app with the orb needs macOS 14 or newer on Apple Silicon, or macOS 12.3 or newer on an Intel Mac.'
}
/** What speech to text needs on an Intel Mac. Parakeet loads on macOS 14 (Darwin 23) or newer (#3696). */
export function intelSpeechNote(release: string): string {
  if (Number(release.split('.')[0]) < 23)
    return 'Intel Mac before macOS 14: speech to text needs a cloud key, such as ElevenLabs (~/.agentx/elevenlabs-key.txt). The on-device Parakeet model needs macOS 14 or newer, and local Whisper needs Apple Silicon.'
  return 'Intel Mac: speech to text uses ElevenLabs (key in ~/.agentx/elevenlabs-key.txt) or the on-device Parakeet model. Local Whisper needs Apple Silicon.'
}
export function selectDesktopAgent(agents: Record<string, unknown>, requested?: string): string {
  if (requested && !Object.hasOwn(agents, requested)) throw new Error(`Unknown agent: ${requested}. Run agentx agent list.`)
  const id = requested || Object.keys(agents)[0]
  if (!id) throw new Error('No agents configured. Run agentx setup first.')
  return id
}
export function shellQuote(value: string): string { return `'${value.replace(/'/g, "'\\''")}'` }
/** launchd's default PATH, which is all a login item gets unless the plist sets one. */
export const LAUNCHD_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
/** PATH for the login item: AGENTX_VOICE_PATH when set, else the folder of
 *  the ffmpeg found at install time (mlx_whisper needs it) ahead of launchd's default. */
export function desktopPath(ffmpeg: string | null, override?: string): string {
  if (override) return override
  return [...new Set([...(ffmpeg ? [dirname(ffmpeg)] : []), ...LAUNCHD_PATH.split(':')])].join(':')
}
function unxml(s: string): string {
  const ents: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
  return s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => ents[e])
}
/** The PATH a login item plist sets, or launchd's default when it sets none. */
export function plistPathEnv(plist: string): string {
  const m = plist.match(/<key>PATH<\/key>\s*<string>([^<]*)<\/string>/)
  return m ? unxml(m[1]) : LAUNCHD_PATH
}
/** Login item files the voice app may have been installed under. */
export const isVoiceLoginItemFile = (name: string) => /agentx\.voice.*\.plist$/.test(name)
export type LoginItem = { file: string; label: string }
/** One login item per Mac. The label was renamed once and
 *  apps/mac-voice/install.sh writes its own, so adopt the first existing
 *  `*agentx.voice*` item that runs the voice app (any bundle name) and
 *  retire the others; with none, use DESKTOP_LABEL. Plists are XML text. */
export function adoptLoginItem(dir: string, items: { file: string; plist: string }[]): { keep: LoginItem; remove: LoginItem[] } {
  let keep: LoginItem | null = null
  const remove: LoginItem[] = []
  for (const { file, plist } of [...items].sort((a, b) => (a.file < b.file ? -1 : 1))) {
    const label = plist.match(/<key>Label<\/key>\s*<string>([^<]*)<\/string>/)?.[1]
    const program = plist.match(/<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/)?.[1]
    if (!label || !program || !unxml(program).endsWith('/Contents/MacOS/AgentXVoice')) continue
    if (keep) remove.push({ file, label: unxml(label) })
    else keep = { file, label: unxml(label) }
  }
  return { keep: keep ?? { file: join(dir, `${DESKTOP_LABEL}.plist`), label: DESKTOP_LABEL }, remove }
}
/** The file that a process with this PATH would run, or null. */
export function findOnPath(bin: string, path: string, isExecutable: (file: string) => boolean): string | null {
  for (const dir of path.split(':')) if (dir && isExecutable(join(dir, bin))) return join(dir, bin)
  return null
}
/** True for an executable file that is not a `#!` script. A wrapper script
 *  named ffmpeg can sit ahead of the real one on a shell's PATH; its folder
 *  would then shadow every other tool for the login item. */
export function isNativeExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK)
    if (!statSync(file).isFile()) return false
    const fd = openSync(file, 'r')
    const head = Buffer.alloc(2)
    try { readSync(fd, head, 0, 2, 0) } finally { closeSync(fd) }
    return head.toString('latin1') !== '#!'
  } catch { return false }
}
/** Without `agent` the app talks to the agent picked in its menu-bar
 *  icon; with it, that agent is pinned and the menu cannot switch. */
export function desktopPlist(opts: { label?: string; executable: string; cwd: string; agent?: string; url: string; helper: string; cli: string; node: string; log: string; path: string }): string {
  const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
  const env = {
    PATH: opts.path,
    ...(opts.agent ? { AGENTX_VOICE_AGENT: opts.agent } : {}),
    AGENTX_DAEMON_URL: opts.url,
    AGENTX_MAC_HELPER: opts.helper,
    AGENTX_PASTE_COMMAND: `cd ${shellQuote(opts.cwd)} && ${shellQuote(opts.node)} ${shellQuote(opts.cli)} paste`,
  }
  // KeepAlive only on a crash: Quit (Command–Q) exits cleanly and the app
  // stays closed until the next login or `agentx desktop start`.
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${xml(opts.label ?? DESKTOP_LABEL)}</string>
<key>ProgramArguments</key><array><string>${xml(opts.executable)}</string></array>
<key>WorkingDirectory</key><string>${xml(opts.cwd)}</string>
<key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k,v]) => `<key>${k}</key><string>${xml(v)}</string>`).join('')}</dict>
<key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ProcessType</key><string>Interactive</string>
<key>StandardErrorPath</key><string>${xml(opts.log)}</string>
</dict></plist>\n`
}
/** build.sh arguments for the helper: the banner icon from
 *  notifications.local.icon, or none for the bundled AgentX logo. */
export function helperBuildArgs(icon?: string): string[] {
  return icon ? ['--icon', icon] : []
}
export const installedHelper = installedMacHelper
/** The AgentX package folder, found by walking up from this file (dist/
 *  when installed, src/ in a checkout) — never from the caller's cwd, so
 *  `agentx notify` finds a repo-built helper from any folder. */
export function packageRoot(from = dirname(fileURLToPath(import.meta.url))): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    try {
      if (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name === 'agentix-cli') return dir
    } catch { /* no package.json here — keep walking up */ }
    if (dirname(dir) === dir) return null
  }
}
/** The helper to run: an explicit path, else the one `agentx desktop
 *  install` put in ~/Applications, else one built in the package. */
export function resolveHelper(root: string | null, home: string, override?: string): string {
  if (override) return override
  const installed = installedHelper(home)
  if (existsSync(installed) || !root) return installed
  return join(root, 'apps/mac-helper/build', HELPER_APP, 'Contents/MacOS/agentx-mac-helper')
}
/** The desktop helper for this OS when one is built or installed, else
 *  null. AGENTX_DESKTOP_HELPER (or, on a Mac, AGENTX_MAC_HELPER) points at
 *  a helper somewhere else. */
export function findHelper(): string | null {
  const path = resolveDesktopHelper({ platform: process.platform, root: packageRoot(), home: homedir(), env: process.env, exists: existsSync })
  return path && existsSync(path) ? path : null
}
