// --- The Jobs page in the Hub (#1861) ---
//
// One row per job of the ledger (src/jobs): a piece of assigned work,
// whatever door it came through. The main thing on a row is its status
// line, which the daemon derives from facts (src/jobs/status.ts) and the
// page shows as sent. Chips pick the state, a select picks the door, and
// a row opens its details: full text, runs, parent and children.
//
// Reads GET /api/admin/job-ledger (jobsHubReply, src/jobs/hub-api.ts).
//
// Shipped to the browser through injectFns, so each function is
// self-contained: the only calls between them are to other injected
// functions of this file. Every piece of job text goes through jlEsc.

/** A job as the API sends it, with the machine that keeps it. */
export interface HubJob {
  id: string
  door: string
  state: string
  status: string
  requester: string | null
  assignee: string
  text: string
  headline: string | null
  home: { kind: string; link: string } | null
  parentId: string | null
  updatedAt: number
  createdAt?: number
  ownerRequest?: boolean
  /** Who asked first, from the hand-off root (#3331). Null: not recorded. */
  askedFirst?: { kind: "person" | "agent"; name: string } | null
  /** Who a waiting job waits on: "owner" when it waits on the reader. */
  waitingOn?: string | null
  /** A waiting job's check time. */
  until?: number | null
  /** What a waiting job listens for (#3194 S7, src/events/job-listeners.ts). */
  on?: Array<{ kind: string; ref?: string; who?: string }> | null
  /** Its last move, from `event_log` (src/jobs/hub-api.ts). */
  lastMove?: { from: string | null; to: string; by: string | null; note: string | null; at: number } | null
  /** The machine its agent runs on, when not the one that keeps this row. */
  peer?: string | null
  /** Its id on that machine, once read from there. */
  remoteId?: string | null
  /** "" for this machine, else the peer's name. */
  node?: string
  /** The machine's name, shown when more than one is read. */
  nodeName?: string
  /** Set by the page, not the API (#2852): the headline of the job this
   *  one was handed from or to, for a job with none of its own. */
  kin?: string | null
}
export interface HubJobRun { runId: string; status: string | null; startedAt: number | null; finishedAt: number | null; costUsd: number | null; error?: string | null }
export interface HubJobDetail {
  job: HubJob; runs: HubJobRun[]; parent: HubJob | null; children: HubJob[]
  /** Who asked first, where, and each agent it passed through (#3341). */
  origin?: { channel: string | null; rootId: string | null; chain: Array<{ kind: "person" | "agent"; name: string }> } | null
  /** A job handed to another machine: the same job as that machine keeps
   *  it, read from there (the tree across machines). */
  remote?: { peer: string; detail: HubJobDetail | null; err: string } | null
}
export interface JobLedgerModel {
  /** null while the first read is out. */
  list: HubJob[] | null
  counts: Record<string, number> | null
  total: number
  state: string
  door: string
  /** The job opened, and what was read for it. */
  open: string
  /** The machine the opened job is on: "" for this one. */
  node?: string
  detail: HubJobDetail | null
  detailErr: string
  missed: Array<{ name: string; why: string }>
  error: string
  /** More than one machine is read: rows name theirs. */
  multi: boolean
  now: number
  /** The queue with its computed times, one line per agent (#1909). Empty
   *  where due times are off. */
  queue?: HubQueueLine[]
  /** Agent id → the name the side menu shows (#2556). Unset: the id. */
  names?: Record<string, string>
}

/** One agent's queue as a machine computes it (src/requests/due-report.ts). */
export interface HubQueueLine { agentId: string; jobs: number; minutes: number; nextEndAt: number; clearsAt: number; factor: number; nodeName?: string }

/** The queue block: one line per agent, its open jobs, their minutes, when
 *  the next ends and when it is clear, and its correction factor. */
export function jlQueueHtml(lines: HubQueueLine[] | undefined, multi: boolean, now: number, names?: Record<string, string>): string {
  if (!lines || !lines.length) return ""
  const at = (ms: number) => '<time datetime="' + jlEsc(new Date(ms).toISOString()) + '">in ' + jlSpan(ms - now) + "</time>"
  const rows = lines.map((q) => "<li><b title=\"" + jlEsc(q.agentId) + "\">" + jlEsc(jlName(q.agentId, names)) + "</b>" + (multi && q.nodeName ? ' <span class="k">' + jlEsc(q.nodeName) + "</span>" : "") +
    " · " + q.jobs + (q.jobs === 1 ? " job" : " jobs") + ", " + jlSpan(q.minutes * 60000) + " of work" +
    " · next ends " + at(q.nextEndAt) + " · clear " + at(q.clearsAt) +
    (q.factor !== 1 ? ' · <span title="its work takes this many times its estimates">correction ×' + jlEsc(q.factor) + "</span>" : "") + "</li>").join("")
  return '<section class="wjl__queue" aria-label="Queue: computed due times per agent"><p class="wjl__qh">Queue <span class="k">computed by the daemon from estimates, priorities and capacity</span></p><ul>' + rows + "</ul></section>"
}

/** HTML-escape text for the page. */
export function jlEsc(s: unknown): string {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" } as Record<string, string>)[c])
}

/** "40 s", "12 min", "3 h", "2 d": a span of time, as the status lines write it. */
export function jlSpan(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 90) return s + " s"
  const m = Math.round(s / 60)
  if (m < 90) return m + " min"
  const h = Math.round(m / 60)
  return h < 48 ? h + " h" : Math.round(h / 24) + " d"
}

/** One name per agent (#2556, W5): the name the side menu shows, never
 *  `@agent-id`. "owner" is the reader; a schedule says so. */
export function jlName(id: string | null | undefined, names?: Record<string, string>): string {
  const raw = String(id || "").trim()
  if (!raw) return ""
  if (/^(owner|you)$/i.test(raw)) return "you"
  if (/^cron:/.test(raw)) return "schedule " + raw.slice(5)
  const bare = raw.replace(/^agent:/, "")
  const at = bare.indexOf("@")
  const who = at > 0 ? bare.slice(0, at) : bare
  const name = (names && names[who]) || who
  return at > 0 ? name + " on " + bare.slice(at + 1) : name
}

/** A moment in the reader's local time (#2852, W6): "16:30" today, else
 *  "Dec 4 16:30", as the daemon's own "sleeping until" lines write it. */
export function jlWhen(ms: number, now?: number): string {
  const d = new Date(ms), n = new Date(now == null ? Date.now() : now)
  const hm = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0")
  if (d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()) return hm
  return ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()] + " " + d.getDate() + " " + hm
}

/** Every UTC stamp in a text ("2026-12-03T15:30:00.000Z", "2026-12-03
 *  15:30 UTC", "… 15:30Z") as the reader's local time (#2852, W8). */
export function jlLocalStamps(t: string, now?: number): string {
  return String(t || "").replace(/\b(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::(\d\d)(?:\.\d+)?)?(?:Z| ?UTC\b)/g,
    (_m: string, y: string, mo: string, d: string, h: string, mi: string) => jlWhen(Date.UTC(+y, +mo - 1, +d, +h, +mi), now))
}

/** A status line in plain words (W6): agent ids as their names, no
 *  dlg-/req-/prm-/job- ids, and no UTC stamps: each is the reader's local
 *  time (#2852, W8). The line as sent stays in the tooltip. */
export function jlPlain(status: string, names?: Record<string, string>, now?: number): string {
  let t = String(status || "")
  // A run held by the Claude plan, in one line: what holds it, and when it goes on.
  const plan = /Claude plan at (\d+)% of the (seven day|[\w -]+?) window\b[\s\S]*?\((\d{4}-\d\d-\d\dT[\d:.]+Z)\)/.exec(t)
  if (plan) t = "Held: Claude " + (plan[2] === "seven day" ? "week" : plan[2] + " window") + " at " + plan[1] + "%, goes on " + jlWhen(Date.parse(plan[3]), now)
  // A provider quota used up. "Resets in 103h38m31s" counts from when the
  // line was written, not from now, so it stays a span, as the line says it.
  const quota = /\b(Individual|Third-party) quota reached\b[\s\S]*?Resets in (?:(\d+)h)?(?:(\d+)m)?/.exec(t)
  if (!plan && quota) t = "Held: " + (quota[1] === "Individual" ? "model" : "third-party model") + " quota used up (it said: resets in " + jlSpan((+(quota[2] || 0) * 60 + +(quota[3] || 0)) * 60000) + ")"
  // "It is due now (<stamp>), owed to <who>: " repeats the time the line already gives.
  t = t.replace(/It is due now \([^)]*\), owed to [^:]+: /g, "")
  t = jlLocalStamps(t, now)
  t = t.replace(/\s*\(?\b(?:dlg|req|prm|job|run)-[A-Za-z0-9_-]+\)?/g, "")
  // The daemon's "waiting on owner" is the reader (W5).
  t = t.replace(/\bwaiting on owner\b/g, "waiting on you")
  t = jlNamesIn(t, names)
  return t.replace(/\s+([,.:;])/g, "$1").replace(/\s{2,}/g, " ").trim()
}

/** Agent ids in a line as their names. Whole ids only: "lead-agent" is not
 *  changed inside "xlead-agent". */
export function jlNamesIn(text: string, names?: Record<string, string>): string {
  let t = text
  if (names) for (const id of Object.keys(names)) {
    if (!id || !names[id] || names[id] === id) continue
    t = t.replace(new RegExp("(^|[^\\w-])" + id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\w-])", "g"), (_m: string, pre: string) => pre + names[id])
  }
  return t
}

/** Where a job goes on the open list (W1): it needs the reader, it is
 *  moving, or it is stuck with nobody on it. */
export function jlGroup(j: { state: string; status: string; waitingOn?: string | null }): "you" | "moving" | "stuck" {
  if (j.state === "blocked" || (j.state === "waiting" && /^(owner|you)$/i.test(String(j.waitingOn || "")))) return "you"
  return jlTone(j) === "stalled" ? "stuck" : "moving"
}

/** What would move a blocked, stuck or waiting job, in one line (W8). A
 *  waiting job names the events it listens for (#3194 S7), or says only
 *  its check time will. */
export function jlMoves(j: { state: string; status: string; assignee: string; waitingOn?: string | null; until?: number | null; on?: Array<{ kind: string; ref?: string; who?: string }> | null }, names?: Record<string, string>, now?: number): string {
  const who = jlName(j.assignee, names)
  if (j.state === "blocked") return "Blocked until the thing it waits for is cleared. Then " + who + " goes on."
  if (j.state === "waiting" && /^(owner|you)$/i.test(String(j.waitingOn || ""))) return "Moves when you answer " + who + "."
  if (j.state === "waiting" && j.on && j.on.length) {
    const check = j.until ? "looks again at " + jlWhen(j.until, now) : "has no check time"
    if (j.on[0].kind === "none") return "No event wakes it: it " + check + "."
    const parts = j.on.map((o) => {
      const by = o.who ? jlName(o.who, names) : ""
      if (o.kind === "handoff") return by ? by + " answers" : "its hand-off is answered"
      if (o.kind === "job") return by ? by + "'s part ends" : "a job it waits on ends"
      // A named ref wakes on any event with that ref, not only a person's
      // comment or label (the waker matches any non-job, non-hand-off fact).
      if (o.kind === "ref") return "something happens on " + (o.ref || "what it names")
      return "a person comments on or labels " + (o.ref || "its home")
    })
    const uniq = parts.filter((p, i) => parts.indexOf(p) === i)
    return "Wakes when " + uniq.join(", or ") + "; else it " + check + "."
  }
  if (jlTone(j) === "stalled") return "Moves when " + who + " picks it up again, or it is closed."
  return ""
}

/** A job's last move in words (#3194 S7): the state it went to, what
 *  moved it and when. "" when none is recorded. */
export function jlLastMove(j: { assignee: string; lastMove?: { from: string | null; to: string; by: string | null; note: string | null; at: number } | null }, names: Record<string, string> | undefined, now: number): string {
  const m = j.lastMove
  if (!m) return ""
  const st = jlStates().find((s) => s[2].length === 1 && s[2][0] === m.to)
  const to = st ? st[1] : m.to === "dropped" ? "Dropped" : m.to
  // The log's `by` (src/jobs/outbox.ts): `run:<id>` when a run declared
  // the move, who closed or opened it, else empty: the daemon moved it.
  const by = String(m.by || "")
  const ev = m.to === "continue" ? /^woken by ([\w.]+)(?: (\S+))?/.exec(String(m.note || "")) : null
  const what: Record<string, string> = { "issue.commented": "a comment on", "issue.labeled": "a label on", "mr.commented": "a comment on", "mr.labeled": "a label on", "pr.commented": "a comment on", "pr.reviewed": "a review on", "pr.merged": "the merge of", "deploy.done": "the deploy of", "handoff.answered": "the answer to its hand-off", "job.state": "a job it waited on" }
  const cause = ev ? "woken by " + (what[ev[1]] || ev[1]) + (ev[2] && /^(issue|mr|pr|deploy)\./.test(ev[1]) ? " " + ev[2] : "")
    : /^run:/.test(by) ? "by " + jlName(j.assignee, names)
    : by ? "by " + jlName(by, names)
    : m.to === "stalled" ? "no word from its run"
    : "by AgentX"
  return jlEsc(to + (cause ? ", " + cause : "")) + ' <time datetime="' + jlEsc(new Date(m.at).toISOString()) + '" title="' + jlEsc(jlStamp(m.at)) + '">' + jlSpan(now - m.at) + " ago</time>"
}

/** The full local stamp, for a tooltip. */
export function jlStamp(ms: number): string {
  return new Date(ms).toLocaleString()
}

/** The state chips, in order: [key, label, the states it counts]. */
export function jlStates(): Array<[string, string, string[]]> {
  return [
    ["open", "Open", ["working", "continue", "waiting", "blocked", "stalled"]],
    ["working", "Working", ["working"]],
    ["continue", "Sleeping", ["continue"]],
    ["waiting", "Waiting", ["waiting"]],
    ["blocked", "Blocked", ["blocked"]],
    ["stalled", "Stalled", ["stalled"]],
    ["done", "Done", ["done"]],
    ["all", "All", ["working", "continue", "waiting", "blocked", "stalled", "done", "dropped"]],
  ]
}

/** The doors, in order: [key, label]. */
export function jlDoors(): Array<[string, string]> {
  return [["", "All sources"], ["owner", "Owner"], ["a2a", "Agent hand-off"], ["mention", "Issue mention"], ["cron", "Cron"], ["workflow", "Workflow"], ["api", "API"]]
}

export function jlDoorLabel(door: string): string {
  const d = jlDoors().find((x) => x[0] === door)
  return d && door ? d[1] : door || "Owner"
}

/** The tone of a status line. An open job nobody holds reads as stalled. */
export function jlTone(j: { state: string; status: string }): string {
  if (/^nobody on it/.test(j.status || "")) return "stalled"
  return /^(working|continue|waiting|blocked|stalled|done|dropped)$/.test(j.state) ? j.state : "working"
}

/** What a row is called: the headline its sender wrote. Without one
 *  (#2852, W2): the headline of the job it was handed from or to (`kin`),
 *  then what its text names in whole words: the daemon's tag ("[Event]
 *  … task:completed build-agent@…" is "Event: task:completed from
 *  Coder"), the whole text when it is short enough to be a title, or its
 *  first line when that line is whole, 3+ words and short enough (#3017).
 *  Never the start of a longer text cut short (#2555): otherwise
 *  "Untitled job from <who>", so the gap shows and is counted. */
export function jlTitle(j: { headline: string | null; kin?: string | null; text?: string; requester?: string | null; assignee?: string }, names?: Record<string, string>): string {
  const flat = (s: unknown) => jlLocalStamps(String(s || "").replace(/\s+/g, " ").trim())
  const max = 80
  // A daemon-made headline names agents by id (#3007): show their names.
  const t = jlNamesIn(flat(j.headline), names) || flat(j.kin)
  if (t) return t
  const text = flat(j.text)
  const ev = /^\[Event\] A subscription of yours matched: \S+ \S+ (\S+) ([\w-]+)/.exec(text)
  if (ev) return "Event: " + ev[1] + " from " + jlName(ev[2], names)
  const tag = /^\[(?!agentx:)([^\]]{3,60})\]/.exec(text)
  if (tag) return tag[1]
  if (text && text.length <= max) return text
  // A first line that is whole and short is the sender's own title
  // (#3017): it ends at their line break, not at a cut.
  const first = flat(String(j.text || "").trim().split("\n")[0]).replace(/[:,]$/, "")
  if (first && first.length <= max && first.split(" ").length >= 3) return first
  const who = String(j.requester || "").replace(/^agent:/, "").replace(/^cron:/, "schedule ").trim()
  return who ? "Untitled job from " + who : "Untitled job for " + (j.assignee || "an agent")
}

/** The title as HTML: muted when nothing names the job. */
export function jlTitleHtml(j: { headline: string | null; kin?: string | null; text?: string; requester?: string | null; assignee?: string }, names?: Record<string, string>): string {
  const title = jlTitle(j, names)
  return /^Untitled job (from|for) /.test(title) && !String(j.headline || "").trim() ? '<span class="wjl__untitled">' + jlEsc(title) + "</span>" : jlEsc(title)
}

/** The job's home: a link when it is a web address, text otherwise. */
export function jlHomeHtml(home: { kind: string; link: string } | null): string {
  const link = home && String(home.link || "").trim()
  if (!link) return ""
  if (!/^https?:\/\//i.test(link)) return jlEsc(link)
  const short = link.replace(/^https?:\/\//i, "")
  return '<a href="' + jlEsc(link) + '" target="_blank" rel="noopener noreferrer">' + jlEsc(short.length > 60 ? short.slice(0, 59) + "…" : short) + "</a>"
}

/** A button that opens another job: a parent or a child. */
export function jlLinkHtml(j: HubJob, node: string, names?: Record<string, string>): string {
  return '<button type="button" class="wjl__link" data-jlopen="' + jlEsc(j.id) + '" data-jlnode="' + jlEsc(node) + '">' + jlTitleHtml(j, names) + "</button>" +
    ' <small title="' + jlEsc(j.assignee) + '">' + jlEsc(jlName(j.assignee, names)) + '</small> <span class="wjl__st is-' + jlTone(j) + '" title="' + jlEsc(j.status) + '">' + jlEsc(jlPlain(j.status, names)) + "</span>"
}

/** A hand-off folded under the job it came from (#2852, W1): who has it
 *  and its line; it opens like any row. */
export function jlKidHtml(c: HubJob, names: Record<string, string> | undefined, now: number): string {
  return '<li><button type="button" class="wjl__link" data-jlopen="' + jlEsc(c.id) + '" data-jlnode="' + jlEsc(c.node || "") + '">Handed to <span title="' + jlEsc(c.assignee) + '">' + jlEsc(jlName(c.assignee, names)) + "</span></button> " +
    '<span class="wjl__st is-' + jlTone(c) + '" title="' + jlEsc(c.status) + '">' + jlEsc(jlPlain(c.status, names, now)) + "</span></li>"
}

/** What opens under a row: full text, the tree and the runs. */
export function jlDetailHtml(d: HubJobDetail | null, err: string, node: string, now: number, names?: Record<string, string>): string {
  if (err) return '<div class="wjl__d"><p role="alert">Could not read this job: ' + jlEsc(err) + ".</p></div>"
  if (!d) return '<div class="wjl__d"><p>Loading…</p></div>'
  const runs = (d.runs || []).map((r) => {
    const live = r.status === "in-flight"
    const took = r.startedAt == null ? "—" : r.finishedAt != null ? jlSpan(r.finishedAt - r.startedAt) : live ? jlSpan(now - r.startedAt) + " so far" : "—"
    return "<tr><td><code>" + jlEsc(r.runId) + "</code></td><td>" + jlEsc(live ? "running" : r.status || "") + (r.error ? ' <span class="is-err">' + jlEsc(r.error) + "</span>" : "") + "</td>" +
      "<td>" + (r.startedAt == null ? "—" : '<time datetime="' + jlEsc(new Date(r.startedAt).toISOString()) + '">' + jlSpan(now - r.startedAt) + " ago</time>") + "</td>" +
      "<td>" + took + "</td><td>" + (r.costUsd == null ? "—" : "$" + Number(r.costUsd).toFixed(2)) + "</td></tr>"
  }).join("")
  const kids = d.children || []
  // The same job on the machine it was handed to: its line there, and
  // what it handed out there. Those open on that machine.
  const far = d.remote
  const farKids = far && far.detail ? far.detail.children || [] : []
  const farHtml = !far ? "" : '<div class="wjl__far"><p class="k">On ' + jlEsc(far.peer) + "</p>" +
    (far.detail
      ? "<p>" + jlLinkHtml(far.detail.job, far.peer, names) + "</p>" +
        (farKids.length ? '<p class="k">Handed out there (' + farKids.length + ')</p><ul class="wjl__kids">' + farKids.map((c) => "<li>" + jlLinkHtml(c, far.peer, names) + "</li>").join("") + "</ul>" : "")
      : "<p>Not read from " + jlEsc(far.peer) + ": " + jlEsc(far.err || "no answer") + ".</p>") + "</div>"
  const o = d.origin
  const chain = o && o.chain.length > 1 ? '<p><span class="k">Passed on</span> ' + o.chain.map((c) => '<span title="' + jlEsc(c.name) + '">' + jlEsc(jlName(c.name, names)) + "</span>").join(" → ") + (o.channel ? " <small>asked on " + jlEsc(o.channel) + "</small>" : "") + "</p>" : ""
  return '<div class="wjl__d">' +
    '<p class="wjl__text">' + jlEsc(d.job.text) + "</p>" +
    chain +
    (d.parent ? '<p><span class="k">Part of</span> ' + jlLinkHtml(d.parent, node, names) + "</p>" : "") +
    (kids.length ? '<p class="k">Handed out from this job (' + kids.length + ')</p><ul class="wjl__kids">' + kids.map((c) => "<li>" + jlLinkHtml(c, node, names) + "</li>").join("") + "</ul>" : "") +
    farHtml +
    (runs ?'<div class="wjl__scroll"><table class="wjl__runs"><thead><tr><th>Run</th><th>Status</th><th>Started</th><th>Took</th><th>Cost</th></tr></thead><tbody>' + runs + "</tbody></table></div>"
      : '<p class="k">No run is linked to this job yet.</p>') +
    '<details class="wjl__ids"><summary class="k">Ids</summary><p class="k">Job <code>' + jlEsc(d.job.id) + "</code></p>" + (o && o.rootId ? '<p class="k">Root <code>' + jlEsc(o.rootId) + "</code></p>" : "") + "</details></div>"
}

/** One job: the row, its facts line and, when opened, its details. */
export function jlRowHtml(j: HubJob, o: { open: boolean; detail: HubJobDetail | null; detailErr: string; multi: boolean; now: number; names?: Record<string, string>; kids?: HubJob[] }): string {
  const node = j.node || ""
  const home = jlHomeHtml(j.home)
  const names = o.names
  const who = '<span title="' + jlEsc(j.assignee) + '">' + jlEsc(jlName(j.assignee, names)) + "</span>"
  const last = jlLastMove(j, names, o.now)
  const facts = [
    // No requester recorded: the line names only the assignee, never "not known".
    "<span>" + (j.requester ? '<span title="' + jlEsc(j.requester) + '">' + jlEsc(jlName(j.requester, names)) + "</span> → " : "") + who + "</span>",
    "<span>" + jlEsc(jlDoorLabel(j.door)) + "</span>",
    // Never falls back to the last sender: no record reads "not recorded" (#3331).
    "<span>Asked first by " + (j.askedFirst ? jlEsc(jlName(j.askedFirst.name, names)) + " (" + j.askedFirst.kind + ")" : "not recorded") + "</span>",
    home ? "<span>" + home + "</span>" : "",
    j.parentId ? "<span>part of another job</span>" : "",
    o.multi && j.nodeName ? "<span>" + jlEsc(j.nodeName) + "</span>" : "",
    // Its last move when one is recorded (#3194 S7), else when it last changed.
    last ? "<span>" + last + "</span>"
      : '<span>updated <time datetime="' + jlEsc(new Date(j.updatedAt).toISOString()) + '" title="' + jlEsc(jlStamp(j.updatedAt)) + '">' + jlSpan(o.now - j.updatedAt) + " ago</time></span>",
    j.ownerRequest ? '<span><span class="wjl__tag">Your request</span> <a href="#status=open&amp;view=decide" data-dkind="requests">See it in Requests</a></span>' : "",
  ].filter(Boolean).join(" ")
  const moves = jlMoves(j, names, o.now)
  return '<article class="wjl is-' + jlTone(j) + (o.open ? " is-open" : "") + '">' +
    '<button type="button" class="wjl__row" data-jlopen="' + jlEsc(j.id) + '" data-jlnode="' + jlEsc(node) + '" aria-expanded="' + (o.open ? "true" : "false") + '">' +
    '<span class="wjl__h">' + jlTitleHtml(j, names) + "</span>" +
    '<span class="wjl__st is-' + jlTone(j) + '" title="' + jlEsc(j.status) + '">' + jlEsc(jlPlain(j.status, names, o.now)) + "</span></button>" +
    (moves ? '<p class="wjl__moves">' + jlEsc(moves) + "</p>" : "") +
    '<p class="wjl__facts">' + facts + "</p>" +
    (o.kids && o.kids.length ? '<ul class="wjl__kids wjl__folded">' + o.kids.map((c) => jlKidHtml(c, names, o.now)).join("") + "</ul>" : "") +
    (o.open ? jlDetailHtml(o.detail, o.detailErr, node, o.now, names) : "") + "</article>"
}

/** A group of the open list (W1): a fold with its count. A capped group
 *  shows 3 rows, then "Show all (N)" (hub-folds.ts). */
export function jlGroupHtml(key: string, title: string, rows: string[], o: { cap?: boolean; closed?: boolean; empty?: string }): string {
  const body = rows.length ? '<div class="wjl__list"' + (o.cap ? ' data-cap="jobs.' + key + '"' : "") + ">" + rows.join("") + "</div>"
    : '<p class="wjl__none">' + jlEsc(o.empty || "") + "</p>"
  // Same markup as hubFoldHtml (hub-folds.ts), written out: this function is shipped through injectFns.
  return '<details class="axp-fold wjl__group" data-fold="jobs.' + key + '"' + (o.closed ? ' data-fold-start="closed"' : "") + ' open><summary class="axp-fold__h">' +
    '<span class="axp-fold__t">' + jlEsc(title) + '</span><span class="ax-af-count" data-n="' + rows.length + '">' + rows.length + "</span></summary>" + body + "</details>"
}

/** The whole page. On the open list the work comes first, grouped by
 *  what it needs (W1), and the counts and the queue follow it (W7). A
 *  list the reader picked (another state or a door) keeps its picker on top. */
export function jobLedgerPageHtml(m: JobLedgerModel): string {
  const counts = m.counts
  const names = m.names
  let on = "", onN: number | null = null
  const chips = jlStates().map((s) => {
    const n = counts ? s[2].reduce((sum, k) => sum + (counts[k] || 0), 0) : null
    if (m.state === s[0]) { on = s[1]; onN = n }
    return '<button type="button" data-jlstate="' + s[0] + '" class="is-' + s[0] + '" aria-pressed="' + (m.state === s[0] ? "true" : "false") + '">' + s[1] +
      (n == null ? "" : ' <span class="n">' + n + "</span>") + "</button>"
  }).join("")
  const doors = jlDoors().map((d) => '<option value="' + d[0] + '"' + (m.door === d[0] ? " selected" : "") + ">" + d[1] + "</option>").join("")
  // The chips fold from a header that keeps the state picked and its count (#2352, hub-folds.ts).
  // Same markup as hubFoldHtml (hub-folds.ts), written out: this function is shipped through injectFns.
  const tools = '<div class="wjl__tools"><details class="axp-fold wjl__fold" data-fold="jobs.states" open><summary class="axp-fold__h"><span class="axp-fold__t">State' + (on ? ": " + on : "") + "</span>" +
    (onN == null ? "" : '<span class="ax-af-count" data-n="' + onN + '">' + onN + "</span>") + '</summary><div class="wjl__chips" role="group" aria-label="Jobs by state">' + chips + "</div></details>" +
    '<label class="wjl__by" title="Who or what started the job: you, another agent, an issue mention, a schedule, a workflow or the API">Started by <select id="jl-door">' + doors + "</select></label></div>"
  const warn = m.missed.length ? '<p class="wjl__warn" role="status">Not read: ' + m.missed.map((x) => jlEsc(x.name) + " " + jlEsc(x.why)).join("; ") + ".</p>" : ""
  if (m.error) return '<p class="ax-wall__empty" role="alert">Could not read the jobs: ' + jlEsc(m.error) + ". Select Refresh to try again.</p>" + tools
  if (!m.list) return warn + '<p class="ax-wall__empty">Loading…</p>' + tools
  // A job handed to another machine has the same id on both: the row
  // that is open is the one on the machine it was opened on.
  const isOpen = (j: HubJob) => m.open === j.id && (j.node || "") === (m.node || "")
  // A hand-off whose parent is on the list folds under it: one row per
  // piece of work (#2852, W1). The one opened keeps a row of its own.
  // A job with no headline borrows its parent's or a child's (W2).
  const key = (node: string | undefined, id: string) => (node || "") + "\n" + id
  const listed: Record<string, HubJob> = {}
  for (const j of m.list) listed[key(j.node, j.id)] = j
  const kidsOf: Record<string, HubJob[]> = {}
  const folded: Record<string, boolean> = {}
  // A hand-off of a hand-off folds under the first one's parent: the row shown.
  const rootOf = (j: HubJob): string => {
    let at = j, k = key(j.node, j.id)
    for (let i = 0; i < 20 && at.parentId && listed[key(at.node, at.parentId)] && !isOpen(at); i++) { k = key(at.node, at.parentId); at = listed[k] }
    return k
  }
  for (const j of m.list) {
    const own = key(j.node, j.id), root = rootOf(j)
    if (root === own) continue
    ;(kidsOf[root] = kidsOf[root] || []).push(j)
    folded[own] = true
  }
  const kinOf = (j: HubJob): string | null => {
    const p = j.parentId ? listed[key(j.node, j.parentId)] : undefined
    const named = (kidsOf[key(j.node, j.id)] || []).filter((c) => String(c.headline || "").trim())
    return (p && p.headline) || (named.length ? named[0].headline : null)
  }
  const list = m.list.map((j) => String(j.headline || "").trim() ? j : { ...j, kin: kinOf(j) })
  const shown = list.filter((j) => !folded[key(j.node, j.id)])
  const opts = (j: HubJob) => ({ open: isOpen(j), detail: m.detail, detailErr: m.detailErr, multi: m.multi, now: m.now, names,
    kids: (kidsOf[key(j.node, j.id)] || []).filter((c) => folded[key(c.node, c.id)]) })
  // A parent or child opened from a row may not be in this list: it shows on top.
  const away = m.open && !m.list.some(isOpen)
  const top = !away ? "" : m.detail ? jlRowHtml(m.detail.job, opts(m.detail.job))
    : '<article class="wjl is-open">' + jlDetailHtml(null, m.detailErr, "", m.now, names) + "</article>"
  const topHtml = top ? '<div class="wjl__list wjl__top">' + top + "</div>" : ""
  const queue = jlQueueHtml(m.queue, m.multi, m.now, names)
  const more = m.total > m.list.length ? '<p class="wjl__foot">Showing the ' + m.list.length + " most recently active of " + m.total + ".</p>" : ""
  if (m.state === "open" && !m.door) {
    const g: Record<string, string[]> = { you: [], moving: [], stuck: [] }
    // A row takes the most urgent group of itself and its folded hand-offs,
    // so a hand-off that waits on you stays under Needs you (#2852).
    const rank = { you: 0, stuck: 1, moving: 2 }
    for (const j of shown) {
      const grp = [j, ...opts(j).kids].map(jlGroup).sort((a, b) => rank[a] - rank[b])[0]
      g[grp].push(jlRowHtml(j, opts(j)))
    }
    const work = !m.list.length
      ? '<p class="ax-wall__empty">No open jobs. Work shows here as soon as an agent takes it.</p>'
      : jlGroupHtml("you", "Needs you", g.you, { empty: "Nothing waits on you." }) +
        jlGroupHtml("moving", "Moving", g.moving, { cap: true, empty: "Nothing is moving right now." }) +
        (g.stuck.length ? jlGroupHtml("stuck", "Nobody on it", g.stuck, { cap: true, closed: true }) : "")
    return warn + topHtml + work + more + tools + queue
  }
  const empty = m.door ? "No jobs were started this way in this state. Pick All sources to see the rest." : "No jobs in this state. Pick Open to see the work under way."
  const rows = shown.map((j) => jlRowHtml(j, opts(j))).join("")
  return tools + warn + topHtml + (rows ? '<div class="wjl__list">' + rows + "</div>" : '<p class="ax-wall__empty">' + empty + "</p>") + more + queue
}
