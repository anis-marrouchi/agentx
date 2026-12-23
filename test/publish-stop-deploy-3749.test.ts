import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type Database from "better-sqlite3"
import { execFileSync } from "child_process"
import { createHash } from "crypto"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "fs"
import { homedir, tmpdir } from "os"
import { join } from "path"
import { decideCard, DEFAULT_CARD_SETTINGS, listCards } from "../src/approvals/cards"
import { precedentsConfigSchema } from "../src/daemon/config"
import { createPublishStop } from "../src/daemon/publish-stop-wiring"
import { gateEventsSince, recordGateEvent } from "../src/gates/events"
import { closeDb, openDb } from "../src/storage/sqlite"
import { WorkVersionStore } from "../src/precedents/work-versions"
import { readPublishes, type DeployCommand } from "../src/publish-stop/command"
import { PUBLISH_STOP_GATE } from "../src/publish-stop/service"

// #3749: files sent live from a folder, with real git folders and a made-up forge.

const SITE = "acme/website"
const DEPLOY = "rsync -a site/ web@example.com:/var/www"
const RULES = ["rsync", "vercel --prod", "./deploy.sh", "ssh prod"]
const SHOWN = { work: `${SITE}#7`, link: "https://example.com/draft", hash: "7".repeat(64) }

let root: string
let repo: string
let db: Database.Database
let store: WorkVersionStore
let mrs: any[]
let github: boolean
let asked: string[]

const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: "pipe" }).trim()
const head = () => git("rev-parse", "HEAD")
const commit = (text: string, message: string) => {
  writeFileSync(join(repo, "site/index.html"), text)
  git("add", "-A")
  git("commit", "-qm", message)
  return head()
}
/** The remote branch, as a fetch would leave it. */
const pushed = () => git("update-ref", "refs/remotes/origin/main", "HEAD")

beforeEach(() => {
  closeDb()
  root = realpathSync(mkdtempSync(join(tmpdir(), "agentx-deploy-")))
  repo = join(root, "repo")
  mkdirSync(join(repo, "site"), { recursive: true })
  execFileSync("git", ["init", "-q", "-b", "main", repo])
  git("remote", "add", "origin", `git@git.example.com:${SITE}.git`)
  db = openDb({ path: join(root, "db.sqlite") })!
  store = new WorkVersionStore(db)
  mrs = []
  asked = []
  github = false
  commit("one", "First page")
  pushed()
})
afterEach(() => {
  closeDb()
  rmSync(root, { recursive: true, force: true })
})

const mr = (over: object = {}) => ({
  iid: 5, references: { full: `${SITE}!5` }, title: "Landing page", description: "Closes #7", source_branch: "work", sha: "b".repeat(40),
  state: "opened", merge_commit_sha: null, squash_commit_sha: null, web_url: "https://git.example.com/5", target_branch: "main", ...over,
})
const answer = (path: string): unknown => {
  if (/\/commits\/\w+\/merge_requests/.test(path)) return mrs
  const one = /merge_requests\/(\d+)$/.exec(path)
  if (one) return mrs.find((m) => m.iid === Number(one[1]))
  if (/\/(?:diffs|notes|links|related_merge_requests|closes_issues)\b/.test(path)) return []
  if (/\/issues\/7$/.test(path)) return { iid: 7, title: "Landing page", web_url: "https://git.example.com/issues/7" }
  return { default_branch: "main" }
}
const pr = () => ({
  number: 5, state: "closed", merged_at: "2026-12-12T10:00:00Z", merge_commit_sha: head(), title: "Landing page", body: "Closes #7",
  html_url: "https://github.com/5", head: { sha: "b".repeat(40), ref: "work" }, base: { ref: "main", repo: { default_branch: "main" } },
})
const githubAnswer = (path: string): unknown =>
  /\/commits\/\w+\/pulls/.test(path) ? [pr()] : /\/pulls\/5$/.test(path) ? pr()
    : /\/issues\/\d+$/.test(path) ? { number: 7, title: "Landing page", html_url: "https://github.com/7", user: {} } : /\/(?:comments|timeline|files|reviews)/.test(path) ? [] : { default_branch: "main" }

const check = (command = DEPLOY, dir = repo, publishStop: any[] = [{ project: SITE, deploy: RULES }]) => createPublishStop({
  root, githubToken: async () => "t", versions: () => store, log: () => {}, record: (e) => recordGateEvent(e, db),
  config: () => ({ precedents: { publishStop }, approvals: DEFAULT_CARD_SETTINGS, channels: { gitlab: { host: "https://git.example.com", token: "t" } }, agents: {} }) as any,
  fetchImpl: (async (url: any) => {
    asked.push(String(url))
    const { pathname } = new URL(String(url))
    return new Response(JSON.stringify(github ? githubAnswer(pathname) : answer(pathname)))
  }) as typeof fetch,
}).check(command, dir, "coder")
const pending = () => listCards(root, "pending")
const events = () => gateEventsSince(db, PUBLISH_STOP_GATE, 0)
const shown = () => store.shown({ ...SHOWN, maker: "designer", at: Date.parse("2026-12-11T10:00:00Z") })
const approve = (hash: string) => store.answer({ ...SHOWN, hash, maker: "designer", approved: true, words: "yes, this one", saidWhere: "telegram, run t1", saidAt: Date.parse("2026-12-12T09:00:00Z") })

describe("a listed deploy command", () => {
  it("is refused like a merge while a version waits, with one card, and passes on a yes", async () => {
    mrs = [mr({ sha: head() })]
    shown()
    const said = (await check())!
    expect(said).toMatch(/^\[agentx publish-stop\] Not published: the owner was shown another version/)
    expect(await check()).toContain(pending()[0].id)
    expect(pending()).toHaveLength(1)
    expect(pending()[0]).toMatchObject({ version: { hash: head() }, origin: { publish: `${SITE}!5` } })
    decideCard(root, pending()[0].id, "yes", { now: Date.now() })
    expect(await check()).toBeNull()
    expect(events()[0]).toMatchObject({ outcome: "allow" })
  })

  it.each(["merge_commit_sha", "squash_commit_sha"])("counts the yes on the merge request once it is merged (%s)", async (field) => {
    approve("b".repeat(40))
    mrs = [mr({ iid: 4 }), mr({ state: "merged", [field]: head() })]
    expect(await check()).toBeNull()
    // The same commit in an open merge request is not the approved version.
    mrs = [mr()]
    expect(await check()).toContain("not the version the owner approved")
  })

  it("counts it on GitHub too", async () => {
    git("remote", "set-url", "origin", `https://github.com/${SITE}.git`)
    github = true
    approve("b".repeat(40))
    expect(await check()).toBeNull()
    expect(events()).toMatchObject([{ outcome: "allow", ref: `${SITE}#5@${head().slice(0, 10)}` }])
  })

  it("passes when nothing was ever shown", async () => {
    mrs = [mr()]
    expect(await check()).toBeNull()
    expect(events()).toMatchObject([{ outcome: "allow" }])
  })

  it("reads the work from the commit messages when no merge request made it", async () => {
    commit("two", "New page\n\nFor #7")
    shown()
    expect(await check()).toContain("shown another version")
    // Not on the forge yet, so it is not asked for.
    expect(asked.some((u) => u.includes("/commits/"))).toBe(false)
    commit("three", "Newer page")
    pushed()
    expect(await check()).toContain("Way out: add a commit whose message names the issue")
    git("commit", "-qm", "For #9", "--allow-empty")
    expect(await check()).toBeNull()
  })

  it("compares the content of the files it changed, and only those", async () => {
    const sha = (text: string) => createHash("sha256").update(text).digest("hex")
    writeFileSync(join(repo, "site/old.html"), "approved long ago")
    commit("two", "Older\n\nFor #7")
    pushed()
    commit("three", "Newer\n\nFor #7")
    approve(sha("approved long ago"))
    expect(await check()).toContain("not the version the owner approved")
    approve(sha("three"))
    expect(await check()).toBeNull()
  })
})

describe("what has no version to compare", () => {
  it.each(["site/index.html", "site/new.html"])("refuses a folder with changes that are not committed: %s", async (file) => {
    mrs = [mr()]
    writeFileSync(join(repo, file), "draft")
    expect(await check()).toContain("commit it first")
    expect(events()).toMatchObject([{ outcome: "refused", ref: SITE }])
    expect(pending()).toEqual([])
    git("add", "-A")
    git("commit", "-qm", "Page\n\nFor #7")
    expect(await check()).toBeNull()
  })

  it("leaves files alone that git ignores", async () => {
    writeFileSync(join(repo, ".gitignore"), "dist\n")
    commit("two", "Page\n\nFor #7")
    mkdirSync(join(repo, "dist"))
    writeFileSync(join(repo, "dist/a.js"), "built")
    expect(await check("rsync -a dist/ web@example.com:/var/www")).toBeNull()
  })

  it("refuses a deploy after other work in the same command", async () => {
    mrs = [mr()]
    for (const command of [`git pull && ${DEPLOY}`, `bash -c "npm run build; ${DEPLOY}"`, `git pull && bash -c '${DEPLOY}'`, "git clone x new && cd new && vercel --prod",
      `echo new > site/index.html && ${DEPLOY}`, `source build.sh && ${DEPLOY}`]) {
      expect(await check(command)).toContain("run the deploy as a command of its own")
    }
    expect(await check(`cd ${repo} && source .env && echo start 2>&1 && ${DEPLOY} && echo done`, root)).toBeNull()
  })

  it.each([
    ["on the server", "ssh prod 'cd app && git pull'"],
    ["from a folder that is no project", "cd / && vercel --prod"],
    ["from a folder only known when it runs", "cd $APP && vercel --prod"],
  ])("lets it run and logs it as unchecked: %s", async (_, command) => {
    expect(await check(command, root)).toBeNull()
    expect(events()).toMatchObject([{ outcome: "unchecked" }])
  })
})

describe("which commands and folders", () => {
  it("finds the folder among the words of the command, before the one it runs in", async () => {
    mrs = [mr()]
    writeFileSync(join(repo, "deploy.sh"), "rsync")
    for (const command of [`rsync -a ${repo}/site/ web@example.com:/var/www`, `vercel --prod --cwd=${repo}`, `${repo}/deploy.sh`]) {
      expect(await check(command, root)).toContain("commit it first")
    }
  })

  it("leaves a project alone that does not list the command", async () => {
    writeFileSync(join(repo, "site/new.html"), "draft")
    expect(await check(DEPLOY, repo, [SITE])).toBeNull()
    expect(await check(DEPLOY, repo, [{ project: SITE, deploy: ["vercel --prod"] }, { project: "acme/other", deploy: ["rsync"] }])).toBeNull()
    expect(events()).toEqual([])
    expect(asked).toEqual([])
  })

  const rulesOf = (command: string, rules = RULES) => (readPublishes(command, "/w", rules).commands as DeployCommand[]).flatMap((c) => c.rules)
  it.each([
    ["vercel --yes --prod", "vercel --prod"],
    ["npx --yes vercel@latest deploy --prod", "vercel --prod"],
    ["pnpm dlx vercel --prod --token $TOKEN", "vercel --prod"],
    ["bash ./deploy.sh", "./deploy.sh"],
    ["timeout 300 rsync -a a b", "rsync"],
    ["echo y | vercel --prod", "vercel --prod"],
  ])("matches %s", (command, rule) => expect(rulesOf(command)).toEqual([rule]))

  it.each(["vercel", "rsync --dry-run -a a b", "vercel --prod --help", 'echo "vercel --prod"', "grep rsync notes.md"])("does not match %s", (command) =>
    expect(readPublishes(command, "/w", RULES)).toEqual({ commands: [], unchecked: [] }))

  it("still counts a script that npm runs with --dry-run", () => {
    expect(rulesOf("npm run deploy --dry-run", ["npm run deploy"])).toEqual(["npm run deploy"])
  })

  it("reads ~ as the home folder", () => {
    expect(readPublishes("cd ~/app && rsync -a ~/site/ x:y", "/w", RULES).commands).toMatchObject([{ dir: join(homedir(), "app"), paths: expect.arrayContaining([join(homedir(), "site")]) }])
  })
})

describe("the setting", () => {
  const read = (publishStop: unknown) => precedentsConfigSchema.safeParse({ publishStop })
  it("takes a project, or a project with its deploy commands", () => {
    const list = [SITE, { project: SITE, deploy: ["rsync"] }]
    expect(read(list).data?.publishStop).toEqual(list)
    for (const wrong of [["website"], [{ project: "website" }], [{ project: SITE, deploy: [" "] }], [{ project: SITE, deploys: ["rsync"] }]]) {
      expect(read(wrong).success).toBe(false)
    }
  })

  it.each(["NODE_ENV=production npm run deploy", "cd site && npm run deploy", "sudo rsync", 'rsync -e "ssh -p 22"', "npm run deploy > log", "bash -c deploy", "vercel --prod --dry-run", 'vercel "'])(
    "refuses a deploy command that would never match, and says what to write: %s", (command) => {
      const issues = read([{ project: SITE, deploy: ["rsync", command] }]).error!.issues
      expect(issues).toMatchObject([{ path: ["publishStop", 0, "deploy", 1], message: expect.stringContaining("Write only the tool and its words") }])
      expect(issues[0].message).toContain(command)
    })

  it.each([...RULES, "npm run deploy", "npx vercel --prod", "vercel --token $TOKEN", "bash deploy.sh", "git push"])("takes %s", (command) =>
    expect(read([{ project: SITE, deploy: [command] }]).success).toBe(true))
})
