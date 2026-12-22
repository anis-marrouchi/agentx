import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isVoiceLoginItemFile } from '../src/desktop/install'
import { ORB_APP, ORB_BUNDLE_ID, builtOrbApp, orbBuildArgs, orbSettings, orbSettingsFile, otherOrbApps, restoredLoginItem, retiredLoginItem, retiredOrbApp, undoOrbSettings } from '../src/desktop/orb-switch'

const desktopPkg = JSON.parse(readFileSync(resolve(fileURLToPath(new URL('.', import.meta.url)), '../apps/desktop/package.json'), 'utf8'))

describe('agentx desktop orb (#2265)', () => {
  it('names the app and its settings folder after the desktop app productName', () => {
    expect(ORB_APP).toBe(`${desktopPkg.productName}.app`)
    expect(orbSettingsFile('/Users/a')).toBe(`/Users/a/Library/Application Support/${desktopPkg.productName}/settings.json`)
  })
  it('builds an unpacked arm64 app and finds it where electron-builder leaves it', () => {
    expect(orbBuildArgs('arm64', '23.0.0')).toEqual(['electron-builder', '--mac', 'dir', '--arm64', '--publish', 'never'])
    expect(desktopPkg.build.directories.output).toBe('release')
    expect(builtOrbApp('/tmp/s', 'arm64')).toBe(join('/tmp/s', 'release', 'mac-arm64', ORB_APP))
  })
  it('builds for Intel, with an Electron that still runs on macOS 12 there (#3673)', () => {
    const intel = ['electron-builder', '--mac', 'dir', '--x64', '--publish', 'never']
    expect(orbBuildArgs('x64', '22.0.0')).toEqual(intel)
    expect(orbBuildArgs('x64', '21.6.0')).toEqual([...intel, '-c.electronVersion=43.10.1'])
    expect(builtOrbApp('/tmp/s', 'x64')).toBe(join('/tmp/s', 'release', 'mac', ORB_APP))
  })
  it('turns on login start and the orb, no window, and keeps the other choices', () => {
    expect(orbSettings({ orbAgent: 'cx', globalKey: true, openAtLogin: false, orbVisible: false, showOnLaunch: true }))
      .toEqual({ orbAgent: 'cx', globalKey: true, openAtLogin: true, orbVisible: true, showOnLaunch: false })
    expect(orbSettings(null)).toEqual({ openAtLogin: true, orbVisible: true, showOnLaunch: false })
    expect(orbSettings(['x'])).toEqual({ openAtLogin: true, orbVisible: true, showOnLaunch: false })
  })
  it('moves a widget login item to a name launchd and desktop install both skip', () => {
    const file = '/Users/a/Library/LaunchAgents/tn.noqta.agentx.voice.plist'
    const moved = retiredLoginItem(file, new Date('2026-11-27T23:00:00Z'))
    expect(moved).toBe(`${file}.disabled-orb-20261127`)
    expect(moved.endsWith('.plist')).toBe(false)
    expect(isVoiceLoginItemFile('tn.noqta.agentx.voice.plist.disabled-orb-20261127')).toBe(false)
  })
  it('undo finds the retired login item and gives back the name desktop start uses', () => {
    const file = '/Users/a/Library/LaunchAgents/tn.noqta.agentx.voice.plist'
    const back = restoredLoginItem(retiredLoginItem(file, new Date('2026-11-27T23:00:00Z')))
    expect(back).toBe(file)
    expect(isVoiceLoginItemFile('tn.noqta.agentx.voice.plist')).toBe(true)
    expect(restoredLoginItem(file)).toBeNull()
    expect(restoredLoginItem('/Users/a/Library/LaunchAgents/tn.noqta.agentx.plist.bak')).toBeNull()
    expect(restoredLoginItem(`${file}.disabled-orb-2026`)).toBeNull()
  })
  it('finds the other places the same app may be installed, never the install path itself', () => {
    expect(ORB_BUNDLE_ID).toBe(desktopPkg.build.appId)
    expect(otherOrbApps('/Users/a', '/Users/a/Applications/AgentX.app')).toEqual(['/Applications/AgentX.app'])
    expect(otherOrbApps('/Users/a', '/Applications/AgentX.app')).toEqual(['/Users/a/Applications/AgentX.app'])
    expect(otherOrbApps('/Users/a', '/tmp/AgentX.app')).toEqual(['/Users/a/Applications/AgentX.app', '/Applications/AgentX.app'])
  })
  it('moves another copy aside to a name macOS does not start, with a fresh name on a second switch', () => {
    const now = new Date('2026-11-28T01:00:00Z')
    expect(retiredOrbApp('/Applications/AgentX.app', now, () => false)).toBe('/Applications/AgentX.app.disabled-orb-20261128')
    const taken = new Set(['/Applications/AgentX.app.disabled-orb-20261128', '/Applications/AgentX.app.disabled-orb-20261128-2'])
    expect(retiredOrbApp('/Applications/AgentX.app', now, p => taken.has(p))).toBe('/Applications/AgentX.app.disabled-orb-20261128-3')
    expect(retiredOrbApp('/Applications/AgentX.app', now, () => false).endsWith('.app')).toBe(false)
  })
  it('undo turns Open at login off and hides the orb, and keeps the other choices', () => {
    expect(undoOrbSettings(orbSettings({ orbAgent: 'cx', globalKey: true })))
      .toEqual({ orbAgent: 'cx', globalKey: true, openAtLogin: false, orbVisible: false, showOnLaunch: false })
    expect(undoOrbSettings(null)).toEqual({ openAtLogin: false, orbVisible: false, showOnLaunch: false })
  })
})
