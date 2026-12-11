import { describe, it, expect } from "vitest"
import Database from "better-sqlite3"
import { noteMacPresence } from "../src/notify/mac-presence"
import { mainChannel } from "../src/notify/main-channel"
import { PresenceStore } from "../src/notify/reach"

// #3181: what the Mac itself says about where the owner is.

const NOW = Date.UTC(2026, 11, 11, 12)

async function seen(over: Partial<Parameters<typeof noteMacPresence>[0]> = {}) {
  const touched: string[] = []
  await noteMacPresence({
    touch: (s) => touched.push(s),
    talks: () => [],
    idleSeconds: async () => 5,
    frontmostApp: async () => "AgentX",
    ...over,
  })
  return touched
}

describe("computer presence", () => {
  it("records the computer when the AgentX app is in front and someone is at it", async () => {
    expect(await seen()).toEqual(["computer"])
    expect(await seen({ frontmostApp: async () => "AgentX Voice" })).toEqual(["computer"])
  })

  it("records nothing for another app, an idle computer, or what cannot be read", async () => {
    expect(await seen({ frontmostApp: async () => "Safari" })).toEqual([])
    expect(await seen({ frontmostApp: async () => null })).toEqual([])
    expect(await seen({ idleSeconds: async () => 600 })).toEqual([])
    expect(await seen({ idleSeconds: async () => null })).toEqual([])
    expect(await seen({ frontmostApp: undefined })).toEqual([])
  })

  it("records an open voice talk, also where there is no front app to read", async () => {
    expect(await seen({ talks: () => ["coder"], frontmostApp: undefined })).toEqual(["voice"])
  })

  it("makes the desktop the main channel", async () => {
    const db = new Database(":memory:")
    const presence = new PresenceStore(db, () => NOW)
    await noteMacPresence({ touch: (s) => presence.touch(s), idleSeconds: async () => 5, frontmostApp: async () => "AgentX" })
    expect(mainChannel({ talks: [], presence: presence.list(), now: NOW + 60_000 }).channel).toBe("desktop")
    db.close()
  })
})
