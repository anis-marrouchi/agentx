// Queue in the React simple shell (#3177 PR B): the route, the menu search
// item for the owner, the reasons in plain words, and the pane's states.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"
import { SHELL_QUEUE, shellNav, type ShellMenu } from "../src/hub/shell"
import { parseHash } from "../src/hub/router"
import { shellPane } from "../src/hub/tasks"
import { hubMenuCatalog } from "../src/daemon/ui/pages/wall"
import { SideMenu } from "../src/hub/shell/SideMenu"
import { heldWords, incidentOwnerWords, incidentsInOrder, openIncidentCount, queueHolds, rowHref, runTitle, shortHome, sinceWords, waitedWords, type QueueIncident, type QueueReply } from "../src/hub/queue"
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
  label: "Restart the mail relay", queuedAt: "2026-12-09T13:55:00.000Z", waitingSeconds: 3900, blockedBy: ["disk: 800 MB free, needs 2048 MB"], ...o,
})

describe("Queue in the menu", () => {
  it("opens in the shell's centre", () => {
    expect(shellPane(parseHash(SHELL_QUEUE.href!)).pane).toBe("queue")
  })
  it("is in the owner's side menu, default or saved, and nobody else's", () => {
    const view = resolveHubLayout({ layout: "simple" })
    const saved: ShellMenu = { menu: { items: [{ id: "m1", kind: "page", page: "needs" }] }, saved: true, catalog: hubMenuCatalog() }
    for (const menu of [undefined, saved]) {
      const nav = shellNav(view, { owner: true, menu })
      expect(nav.main.map((i) => i.id)).toContain("queue")
      expect(nav.hidden.map((i) => i.id)).not.toContain("queue")
      expect(shellNav(view, { owner: false, menu }).main.map((i) => i.id)).not.toContain("queue")
    }
  })
  it("counts the open incidents as its badge", () => {
    expect(openIncidentCount(undefined)).toBe(0)
    expect(openIncidentCount({ open: [incident("a", { status: "unhandled" }), incident("b", { status: "with-owner" }), incident("c", { status: "closed" })] })).toBe(2)
    const view = resolveHubLayout({ layout: "simple" })
    const out = html(createElement(SideMenu, { view, owner: true, incidents: 2 }))
    expect(out).toContain("2 open incidents")
    expect(html(createElement(SideMenu, { view, owner: true }))).not.toContain("open incident")
  })
})

describe("who asked first, on a Queue row (#3341)", () => {
  it("is named when the work was passed on, and absent when the record has none", () => {
    const row = (o: object) => html(createElement(QueueBody, { q: reply({ waiting: [waiting("w1", { requester: "pm-agent", ...o })] }), nameOf: (id: string) => id } as any))
    expect(row({ askedFirst: "sam" })).toContain("asked first by sam")
    expect(row({})).not.toContain("asked first")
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
  it("names a run with no label by what it is about, else where it came from", () => {
    expect(runTitle({ label: "", channel: "telegram" })).toBe("A Telegram message")
    expect(runTitle({ label: "", channel: "voice" })).toBe("A voice conversation")
    expect(runTitle({ label: "", channel: "gitlab", chatId: "noqta/noqta:issue:1001" })).toBe("Issue 1001 in noqta/noqta")
    expect(runTitle({ label: "", channel: "github", chatId: "o/r:pull_request:7" })).toBe("Pull request 7 in o/r")
    expect(runTitle({ label: "", channel: "odd" })).toBe("A run from odd")
    expect(runTitle({ label: " Fix it ", channel: "gitlab" })).toBe("Fix it")
  })
  it("says since when, with the day when it was not today", () => {
    expect(sinceWords(now - 600_000, now)).toMatch(/^since \d\d:\d\d$/)
    expect(sinceWords(now - 3 * 86_400_000, now)).toMatch(/^since 6 Dec \d\d:\d\d$/)
  })
  it("names an issue or PR in short", () => {
    expect(shortHome("acme/shop#12")).toBe("shop#12")
    expect(shortHome("shop!7")).toBe("shop!7")
  })
})

describe("where a row goes", () => {
  it("a started run opens its own view", () => {
    expect(rowHref({ agentId: "devops-agent", runId: "t-1", requestId: "r-1" })).toBe("#page=task&task=t-1&agent=devops-agent&node=")
  })
  it("a waiting run opens the request it works on, else the agent's chat", () => {
    expect(rowHref({ agentId: "devops-agent", requestId: "r-1" })).toContain("r-1")
    expect(rowHref({ agentId: "devops-agent" })).toBe("#page=home&agent=devops-agent")
  })
})

describe("a row says what the run is", () => {
  const run = (o: Partial<QueueReply["running"][number]> = {}): QueueReply["running"][number] => ({
    id: "x1", agentId: "devops-agent", channel: "a2a", priority: "normal", class: null,
    label: "Fix the checkout total", startedAt: "2026-12-09T14:48:00.000Z",
    runId: "t-1", requester: "pm-agent", home: { ref: "acme/shop#12", url: "https://github.com/acme/shop/issues/12" }, step: "Run the tests", ...o,
  } as QueueReply["running"][number])

  it("headline as the link, then agent, requester, home, step and start", () => {
    const out = html(createElement(QueueBody, { q: reply({ running: [run()] }), now }))
    expect(out).toMatch(/<a href="#page=task&amp;task=t-1&amp;agent=devops-agent&amp;node=" data-slot="queue-open"[^>]*>Fix the checkout total<\/a>/)
    expect(out).toContain("asked by pm-agent")
    expect(out).toContain('href="https://github.com/acme/shop/issues/12"')
    expect(out).toContain("shop#12")
    expect(out).toContain("Run the tests")
    expect(out).toContain("12 min")
    expect(out).toMatch(/since \d\d:\d\d/)
  })
  it("leaves out what is not known, and a home with no link is text", () => {
    const out = html(createElement(QueueBody, { q: reply({ running: [run({ requester: undefined, step: undefined, home: { ref: "shop#12" } })] }), now }))
    expect(out).not.toContain("asked by")
    expect(out).toContain("shop#12")
    expect(out).not.toContain("target=\"_blank\"")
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
    expect(out).toContain("A Telegram message")
    expect(out).toContain("since ")
    expect(out).toContain('href="#page=home&amp;agent=devops-agent"')
    expect(out).toContain("Waiting its turn")
  })
})

describe("what one queue adds to the page (#3288)", () => {
  const iso = (m: number) => new Date(now + m * 60_000).toISOString()
  it("says who holds a run, about when it starts and when it gives up", () => {
    expect(heldWords("home shop#12 busy")).toBe("Another run works on shop#12")
    expect(heldWords("another run is on the same request")).toBe("Another run works on the same request")
    const out = html(createElement(QueueBody, { q: reply({ waiting: [waiting("a", { blockedBy: ["agent busy"], estimate: iso(5), dropAt: iso(20) }), waiting("b", { estimate: null })] }), now }))
    expect(out).toMatch(/Its agent is already working · starts ~\d\d:\d\d; dropped if not started by \d\d:\d\d/)
    expect(out).toContain("no estimate yet")
  })
  it("lists held messages and a line per agent, idle ones folded", () => {
    const out = html(createElement(QueueBody, { q: reply({
      messages: [{ agentId: "seo", channel: "telegram", chatId: "7", pending: 2, queuedAt: iso(-3), waitingSeconds: 180, blockedBy: [], dropAt: null }],
      agents: [{ agentId: "seo", state: "working", waiting: 2, line: "working on the report (+2 waiting)" }, { agentId: "ops", state: "idle", waiting: 0, line: "idle" }],
    }), now }))
    expect(out).toContain("2 messages wait for the turn running in this chat")
    expect(out).toContain("working on the report (+2 waiting)")
    expect(out.indexOf('data-queue-agent="ops"')).toBeGreaterThan(out.indexOf("1 idle"))
  })
  it("an older computer that sends neither shows neither", () => {
    const out = html(createElement(QueueBody, { q: reply({ waiting: [waiting("a")] }), now }))
    expect(out).not.toContain('data-queue="messages"')
    expect(out).not.toContain('data-queue="agents"')
    expect(out).not.toContain("estimate")
  })
})

const incident = (id: string, o: Partial<QueueIncident> = {}): QueueIncident => ({
  id, name: "machine.disk_low", summary: "Disk 4 GB free, under the 10 GB limit", openedAt: "2026-12-09T14:00:00.000Z",
  status: "with-owner", owners: ["devops-agent"], why: "", ...o,
})

describe("incidents on the Queue page", () => {
  it("puts unhandled first, then the oldest, and drops closed ones", () => {
    const order = incidentsInOrder([
      incident("owned-old", { openedAt: "2026-12-09T10:00:00.000Z" }),
      incident("closed", { status: "closed" }),
      incident("unhandled", { status: "unhandled", openedAt: "2026-12-09T14:30:00.000Z" }),
      incident("handled", { status: "handled" }),
    ]).map((i) => i.id)
    expect(order).toEqual(["unhandled", "owned-old", "handled"])
  })
  it("says who has it", () => {
    const name = (id: string) => id
    expect(incidentOwnerWords(incident("a"), name)).toBe("devops-agent is handling it")
    expect(incidentOwnerWords(incident("a", { waiting: true }), name)).toBe("Waiting for devops-agent to start")
    expect(incidentOwnerWords(incident("a", { status: "unhandled", owners: [], why: "no agent listens for it" }), name)).toBe("No agent has it: no agent listens for it")
    expect(incidentOwnerWords(incident("a", { status: "handled", owner: { kind: "handled", agentId: "devops-agent" } }), name)).toBe("devops-agent fixed it. Waiting for the next reading to confirm")
  })
  it("draws incidents above the waiting runs, unhandled on top", () => {
    const out = html(createElement(QueueBody, {
      q: reply({ waiting: [waiting("a")] }), now,
      incidents: { open: [incident("owned"), incident("lost", { status: "unhandled", why: "the owner's wake failed" })], closed: [], unhandled: 1 },
    }))
    expect(out.indexOf('data-queue="incidents"')).toBeLessThan(out.indexOf('data-queue="waiting"'))
    expect(out.indexOf('data-queue-incident="lost"')).toBeLessThan(out.indexOf('data-queue-incident="owned"'))
    expect(out).toContain("No agent has it: the owner&#x27;s wake failed")
    expect(out).toContain("devops-agent is handling it")
  })
  it("no open incident, no section; a failed read says so with Try again", () => {
    expect(html(createElement(QueueBody, { q: reply(), now, incidents: { open: [], closed: [], unhandled: 0 } }))).not.toContain('data-queue="incidents"')
    const out = html(createElement(QueueBody, { q: reply(), now, incidentsError: "not found" }))
    expect(out).toContain("Could not read incidents: not found")
    expect(out).toContain("Try again")
  })
})

describe("Up next: the agents' calendars (#3342)", () => {
  const at = (min: number) => now + min * 60_000
  const line = (id: string, o: object = {}) => ({
    id, agentId: "devops-agent", words: `Job ${id}`, running: false, startAt: at(10), endAt: at(40), dueAt: null, own: false, queued: false,
    estimate: "about 30 min of work, usually done within 1 h (from 7 jobs: coding)", estimated: true, labels: "kind coding", ...o,
  })
  const page = (lines: object[], total = lines.length) => html(createElement(QueueBody, { q: { ...reply(), calendar: { lines, total } } as QueueReply, now }))

  it("one line per job: its slot, or that there is none; what runs is not listed twice", () => {
    const out = page([line("a", { running: true }), line("b"), line("c", { estimated: false, estimate: "no estimate yet" }), line("d", { queued: true, startAt: null, endAt: null })])
    expect(out).not.toContain("Job a")
    expect(out).toMatch(/Job b.*About \d\d:\d\d to \d\d:\d\d/)
    expect(out).toMatch(/Job c.*No estimate yet/)
    expect(out).toMatch(/Job d.*No slot yet/)
  })

  it("the estimate, its jobs and the labels are folded in the row; rows after the third are folded", () => {
    const out = page(["a", "b", "c", "d", "e"].map((id) => line(id)), 9)
    expect(out).toContain("from 7 jobs: coding")
    expect(out).not.toContain("<details open")
    expect(out).toContain(">2 more<")
    expect(out).toContain("And 4 later ones, not listed.")
  })

  it("no section when due times are off or nothing is planned", () => {
    expect(html(createElement(QueueBody, { q: reply(), now }))).not.toContain("Up next")
    expect(page([line("a", { running: true })])).not.toContain("Up next")
  })
})
