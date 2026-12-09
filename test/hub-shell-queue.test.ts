// Queue in the React simple shell (#3177 PR B): the route, the menu search
// item for the owner, the reasons in plain words, and the pane's states.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"
import { SHELL_QUEUE, shellNav } from "../src/hub/shell"
import { parseHash } from "../src/hub/router"
import { shellPane } from "../src/hub/tasks"
import { heldWords, queueHolds, runTitle, waitedWords, type QueueReply } from "../src/hub/queue"
import { QueueBody } from "../src/hub/pages/ShellQueue"
import { TooltipProvider } from "../src/hub/ui"
import { resolveHubLayout } from "../src/hub/layout"

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(TooltipProvider, null, el)))
const now = Date.parse("2026-12-09T15:00:00.000Z")

const reply = (o: Partial<QueueReply> = {}): QueueReply => ({
  enabled: true, mode: "enforce", checkedAt: "2026-12-09T14:59:30.000Z", resources: null, limits: null,
  gate: { open: true, reasons: [] },
  caps: { maxSessions: 4, ownerExtraSessions: 1, delegationHeadroom: 1, classes: {} },
  warmUp: { active: false, until: "2026-12-09T10:00:00.000Z", startsPerInterval: 2, intervalSeconds: 30 },
  running: [], waiting: [], next: null, hold: null, ...o,
} as QueueReply)

const waiting = (id: string, o: Partial<QueueReply["waiting"][number]> = {}): QueueReply["waiting"][number] => ({
  position: 1, id, agentId: "devops-agent", channel: "whatsapp", chatId: null, priority: "normal", class: null,
  label: "Restart the mail relay", waitingSeconds: 3900, blockedBy: ["disk: 800 MB free, needs 2048 MB"], ...o,
})

describe("Queue in the menu", () => {
  it("opens in the shell's centre", () => {
    expect(shellPane(parseHash(SHELL_QUEUE.href!)).pane).toBe("queue")
  })
  it("is found by the menu's search for the owner only", () => {
    const view = resolveHubLayout({ layout: "simple" })
    expect(shellNav(view, { owner: true }).hidden.map((i) => i.id)).toContain("queue")
    expect(shellNav(view, { owner: false }).hidden.map((i) => i.id)).not.toContain("queue")
  })
})

describe("the queue in plain words", () => {
  it("says why a run waits", () => {
    expect(heldWords("disk: 800 MB free, needs 2048 MB")).toBe("Not enough free disk (800 MB free, needs 2048 MB)")
    expect(heldWords("memory: 900 MB available, needs 1024 MB")).toBe("Not enough free memory (900 MB available, needs 1024 MB)")
    expect(heldWords("start hold: devops-agent")).toBe("New work waits for an update (held by devops-agent)")
    expect(heldWords("agent busy")).toBe("Its agent is already working")
    expect(heldWords("session cap 4/4")).toBe("Session cap 4/4")
  })
  it("says how long it waited", () => {
    expect(waitedWords(20)).toBe("under a minute")
    expect(waitedWords(720)).toBe("12 min")
    expect(waitedWords(3900)).toBe("1 h 5 min")
    expect(waitedWords(86400 + 3 * 3600)).toBe("1 d 3 h")
  })
  it("puts what holds all new work first", () => {
    expect(queueHolds(reply())).toEqual([])
    expect(queueHolds(reply({ gate: { open: false, reasons: ["disk: 800 MB free, needs 2048 MB"] } }))).toEqual(["Not enough free disk (800 MB free, needs 2048 MB)"])
  })
  it("names a run with no label by where it came from", () => {
    expect(runTitle({ label: "", channel: "telegram" })).toBe("A telegram run")
  })
})

describe("the pane's states", () => {
  it("loading, then error with Try again", () => {
    expect(html(createElement(QueueBody, {}))).not.toContain("data-queue")
    expect(html(createElement(QueueBody, { error: "offline" }))).toContain("Could not read the queue")
  })
  it("nothing waiting says so", () => {
    const out = html(createElement(QueueBody, { q: reply(), now }))
    expect(out).toContain("Nothing waits")
    expect(out).toContain("Nothing runs right now")
  })
  it("a held computer: the hold first, then each run with its agent, wait and reason", () => {
    const out = html(createElement(QueueBody, {
      q: reply({ gate: { open: false, reasons: ["disk: 800 MB free, needs 2048 MB"] }, waiting: [waiting("a"), waiting("b", { position: 2, label: "", channel: "telegram", blockedBy: [] })] }),
      now,
    }))
    expect(out.indexOf('data-queue="holds"')).toBeLessThan(out.indexOf('data-queue="waiting"'))
    expect(out).toContain('data-queue-item="a"')
    expect(out).toContain("Restart the mail relay")
    expect(out).toContain("devops-agent")
    expect(out).toContain("1 h 5 min")
    expect(out).toContain("Not enough free disk")
    expect(out).toContain("A telegram run")
    expect(out).toContain("Waiting its turn")
  })
})
