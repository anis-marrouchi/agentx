import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type Database from "better-sqlite3"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { DEFAULT_CARD_SETTINGS, decideCard, expireCards, listCards, readCard } from "../src/approvals/cards"
import { createPublishStop } from "../src/daemon/publish-stop-wiring"
import { AgentXDaemon } from "../src/daemon/index"
import { recordGateEvent, gateEventsSince } from "../src/gates/events"
import { recordCardVersion } from "../src/precedents/card-versions"
import { resumedFrom } from "../src/precedents/resumed-from"
import { WorkVersionStore } from "../src/precedents/work-versions"
import type { ForgeReader, PublishChange } from "../src/publish-stop/change"
import { readPublishes } from "../src/publish-stop/command"
import { compareVersions } from "../src/publish-stop/compare"
import { publishStopCounts } from "../src/publish-stop/counts"
import { namedWorks, PUBLISH_STOP_GATE, PublishStop, type PublishStopDeps } from "../src/publish-stop/service"
import type { WorkRecord } from "../src/resume/types"
import { closeDb, openDb } from "../src/storage/sqlite"

// #3727: a page went live while the owner had been shown another version and
// had not answered. The records are that case, with made-up names.

const PAGES = "acme/pages"
const SITE = "acme/website"
const HEAD = "a".repeat(40)
const NEXT = "c".repeat(40)
const FILE = "f".repeat(64)
const DRAFT = { work: `${PAGES}#8`, link: "https://example.com/draft-v7", hash: "7".repeat(64) }
const MERGE = `glab mr merge 127 -R ${SITE} --yes`
const at = (iso: string) => Date.parse(iso)
const NOW = at("2026-12-22T00:19:00Z")

const issue = (number: number, title: string, more: Partial<WorkRecord> = {}): WorkRecord => ({
  ref: { number, change: false }, title, url: `https://git.example.com/${PAGES}/${number}`, comments: [], changes: [], links: [], ...more,
})
const SHOWN_NOTE = {
  at: at("2026-12-11T18:46:00Z"), by: "lead", url: "https://git.example.com/note-8",
  text: "Draft v7 opened on Sam's screen. Waiting for his words. Not published.",
}
const change = (over: Partial<PublishChange> = {}): PublishChange => ({
  ref: `${SITE}!127`, work: `${SITE}!127`, project: SITE, title: "Landing page", text: `For ${PAGES}#7`, branch: "7-pages-landing",
  head: HEAD, url: "https://git.example.com/127", live: true, ...over,
})

let dir: string
let db: Database.Database
let store: WorkVersionStore
let mr: PublishChange
let issues: Record<string, WorkRecord>
beforeEach(() => {
  closeDb()
  dir = mkdtempSync(join(tmpdir(), "agentx-publish-"))
  db = openDb({ path: join(dir, "db.sqlite") })!
  store = new WorkVersionStore(db)
  mr = change()
  issues = {
    [`${PAGES}7`]: issue(7, "Landing page", { links: [{ number: 8, change: false }] }),
    [`${PAGES}8`]: issue(8, "Animated picture", { comments: [SHOWN_NOTE] }),
    [`${SITE}127`]: issue(127, "Landing page", { ref: { number: 127, change: true } }),
  }
})
afterEach(() => {
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

const forge = (over: Partial<ForgeReader> = {}): ForgeReader => ({
  linksCount: true,
  change: async () => mr,
  defaultBranch: async () => "main",
  fileHashes: async () => [FILE],
  record: async (project, ref) => {
    const found = issues[`${project}${ref.number}`]
    if (!found) throw new Error("GitLab answered 404")
    return found
  },
  ...over,
})
const stop = (over: Partial<PublishStopDeps> = {}, reads = forge()) => new PublishStop({
  root: dir, enabled: () => true, cardSettings: () => DEFAULT_CARD_SETTINGS, store: () => store,
  locate: async () => ({ change: mr, forge: reads, number: 127 }),
  record: (e) => recordGateEvent(e, db), log: () => {}, now: () => NOW, ...over,
})
const merge = (s = stop()) => s.check(MERGE, dir, "coder")
const pending = () => listCards(dir, "pending")
const events = () => gateEventsSince(db, PUBLISH_STOP_GATE, 0)
const approve = (v: { work: string; link: string; hash: string }, saidAt = at("2026-12-12T09:00:00Z"), approved = true) =>
  store.answer({ ...v, maker: "designer", approved, words: approved ? "yes, this one" : "no, not that", saidWhere: "telegram, run t1", saidAt })

describe("replay step 2: the merge of 00:19", () => {
  it("is refused with both links while the shown draft has no answer, and asks the owner once", async () => {
    const said = (await merge())!
    expect(said).toMatch(/^\[agentx publish-stop\] Not published: the owner was shown a version and no answer is recorded\./)
    expect(said).toContain("https://git.example.com/127")
    expect(said).toContain("https://git.example.com/note-8")
    const [card, ...more] = pending()
    expect(more).toEqual([])
    expect(said).toContain(`approval card ${card.id}`)
    expect(card).toMatchObject({ raised_by: "coder", version: { work: `${PAGES}#7`, link: mr.url, hash: HEAD }, origin: { kind: "publish-stop", publish: `${SITE}!127` } })
    expect(card.context).toContain("https://git.example.com/note-8")
    // The second try points at the same card.
    expect(await merge()).toContain(card.id)
    expect(pending()).toHaveLength(1)
    expect(events().map((e) => e.outcome)).toEqual(["refused", "refused"])
  })

  it("passes with no second step once the owner says yes on the card", async () => {
    await merge()
    decideCard(dir, pending()[0].id, "yes", { now: NOW + 1000 })
    expect(await merge()).toBeNull()
    expect(events()[0]).toMatchObject({ outcome: "allow", ref: `${SITE}!127@${HEAD.slice(0, 10)}` })
    expect(store.get(`${PAGES}#7`, HEAD)).toMatchObject({ state: "approved" })
  })

  it("stays refused on a no, with the owner's words and a way out", async () => {
    await merge()
    decideCard(dir, pending()[0].id, "no", { note: "keep the draft", now: NOW + 1000 })
    const said = (await merge())!
    expect(said).toContain("keep the draft")
    expect(said).toContain("Way out: change the version")
    expect(pending()).toEqual([])
  })

  it("a new commit after the yes is another version, with its own card", async () => {
    await merge()
    decideCard(dir, pending()[0].id, "yes", { now: NOW + 1000 })
    await merge()
    mr = change({ head: NEXT })
    expect(await merge()).toContain("not the version the owner approved")
    expect(pending()[0].version!.hash).toBe(NEXT)
  })

  it("a new commit while the first card waits is asked on its own card, so its yes counts", async () => {
    await merge()
    mr = change({ head: NEXT })
    await merge()
    const card = pending().find((c) => c.version!.hash === NEXT)!
    decideCard(dir, card.id, "yes", { now: NOW + 1000 })
    expect(await merge()).toBeNull()
  })
})

describe("versions on record", () => {
  it("shown and unanswered is refused, and the approved one passes, by commit or by file", async () => {
    store.shown({ ...DRAFT, maker: "designer", at: at("2026-12-11T18:46:00Z") })
    const said = (await merge())!
    expect(said).toContain("shown another version")
    expect(said).toContain(DRAFT.link)
    approve({ ...DRAFT, hash: FILE })
    expect(await merge()).toBeNull()
  })

  it("the yes given on the linked issue where the draft was shown is the one compared with", async () => {
    approve(DRAFT)
    // A yes on a linked issue where nothing was shown is about something else.
    const shown = issues[`${PAGES}8`]
    issues[`${PAGES}8`] = issue(8, "Price list")
    expect(await merge()).toBeNull()
    issues[`${PAGES}8`] = shown
    expect(await merge()).toContain("not the version the owner approved")
  })

  // #3750: agents share a forge account, so the one that merges could write it.
  it("another version than the approved one waits for the card, whatever is written on the change", async () => {
    approve({ ...DRAFT, work: `${PAGES}#7` })
    const said = (await merge())!
    const card = pending()[0]
    expect(said).toContain(`Way out: the owner is asked once, on approval card ${card.id}`)
    const differences = `Differences from ${DRAFT.hash.slice(0, 10)} in ${HEAD.slice(0, 10)}: no animation, new price.`
    issues[`${SITE}127`] = { ...issues[`${SITE}127`], comments: [{ ...SHOWN_NOTE, text: differences }] }
    mr = change({ text: `For ${PAGES}#7. ${differences}` })
    expect(await merge()).toContain(card.id)
    expect(pending()).toHaveLength(1)
    decideCard(dir, card.id, "yes", { now: NOW + 1000 })
    expect(await merge()).toBeNull()
    expect(said).toContain("The comment alone does not let it pass.")
  })

  // #3750: the agent that merges can edit the description.
  it("a change that names no issue is refused, whatever its branch number, until one is named", async () => {
    issues[`${PAGES}8`] = issue(8, "Animated picture")
    issues[`${SITE}7`] = issue(7, "Something else")
    for (const over of [{ branch: "work" }, {}, { branch: "12-not-there" }, { text: "see !5" }]) {
      mr = change({ text: "", ...over })
      const said = (await merge())!
      expect(said).toContain(`no issue is named in the description of ${SITE}!127`)
      expect(said).toContain("Way out: write the issue this work belongs to")
    }
    expect(pending()).toEqual([])
    mr = change()
    expect(await merge()).toBeNull()
  })

  it("a change that names no issue passes once the owner approved this very version", async () => {
    mr = change({ text: "", branch: "work" })
    approve({ ...DRAFT, hash: HEAD })
    expect(await merge()).toBeNull()
  })

  it("a push that names no issue is refused too", async () => {
    const push = change({ ref: `${SITE}@main`, work: undefined, text: "New page", branch: "main", url: "" })
    const said = await stop({ locate: async () => ({ change: push, forge: forge() }) }).check("git push", dir, "coder")
    expect(said).toContain("no issue is named in the commit message")
    expect(said).toContain("Way out: add a commit whose message names the issue")
  })

  it("taking the issue out, or naming another one, does not clear a stop that waits for the owner", async () => {
    await merge()
    const card = pending()[0]
    issues[`${PAGES}9`] = issue(9, "Something else")
    for (const [text, head] of [["", HEAD], [`For ${PAGES}#9`, HEAD]]) {
      mr = change({ text, head, branch: "work" })
      expect(await merge()).toContain(card.id)
    }
    mr = change({ text: `For ${PAGES}#9`, head: NEXT })
    expect(await merge()).toContain("has not answered")
    mr = change({ text: "", branch: "work" })
    decideCard(dir, card.id, "yes", { now: NOW + 1000 })
    expect(await merge()).toBeNull()
  })

  // #3750: only a yes ends a stop, not a no or a card that ran out.
  it.each([
    ["a no, then a new commit", "no", NEXT],
    ["a yes, then a new commit", "yes", NEXT],
    ["a card that ran out, same commit", "expired", HEAD],
  ])("naming another issue does not clear the stop after %s", async (_, end, head) => {
    await merge()
    const first = pending()[0]
    if (end === "expired") expireCards(dir, Date.parse(first.expires) + 1000)
    else decideCard(dir, first.id, end as "yes" | "no", { now: NOW + 1000 })
    expect(pending()).toEqual([])
    issues[`${PAGES}9`] = issue(9, "Something else")
    mr = change({ text: `For ${PAGES}#9`, head })
    const said = (await merge())!
    expect(said).toContain("the owner has not said yes to this version")
    expect(await merge()).toContain(pending()[0].id)
    expect(pending()).toMatchObject([{ version: { hash: head } }])
    expect(said).toContain(`approval card ${pending()[0].id}`)
    decideCard(dir, pending()[0].id, "yes", { now: NOW + 2000 })
    expect(await merge()).toBeNull()
  })

  it("a no stands when the files cannot be compared", async () => {
    await merge()
    decideCard(dir, pending()[0].id, "no", { note: "keep the draft", now: NOW + 1000 })
    approve({ ...DRAFT, work: `${PAGES}#7` })
    const unreadable = forge({ fileHashes: async () => { throw new Error("too many") } })
    expect(await merge(stop({}, unreadable))).toContain("keep the draft")
    expect(pending()).toEqual([])
  })

  it("the stop's own waiting card is not a version shown to the owner", async () => {
    approve({ ...DRAFT, work: `${PAGES}#7` })
    await merge()
    recordCardVersion(store, readCard(dir, pending()[0].id)!)
    expect(store.get(`${PAGES}#7`, HEAD)).toBeNull()
  })

  it("a no without any yes still names a card to answer", async () => {
    approve({ ...DRAFT, work: `${PAGES}#7` }, undefined, false)
    expect(await merge()).toContain(`approval card ${pending()[0].id}`)
  })
})

describe("what passes", () => {
  it("nothing was ever shown", async () => {
    issues[`${PAGES}8`] = issue(8, "Animated picture")
    expect(await merge()).toBeNull()
    expect(events()).toMatchObject([{ outcome: "allow", reason: "nothing on record was shown to the owner" }])
  })

  it("an issue, the forge or the files cannot be read: logged as not checked", async () => {
    delete issues[`${PAGES}8`]
    expect(await merge()).toBeNull()
    expect(await merge(stop({ locate: async () => { throw new Error("GitLab answered 500") } }))).toBeNull()
    expect(await merge(stop({ locate: () => new Promise(() => {}), budgetMs: 5 }))).toBeNull()
    approve({ ...DRAFT, work: `${PAGES}#7` })
    issues[`${PAGES}8`] = issue(8, "Animated picture")
    expect(await merge(stop({}, forge({ fileHashes: async () => { throw new Error("too many") } })))).toBeNull()
    expect(events().map((e) => e.outcome)).toEqual(Array(4).fill("unchecked"))
    expect(pending()).toEqual([])
  })

  it("a refusal stands even when another issue could not be read", async () => {
    mr = change({ text: `For ${PAGES}#7 and ${PAGES}#99` })
    expect(await merge()).toContain("Not published")
  })

  it("no project is listed, or the change does not go live", async () => {
    expect(await merge(stop({ enabled: () => false }))).toBeNull()
    expect(await merge(stop({ locate: async () => null }))).toBeNull()
    expect(events()).toEqual([])
  })
})

describe("when the card cannot be raised", () => {
  it("the refusal says why and still names a way out", async () => {
    issues[`${PAGES}8`] = issue(8, "x", { comments: [{ ...SHOWN_NOTE, url: "" }] })
    issues[`${PAGES}7`] = { ...issues[`${PAGES}7`], url: "" }
    issues[`${SITE}127`] = { ...issues[`${SITE}127`], url: "" }
    mr = change({ url: "" })
    issues[`${PAGES}8`].url = ""
    const said = (await merge())!
    expect(said).toContain("could not be raised")
    expect(said).toContain("record their words with agentx_version")
  })

  it("an error while raising it is no pass", async () => {
    expect(await merge(stop({ cardSettings: () => { throw new Error("disk full") } }))).toContain("could not be raised (disk full)")
  })
})

describe("the daemon", () => {
  const listed = (publishStop: string[]) => ({ precedents: { publishStop }, approvals: DEFAULT_CARD_SETTINGS, channels: { gitlab: { host: "https://git.example.com", token: "t" } }, agents: {} }) as any
  const reply = (body: unknown) => new Response(JSON.stringify(body))
  const wired = (projects: string[], asked: string[] = [], exec: any = async () => ({ code: 1, stdout: "", stderr: "" })) => createPublishStop({
    root: dir, config: () => listed(projects), githubToken: async () => "t", versions: () => store, log: () => {}, record: (e) => recordGateEvent(e, db), exec,
    fetchImpl: (async (url: any) => {
      asked.push(String(url))
      return /merge_requests\/127$/.test(String(url))
        ? reply({ references: { full: `${SITE}!127` }, title: "Landing page", description: "", source_branch: "x", sha: HEAD, web_url: "https://git.example.com/127", target_branch: "main" })
        : reply({ default_branch: "main" })
    }) as typeof fetch,
  })

  it("leaves a project that is not listed alone, without reading the forge", async () => {
    const asked: string[] = []
    expect(await wired(["acme/other"], asked).check(MERGE, dir, "coder")).toBeNull()
    expect(await wired([], asked).check(MERGE, dir, "coder")).toBeNull()
    expect(asked).toEqual([])
  })

  it("stops a push to the live branch, and leaves a push to another branch alone", async () => {
    approve({ ...DRAFT, work: `${PAGES}#7` })
    const exec = async (_: string, args: string[]) => {
      const cmd = args.slice(2).join(" ")
      const out = cmd.startsWith("remote") ? `git@git.example.com:${SITE}.git` : cmd.startsWith("log") ? `New page\n\nFor ${PAGES}#7` : cmd.includes("--abbrev-ref") ? "work" : HEAD
      return { code: 0, stdout: out, stderr: "" }
    }
    const s = wired([SITE], [], exec)
    expect(await s.check("git push origin work", dir, "coder")).toBeNull()
    expect(events()).toEqual([])
    expect(await s.check("git push origin HEAD:main", dir, "coder")).toContain(`approval card ${pending()[0]?.id}`)
    expect(events()).toMatchObject([{ outcome: "refused", ref: `${SITE}@main@${HEAD.slice(0, 10)}` }])
  })

  it("asks for shell commands only", async () => {
    const seen: string[] = []
    const self = { publishStop: { check: async (c: string) => (seen.push(c), "no") } }
    const denial = (payload: object) => (AgentXDaemon.prototype as any).publishStopDenial.call(self, payload, "coder")
    expect(await denial({ tool_name: "Bash", tool_input: { command: MERGE }, cwd: dir })).toBe("no")
    expect(await denial({ tool_name: "Write", tool_input: { command: MERGE } })).toBeNull()
    expect(seen).toEqual([MERGE])
  })
})

describe("reading the command", () => {
  const first = (command: string) => readPublishes(command, "/w").commands[0]
  it.each([
    [MERGE, { forge: "gitlab", project: SITE, number: 127 }],
    ["cd site && glab mr merge 5", { forge: "gitlab", number: 5, dir: "/w/site" }],
    ["gh pr merge 5 --repo acme/shop --squash", { forge: "github", project: "acme/shop", number: 5 }],
    ["gh pr merge https://github.com/acme/shop/pull/5", { project: "acme/shop", number: 5 }],
    ["glab api -X PUT projects/acme%2Fwebsite/merge_requests/127/merge", { project: SITE, number: 127 }],
    ["gh api --method PUT repos/acme/shop/pulls/5/merge", { project: "acme/shop", number: 5 }],
    ["curl -X PUT https://git.example.com/api/v4/projects/12/merge_requests/3/merge", { project: "12", number: 3 }],
    [`bash -c '${MERGE}'`, { number: 127 }],
    [`N=127; glab mr merge $N -R ${SITE}`, { number: 127 }],
  ])("%s", (command, want) => expect(first(command)).toMatchObject({ kind: "merge", ...want }))

  it("reads a push, its folder and where it goes", () => {
    expect(first("git -C site push origin HEAD:main")).toEqual({ kind: "push", dir: "/w/site", remote: "origin", refs: [{ source: "HEAD", target: "main" }] })
    expect(first("git push")).toMatchObject({ kind: "push", refs: [] })
  })

  it.each(["glab mr view 127", "git merge main", "git push --dry-run", "git push origin --delete old", `echo "${MERGE}"`, "gh pr merge --help"])("no publish: %s", (command) =>
    expect(readPublishes(command, "/w")).toEqual({ commands: [], unchecked: [] }))

  it("says when a merge is there and its target is not written out", () => {
    expect(readPublishes("glab mr merge $(cat n) -R acme/website", "/w")).toMatchObject({ commands: [], unchecked: [expect.any(String)] })
  })

  it("names the issues of a change, or the one its branch is numbered for", () => {
    const named = (over: Partial<PublishChange>) => namedWorks(change(over)).map((w) => w.id)
    expect(named({ text: `For ${PAGES}#7, closes #12, see !127` })).toEqual([`${PAGES}#7`, `${SITE}#12`])
    expect(named({ text: "" })).toEqual([`${SITE}#7`])
  })
})

describe("comparing two versions", () => {
  it("lists what differs and nothing else", () => {
    const a = `<h1>Links for your AI</h1><p>From 49 EUR</p><video></video><img src="a.png"><a href="/buy">Buy</a>`
    expect(compareVersions(a, a)).toEqual([])
    const lines = compareVersions(a, `<h1>Connectors</h1><p>From 59 EUR</p><img src="a.png"><a href="/call">Buy</a><script>const x = "<h2>no</h2>"</script>`)
    expect(lines).toEqual([
      "Headings only in the approved version: Links for your AI", "Headings only in this one: Connectors",
      expect.stringMatching(/^Words: \d+ in the approved version, \d+ in this one$/),
      "Animations: 1 in the approved version, 0 in this one",
      "Prices only in the approved version: 49 EUR", "Prices only in this one: 59 EUR",
      "Links only in the approved version: /buy", "Links only in this one: /call",
    ])
  })
})

describe("the counts", () => {
  it("count each stopped version once, and the ones the owner calls needless", async () => {
    await merge()
    await merge()
    const from = Date.now() - 60_000
    expect(publishStopCounts(db, dir, from, Date.now() + 1000)).toEqual({ stopped: 1, forNothing: 0 })
    decideCard(dir, pending()[0].id, "yes", { note: "For nothing.", now: Date.now() })
    expect(publishStopCounts(db, dir, from, Date.now() + 1000)).toEqual({ stopped: 1, forNothing: 1 })
    expect(publishStopCounts(db, dir, 0, from)).toEqual({ stopped: 0, forNothing: 0 })
  })
})

describe("\"Resumed from\" on the task page", () => {
  it("is the last approved version, else the last one shown, else nothing", () => {
    expect(resumedFrom(store.of([DRAFT.work]))).toBeNull()
    store.shown({ ...DRAFT, maker: "designer", at: at("2026-12-11T18:46:00Z") })
    expect(resumedFrom(store.of([DRAFT.work]))!.text).toBe("shown 11 Dec, no answer yet")
    approve(DRAFT)
    store.shown({ ...DRAFT, hash: FILE, maker: "designer", at: at("2026-12-13T10:00:00Z") })
    const from = resumedFrom(store.of([DRAFT.work]))!
    expect(from.text).toBe("version 7777777777, approved 12 Dec")
    expect(from.versions.map((v) => v.text)).toEqual([
      "Version ffffffffff, shown 13 Dec, no answer yet", "Version 7777777777, approved 12 Dec: \"yes, this one\" (telegram, run t1)",
    ])
  })
})
