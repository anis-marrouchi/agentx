import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { JobStore } from "../src/jobs/store"
import { JOBS_HUB_PATH, isJobsHubPath, jobsHubReply } from "../src/jobs/hub-api"
import { jlDetailHtml, jlDoors, jlGroup, jlHomeHtml, jlName, jlPlain, jlRowHtml, jlSpan, jlTitle, jlTitleHtml, jlTone, jlWhen, jobLedgerPageHtml, type HubJob, type JobLedgerModel } from "../src/daemon/ui/pages/wall-jobledger"
import { renderWallPage } from "../src/daemon/ui/pages/wall"
import { WALL_PAGE_SCRIPT } from "../src/daemon/ui/pages/wall.client"
import { CRON_VALUE_SCRIPT } from "../src/daemon/ui/cron-value"

// The Hub's Jobs page (#1861): one row per piece of assigned work with the
// status line the daemon derived, chips by state, a door filter, and the
// tree (runs, parent, children) under an opened row.

const NOW = Date.parse("2026-11-14T10:00:00Z")
const HOUR = 3_600_000

const job = (over: Partial<HubJob>): HubJob => ({
  id: "job-1", door: "a2a", state: "working", status: "working, last tool call 40 s ago", requester: "pm", assignee: "coder",
  text: "build the report", headline: null, home: null, parentId: null, updatedAt: NOW - HOUR, createdAt: NOW - 2 * HOUR, ownerRequest: false, ...over,
})

describe("GET /api/admin/job-ledger", () => {
  let tmp: string
  let db: Database.Database
  beforeEach(() => { tmp = mkdtempSync(path.join(tmpdir(), "agentx-hub-jobs-")); db = new Database(path.join(tmp, "db.sqlite")) })
  afterEach(() => { db.close(); rmSync(tmp, { recursive: true, force: true }) })
  const q = (s = "") => new URLSearchParams(s)

  it("knows its own paths, and not the cost ledger's", () => {
    expect(isJobsHubPath(JOBS_HUB_PATH)).toBe(true)
    expect(isJobsHubPath(JOBS_HUB_PATH + "/job-1")).toBe(true)
    expect(isJobsHubPath("/api/admin/ledger/costs")).toBe(false)
    expect(isJobsHubPath("/api/admin/job-ledgers")).toBe(false)
  })

  it("lists the jobs with a status line and the counts, and filters like /jobs", () => {
    const store = new JobStore(db)
    store.open({ id: "job-1", door: "a2a", requester: "pm", assignee: "coder", channel: "a2a", chatId: "pm", text: "build the report", now: NOW - HOUR })
    store.open({ id: "job-2", door: "cron", requester: "cron:nightly", assignee: "ops", channel: "cron", chatId: "nightly", text: "check the backups", parentId: "job-1", now: NOW })
    const reply = jobsHubReply(db, JOBS_HUB_PATH, q(), NOW)
    expect(reply.status).toBe(200)
    const body = reply.body as any
    expect(body.jobs.map((j: any) => j.id)).toEqual(["job-2", "job-1"])
    expect(body.total).toBe(2)
    expect(body.counts.working).toBe(2)
    for (const j of body.jobs) expect(typeof j.status).toBe("string")
    expect((jobsHubReply(db, JOBS_HUB_PATH, q("door=cron"), NOW).body as any).jobs.map((j: any) => j.id)).toEqual(["job-2"])
    expect((jobsHubReply(db, JOBS_HUB_PATH, q("state=done"), NOW).body as any).jobs).toEqual([])
    expect(jobsHubReply(db, JOBS_HUB_PATH, q("state=nope"), NOW).status).toBe(400)
  })

  it("sends one job with its runs, parent and children, and 404 for one it does not have", () => {
    const store = new JobStore(db)
    store.open({ id: "job-1", door: "a2a", requester: "pm", assignee: "coder", channel: "a2a", chatId: "pm", text: "build the report", runId: "run-1", now: NOW - HOUR })
    store.open({ id: "job-2", door: "a2a", requester: "coder", assignee: "ops", channel: "a2a", chatId: "coder", text: "deploy it", parentId: "job-1", now: NOW })
    const one = jobsHubReply(db, JOBS_HUB_PATH + "/job-1", q(), NOW)
    expect(one.status).toBe(200)
    const body = one.body as any
    expect(body.job.id).toBe("job-1")
    expect(body.runs.map((r: any) => r.runId)).toEqual(["run-1"])
    expect(body.parent).toBeNull()
    expect(body.children.map((c: any) => c.id)).toEqual(["job-2"])
    expect((jobsHubReply(db, JOBS_HUB_PATH + "/job-2", q(), NOW).body as any).parent.id).toBe("job-1")
    expect(jobsHubReply(db, JOBS_HUB_PATH + "/gone", q(), NOW).status).toBe(404)
  })

  it("answers 503 without a database and 404 for another path", () => {
    expect(jobsHubReply(null, JOBS_HUB_PATH, q(), NOW).status).toBe(503)
    expect(jobsHubReply(db, "/api/admin/ledger/costs", q(), NOW).status).toBe(404)
  })
})

describe("the rows", () => {
  const opts = { open: false, detail: null, detailErr: "", multi: false, now: NOW }

  it("never writes \"not known\": no requester names only the assignee, no run status stays empty (Anis 11-25, #2101 C1)", () => {
    const row = jlRowHtml(job({ requester: "" }), opts)
    expect(row).not.toContain("not known")
    expect(row).toContain('<span><span title="coder">coder</span></span>')
    expect(jlRowHtml(job({}), opts)).toContain('<span><span title="pm">pm</span> → <span title="coder">coder</span></span>')
    // #3331: who asked first, or "not recorded" (never the last sender).
    expect(jlRowHtml(job({ askedFirst: { kind: "person", name: "anis" } }), opts)).toContain("Asked first by anis (person)")
    expect(jlRowHtml(job({ askedFirst: { kind: "agent", name: "pm" } }), opts)).toContain("Asked first by pm (agent)")
    expect(jlRowHtml(job({ askedFirst: null }), opts)).toContain("Asked first by not recorded")
    const detail = jlDetailHtml({ job: job({}), runs: [{ runId: "run-1" } as any], parent: null, children: [] }, "", "", NOW)
    expect(detail).toContain("<code>run-1</code></td><td></td>")
    expect(detail).not.toContain("not known")
  })

  it("titles a job by its headline, never by its text cut short (#2555)", () => {
    expect(jlTitle(job({ headline: "Ship the report" }))).toBe("Ship the report")
    expect(jlTitle(job({ headline: null, text: "word ".repeat(60), requester: "pm-agent" }))).toBe("Untitled job from pm-agent")
    expect(jlTitle(job({ headline: null, text: "", requester: "cron:nightly" }))).toBe("Untitled job from schedule nightly")
    expect(jlTitle(job({ headline: null, text: "", requester: null, assignee: "coder" }))).toBe("Untitled job for coder")
    expect(jlTitleHtml(job({ headline: null, text: "", requester: "pm-agent" }))).toBe('<span class="wjl__untitled">Untitled job from pm-agent</span>')
    expect(jlTitleHtml(job({ headline: "A <b>" }))).toBe("A &lt;b&gt;")
  })

  it("names a job with no headline from its kin or its text in whole words (#2852, W2)", () => {
    expect(jlTitle(job({ headline: null, kin: "Merge and release PR 2863" }))).toBe("Merge and release PR 2863")
    expect(jlTitle(job({ headline: "Own one", kin: "Kin" }))).toBe("Own one")
    expect(jlTitle(job({ headline: "Handle task:completed from pm-agent" }), { "pm-agent": "Hakim" })).toBe("Handle task:completed from Hakim")
    expect(jlTitle(job({ headline: null, text: "[Event] A subscription of yours matched:\n2026-12-02 04:31 task:completed coder-agent@MacBook-Local: failed after 819ms" }), { "coder-agent": "Coder" })).toBe("Event: task:completed from Coder")
    expect(jlTitle(job({ headline: null, text: "[GitHub PR #2900 CI FAILED] anis/agentx: workflow \"CI\" failed" }))).toBe("GitHub PR #2900 CI FAILED")
    expect(jlTitle(job({ headline: null, text: "Yes, chase it." }))).toBe("Yes, chase it.")
    // A longer text is never cut to its first sentence or clause (#2555).
    expect(jlTitle(job({ headline: null, text: "Okay, so we are back. Tell me where we are, " + "and what is left ".repeat(8), requester: "pm" }))).toBe("Untitled job from pm")
    expect(jlTitle(job({ headline: null, text: "Check the merge run status, advance it, and report what is merged and what is blocking right now.", requester: "pm" }))).toBe("Untitled job from pm")
    // A whole first line, short and of 3+ words, is the sender's title (#3017).
    expect(jlTitle(job({ headline: null, text: "Mac disk alert: 4 GB free\n\n" + "details ".repeat(30), requester: "watchdog" }))).toBe("Mac disk alert: 4 GB free")
    expect(jlTitle(job({ headline: null, text: "Review the voice fix:\n" + "steps ".repeat(30) }))).toBe("Review the voice fix")
    expect(jlTitle(job({ headline: null, text: "Hi Coder,\n" + "steps ".repeat(30), requester: "pm" }))).toBe("Untitled job from pm")
    expect(jlTitle(job({ headline: null, text: "word ".repeat(30) + "\nmore", requester: "pm" }))).toBe("Untitled job from pm")
    const missed = Date.parse("2026-12-02T01:30:00.000Z"), d = new Date(missed)
    expect(jlTitle(job({ headline: null, text: "[MISSED RUN — was scheduled for 2026-12-02T01:30:00.000Z] run it" }))).not.toMatch(/\d{4}-\d\d-\d\dT/)
    expect(jlTitle(job({ headline: null, text: "[MISSED RUN — was scheduled for 2026-12-02T01:30:00.000Z] run it" }))).toContain(String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"))
    // A daemon tag of its own is no title.
    expect(jlTitle(job({ headline: null, text: "[agentx:notices count=1] " + "x".repeat(100), requester: "pm" }))).toBe("Untitled job from pm")
    expect(jlTitleHtml(job({ headline: null, text: "Yes, chase it." }))).toBe("Yes, chase it.")
  })

  it("writes UTC stamps as the reader's local time, and a plan hold in one plain line (#2852, W6, W8)", () => {
    const at = Date.parse("2026-12-04T15:59:59.842Z")
    const local = (ms: number) => { const d = new Date(ms); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0") }
    const day = (ms: number) => ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][new Date(ms).getMonth()] + " " + new Date(ms).getDate() + " "
    expect(jlWhen(at, at)).toBe(local(at))
    expect(jlWhen(at, at - 2 * 86_400_000)).toBe(day(at) + local(at))
    const held = "blocked: devops-agent failed: Claude plan at 76% of the seven day window: agent runs are held past 80% (it resets in about 4889 min (2026-12-04T15:59:59.842Z)). A person writing and open conversations still go through. Change the thresholds under session.planPriority in agentx.json (applies on save)."
    expect(jlPlain(held, undefined, at - 2 * 86_400_000)).toBe("Held: Claude week at 76%, goes on " + day(at) + local(at - 59_842))
    const due = Date.parse("2026-12-03T15:30:00.000Z")
    expect(jlPlain("sleeping until 16:30 for It is due now (2026-12-03T15:30:00.000Z), owed to owner: Tell Anis when it is ready.", undefined, due)).toBe("sleeping until 16:30 for Tell Anis when it is ready.")
    expect(jlPlain("blocked: Past its due time (2026-12-03 15:30 UTC), still open 30 min later", undefined, due)).toBe("blocked: Past its due time (" + local(due) + "), still open 30 min later")
    expect(jlPlain("stalled, waited on CI (check 2026-12-03 15:30Z)", undefined, due)).toBe("stalled, waited on CI (check " + local(due) + ")")
    expect(jlPlain("blocked: DevOps failed: Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 103h38m31s.")).toBe("Held: third-party model quota used up (it said: resets in 4 d)")
    expect(jlPlain("pm-agent failed: Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h5m12s.")).toBe("Held: model quota used up (it said: resets in 3 h)")
    // A card id that starts with a date is not a stamp.
    expect(jlPlain("waiting on Anis, decision card 2026-11-24-ring-drop")).toBe("waiting on Anis, decision card 2026-11-24-ring-drop")
  })

  it("gives the status line a tone by state, and reads an unheld job as stalled", () => {
    expect(jlTone(job({}))).toBe("working")
    expect(jlTone(job({ state: "blocked", status: "blocked: no access" }))).toBe("blocked")
    expect(jlTone(job({ state: "stalled", status: "stalled, run ended 3 h ago with no state" }))).toBe("stalled")
    expect(jlTone(job({ status: "nobody on it, run ended 3 h ago with no state" }))).toBe("stalled")
    expect(jlRowHtml(job({ state: "stalled", status: "stalled, run ended 3 h ago with no state" }), opts)).toContain('<span class="wjl__st is-stalled" title="stalled, run ended 3 h ago with no state">stalled, run ended 3 h ago with no state</span>')
  })

  it("links the home only when it is a web address", () => {
    expect(jlHomeHtml({ kind: "issue", link: "https://git.example.com/shop/-/issues/12" })).toContain('<a href="https://git.example.com/shop/-/issues/12" target="_blank" rel="noopener noreferrer">git.example.com/shop/-/issues/12</a>')
    expect(jlHomeHtml({ kind: "issue", link: "javascript:alert(1)" })).toBe("javascript:alert(1)")
    expect(jlHomeHtml({ kind: "issue", link: "shop#12" })).toBe("shop#12")
    expect(jlHomeHtml(null)).toBe("")
  })

  it("calls the door filter Started by, with a tooltip, and the all-option All sources (#1001)", () => {
    expect(jlDoors()[0]).toEqual(["", "All sources"])
    const html = jobLedgerPageHtml({ list: [], counts: { working: 0, continue: 0, waiting: 0, blocked: 0, stalled: 0, done: 0, dropped: 0 }, total: 0, state: "open", door: "", open: "", detail: null, detailErr: "", missed: [], error: "", multi: false, now: NOW } as any)
    expect(html).toContain("Started by <select id=\"jl-door\">")
    expect(html).toContain('title="Who or what started the job')
    expect(html).not.toContain("Door")
  })

  it("shows who asked whom, the door, when it moved, and tags an owner request", () => {
    const html = jlRowHtml(job({ ownerRequest: true, door: "owner", requester: "owner" }), opts)
    expect(html).toContain('<span title="owner">you</span> → <span title="coder">coder</span>')
    expect(html).toContain("<span>Owner</span>")
    expect(html).toContain("60 min ago</time>")
    expect(html).toContain('<span class="wjl__tag">Your request</span> <a href="#status=open&amp;view=decide" data-dkind="requests">See it in Requests</a>')
    expect(jlRowHtml(job({}), opts)).not.toContain("Your request")
    expect(jlRowHtml(job({}), opts)).toContain("<span>Agent hand-off</span>")
    expect(jlSpan(40_000)).toBe("40 s")
  })

  it("escapes every piece of job text", () => {
    const bad = job({ id: 'a"b', headline: "<script>alert(1)</script>", text: "<img src=x>", status: "<b>working</b>", requester: "<i>pm</i>", assignee: "<u>c</u>", home: { kind: "issue", link: "<script>x</script>" } })
    const html = jlRowHtml(bad, { ...opts, open: true, detail: { job: bad, runs: [{ runId: "<r>", status: "<s>", startedAt: NOW, finishedAt: null, costUsd: null, error: "<e>" }], parent: bad, children: [bad] } })
    for (const raw of ["<script>", "<img", "<b>working", "<i>pm", "<u>c", "<r>", "<s>", "<e>", 'a"b']) expect(html).not.toContain(raw)
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;")
  })

  it("opens only the row on the machine it was opened on when two machines keep the same id", () => {
    const row = (node: string): any => ({ id: "job-dlg-1", door: "a2a", state: "working", status: "working", requester: "coder", assignee: "devops", text: "deploy", headline: null, home: null, parentId: null, updatedAt: NOW, node, nodeName: node || "here" })
    const model = { list: [row(""), row("clawd")], counts: null, total: 2, state: "open", door: "", open: "job-dlg-1", detail: null, detailErr: "", missed: [], error: "", multi: true, now: NOW }
    const here = jobLedgerPageHtml({ ...model, node: "" })
    expect(here).toContain('data-jlopen="job-dlg-1" data-jlnode="" aria-expanded="true"')
    expect(here).toContain('data-jlopen="job-dlg-1" data-jlnode="clawd" aria-expanded="false"')
    const there = jobLedgerPageHtml({ ...model, node: "clawd" })
    expect(there).toContain('data-jlopen="job-dlg-1" data-jlnode="" aria-expanded="false"')
    expect(there).toContain('data-jlopen="job-dlg-1" data-jlnode="clawd" aria-expanded="true"')
  })

  it("counts the chips from the counts, and says so in one sentence when there is nothing", () => {
    const base = { list: [], counts: { working: 2, continue: 1, waiting: 0, blocked: 1, stalled: 1, done: 7, dropped: 1 }, total: 0, state: "open", door: "", open: "", detail: null, detailErr: "", missed: [], error: "", multi: false, now: NOW }
    const html = jobLedgerPageHtml(base)
    expect(html).toContain('data-jlstate="open" class="is-open" aria-pressed="true">Open <span class="n">5</span>')
    expect(html).toContain('data-jlstate="continue" class="is-continue" aria-pressed="false">Sleeping <span class="n">1</span>')
    expect(html).toContain('data-jlstate="all" class="is-all" aria-pressed="false">All <span class="n">13</span>')
    expect(html).toContain("No open jobs. Work shows here as soon as an agent takes it.")
    expect(jobLedgerPageHtml({ ...base, state: "done", door: "cron" })).toContain('<option value="cron" selected>Cron</option>')
    expect(jobLedgerPageHtml({ ...base, state: "done" })).toContain("No jobs in this state. Pick Open to see the work under way.")
    expect(jobLedgerPageHtml({ ...base, list: null })).toContain("Loading…")
    expect(jobLedgerPageHtml({ ...base, missed: [{ name: "node-b", why: "does not answer" }] })).toContain("Not read: node-b does not answer.")
  })
})

// --- The page's real script, against a stubbed DOM and fetch ---

const LIST = {
  jobs: [
    job({ id: "job-2", headline: "Deploy the report", state: "stalled", status: "stalled, run ended 3 h ago with no state", requester: "coder", assignee: "ops", parentId: "job-1", updatedAt: NOW - 3 * HOUR }),
    job({ id: "job-1", text: "build the report <script>alert(1)</script>", home: { kind: "issue", link: "https://git.example.com/shop/-/issues/12" } }),
    job({ id: "req-1", door: "owner", state: "continue", status: "sleeping until 18:00 for the build", requester: "owner", ownerRequest: true, updatedAt: NOW - 2 * HOUR }),
  ],
  total: 3,
  counts: { working: 1, continue: 1, waiting: 0, blocked: 0, stalled: 1, done: 4, dropped: 0 },
}
const DETAIL = {
  job: LIST.jobs[1],
  runs: [{ runId: "run-1", linkedAt: NOW - 2 * HOUR, status: "completed", startedAt: NOW - 2 * HOUR, finishedAt: NOW - 2 * HOUR + 12 * 60_000, costUsd: 0.4, error: null }],
  parent: job({ id: "job-0", headline: "Weekly report", assignee: "pm", status: "waiting on coder until 19:00", state: "waiting" }),
  children: [LIST.jobs[0]],
}

function openWall(hash: string, list: unknown = LIST) {
  const page = renderWallPage()
  const script = CRON_VALUE_SCRIPT + "\n" + WALL_PAGE_SCRIPT
  const els = new Map<string, any>()
  const classes = () => { const s = new Set<string>(); return { toggle: (c: string, on?: boolean) => { (on ?? !s.has(c)) ? s.add(c) : s.delete(c); return s.has(c) }, contains: (c: string) => s.has(c), add: (c: string) => s.add(c), remove: (c: string) => s.delete(c) } }
  const attrsOf = (tag: string) => Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2].replace(/&amp;/g, "&").replace(/&quot;/g, '"')]))
  const make = (id: string, tag: string) => {
    let html = ""
    const e: any = {
      id, attrs: attrsOf(tag), hidden: /\shidden[\s>]/.test(tag), textContent: "", value: id === "f-status" ? "open" : "", checked: false,
      type: /type="checkbox"/.test(tag) ? "checkbox" : "select", style: {}, classList: classes(), parentNode: { classList: classes() },
      get innerHTML() { return html },
      set innerHTML(v: string) { html = v; for (const m of v.matchAll(/<(\w+)\b[^>]*\sid="([^"]+)"[^>]*>/g)) els.set(m[2], make(m[2], m[0])) },
      getAttribute: (k: string) => e.attrs[k] ?? null, setAttribute: (k: string, v: string) => { e.attrs[k] = v },
      hasAttribute: (k: string) => k in e.attrs, removeAttribute: (k: string) => { delete e.attrs[k] },
      addEventListener: () => {}, appendChild: (c: any) => c, querySelector: () => null,
    }
    return e
  }
  const el = (id: string) => {
    if (!els.has(id)) {
      const tag = new RegExp(`<[^>]*\\sid="${id}"[^>]*>`).exec(page)
      if (!tag) throw new Error(`no element #${id} on the page`)
      els.set(id, make(id, tag[0]))
    }
    return els.get(id)
  }
  const onDoc: Record<string, Array<(ev: any) => void>> = {}
  const doc = {
    getElementById: el, hidden: false,
    querySelector: (sel: string) => (sel === ".ax-wall" ? { classList: classes() } : null),
    querySelectorAll: () => [],
    addEventListener: (t: string, f: (ev: any) => void) => { (onDoc[t] ??= []).push(f) },
    createElement: () => ({ className: "", innerHTML: "", setAttribute() {}, querySelector: () => ({ setAttribute() {}, innerHTML: "" }) }),
  }
  const loc: any = { hash, search: "", href: "" }
  const calls: string[] = []
  const fetchStub = (url: string) => {
    calls.push(url)
    const ok = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: async () => body })
    const no = (status: number) => Promise.resolve({ ok: false, status, json: async () => ({}) })
    if (url.startsWith("/api/admin/job-ledger?")) return list === 404 ? no(404) : list === 500 ? no(500) : ok(list)
    if (url === "/api/admin/job-ledger/job-1") return ok(DETAIL)
    if (url.startsWith("/api/admin/job-ledger/")) return no(404)
    const body = url.startsWith("/api/admin/wall?") ? { node: "node-a", syncedAt: NOW, nodes: [{ name: "node-a", ok: true }], failures: [], posts: [] }
      : url === "/api/live?quick=1" ? { nodes: [{ name: "node-a", url: "http://node-a", reachable: true, agents: [], crons: [] }] } : { runs: [] }
    return ok(body)
  }
  new Function("document", "window", "fetch", "location", "history", "localStorage", "setInterval", "EventSource", "requestAnimationFrame", script)(
    doc, { addEventListener: () => {} }, fetchStub, loc,
    { replaceState: (_: unknown, __: string, h: string) => { loc.hash = h } },
    { getItem: () => null, setItem: () => {} }, () => 0, class { addEventListener() {} close() {} }, (f: () => void) => { f(); return 1 },
  )
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise<void>((r) => setTimeout(r, 0)) }
  const click = async (attrs: Record<string, string>) => {
    const t: any = { attrs, getAttribute: (k: string) => attrs[k] ?? null, hasAttribute: (k: string) => k in attrs }
    t.closest = (sel: string) => [...sel.matchAll(/\[([\w-]+)\]/g)].some((m) => m[1] in attrs) ? t : null
    for (const f of onDoc.click ?? []) f({ target: t, preventDefault() {} })
    await settle()
  }
  const pick = async (id: string, value: string) => { for (const f of onDoc.change ?? []) f({ target: { id, value } }); await settle() }
  return { el, calls, settle, loc, click, pick, html: () => el("wall-jobledger").innerHTML as string }
}

describe("the Hub's Jobs page", () => {
  it("has a Jobs nav entry of its own, and the cron page is now Schedules", () => {
    const page = renderWallPage()
    expect(page).toMatch(/data-nav="jobledger" href="#page=jobledger"[^>]*>.*?<span>Jobs<\/span>/)
    expect(page).toMatch(/data-nav="jobs" href="#status=open&amp;view=jobs"[^>]*>.*?<span>Schedules<\/span>/)
    expect(page).toContain('id="wall-jobledger"')
  })

  it("opens on #page=jobledger with the open jobs, each with its status line", async () => {
    const w = openWall("#page=jobledger")
    await w.settle()
    expect(w.el("wall-title").textContent).toBe("Jobs")
    expect(w.el("wall-jobledger").hidden).toBe(false)
    expect(w.calls).toContain("/api/admin/job-ledger?state=open")
    const html = w.html()
    // The hand-off job-2 folds under job-1, its parent (#2852, W1).
    expect(html).toContain('<ul class="wjl__kids wjl__folded"><li><button type="button" class="wjl__link" data-jlopen="job-2" data-jlnode="">Handed to <span title="ops">ops</span></button> <span class="wjl__st is-stalled" title="stalled, run ended 3 h ago with no state">stalled, run ended 3 h ago with no state</span></li></ul>')
    expect(html).not.toContain('<span class="wjl__h">Deploy the report</span><span class="wjl__st is-stalled"')
    expect(html).toContain('<span class="wjl__st is-working" title="working, last tool call 40 s ago">working, last tool call 40 s ago</span>')
    expect(html).toContain('<span class="wjl__st is-continue" title="sleeping until 18:00 for the build">sleeping until 18:00 for the build</span>')
    expect(html).toContain('<a href="https://git.example.com/shop/-/issues/12"')
    expect(html).toContain("Your request")
    // The folded hand-off has no row of its own; it is stalled, so job-1
    // takes its group, Nobody on it, after Moving (#2852).
    expect([...html.matchAll(/class="wjl__row" data-jlopen="([\w-]+)"/g)].map((m) => m[1])).toEqual(["req-1", "job-1"])
    // The nav count: jobs stalled or blocked.
    expect(w.el("nav-n-jobledger").textContent).toBe("1")
  })

  it("never puts job text on the page as HTML", async () => {
    const w = openWall("#page=jobledger&job=job-1")
    await w.settle()
    expect(w.html()).not.toContain("<script>")
    expect(w.html()).toContain("build the report &lt;script&gt;alert(1)&lt;/script&gt;")
  })

  it("asks for the state a chip names and the door picked, and keeps both in the link", async () => {
    const w = openWall("#page=jobledger")
    await w.settle()
    await w.click({ "data-jlstate": "stalled" })
    expect(w.calls).toContain("/api/admin/job-ledger?state=stalled")
    expect(w.loc.hash).toContain("j-state=stalled")
    expect(w.html()).toContain('data-jlstate="stalled" class="is-stalled" aria-pressed="true"')
    await w.pick("jl-door", "a2a")
    expect(w.calls).toContain("/api/admin/job-ledger?state=stalled&door=a2a")
    expect(w.loc.hash).toContain("j-door=a2a")
    await w.click({ "data-jlstate": "all" })
    expect(w.calls).toContain("/api/admin/job-ledger?state=all&door=a2a")
    const linked = openWall("#page=jobledger&j-state=done&j-door=cron")
    await linked.settle()
    expect(linked.calls).toContain("/api/admin/job-ledger?state=done&door=cron")
  })

  it("opens a row on its details: full text, runs, parent and children", async () => {
    const w = openWall("#page=jobledger")
    await w.settle()
    expect(w.calls.some((u) => u.startsWith("/api/admin/job-ledger/"))).toBe(false)
    await w.click({ "data-jlopen": "job-1", "data-jlnode": "" })
    expect(w.calls).toContain("/api/admin/job-ledger/job-1")
    expect(w.loc.hash).toContain("job=job-1")
    const html = w.html()
    expect(html).toContain('data-jlopen="job-1" data-jlnode="" aria-expanded="true"')
    expect(html).toContain("<td><code>run-1</code></td><td>completed</td>")
    expect(html).toContain("<td>12 min</td><td>$0.40</td>")
    expect(html).toContain('<span class="k">Part of</span> <button type="button" class="wjl__link" data-jlopen="job-0" data-jlnode="">Weekly report</button>')
    expect(html).toContain('<li><button type="button" class="wjl__link" data-jlopen="job-2" data-jlnode="">Deploy the report</button>')
    // Selecting it again closes it.
    await w.click({ "data-jlopen": "job-1", "data-jlnode": "" })
    expect(w.loc.hash).not.toContain("job=")
    expect(w.html()).not.toContain("wjl__runs")
  })

  it("says so when the opened job is gone", async () => {
    const w = openWall("#page=jobledger&job=job-9")
    await w.settle()
    expect(w.html()).toContain("Could not read this job: it is no longer in the ledger.")
  })

  it("has one plain sentence when there are no jobs, on an older machine too", async () => {
    const w = openWall("#page=jobledger", { jobs: [], total: 0, counts: {} })
    await w.settle()
    expect(w.html()).toContain("No open jobs. Work shows here as soon as an agent takes it.")
    const old = openWall("#page=jobledger", 404)
    await old.settle()
    expect(old.html()).toContain("No open jobs. Work shows here as soon as an agent takes it.")
  })

  it("names the machine when the read fails", async () => {
    const w = openWall("#page=jobledger", 500)
    await w.settle()
    expect(w.html()).toContain("Could not read the jobs: node-a answered with an error.")
  })

  it("does not read the ledger on other pages", async () => {
    const w = openWall("#page=activity")
    await w.settle()
    expect(w.calls.some((u) => u.startsWith("/api/admin/job-ledger"))).toBe(false)
    expect(w.el("wall-jobledger").hidden).toBe(true)
  })
})

describe("the open list reads by what it needs (#2556)", () => {
  const NOW2 = Date.UTC(2030, 0, 14, 8, 0)
  const j = (o: Partial<HubJob>): HubJob => ({ id: "j1", door: "owner", state: "working", status: "working, run started 2 min ago", requester: "owner", assignee: "coder-agent", text: "x", headline: "Ship it", home: null, parentId: null, updatedAt: NOW2 - 60000, ...o })
  const page = (list: HubJob[], extra: Partial<JobLedgerModel> = {}) => jobLedgerPageHtml({ list, counts: { working: 1 }, total: list.length, state: "open", door: "", open: "", detail: null, detailErr: "", missed: [], error: "", multi: false, now: NOW2, names: { "coder-agent": "Coder", "pm-agent": "Hakim" }, ...extra })

  it("puts Needs you first, then Moving capped at 3, then Nobody on it folded, and the counts after the work (W1, W7)", () => {
    const html = page([
      j({ id: "a", state: "waiting", waitingOn: "owner", status: "waiting on owner" }),
      j({ id: "b" }), j({ id: "c" }), j({ id: "d" }), j({ id: "e" }),
      j({ id: "f", state: "stalled", status: "stalled, no run, no wake and no one it waits on" }),
    ])
    const you = html.indexOf('data-fold="jobs.you"'), moving = html.indexOf('data-fold="jobs.moving"'), stuck = html.indexOf('data-fold="jobs.stuck"'), tools = html.indexOf("wjl__tools")
    expect(you).toBeGreaterThan(-1)
    expect(you).toBeLessThan(moving); expect(moving).toBeLessThan(stuck); expect(stuck).toBeLessThan(tools)
    expect(html).toContain('data-cap="jobs.moving"')
    expect(html).toContain('data-fold="jobs.stuck" data-fold-start="closed"')
    expect(html).toContain("Moves when you answer Coder.")
    expect(html).toContain("Moves when Coder picks it up again, or it is closed.")
  })

  it("says Nothing waits on you. when nothing does", () => {
    expect(page([j({})])).toContain("Nothing waits on you.")
  })

  it("names agents as the side menu does, the id only in the tooltip (W5)", () => {
    const html = jlRowHtml(j({ requester: "agent:pm-agent" }), { open: false, detail: null, detailErr: "", multi: false, now: NOW2, names: { "coder-agent": "Coder", "pm-agent": "Hakim" } })
    expect(html).toContain('<span title="agent:pm-agent">Hakim</span> → <span title="coder-agent">Coder</span>')
    expect(html).not.toContain("@coder-agent")
  })

  it("keeps ids and agent ids out of the status text, the line as sent in the tooltip (W6)", () => {
    expect(jlPlain("waiting on pm-agent until 18:00 (req-01M8GP9AK6)", { "pm-agent": "Hakim" })).toBe("waiting on Hakim until 18:00")
    expect(jlPlain("waiting on xpm-agent", { "pm-agent": "Hakim" })).toBe("waiting on xpm-agent")
    expect(jlPlain("waiting on owner until 14:30")).toBe("waiting on you until 14:30")
    expect(jlName("coder-agent@clawd-server", { "coder-agent": "Coder" })).toBe("Coder on clawd-server")
    expect(jlName("owner")).toBe("you")
  })

  it("folds a hand-off under its parent, one row per piece of work, and the untitled one borrows the other's headline (#2852, W1, W2)", () => {
    const list = [
      j({ id: "p", headline: null, text: "", requester: "pm-agent", state: "blocked", status: "blocked: on its hand-off" }),
      j({ id: "c", headline: "Merge PR 2863", parentId: "p", assignee: "pm-agent", state: "blocked", status: "blocked: waits on DevOps" }),
      j({ id: "o", headline: "Other", parentId: "gone" }),
    ]
    const html = page(list)
    expect([...html.matchAll(/class="wjl__row" data-jlopen="([\w-]+)"/g)].map((m) => m[1])).toEqual(["p", "o"])
    expect(html).toContain('<span class="wjl__h">Merge PR 2863</span>')
    expect(html).toContain('data-jlopen="c" data-jlnode="">Handed to <span title="pm-agent">Hakim</span></button> <span class="wjl__st is-blocked" title="blocked: waits on DevOps">blocked: waits on DevOps</span>')
    expect(html).toContain('data-fold="jobs.you" open><summary class="axp-fold__h"><span class="axp-fold__t">Needs you</span><span class="ax-af-count" data-n="1">1</span>')
    expect(html).not.toContain("Untitled job")
    // A hand-off of the hand-off folds under the row shown, not under the folded one.
    const deep = page([...list, j({ id: "g", headline: "Release it", parentId: "c", assignee: "devops-agent", status: "working, on the release" })])
    expect([...deep.matchAll(/class="wjl__row" data-jlopen="([\w-]+)"/g)].map((m) => m[1])).toEqual(["p", "o"])
    expect(deep).toContain('data-jlopen="g" data-jlnode="">Handed to <span title="devops-agent">devops-agent</span>')
    // The hand-off opened keeps a row of its own; the same id on another machine is not folded.
    expect(page(list, { open: "c" })).toContain('class="wjl__row" data-jlopen="c"')
    expect(page([list[0], { ...list[1], node: "clawd" }])).toContain('class="wjl__row" data-jlopen="c" data-jlnode="clawd"')
  })

  it("keeps a row under Needs you when a folded hand-off waits on you (#2852)", () => {
    const list = [
      j({ id: "p", headline: "Ship it", state: "working", status: "working, on the build" }),
      j({ id: "c", headline: "Merge PR 2863", parentId: "p", assignee: "pm-agent", state: "blocked", status: "blocked: needs your yes" }),
    ]
    const html = page(list)
    const you = html.slice(html.indexOf('data-fold="jobs.you"'), html.indexOf('data-fold="jobs.moving"'))
    expect(you).toContain('<span class="axp-fold__t">Needs you</span><span class="ax-af-count" data-n="1">1</span>')
    expect(you).toContain('class="wjl__row" data-jlopen="p"')
    expect(html.slice(html.indexOf('data-fold="jobs.moving"'))).not.toContain('class="wjl__row" data-jlopen="p"')
    // A stuck hand-off moves a working parent to Nobody on it.
    const stuck = page([list[0], { ...list[1], state: "working", status: "nobody on it, run ended 3 h ago with no state" }])
    expect(stuck.slice(stuck.indexOf('data-fold="jobs.stuck"'))).toContain('class="wjl__row" data-jlopen="p"')
  })

  it("groups blocked jobs under Needs you", () => {
    expect(jlGroup({ state: "blocked", status: "blocked: needs a token" })).toBe("you")
    expect(jlGroup({ state: "working", status: "nobody on it, run ended 3 h ago with no state" })).toBe("stuck")
    expect(jlGroup({ state: "waiting", status: "waiting on ops", waitingOn: "ops" })).toBe("moving")
  })
})

