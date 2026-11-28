// The right column's Session tab (#2101 R15): every file the session's runs
// made, with the run that made each, and sent files through /app-files.
import { createServer, request, type Server } from "http"
import type { AddressInfo } from "net"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, describe, expect, it } from "vitest"
import { runFilesOf } from "../src/daemon/ui/pages/wall-files"
import { artifactHref, sessionFilesOf, sessionRunsOf, SESSION_RUNS_MAX, type SessionRun } from "../src/hub/shell/session-files"
import { SessionTab } from "../src/hub/shell/SessionTab"
import { proxyTaskArtifact } from "../src/daemon/task-artifact-proxy"
import { TooltipProvider } from "../src/hub/ui"

const run = (n: number, ask = `ask ${n}`): SessionRun => ({ task: `t${n}`, n, ask, running: false })
const edit = (p: string, a: string, b: string) => `→ Edit(${JSON.stringify({ file_path: p, old_string: a, new_string: b })})\n`
const write = (p: string, c: string) => `→ Write(${JSON.stringify({ file_path: p, content: c })})\n`
const read = (p: string) => `→ Read(${JSON.stringify({ file_path: p })})\n`
const sent = (f: string, mime = "image/png") => `<agentx-artifact>${JSON.stringify({ filename: f, mime })}</agentx-artifact>`

describe("sessionRunsOf", () => {
  it("keeps each run once, in session order, with its ask on one line", () => {
    const runs = sessionRunsOf([{
      turns: [
        { id: "t2", n: 2, message: "Fix the price\nAttached: a.png" },
        { id: "t1", n: 1, message: "Attached: x.pdf\nRead the brief" },
        { id: "t2", n: 2, message: "dup" },
        { id: "t3", n: 3, message: "Now", running: true },
      ],
    }])
    expect(runs).toEqual([
      { task: "t1", n: 1, ask: "Read the brief", running: false },
      { task: "t2", n: 2, ask: "Fix the price", running: false },
      { task: "t3", n: 3, ask: "Now", running: true },
    ])
  })

  it("keeps the newest SESSION_RUNS_MAX", () => {
    const turns = Array.from({ length: SESSION_RUNS_MAX + 5 }, (_, i) => ({ id: `t${i + 1}`, n: i + 1, message: "x" }))
    const runs = sessionRunsOf([{ turns }])
    expect(runs).toHaveLength(SESSION_RUNS_MAX)
    expect(runs[0].task).toBe("t6")
  })
})

describe("sessionFilesOf", () => {
  it("names the run that made each file, newest change first, and the other runs that touched it", () => {
    const all = sessionFilesOf([
      { run: run(1), files: runFilesOf(write("src/a.ts", "one") + read("README.md"), sent("out/chart.png")) },
      { run: run(2), files: runFilesOf(read("src/a.ts") + write("src/b.ts", "b"), "") },
      { run: run(3), files: runFilesOf(edit("src/a.ts", "one", "two"), sent("out/chart.png", "image/png") + sent("out/report.pdf", "application/pdf")) },
    ])
    expect(all.runs).toBe(3)
    expect(all.failed).toBe(0)
    expect(all.made.map((f) => f.path)).toEqual(["src/a.ts", "src/b.ts"])
    const a = all.made[0]
    expect(a.op).toBe("wrote")
    // Changers first (newest first), then readers.
    expect(a.by.map((b) => [b.task, b.op])).toEqual([["t3", "edited"], ["t1", "wrote"], ["t2", "read"]])
    expect(a.by[0].file.changes[0]).toEqual({ before: "one", after: "two", isNew: false })
    expect(all.made[1].by.map((b) => b.task)).toEqual(["t2"])
    expect(all.read.map((f) => f.path)).toEqual(["README.md"])
    // One per name, the newest run's; newest first.
    expect(all.sent.map((s) => [s.filename, s.task])).toEqual([["out/chart.png", "t3"], ["out/report.pdf", "t3"]])
  })

  it("counts a run whose record failed, and lists nothing for it", () => {
    const all = sessionFilesOf([{ run: run(1), files: null }, { run: run(2), files: runFilesOf(write("x.md", "x"), "") }])
    expect(all).toMatchObject({ runs: 1, failed: 1 })
    expect(all.made.map((f) => f.path)).toEqual(["x.md"])
  })

  it("artifactHref goes to the dashboard's owner route with node, agent and file", () => {
    expect(artifactHref("http://node-a:18800", "cx", "out/a b.png")).toBe("/api/task/artifact?node=http%3A%2F%2Fnode-a%3A18800&agent=cx&file=out%2Fa+b.png")
  })
})

describe("SessionTab", () => {
  const draw = (seed: (qc: QueryClient) => void, chatRuns: string[] = ["t2", "t3"]) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    seed(qc)
    return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc },
      createElement(TooltipProvider, null, createElement(SessionTab, { node: "http://n", agent: "cx", task: "t3", chatRuns, onPickRun: () => {} }))))
  }

  it("lists made files with the run that made each, sent files as links, and the run count", () => {
    const html = draw((qc) => {
      qc.setQueryData(["session-runs", "http://n", "cx", "t3"], { session: { channel: "app", chatId: "c", turns: 3 }, turns: [
        { id: "t1", n: 1, message: "Draft it" }, { id: "t2", n: 2, message: "Chart it" }, { id: "t3", n: 3, message: "Fix it" },
      ] })
      qc.setQueryData(["run-files", "http://n", "cx", "t1"], runFilesOf(write("notes/plan.md", "p"), ""))
      qc.setQueryData(["run-files", "http://n", "cx", "t2"], runFilesOf("", sent("out/chart.png")))
      qc.setQueryData(["run-files", "http://n", "cx", "t3"], runFilesOf(edit("notes/plan.md", "p", "q"), ""))
    })
    expect(html).toContain("1 made · 1 sent · 3 runs")
    expect(html).toContain('data-session-file="notes/plan.md"')
    expect(html).toContain("<b>plan.md</b>")
    // Run 3 changed it last and the chat lists it: a button. Run 1 is named as "also".
    expect(html).toMatch(/<button[^>]*data-run="t3"[^>]*>Run 3<\/button>/)
    expect(html).toContain("notes · also Run 1")
    expect(html).toContain('href="/api/task/artifact?node=http%3A%2F%2Fn&amp;agent=cx&amp;file=out%2Fchart.png"')
    expect(html).toContain("Run 2 · image/png")
  })

  it("names a run the chat no longer lists without a button", () => {
    const html = draw((qc) => {
      qc.setQueryData(["session-runs", "http://n", "cx", "t3"], { turns: [{ id: "t1", n: 1, message: "Old" }, { id: "t3", n: 3, message: "New" }] })
      qc.setQueryData(["run-files", "http://n", "cx", "t1"], runFilesOf(write("old.md", "o"), ""))
      qc.setQueryData(["run-files", "http://n", "cx", "t3"], runFilesOf("", ""))
    }, ["t3"])
    expect(html).toMatch(/<span[^>]*data-run="t1"[^>]*>Run 1<\/span>/)
  })

  it("leaves out a run whose record is still being read, and does not call it failed", () => {
    const html = draw((qc) => {
      qc.setQueryData(["session-runs", "http://n", "cx", "t3"], { turns: [{ id: "t2", n: 2, message: "Draft" }, { id: "t3", n: 3, message: "Fix" }] })
      qc.setQueryData(["run-files", "http://n", "cx", "t2"], runFilesOf(write("notes/plan.md", "p"), ""))
      // t3's record: not read yet.
    })
    expect(html).toContain("Reading the runs…")
    expect(html).toContain('data-session-file="notes/plan.md"')
    expect(html).not.toContain("could not be read")
  })

  it("says when a run is still going and when the session is longer than one page", () => {
    const html = draw((qc) => {
      qc.setQueryData(["session-runs", "http://n", "cx", "t3"], { olderBefore: "t0", turns: [{ id: "t3", n: 3, message: "Now", running: true }] })
    })
    expect(html).toContain("One run is still going")
    expect(html).toContain(`Only the last ${SESSION_RUNS_MAX} runs`)
    expect(html).toContain("No files yet.")
    expect(html).toContain(">1 run<")
    expect(html).not.toContain("0 made")
  })
})

describe("proxyTaskArtifact", () => {
  let servers: Server[] = []
  afterEach(() => { for (const s of servers) s.close(); servers = [] })
  const listen = (s: Server) => new Promise<string>((ok) => { servers.push(s); s.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)) })
  const get = (url: string) => new Promise<{ status: number; headers: Record<string, any>; body: string }>((ok, ko) => {
    request(url, (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => ok({ status: res.statusCode!, headers: res.headers, body: b })) }).on("error", ko).end()
  })

  it("asks the node's /app-files with its token and sets the file's own headers", async () => {
    const seen: Array<{ url: string; auth?: string }> = []
    const node = await listen(createServer((req, res) => {
      seen.push({ url: req.url!, auth: req.headers.authorization })
      // A node that claims HTML: the dashboard sets the type from the name.
      res.writeHead(200, { "Content-Type": "text/html", "Content-Length": "3" })
      res.end("PNG")
    }))
    const dash = await listen(createServer((req, res) => { void proxyTaskArtifact(req, res, { url: node + "/", token: "tok" }, "cx", "out/chart.png") }))
    const r = await get(dash)
    expect(seen).toEqual([{ url: "/app-files?agent=cx&file=out%2Fchart.png", auth: "Bearer tok" }])
    expect(r.status).toBe(200)
    expect(r.body).toBe("PNG")
    expect(r.headers["content-type"]).toBe("image/png")
    expect(r.headers["x-content-type-options"]).toBe("nosniff")
    expect(r.headers["content-security-policy"]).toContain("sandbox")
  })

  it("passes the node's refusal on, and refuses a type that is not served without asking", async () => {
    let asked = 0
    const node = await listen(createServer((_req, res) => {
      asked++
      res.writeHead(403, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ error: "the file is outside the agent's workspace" }))
    }))
    const dash = await listen(createServer((req, res) => {
      void proxyTaskArtifact(req, res, { url: node }, "cx", req.url === "/exe" ? "run.sh" : "../secret.png")
    }))
    const refused = await get(dash)
    expect(refused.status).toBe(403)
    expect(JSON.parse(refused.body).error).toContain("outside the agent's workspace")
    const exe = await get(dash + "/exe")
    expect(exe.status).toBe(415)
    expect(asked).toBe(1)
  })

  it("is a 502 when the node does not answer", async () => {
    const dash = await listen(createServer((req, res) => { void proxyTaskArtifact(req, res, { url: "http://127.0.0.1:9" }, "cx", "a.png") }))
    const r = await get(dash)
    expect(r.status).toBe(502)
  })
})
