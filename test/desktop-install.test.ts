import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchdRespawn } from '../src/daemon/restart'
import { DESKTOP_APP, DESKTOP_LABEL, LAUNCHD_PATH, adoptLoginItem, desktopPath, isVoiceLoginItemFile, desktopPlatformError, desktopPlist, orbPlatformError, findOnPath, isNativeExecutable, plistPathEnv, selectDesktopAgent, shellQuote, resolveHelper, packageRoot, installedHelper, intelSpeechNote, macChip } from '../src/desktop/install'

describe('desktop installation', () => {
  it('supports Apple Silicon and Intel Macs on macOS 12.3 or newer (#3673)', () => {
    expect(desktopPlatformError('linux', 'arm64', '6.8')).toMatch(/Mac only/)
    expect(desktopPlatformError('darwin', 'x64', '21.3.0')).toMatch(/macOS 12\.3/)
    expect(desktopPlatformError('darwin', 'x64', '20.6.0')).toMatch(/macOS 12\.3/)
    expect(desktopPlatformError('darwin', 'x64', '21.6.0')).toBeNull()
    expect(desktopPlatformError('darwin', 'arm64', '22.6.0')).toBeNull()
    expect(desktopPlatformError('darwin', 'arm64', '24.1.0')).toBeNull()
  })
  it('allows the orb switch from macOS 14 on Apple Silicon and 12.3 on Intel (#3673)', () => {
    expect(orbPlatformError('linux', 'x64', '24.1.0')).toBeTruthy()
    expect(orbPlatformError('darwin', 'x64', '21.3.0')).toMatch(/12\.3 or newer on an Intel Mac/)
    expect(orbPlatformError('darwin', 'x64', '21.6.0')).toBeNull()
    expect(orbPlatformError('darwin', 'x64', '24.1.0')).toBeNull()
    expect(orbPlatformError('darwin', 'arm64', '22.6.0')).toBeTruthy()
    expect(orbPlatformError('darwin', 'arm64', '23.0.0')).toBeNull()
  })
  it('knows an Apple chip behind an Intel Node (Rosetta)', () => {
    expect(macChip('arm64', '')).toBe('arm64')
    expect(macChip('x64', 'Apple M2 Pro')).toBe('arm64')
    expect(macChip('x64', 'VirtualApple @ 2.50GHz')).toBe('arm64')
    expect(macChip('x64', 'Intel(R) Core(TM) i5-5287U CPU @ 2.90GHz')).toBe('x64')
  })
  it('does not offer Parakeet to an Intel Mac before macOS 14 (#3696)', () => {
    for (const release of ['21.6.0', '22.6.0']) expect(intelSpeechNote(release)).toMatch(/needs a cloud key.*Parakeet model needs macOS 14/)
    expect(intelSpeechNote('23.0.0')).toMatch(/ElevenLabs .* or the on-device Parakeet model/)
  })
  it('selects an existing agent and refuses missing agents', () => {
    expect(selectDesktopAgent({ coder: {} })).toBe('coder')
    expect(selectDesktopAgent({ coder: {}, writer: {} }, 'writer')).toBe('writer')
    expect(() => selectDesktopAgent({}, undefined)).toThrow('No agents')
    expect(() => selectDesktopAgent({ coder: {} }, 'wrong')).toThrow('Unknown agent')
  })
  it('quotes shell paths without expanding substitutions', () => {
    const path = "/tmp/a b'$(printf injected)`printf bad`"
    expect(execFileSync('/bin/sh', ['-c', `printf %s ${shellQuote(path)}`], { encoding: 'utf8' })).toBe(path)
  })
  it('persists the agent, daemon and paths in a valid plist', () => {
    const plist = desktopPlist({ executable: '/tmp/AgentX Desktop.app/bin', cwd: "/tmp/a&b'c", agent: 'coder', url: 'http://127.0.0.1:18800', helper: '/tmp/helper', cli: '/tmp/cli.js', node: '/tmp/node', log: '/tmp/log', path: '/opt/x:/usr/bin' })
    expect(plist).toContain('<key>AGENTX_VOICE_AGENT</key><string>coder</string>')
    const unpinned = desktopPlist({ executable: '/a', cwd: '/b', url: 'http://x', helper: '/h', cli: '/c', node: '/n', log: '/l', path: '/usr/bin' })
    expect(unpinned).not.toContain('AGENTX_VOICE_AGENT')
    expect(plist).toContain('a&amp;b&apos;c')
    expect(plist).toContain('<key>AGENTX_MAC_HELPER</key>')
    if (process.platform === 'darwin') expect(execFileSync('plutil', ['-lint', '-'], { input: plist, encoding: 'utf8' })).toContain('OK')
  })
  it('restarts the app after a crash but leaves it closed after Quit', () => {
    const plist = desktopPlist({ executable: '/a', cwd: '/b', url: 'http://x', helper: '/h', cli: '/c', node: '/n', log: '/l', path: '/usr/bin' })
    if (process.platform !== 'darwin') { expect(plist).toContain('<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>'); return }
    const keepAlive = JSON.parse(execFileSync('plutil', ['-extract', 'KeepAlive', 'json', '-o', '-', '-'], { input: plist, encoding: 'utf8' }))
    expect(launchdRespawn(keepAlive)).toMatchObject({ onCleanExit: false, onErrorExit: true })
  })
  it('gives the login item a PATH that reaches the ffmpeg found at install time', () => {
    expect(desktopPath('/opt/homebrew/bin/ffmpeg')).toBe(`/opt/homebrew/bin:${LAUNCHD_PATH}`)
    expect(desktopPath('/usr/bin/ffmpeg')).toBe(LAUNCHD_PATH)
    expect(desktopPath(null)).toBe(LAUNCHD_PATH)
    expect(desktopPath('/opt/homebrew/bin/ffmpeg', '/custom/bin')).toBe('/custom/bin')
    const plist = desktopPlist({ executable: '/a', cwd: '/b', agent: 'coder', url: 'http://x', helper: '/h', cli: '/c', node: '/n', log: '/l', path: desktopPath('/o&p/bin/ffmpeg') })
    expect(plistPathEnv(plist)).toBe(`/o&p/bin:${LAUNCHD_PATH}`)
  })
  it("reads the PATH a login item gets, defaulting to launchd's", () => {
    expect(plistPathEnv('<dict><key>Label</key><string>x</string></dict>')).toBe(LAUNCHD_PATH)
    expect(plistPathEnv('<key>PATH</key>\n  <string>/opt/homebrew/bin:/usr/bin</string>')).toBe('/opt/homebrew/bin:/usr/bin')
    const exe = (f: string) => f === '/opt/homebrew/bin/ffmpeg'
    expect(findOnPath('ffmpeg', LAUNCHD_PATH, exe)).toBeNull()
    expect(findOnPath('ffmpeg', `/opt/homebrew/bin:${LAUNCHD_PATH}`, exe)).toBe('/opt/homebrew/bin/ffmpeg')
  })
  it('skips a #! wrapper named ffmpeg for the real binary behind it', () => {
    const root = mkdtempSync(join(tmpdir(), 'agentx-ffmpeg-'))
    try {
      mkdirSync(join(root, 'shim')); mkdirSync(join(root, 'bin'))
      writeFileSync(join(root, 'shim', 'ffmpeg'), '#!/bin/sh\nexec ffmpeg "$@"\n', { mode: 0o755 })
      writeFileSync(join(root, 'bin', 'ffmpeg'), '\xcf\xfa\xed\xfe', { mode: 0o755 })
      writeFileSync(join(root, 'bin', 'plain'), 'x', { mode: 0o644 })
      expect(isNativeExecutable(join(root, 'shim', 'ffmpeg'))).toBe(false)
      expect(isNativeExecutable(join(root, 'bin', 'plain'))).toBe(false)
      expect(findOnPath('ffmpeg', `${root}/shim:${root}/bin`, isNativeExecutable)).toBe(join(root, 'bin', 'ffmpeg'))
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  it('adopts an older voice login item and retires the duplicates', () => {
    const item = (label: string, exe: string) => desktopPlist({ label, executable: exe, cwd: '/b', url: 'http://x', helper: '/h', cli: '/c', node: '/n', log: '/l', path: '/usr/bin' })
    const desktop = '/Users/me/Applications/AgentX Desktop.app/Contents/MacOS/AgentXVoice'
    const script = '/Applications/AgentX Voice.app/Contents/MacOS/AgentXVoice'
    const dir = '/Users/me/Library/LaunchAgents'
    // install.sh writes an indented plist; the adopted label is written back as-is.
    const old = `<dict>\n  <key>Label</key><string>tn.example.agentx.voice</string>\n  <key>ProgramArguments</key>\n  <array><string>${script}</string></array>\n</dict>`
    const { keep, remove } = adoptLoginItem(dir, [
      { file: `${dir}/tn.example.agentx.voice.plist`, plist: old },
      { file: `${dir}/tn.acme.agentx.voice.plist`, plist: item(DESKTOP_LABEL, desktop) },
      { file: `${dir}/x.agentx.voice.other.plist`, plist: item('x.agentx.voice.other', '/usr/bin/true') },
    ])
    expect(keep).toEqual({ file: `${dir}/tn.acme.agentx.voice.plist`, label: DESKTOP_LABEL })
    expect(remove).toEqual([{ file: `${dir}/tn.example.agentx.voice.plist`, label: 'tn.example.agentx.voice' }])
    const only = adoptLoginItem(dir, [{ file: `${dir}/tn.example.agentx.voice.plist`, plist: old }])
    expect(only).toEqual({ keep: { file: `${dir}/tn.example.agentx.voice.plist`, label: 'tn.example.agentx.voice' }, remove: [] })
    expect(item(only.keep.label, desktop)).toContain('<key>Label</key><string>tn.example.agentx.voice</string>')
    expect(adoptLoginItem(dir, [])).toEqual({ keep: { file: `${dir}/${DESKTOP_LABEL}.plist`, label: DESKTOP_LABEL }, remove: [] })
    expect(['tn.example.agentx.voice.plist', 'tn.acme.agentx.voice.plist.disabled-20260928', 'tn.example.agentx.voice.plist.bak-1', 'other.plist'].filter(isVoiceLoginItemFile)).toEqual(['tn.example.agentx.voice.plist'])
  })
  it('keeps the Mac apps buildable with Command Line Tools alone (#3888)', () => {
    const apps = resolve(fileURLToPath(import.meta.url), '../../apps')
    const swift = join(apps, 'mac-voice/Sources/AgentXVoice')
    // The macOS 27 SDK's @State macro needs a plugin only Xcode has: use @ViewState (Compat.swift).
    const macro = readdirSync(swift).filter(f => f.endsWith('.swift') && /^\s*@State\b/m.test(readFileSync(join(swift, f), 'utf8')))
    expect(macro).toEqual([])
    // Command Line Tools 27 cannot link the Intel slice, so a plain build makes this Mac's chip only.
    for (const app of ['mac-voice', 'mac-helper']) {
      expect(readFileSync(join(apps, app, 'build.sh'), 'utf8')).toContain('${AGENTX_VOICE_ARCHS:-$(uname -m)}')
    }
  })
  it('honors an explicit helper path', () => {
    expect(resolveHelper('/tmp/repo', '/tmp/home', '/custom/helper')).toBe('/custom/helper')
  })
  it('finds a package-built helper from any working folder, not only the checkout', () => {
    const repo = resolve(fileURLToPath(import.meta.url), '../..')
    const before = process.cwd()
    try {
      process.chdir(tmpdir())
      const root = packageRoot()
      expect(root).toBe(repo)
      expect(resolveHelper(root, '/nonexistent-home')).toBe(join(root!, 'apps/mac-helper/build/AgentX Helper.app/Contents/MacOS/agentx-mac-helper'))
    } finally { process.chdir(before) }
  })
  it('falls back to the ~/Applications path when there is no package folder', () => {
    expect(packageRoot('/')).toBeNull()
    expect(resolveHelper(null, '/tmp/home')).toBe(installedHelper('/tmp/home'))
  })
  it('gives the app one name: bundle, both installers and the microphone prompt (#2095)', () => {
    const root = resolve(fileURLToPath(import.meta.url), '../..')
    const plist = readFileSync(join(root, 'apps/mac-voice/Resources/Info.plist'), 'utf8')
    expect(DESKTOP_APP).toBe('AgentX Voice.app')
    expect(plist).toContain('<key>CFBundleName</key><string>AgentX Voice</string>')
    expect(plist).toContain('<key>CFBundleDisplayName</key><string>AgentX Voice</string>')
    expect(plist).not.toContain('AgentX Desktop')
    expect(readFileSync(join(root, 'apps/mac-voice/install.sh'), 'utf8')).toContain(`APP_NAME="${DESKTOP_APP}"`)
  })
  it('ships every folder the Mac build scripts read in the npm package (#3670)', () => {
    const root = resolve(fileURLToPath(import.meta.url), '../..')
    const files: string[] = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).files
    for (const app of ['mac-voice', 'mac-helper']) {
      const script = readFileSync(join(root, `apps/${app}/build.sh`), 'utf8')
      const read = [...new Set([...script.matchAll(/\b(Sources|Resources|Tools)\//g)].map(m => `apps/${app}/${m[1]}`))]
      expect(read.length).toBeGreaterThan(0)
      for (const dir of read) expect(files, `${dir} is read by apps/${app}/build.sh`).toContain(dir)
    }
  })
})
