// #3275: Waiting on you says what each item is, groups by topic, shows
// an item asked twice once, and keeps past-date schedules off the owner's list.
import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, describe, expect, it } from "vitest"
import {
  collapseSame, entryKeys, homeTopic, requestsSummary, stopReason, topicCount, topicWords, waitingTopics, wizardSteps,
  type WaitingItem,
} from "../src/hub/waiting"
import { WaitingTopicsView } from "../src/hub/pages/ShellWaiting"
import { TooltipProvider } from "../src/hub/ui"
import { jobBrief, jobCadence, jobGoal, jobPassed, jobWhen } from "../src/crons/schedule-words"
import { listInbox } from "../src/approvals/inbox"
import { readOwnerList } from "../src/desk/owner-list"

const NOW = Date.parse("2026-12-10T10:50:00Z")
const H = 3_600_000
const iso = (t: number) => new Date(t).toISOString()
const html = (el: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(TooltipProvider, null, el)))

const card = (key: string, title: string, extra: Partial<WaitingItem> = {}): WaitingItem =>
  ({ key: `card:${key}`, kind: "card", title, ask: `${title}?`, agent: "secretary-agent", askedAt: iso(NOW - 5 * H), ...extra })
const req = (n: number, title: string, agent: string, facts: string, ageH: number): WaitingItem =>
  ({ key: `request:r${n}`, kind: "request", title, agent, facts, ask: "Stopped before it was done. Pick it up again, or close it?", askedAt: iso(NOW - ageH * H) })

// Today's shape, with invented names: two on one product, two on one
// client project, two on one tax topic, the rest alone.
const cards: WaitingItem[] = [
  card("budget", "Render budget: raise this week to $5.65 for one Kestrel capture"),
  card("rollout", "Kestrel capture runner production rollout", { agent: "devops-agent" }),
  card("h834", "Hackfest: move the two rollback leftovers to one new issue and close #834"),
  card("h831", "Hackfest: close the judging QA doc issue (#831)"),
  card("vat-who", "VATX offer goes to two clients only"),
  card("vat-pub", "VATX: publish the Wave 25 guide and two updated articles?", { agent: "marketing-agent" }),
  card("signup", "Studio signup budget"),
  card("promise", "Close DevOps's promise \"Release the call-words fix\" as done"),
  { key: "schedule:daily-pm", kind: "schedule", title: "Daily job: Kestrel MRs never pile up", ask: "Start it? It runs at 09:00 AM.", agent: "pm-agent", home: "acme/kestrel#71", askedAt: iso(NOW - 70 * H) },
]

describe("topics (#3275)", () => {
  it("puts items on one topic together and leaves the rest alone", () => {
    const topics = waitingTopics(collapseSame(cards))
    const by = Object.fromEntries(topics.filter((t) => t.entries.length > 1).map((t) => [t.label, t.entries.map((e) => e.item.key).sort()]))
    expect(by).toEqual({
      Kestrel: ["card:budget", "card:rollout", "schedule:daily-pm"],
      Hackfest: ["card:h831", "card:h834"],
      VATX: ["card:vat-pub", "card:vat-who"],
    })
    // Distinct decisions stay separate rows inside their topic.
    expect(topics.find((t) => t.label === "Hackfest")!.entries).toHaveLength(2)
    expect(topics.filter((t) => t.entries.length === 1)).toHaveLength(2)
    expect(topicCount(topics, 539)).toBe("10 items, 6 topics")
  })

  it("does not take how a title starts for a topic", () => {
    expect(topicWords("Close DevOps's promise as done", new Set(["devops"]))).toEqual([])
    expect(topicWords("Publish the Kestrel guide")).toEqual(["Kestrel"])
    expect(homeTopic("https://gitlab.example.com/acme/kestrel/-/issues/71")).toEqual({ issue: "acme/kestrel#71", project: "kestrel" })
    // A group's own catch-all repo names no topic.
    expect(homeTopic("acme/acme#988")).toEqual({ issue: "acme/acme#988" })
  })

  it("shows an item asked twice once, and one answer goes to both", () => {
    const twice = [card("a", "Keep the weekly digest"), card("b", "Keep the weekly digest", { askedAt: iso(NOW - H) }), card("c", "Rename the docs folder")]
    const entries = collapseSame(twice)
    expect(entries).toHaveLength(2)
    expect(entryKeys(entries[0])).toEqual(["card:a", "card:b"])
    const steps = wizardSteps(twice)
    expect(steps).toHaveLength(2)
    expect(steps.find((s) => s.kind === "one" && s.item.key === "card:a")).toMatchObject({ copies: [{ key: "card:b" }] })
  })

  it("keeps a topic's decisions one after another in the wizard", () => {
    const keys = wizardSteps(cards).map((s) => (s.kind === "one" ? s.item.key : "requests"))
    const at = (k: string) => keys.indexOf(k)
    expect(Math.abs(at("card:h834") - at("card:h831"))).toBe(1)
    expect(wizardSteps(cards).find((s) => s.kind === "one" && s.item.key === "card:h834")).toMatchObject({ topic: "Hackfest" })
  })
})

describe("the Not finished requests (#3275)", () => {
  const requests = [
    req(1, "Account switching request stuck", "pm-agent", "Past its due time (2026-12-01 10:00 UTC). You said: ...", 200),
    req(2, "Account switching request stuck", "pm-agent", "No activity for 48 h", 100),
    req(3, "Check the invoices", "pm-agent", "pm-agent failed: You've hit your usage limit.", 20),
    req(4, "Fix the login page", "devops-agent", "devops-agent failed: task cancelled by operator", 2),
  ]

  it("says what they are: why they stopped, by agent, how old", () => {
    const sum = requestsSummary(requests, NOW)
    expect(sum.count).toBe(4)
    expect(sum.byAgent.map((a) => [a.agent, a.count, a.entries.length])).toEqual([["pm-agent", 3, 2], ["devops-agent", 1, 1]])
    expect(sum.byReason.map((r) => r.reason).sort()).toEqual(["Account limit hit", "No activity", "Past its due time", "Stopped by hand"])
    expect(sum.overWeek).toBe(1)
    expect(sum.oldestDays).toBe(8)
    expect(stopReason({ facts: "Could not hand it back to devops-agent: not started" })).toBe("Could not be handed back")
  })

  it("draws topics, then the requests as one block that explains itself", () => {
    const out = html(createElement(WaitingTopicsView, { items: [...cards, ...requests], now: NOW }))
    expect(out).toContain("10 items, 6 topics")
    expect(out).toContain('data-waiting-topic="Kestrel"')
    expect(out).toContain("4 requests your agents stopped before they were done")
    expect(out).toContain("Nothing closes by itself")
    expect(out).not.toContain("Pick it up again / Close it")
  })
})

describe("a schedule in plain words (#3275)", () => {
  it("reads the job's goal and brief, not its id and cron", () => {
    expect(jobBrief("Goal: acme/kestrel#71 (Kestrel MRs never pile up; Owner voice 12-07). Number: open MRs.")).toBe("Kestrel MRs never pile up")
    expect(jobBrief('Standing order from the owner (12-08, request prm-mxdyr9mi-d5ea95): "Post about once a week and count replies." Goal: x.')).toBe("Post about once a week and count replies.")
    expect(jobBrief("req-01M9DF7FVQMVN44D9D75Y37ETY token plan PR 1 after-measurement. Count job wakes.")).toBe("token plan PR 1 after-measurement")
    expect(jobBrief("One-shot: re-check CI on acme/shop MR !85. Code review passed.")).toBe("re-check CI on acme/shop MR !85")
    expect(jobGoal({ prompt: "Loop x (goal acme/crm#80). Check it." })).toBe("acme/crm#80")
    expect(jobCadence({ schedule: "0 9 * * *" })).toBe("Daily job")
    expect(jobCadence({ schedule: "0 9 * * 1" })).toBe("Weekly job")
    expect(jobCadence({ schedule: "0 12 4 12 *", runAt: "2026-12-04T12:00:00Z" })).toBe("One-time check")
    expect(jobWhen({ schedule: "0 9 * * *" })).toBe("at 09:00 AM")
    expect(jobWhen({ schedule: "0 9 * * *" })).not.toMatch(/\*/)
    expect(jobPassed({ runAt: "2026-12-04T12:00:00Z" }, NOW)).toBe(true)
    expect(jobPassed({}, NOW)).toBe(false)
  })

  let root = ""
  afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); root = "" })

  it("lists it in words, and a passed one-time job leaves the owner's list for its agent", () => {
    root = mkdtempSync(join(tmpdir(), "agentx-3275-"))
    const pending = { action: "create", requestedBy: "pm-agent", requestedAt: "2026-12-07T09:00:00Z" }
    writeFileSync(join(root, "agentx.json"), JSON.stringify({ crons: {
      "daily-pm-agent": { agent: "pm-agent", schedule: "0 9 * * *", timezone: "UTC", prompt: "Goal: acme/kestrel#71 (Kestrel MRs never pile up). Check it.", approval: pending },
      "coder-470-due-1204-1200": { agent: "coder-agent", schedule: "0 12 4 12 *", runAt: "2026-12-04T12:00:00.000Z", timezone: "UTC", prompt: "Due check (R4) for acme/crm#470 (goal issue).", approval: pending },
      "coder-470-due-1130-1800": { agent: "coder-agent", schedule: "0 18 30 11 *", runAt: "2026-11-30T18:00:00.000Z", timezone: "UTC", enabled: true, prompt: "Due check.", approval: { ...pending, action: "delete" } },
    } }))
    const { items } = listInbox({ root, now: NOW }, { kinds: ["schedule"] })
    const daily = items.find((i) => i.key === "schedule:daily-pm-agent")!
    expect(daily).toMatchObject({ title: "Daily job: Kestrel MRs never pile up", ask: "Start it? It runs at 09:00 AM.", home: "acme/kestrel#71" })
    expect(daily.passed).toBeUndefined()
    for (const i of items) {
      expect(i.title).not.toMatch(/\d+ \d+ [\d*]+ [\d*]+ [\d*]+|coder-470|daily-pm-agent/)
      expect(i.ask).not.toMatch(/\(\d+ \d+ /)
    }
    // Both one-time jobs are past: still in the inbox, flagged, off the owner's list.
    expect(items.filter((i) => i.passed).map((i) => i.key).sort()).toEqual(["schedule:coder-470-due-1130-1800", "schedule:coder-470-due-1204-1200"])
    const owner = readOwnerList({ root, now: NOW }, { url: "", name: "studio" })
    expect(owner.items.map((i) => i.key)).toEqual(["schedule:daily-pm-agent"])
    expect(owner.count).toBe(1)
    expect(owner.toAgents).toBe(2)
    expect(owner.items[0].home).toBe("acme/kestrel#71")
  })
})
