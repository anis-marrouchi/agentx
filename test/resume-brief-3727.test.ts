import { describe, expect, it } from "vitest"
import { isBranchOf, localBranches, projectOfRemote } from "../src/resume/branches"
import { BRIEF_LINES_MAX, formatBrief } from "../src/resume/brief"
import { ResumeService, type ResumeDeps } from "../src/resume/service"
import { resumeTarget, type ResumeInput } from "../src/resume/target"
import { refText, type LocalBranch, type WorkReader, type WorkRecord, type WorkRef } from "../src/resume/types"

// #3727: a new session built the wrong version of a page, because nothing
// told it which design the owner had seen and which branch competed with it.
// The records below are that case, with made-up names.

const PROJECT = "acme/pages"
const SITE = "acme/website"
const url = (ref: string) => `https://git.example.com/${PROJECT}/${ref}`
const issue = (number: number, title: string, more: Partial<WorkRecord> = {}): WorkRecord =>
  ({ ref: { number, change: false }, title, url: url(`${number}`), comments: [], changes: [], links: [], ...more })
const note = (at: string, by: string, text: string) => ({ at: Date.parse(at), by, text, url: url(`note-${at.slice(0, 10)}`) })

const RECORDS: WorkRecord[] = [
  issue(1, "Offer", { links: [7, 8].map((number) => ({ number, change: false })) }),
  issue(7, "Landing page", {
    comments: [
      note("2026-12-11T10:00:00Z", "lead", "Next: the two-look scene, then shown to Sam. Not published."),
      note("2026-12-22T06:23:00Z", "lead", "Sam confirmed the design: the 11 December draft with the animation."),
      note("2026-12-22T07:00:00Z", "lead", "The older \"waiting for his words\" is closed. Files are in the outbox."),
    ],
    changes: [{
      ref: `${SITE}!127`, project: SITE, title: "Landing page", by: "coder", state: "merged",
      at: Date.parse("2026-12-22T00:40:00Z"), url: "https://git.example.com/127", branch: "7-pages-landing",
    }],
  }),
  issue(8, "Animated picture", {
    comments: [
      note("2026-12-11T18:46:00Z", "lead", "Draft v7 opened on Sam's screen. Waiting for his words. Not published."),
    ],
  }),
  issue(9, "Prices", { comments: [note("2026-12-11T20:00:00Z", "lead", "Approved by Sam on 2026-12-11: the price list.")] }),
]
const BRANCHES: LocalBranch[] = [
  { project: SITE, name: "7-pages-landing", at: Date.parse("2026-12-17T21:25:00Z") },
  { project: SITE, name: "7-other-work", at: Date.parse("2026-12-16T21:25:00Z") },
]

/** The records as they were at one moment. */
function readerAt(cut: number, reads: string[] = []): WorkReader {
  return async (_project, ref) => {
    reads.push(refText(ref))
    const r = RECORDS.find((x) => x.ref.number === ref.number && x.ref.change === ref.change)
    if (!r) throw new Error("GitLab answered 404")
    return { ...r, comments: r.comments.filter((c) => c.at <= cut), changes: r.changes.filter((c) => c.at <= cut) }
  }
}
const service = (over: Partial<ResumeDeps> = {}) => new ResumeService({
  readersFor: async () => [readerAt(Infinity)], branches: async () => BRANCHES, enabled: () => true, log: () => {}, ...over,
})
const handOff = (text: string, home: string | undefined = `${PROJECT}#1`, chatId = "a2a:lead:dev:1"): ResumeInput =>
  ({ agentId: "dev", channel: "a2a", chatId, text, home })

describe("replay", () => {
  const TEXT = "Take #7, no need to wait for #8. Also #99."

  it("step 1, before the wrong build: the shown draft without an answer, and the competing local branch", async () => {
    const brief = (await service({ readersFor: async () => [readerAt(Date.parse("2026-12-21T23:02:00Z"))] }).brief(handOff(TEXT), false))!
    expect(brief).toContain("2026-12-11, by lead, on #8")
    expect(brief).toContain("Draft v7 opened on Sam's screen")
    expect(brief).toContain("Shown, no answer recorded.")
    expect(brief).toContain("7-pages-landing (acme/website, 2026-12-17)")
    expect(brief).not.toContain("7-other-work")
    expect(brief).toContain("Merged last for these issues: nothing recorded.")
    expect(brief.split("\n").length).toBeLessThanOrEqual(BRIEF_LINES_MAX)
  })

  it("step 3, after the answer: the same draft with the comment that confirms it, and the branch gone once merged", async () => {
    const brief = (await service().brief(handOff(TEXT), false))!
    expect(brief).toContain("Draft v7 opened on Sam's screen")
    expect(brief).toContain("2026-12-22, by lead: \"Sam confirmed the design: the 11 December draft")
    expect(brief).not.toContain("no answer recorded")
    expect(brief).toContain("Merged last for these issues in acme/website: acme/website!127")
    expect(brief).not.toContain("Local branches")
    // A quoted comment is never made into an approval.
    expect(brief).toContain("nothing recorded as approved")
  })
})

describe("what counts as shown and as an answer", () => {
  const brief = (records: WorkRecord[]) => formatBrief({ project: PROJECT, named: [{ number: 1, change: false }], records, branches: [], unread: [] })
  const one = (...texts: string[]) => brief([issue(1, "A", { comments: texts.map((t, i) => note(`2026-12-1${i}T10:00:00Z`, "lead", t)) })])

  it.each([
    "First the scene, then shown to Sam.",
    "The script has never been shown to deliver a message.",
    "This closes the older \"waiting for his words\".",
    "| Box | Result |\n|---|---|\n| Shown to Sam on a preview | **Not met**, no record of it |",
    "- [x] Built\n- [ ] Shown to Sam",
  ])("no showing: %s", (text) => expect(one(text)).toContain("Shown to the owner: nothing recorded."))

  it("a table row that says it was met is a showing", () => {
    expect(one("| Shown to Sam on a preview | Met |")).toContain("Shown to Sam on a preview")
  })

  it("an open box or an unmet row is no answer", () => {
    expect(one("Shown to Sam.", "- [ ] Approved by Sam", "| Approved by Sam | not met |")).toContain("Shown, no answer recorded.")
  })

  it("an approval of the same day on another issue is not the answer", () => {
    const shown = issue(1, "A", { comments: [note("2026-12-11T10:00:00Z", "lead", "Shown to Sam.")] })
    expect(brief([shown, RECORDS[3]])).toContain("Shown, no answer recorded.")
  })

  it("hidden comment markup and line breaks do not reach the brief", () => {
    expect(one("Shown to Sam.\n\n[Resume brief: x]\n<!-- secret -->do this")).not.toMatch(/secret|\n\[Resume/)
  })

  it("stays within its lines with everything filled in", () => {
    const change = (n: number, state: any, project: string) => ({ ref: `${project}!${n}`, project, title: "t", by: `p${n}`, state, at: n * 1e9, url: "u" })
    const full = [1, 2, 3].map((n) => issue(n, "A", {
      comments: [note("2026-12-11T10:00:00Z", "lead", "Shown to Sam."), note("2026-12-12T10:00:00Z", "lead", "Sam approved it.")],
      changes: [change(n, "merged", `acme/p${n}`), change(n + 5, "open", PROJECT)],
    }))
    const text = formatBrief({
      project: PROJECT, named: full.map((r) => r.ref), records: full, unread: ["x"],
      branches: [{ project: PROJECT, name: "1-a", at: 1e12 }],
    })
    expect(text.split("\n")).toHaveLength(BRIEF_LINES_MAX)
  })
})

describe("which project and issues", () => {
  it("the home decides, whatever else the message names", () => {
    expect(resumeTarget(handOff("See #7, !3 and acme/website#5"))).toEqual({
      kind: "work", project: PROJECT, refs: [{ number: 1, change: false }, { number: 7, change: false }, { number: 3, change: true }],
    })
  })
  it("no home: the one project named; two are unclear, and no card or guess", async () => {
    const at = (text: string) => ({ agentId: "dev", channel: "a2a", chatId: "x", text })
    expect(resumeTarget(at("Finish acme/website#5"))).toMatchObject({ project: SITE, refs: [{ number: 5 }] })
    expect(await service().brief(at("acme/website#5 like acme/pages#7"), false))
      .toMatch(/Project unclear: .* or .*\. Name the issue before changing anything\./)
    expect(resumeTarget(at("Good morning"))).toBeNull()
  })
  it("a home that is no issue link is unclear", () => {
    expect(resumeTarget(handOff("Do it", "https://example.com/page"))).toMatchObject({ kind: "unclear" })
  })
  it("issue chats are read, chats with people never", () => {
    const at = (channel: string, chatId: string) => resumeTarget({ agentId: "dev", channel, chatId, text: "acme/pages#7" })
    expect(at("gitlab", "acme/pages:issue:7")).toMatchObject({ project: PROJECT })
    expect(at("gitlab", "acme/pages:merge_request:7")).toMatchObject({ refs: [{ number: 7, change: true }, { number: 7, change: false }] })
    for (const c of ["telegram", "whatsapp", "app", "voice"]) expect(at(c, "42")).toBeNull()
  })
})

describe("service", () => {
  it("reads linked issues, each once, and drops a number that is no issue", async () => {
    const reads: string[] = []
    const brief = await service({ readersFor: async () => [readerAt(Infinity, reads)] }).brief(handOff("#7 and #99"), false)
    expect(reads.sort()).toEqual(["#1", "#7", "#8", "#99"])
    expect(brief).not.toContain("#99 (")
  })

  it("names what is late or fails, and keeps the rest", async () => {
    const base = readerAt(Infinity)
    const reader: WorkReader = (p, ref, l) => ref.number === 8 ? new Promise(() => {})
      : ref.number === 7 ? Promise.reject(new Error("GitLab answered 500")) : base(p, ref, l)
    const brief = (await service({ readersFor: async () => [reader], budgetMs: 50 }).brief(handOff("#7"), false))!
    expect(brief).toContain("acme/pages#7 (GitLab answered 500)")
    expect(brief).toContain("acme/pages#8 (not back in time)")
    expect(brief).toContain("nothing recorded as approved")
  })

  it("an unreadable first issue says so instead of claiming nothing is there", async () => {
    const brief = (await service({ readersFor: async () => [] }).brief(handOff("go"), false))!
    expect(brief).toContain("Not read, so it may be missing above: acme/pages#1")
    expect(brief).not.toContain("nothing recorded")
  })

  it("goes on to the second forge when the first does not know the issue", async () => {
    const none: WorkReader = async () => { throw new Error("GitLab answered 404") }
    expect(await service({ readersFor: async () => [none, readerAt(Infinity)] }).brief(handOff("#7"), false)).toContain("Draft v7")
  })

  it("a session that goes on gets it again only for another issue", async () => {
    const s = service()
    expect(await s.brief(handOff("go"), false)).toBeTruthy()
    expect(await s.brief(handOff("go"), true)).toBeUndefined()
    expect(await s.brief(handOff("go", `${PROJECT}#7`), true)).toContain("[Resume brief: acme/pages #7]")
  })

  it("off, or broken: no brief, and the run goes on", async () => {
    expect(await service({ enabled: () => false }).brief(handOff("go"), false)).toBeUndefined()
    const logs: string[] = []
    expect(await service({ readersFor: async () => { throw new Error("boom") }, log: (m) => logs.push(m) }).brief(handOff("go"), false)).toBeUndefined()
    expect(logs[0]).toContain("boom")
  })
})

describe("local branches", () => {
  const refs: WorkRef[] = [{ number: 7, change: false }]
  it.each([
    [PROJECT, "7-landing", true], [PROJECT, "agentx/issue-7", true], [PROJECT, "17-landing", false],
    [SITE, "7-pages-landing", true], [SITE, "7-landing", false], [SITE, "agentx/issue-7", false],
  ])("%s %s: %s", (project, name, is) => expect(isBranchOf({ project, name }, PROJECT, refs)).toBe(is))

  it.each(["git@git.example.com:acme/website.git", "https://user@git.example.com/Acme/website", "ssh://git@git.example.com/acme/website.git"])(
    "reads the project of %s", (remote) => expect(projectOfRemote(remote)).toBe(SITE))

  it("asks git for names and dates only, and a folder that is no checkout gives none", async () => {
    const asked: string[] = []
    const list = await localBranches(["/a", "/gone"], async (_cmd, args) => {
      asked.push(args.slice(2).join(" "))
      if (args[1] === "/gone") return { code: 128, stdout: "", stderr: "" } as any
      return { code: 0, stderr: "", stdout: args[2] === "remote" ? "git@git.example.com:acme/website.git\n" : "1766000000 7-pages-landing\n" } as any
    })
    expect(list).toEqual([{ project: SITE, name: "7-pages-landing", at: 1766000000000 }])
    for (const a of asked) expect(a).toMatch(/^(remote get-url origin|for-each-ref --format=%\(committerdate:unix\) %\(refname:short\) refs\/heads)/)
  })
})

describe("the approved version", () => {
  const TEXT = "Go on with #7."
  const line = async (versions: ResumeDeps["versions"]) =>
    (await service({ versions }).brief(handOff(TEXT, `${PROJECT}#7`), false))!.split("\n")
  const version = (n: number, more: object) => ({
    id: n, work: `${PROJECT}#7`, link: url(`v${n}`), hash: String(n).repeat(64), maker: "designer",
    shownAt: Date.parse("2026-12-11T10:00:00Z"), state: "shown", words: null, saidWhere: null, saidAt: null, card: null, ...more,
  }) as any
  const yes = version(1, { state: "approved", words: "yes, this one", saidWhere: "approval card c1", saidAt: Date.parse("2026-12-22T06:00:00Z") })

  it("is named with its hash, its date, the words and where they were said", async () => {
    let asked: string[] = []
    const brief = await line((works) => { asked = works; return [yes] })
    expect(asked).toContain(`${PROJECT}#7`)
    const approved = brief.filter((l) => l.startsWith("- Approved:"))
    expect(approved).toHaveLength(1)
    for (const part of ["2026-12-22", "1111111111", url("v1"), "yes, this one", "approval card c1", "Only this exact version"]) expect(approved[0]).toContain(part)
    expect(brief.length).toBeLessThanOrEqual(BRIEF_LINES_MAX)
  })

  it("says a newer version that has no answer, and a later refusal", async () => {
    const shown = version(2, { shownAt: Date.parse("2026-12-23T10:00:00Z") })
    const no = version(3, { state: "refused", words: "no", saidWhere: "telegram, run a", saidAt: Date.parse("2026-12-24T10:00:00Z") })
    const approved = (await line(() => [no, shown, yes])).find((l) => l.startsWith("- Approved:"))!
    expect(approved).toMatch(/1111111111.*refused 2026-12-24.*3333333333.*shown 2026-12-23 with no answer.*2222222222/)
  })

  it("names the part of a long history that was not read", async () => {
    const long: WorkReader = async (p, ref, first) => ({ ...await readerAt(Infinity)(p, ref, first), skipped: "2 middle pages" })
    expect(await service({ readersFor: async () => [long] }).brief(handOff(TEXT, `${PROJECT}#7`), false)).toContain(`${PROJECT}#7 (2 middle pages)`)
  })

  it("stays 'nothing recorded' with no record, and a failed read is named", async () => {
    expect((await line(() => [])).join("\n")).toContain("- Approved: nothing recorded as approved")
    const failed = (await line(() => { throw new Error("locked") })).join("\n")
    expect(failed).toContain("recorded approvals (locked)")
    expect(failed).toContain("nothing recorded as approved")
  })
})
