import { describe, expect, it } from "vitest"
import { SIM_DEFAULT_MODEL, SimBackend, runLineText } from "../docs/.vitepress/theme/sim/app/backend"
import { SEED_MODELS } from "../src/agents/conventions/seed-models"
import type { SimSeed } from "../docs/.vitepress/theme/sim/types"

const seed = (): SimSeed => ({
  agents: [{ id: "coder", name: "Coder", role: "Fixes code" }, { id: "devops", name: "DevOps" }],
  threads: [{ id: "t-devops", agent: "devops", messages: [{ role: "user", text: "Ready?" }, { role: "assistant", text: "Yes." }] }],
  waiting: [{ key: "card:pub", agent: "devops", question: "Publish it?" }],
})
const get = (b: SimBackend, path: string) => b.handle("GET", new URL(path, "http://x"), undefined)
const post = (b: SimBackend, path: string, body: unknown) => b.handle("POST", new URL(path, "http://x"), body)
const noWait = () => Promise.resolve()

describe("desktop simulator fake backend (#2639)", () => {
  it("answers the Hub shell's reads from the seed", () => {
    const b = new SimBackend(seed())
    expect((get(b, "/api/agents").json as { id: string }[]).map((a) => a.id)).toEqual(["coder", "devops"])
    const rows = (get(b, "/api/admin/hub/agents?dayStart=0").json as { rows: { id: string; state: string; asks?: unknown[] }[] }).rows
    expect(rows.find((r) => r.id === "devops")).toMatchObject({ state: "needs", asks: [{ key: "card:pub" }] })
    expect(get(b, "/api/admin/approvals").json).toMatchObject({ desk: { count: 1, items: [{ key: "card:pub", title: "Publish it?", agent: "DevOps" }] } })
    expect(get(b, "/api/assistant/threads?agent=devops").json).toEqual({ threads: [{ id: "t-devops" }] })
    expect(get(b, "/api/assistant/thread?id=t-devops").json).toMatchObject({ node: "sim", messages: [{ role: "user" }, { role: "assistant", status: "done" }] })
  })

  it("a send waits for the scenario's reply, which streams and ends the run", async () => {
    const b = new SimBackend(seed())
    const { threadId } = post(b, "/api/assistant", { agentId: "coder", message: "Fix it" }).json as { threadId: string }
    const t = get(b, "/api/assistant/thread?id=" + threadId).json as { messages: { status: string; taskId: string | null }[] }
    const pending = t.messages[1]
    expect(pending.status).toBe("pending")
    const words: string[] = []
    let ended = false
    b.listen(pending.taskId!, { chunk: (w) => words.push(w), end: () => { ended = true } })
    await b.push({ kind: "reply", thread: threadId, text: "Fixed it now." }, noWait)
    expect(words.join("")).toBe("Fixed it now.")
    expect(ended).toBe(true)
    expect(get(b, "/api/assistant/thread?id=" + threadId).json).toMatchObject({ messages: [{}, { status: "done", content: "Fixed it now." }] })
  })

  it("an answer takes the question off the list and tells the app", () => {
    const b = new SimBackend(seed())
    let changes = 0
    b.onChange(() => changes++)
    post(b, "/api/admin/wall/decide", { key: "card:pub", action: "yes" })
    expect(get(b, "/api/admin/approvals").json).toMatchObject({ desk: { count: 0, items: [] } })
    expect(changes).toBe(1)
  })

  it("a reply to an agent with no chat yet starts one", async () => {
    const b = new SimBackend(seed())
    await b.push({ kind: "reply", thread: "coder", text: "Hello." }, noWait)
    expect(get(b, "/api/assistant/threads?agent=coder").json).toEqual({ threads: [{ id: "t-coder" }] })
  })

  it("a path no module knows answers 404 and is noted, never \"not in this demo\" (#2665)", () => {
    const b = new SimBackend(seed())
    const r = get(b, "/api/no/such/path")
    expect(r.status).toBe(404)
    expect(JSON.stringify(r.json)).not.toMatch(/demo/i)
    expect(b.misses).toEqual(["GET /api/no/such/path"])
  })

  it("opens on a computer in use: past requests, a waiting question, the side pages (#2665)", () => {
    const b = new SimBackend({ agents: seed().agents })
    const wall = get(b, "/api/admin/wall").json as { posts: { id: string }[]; projects: unknown[] }
    expect(wall.posts.length).toBeGreaterThanOrEqual(5)
    expect(wall.projects.length).toBeGreaterThan(0)
    expect((get(b, "/api/admin/approvals").json as { desk: { count: number } }).desk.count).toBe(1)
    const live = get(b, "/api/live").json as { nodes: { crons: unknown[]; routines: unknown[] }[] }
    expect(live.nodes[0].crons.length).toBeGreaterThan(0)
    // An example's own waiting question replaces the base one.
    expect((get(new SimBackend(seed()), "/api/admin/approvals").json as { desk: { count: number } }).desk.count).toBe(1)
    expect(b.misses).toEqual([])
  })

  it("answers every GET the Hub makes, so no page shows an error (#2665)", async () => {
    const { readFileSync, readdirSync, statSync } = await import("node:fs")
    const { join } = await import("node:path")
    const files: string[] = []
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(f) && !/\.test\./.test(f) && files.push(p) } }
    walk("src/hub")
    const paths = new Set<string>()
    for (const f of files) for (const m of readFileSync(f, "utf8").matchAll(/["`](\/api\/[a-zA-Z0-9_/\-]+)/g)) paths.add(m[1])
    // Streams, uploads, voice and write-only endpoints are not GET pages;
    // wall/settings/*, wall/live/cli and wall/budget take saves only; task/artifact is a file link, not a read.
    const skip = /\/wall\/settings\/|\/wall\/live\/cli$|\/wall\/budget$|\/task\/artifact$|stream|ticket|upload|voice|\/decide$|\/comment$|\/diff-comments$|\/post$|\/call$|\/close$|\/handoff$|\/run$|\/test$|\/access$|\/hold$|\/restart$|\/action$|^\/api\/assistant$|\/project$|qr$|\/$/
    const b = new SimBackend({ agents: seed().agents })
    const failed: string[] = []
    for (const p of [...paths].filter((x) => !skip.test(x))) {
      const r = get(b, p + "?agent=coder&node=sim&id=coder")
      if (r.status === 404 && b.misses.length) { failed.push(p); b.misses.length = 0 }
    }
    expect(failed).toEqual([])
  })

  it("shows a current model, from the pickers' own list (review C2)", () => {
    const agents = get(new SimBackend(seed()), "/api/agents").json as { model: string; tier: string }[]
    expect(agents[0]).toEqual(expect.objectContaining({ tier: "claude-code", model: SIM_DEFAULT_MODEL }))
    expect(SEED_MODELS["claude-code"].map((m) => m.id)).toContain(SIM_DEFAULT_MODEL)
    expect(SIM_DEFAULT_MODEL).not.toMatch(/-4-/)
  })

  it("waits seed.loadMs on the first read of a page only, so the skeletons show (review C3)", () => {
    const b = new SimBackend({ ...seed(), loadMs: 700 })
    const u = new URL("http://x/api/admin/wall?peer=fleet")
    expect(b.delayFor(u)).toBe(700)
    expect(b.delayFor(u)).toBe(60)
    expect(new SimBackend(seed()).delayFor(u)).toBe(60)
  })

  it("a request shows on the feed, its run streams tool calls, ticks the plan and ends it Done (review C3)", async () => {
    const b = new SimBackend(seed())
    await b.push({ kind: "request", request: { id: "req-1", headline: "Fix the button", agent: "coder", plan: [{ name: "Find it" }, { name: "Fix it" }] } }, noWait)
    expect((get(b, "/api/admin/wall?peer=fleet&days=7&quick=1").json as { posts: unknown[] }).posts[0]).toMatchObject({ id: "req-1", state: "in_progress", owner: "coder" })

    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let calls = 0
    const wait = () => (++calls === 3 ? gate : Promise.resolve())
    await b.push({ kind: "run", request: "req-1", lines: [{ plan: 0, state: "done" }, { tool: "Read", input: "{}", result: "a\nb" }, "Fixed."], result: "Works now.", await: false }, wait)
    // Held after the tool call, before its result: the run is live.
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
    const mid = get(b, "/api/admin/wall/thread?id=req-1").json as { post: { lastRun: { taskId: string } }; events: { kind: string; status: string }[]; plan: { state: string }[] }
    const taskId = mid.post.lastRun.taskId
    expect(mid.events.at(-1)).toMatchObject({ kind: "run", status: "in-flight", ref: taskId })
    expect(mid.plan.map((s) => s.state)).toEqual(["done", "pending"])
    const live = get(b, "/api/live?quick=1").json as { nodes: { agents: { id: string; runningTasks: { id: string; chatId: string }[] }[] }[] }
    expect(live.nodes[0].agents.find((a) => a.id === "coder")?.runningTasks).toEqual([expect.objectContaining({ id: taskId, chatId: "req-1" })])

    const out: string[] = []
    let ended = false
    const l = b.listen(taskId, { chunk: (t) => out.push(t), end: () => { ended = true } })
    expect(l.initial).toBe("→ Read({})\n")
    expect(l.message).toBe("Fix the button")
    release()
    for (let i = 0; i < 20 && !ended; i++) await new Promise((r) => setTimeout(r, 0))
    expect(ended).toBe(true)
    expect(out.join("")).toBe("← a b\nFixed.\n")
    const end = get(b, "/api/admin/wall/thread?id=req-1").json as { post: { state: string; result: { text: string } }; events: { status: string }[]; plan: { state: string }[] }
    expect(end.post).toMatchObject({ state: "done", result: { text: "Works now." } })
    expect(end.events.at(-1)?.status).toBe("ok")
    expect(end.plan.map((s) => s.state)).toEqual(["done", "done"])
    expect(get(b, "/api/task/history?task=" + taskId).json).toMatchObject({ ok: true, transcript: "→ Read({})\n← a b\nFixed.\n" })
  })

  it("a run line reads as the daemon's stream writes it", () => {
    expect(runLineText("Hello")).toEqual(["Hello\n"])
    expect(runLineText({ thought: "Hm\nyes" })).toEqual(["💭 Hm yes\n"])
    expect(runLineText({ tool: "Bash", input: "{\"command\":\"ls\"}" })).toEqual(["→ Bash({\"command\":\"ls\"})\n"])
  })
})

describe("desktop simulator fake backend: Settings and Telegram (#2664)", () => {
  const S = "/api/admin/wall/settings"
  type State = { agents: { id: string }[]; telegram: { enabled: boolean; accounts: { id: string; agentBinding: string; botTokenRef: string }[] } }

  it("Settings reads answer: state, org, tokens, the file, and this computer answers", () => {
    const b = new SimBackend(seed())
    const st = get(b, "/api/admin/state").json as State
    expect(st.agents.map((a) => a.id)).toEqual(["coder", "devops"])
    expect(st.telegram).toEqual({ enabled: false, accounts: [], policyAllowFrom: [] })
    expect(get(b, "/api/admin/org").status).toBe(200)
    // Tokens come from the seed modules (#2665): a computer in use has some.
    expect((get(b, "/api/admin/tokens").json as unknown[]).length).toBeGreaterThan(0)
    expect(JSON.parse((get(b, "/api/admin/config/hidden").json as { raw: string }).raw)).toMatchObject({ agents: { coder: { name: "Coder" } } })
    expect(get(b, "/api/live?quick=1").json).toMatchObject({ nodes: [{ name: "This computer", reachable: true }] })
    expect(b.misses).toEqual([])
  })

  it("adding a Telegram account works as the daemon's: connector on, token as a ref, who may write kept (#2487 C1)", () => {
    const b = new SimBackend(seed())
    const r = post(b, S + "/channels/telegram", { id: "olive_support", agentBinding: "coder", botToken: "123456:DEMO-not-a-real-token-olive-support", allowFrom: ["@you"] })
    expect(r).toEqual({ status: 200, json: { summary: 'added telegram account "olive_support"', restartRequired: true, tokenEnv: "TG_OLIVE_SUPPORT_BOT_TOKEN", botUsername: "olive_support_bot" } })
    expect((get(b, "/api/admin/state").json as State).telegram).toEqual({ enabled: true, policyAllowFrom: [], accounts: [{ id: "olive_support", agentBinding: "coder", botTokenRef: "${TG_OLIVE_SUPPORT_BOT_TOKEN}", botUsername: "olive_support_bot", allowFrom: ["@you"] }] })
    const file = JSON.parse((get(b, "/api/admin/config/hidden").json as { raw: string }).raw)
    expect(file.channels.telegram.accounts.olive_support).toEqual({ token: "${TG_OLIVE_SUPPORT_BOT_TOKEN}", agentBinding: "coder", botUsername: "olive_support_bot", allowFrom: ["@you"] })
    expect(JSON.stringify(file)).not.toContain("DEMO-not-a-real-token")
    // The first bot waits for a restart; Restart when idle starts it.
    const blocked = () => get(b, S + "/channels/telegram/blocked?account=olive_support").json as { running: boolean }
    expect(blocked().running).toBe(false)
    expect(post(b, "/api/admin/wall/live/restart", {}).status).toBe(200)
    expect(blocked().running).toBe(true)
    expect((post(b, S + "/channels/telegram", { id: "sales", agentBinding: "coder", botTokenEnv: "TG_SALES" }).json as { restartRequired: boolean }).restartRequired).toBe(false)
  })

  it("refuses what the daemon refuses", () => {
    const b = new SimBackend(seed())
    expect(post(b, S + "/channels/telegram", { id: "", agentBinding: "coder", botTokenEnv: "X" }).status).toBe(400)
    expect(post(b, S + "/channels/telegram", { id: "s", agentBinding: "nobody", botTokenEnv: "TG_X" }).json).toEqual({ error: 'Unknown agent "nobody".' })
    expect(post(b, S + "/channels/telegram", { id: "s", agentBinding: "coder", botTokenEnv: "123:abc" }).status).toBe(400)
    post(b, S + "/channels/telegram", { id: "s", agentBinding: "coder", botTokenEnv: "TG_X" })
    expect(post(b, S + "/channels/telegram", { id: "s", agentBinding: "coder", botTokenEnv: "TG_X" }).json).toEqual({ error: 'Telegram account "s" already exists.' })
  })

  it("saving agentx.json keeps its allow list, with a backup path", () => {
    const b = new SimBackend(seed())
    post(b, S + "/channels/telegram", { id: "support", agentBinding: "coder", botTokenEnv: "TG_SUPPORT_BOT_TOKEN" })
    const raw = (get(b, "/api/admin/config/hidden").json as { raw: string }).raw
    const edited = raw.replace('"group": "mention-required"', '"group": "mention-required",\n        "allowFrom": ["@you"]')
    expect(edited).not.toBe(raw)
    const r = post(b, S + "/config/raw", { raw: edited })
    expect(r.status).toBe(200)
    expect((r.json as { backupPath: string }).backupPath).toMatch(/agentx\.json\.bak\.\d+$/)
    expect(b.telegram?.policy?.allowFrom).toEqual(["@you"])
    expect((get(b, "/api/admin/config/hidden").json as { raw: string }).raw).toBe(edited)
    expect(post(b, S + "/config/raw", { raw: "{ nope" }).status).toBe(400)
  })

  it("a request from a chat says who asked and which chat", async () => {
    const b = new SimBackend(seed())
    await b.push({ kind: "request", request: { id: "req-tg", headline: "Fixed?", agent: "coder", askedBy: "@you", chat: { channel: "telegram", chatId: "5550001" } } }, noWait)
    const t = get(b, "/api/admin/wall/thread?id=req-tg").json as { post: { askedBy: string; group: unknown }; events: { who: string }[] }
    expect(t.post).toMatchObject({ askedBy: "@you", group: { channel: "telegram", chatId: "5550001" } })
    expect(t.events[0].who).toBe("@you")
  })
})
