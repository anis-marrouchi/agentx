import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { attachedOf, attachedPathsOf, fileOpOf, filesTabHtml, mergeRunFiles, runFileHtml, runFilesOf, wflIcon, WALL_FILES_CSS, workspaceFileHtml, workspaceHtml, workspaceRel } from "../src/daemon/ui/pages/wall-files"
import { readWorkspace, WORKSPACE_FILE_MAX } from "../src/daemon/workspace-files-api"
import { isGhHosts, isHiddenName, workspaceParts } from "../src/daemon/workspace-path-guard"

// #2101 R17: the right panel's Files tab. What a run or a chat touched,
// read from the run's record (its transcript's `→ Tool({json})` lines and
// its answer's artifact tags) and the chat's "Attached:" lines.

const call = (name: string, input: unknown) => `→ ${name}(${typeof input === "string" ? input : JSON.stringify(input)})`

describe("Files tab: reading a run (#2101 R17)", () => {
  it("knows the file tools", () => {
    expect(fileOpOf("Read")).toBe("read")
    expect(fileOpOf("Edit")).toBe("edited")
    expect(fileOpOf("MultiEdit")).toBe("edited")
    expect(fileOpOf("Write")).toBe("wrote")
    expect(fileOpOf("create_files")).toBe("wrote")
    expect(fileOpOf("Bash")).toBeNull()
    expect(fileOpOf("")).toBeNull()
  })

  it("lists each file once, by the strongest thing done to it, changed ones first", () => {
    const tx = [
      "▸ init model=claude",
      call("Read", { file_path: "src/app.ts" }),
      "← const a = 1",
      call("Bash", { command: "ls" }),
      call("Edit", { file_path: "src/app.ts", old_string: "const a = 1", new_string: "const a = 2" }),
      call("Read", { file_path: "README.md" }),
      call("Write", { file_path: "docs/new.md", content: "# New\nHello" }),
      "Done.",
    ].join("\n")
    const r = runFilesOf(tx, "")
    expect(r.files.map((f) => [f.path, f.op, f.n])).toEqual([
      ["docs/new.md", "wrote", 1],
      ["src/app.ts", "edited", 1],
      ["README.md", "read", 1],
    ])
    expect(r.files[0].changes).toEqual([{ before: "", after: "# New\nHello", isNew: true }])
    expect(r.files[1].changes).toEqual([{ before: "const a = 1", after: "const a = 2", isNew: false }])
    expect(r.files[2].changes).toEqual([])
  })

  it("counts only the calls its op names: reads before an edit are not edits", () => {
    const one = runFilesOf([
      call("Read", { file_path: "a.ts" }),
      call("Read", { file_path: "a.ts" }),
      call("Edit", { file_path: "a.ts", old_string: "1", new_string: "2" }),
      call("Read", { file_path: "b.ts" }),
      call("Read", { file_path: "b.ts" }),
    ].join("\n"), "")
    expect(one.files.map((f) => [f.path, f.op, f.n])).toEqual([["a.ts", "edited", 1], ["b.ts", "read", 2]])
    expect(runFileHtml(one.files[0])).not.toContain("calls")
    const two = runFilesOf([call("Read", { file_path: "b.ts" }), call("Write", { file_path: "b.ts", content: "x" }), call("Edit", { file_path: "a.ts", old_string: "2", new_string: "3" })].join("\n"), "")
    const all = mergeRunFiles([one, two])
    expect(all.files.map((f) => [f.path, f.op, f.n])).toEqual([["b.ts", "wrote", 1], ["a.ts", "edited", 2]])
    expect(runFileHtml(all.files[1])).toContain("edited in 2 calls")
  })

  it("keeps the path of a call whose input the log clipped, without its content", () => {
    const clipped = `{"file_path":"src/very/long.ts","old_string":"${"x".repeat(50)}…`
    const r = runFilesOf(call("Edit", clipped), "")
    expect(r.files).toEqual([{ path: "src/very/long.ts", op: "edited", n: 1, changes: [] }])
    expect(runFileHtml(r.files[0])).toContain("The change was too long to keep in the run's log.")
  })

  it("reads MultiEdit's edits, create_files' files and a Codex file change", () => {
    const tx = [
      call("MultiEdit", { file_path: "a.ts", edits: [{ old_string: "1", new_string: "2" }, { old_string: "3", new_string: "4" }] }),
      call("create_files", { files: [{ path: "b.ts", content: "b" }, { path: "c.ts", content: "c" }] }),
      call("Edit", { path: "codex/d.ts" }),
    ].join("\n")
    const r = runFilesOf(tx, "")
    expect(r.files.map((f) => f.path)).toEqual(["b.ts", "c.ts", "a.ts", "codex/d.ts"])
    expect(r.files[2].changes[0]).toEqual({ before: "1\n⋯\n3", after: "2\n⋯\n4", isNew: false })
  })

  it("lists the files a shell command writes, as the Write tool's are (#2777)", () => {
    const tx = [
      call("Bash", { command: "mkdir -p notes/shots && printf '# Live test\\n' > notes/shots/2455-live-test.md" }),
      call("Bash", { command: "echo more >> notes/shots/2455-live-test.md 2>/dev/null" }),
      call("Bash", { command: "npm test 2>&1 | tee -a out/test.log | tail -5" }),
      call("Bash", { command: "git log | tee 'out/log one.txt'" }),
      call("Bash", { command: "cat > docs/new.md <<'EOF'\n> see docs/quoted.md\nEOF" }),
      // Codex logs its shell steps as Bash too, the command wrapped in a shell.
      call("Bash", { command: `/bin/zsh -lc "node build.js > dist/out.js"` }),
    ].join("\n")
    const r = runFilesOf(tx, "")
    expect(r.files.map((f) => [f.path, f.op, f.n, !!f.shell])).toEqual([
      ["dist/out.js", "wrote", 1, true],
      ["docs/new.md", "wrote", 1, true],
      ["notes/shots/2455-live-test.md", "wrote", 2, true],
      ["out/log one.txt", "wrote", 1, true],
      ["out/test.log", "edited", 1, true],
    ])
    expect(runFileHtml(r.files[0])).toContain("Written by a shell command.")
    expect(mergeRunFiles([r]).files.every((f) => f.shell)).toBe(true)
  })

  it("does not take a > that writes no file for one (#2777)", () => {
    const tx = [
      call("Bash", { command: "ls -la" }),
      call("Bash", { command: "echo 'a > b' && node -e 'const f = (x) => x' && test 3 -ge 2" }),
      call("Bash", { command: "cmd >/dev/null 2>&1; echo hi > $OUT; echo x >&2; [ a >= b ]" }),
    ].join("\n")
    expect(runFilesOf(tx, "").files).toEqual([])
  })

  it("lists the answer's artifacts and skips a broken tag", () => {
    const answer = 'Here.<agentx-artifact>{"filename":"report.pdf","mime":"application/pdf"}</agentx-artifact><agentx-artifact>{oops</agentx-artifact>'
    expect(runFilesOf("", answer).artifacts).toEqual([{ filename: "report.pdf", mime: "application/pdf" }])
  })

  it("reads the files a message carried from its Attached line", () => {
    expect(attachedOf(["Look at this\n\nAttached: shot.png, notes.pdf", "No files", "Again\n\nAttached: shot.png"])).toEqual(["shot.png", "notes.pdf"])
    expect(attachedOf([])).toEqual([])
  })

  it("adds several runs up into one list, as a chat has", () => {
    const a = runFilesOf(call("Read", { file_path: "x.ts" }), "")
    const b = runFilesOf(call("Edit", { file_path: "x.ts", old_string: "a", new_string: "b" }), '<agentx-artifact>{"filename":"o.csv"}</agentx-artifact>')
    const m = mergeRunFiles([a, b, { files: [], artifacts: [{ filename: "o.csv", mime: "" }], attached: ["in.png"] }])
    expect(m.files).toEqual([{ path: "x.ts", op: "edited", n: 1, changes: [{ before: "a", after: "b", isNew: false }] }])
    expect(m.artifacts).toEqual([{ filename: "o.csv", mime: "" }])
    expect(m.attached).toEqual(["in.png"])
  })
})

describe("Files tab: what it draws (#2101 R17)", () => {
  const r = mergeRunFiles([
    runFilesOf([call("Edit", { file_path: "src/<app>.ts", old_string: "a", new_string: "b" }), call("Read", { file_path: "README.md" })].join("\n"),
      '<agentx-artifact>{"filename":"report.pdf","mime":"application/pdf"}</agentx-artifact>'),
    { files: [], artifacts: [], attached: ["shot.png"] },
  ])

  it("draws changed, read, sent and attached rows, each with its icon, and the PR first", () => {
    const html = filesTabHtml(r, { key: "task:n|cx|t1", changes: { id: "r1", ref: "acme/shop#12" } })
    expect(html).toContain('<p class="wcx__at">1 changed · 1 read · 1 sent · 1 attached</p>')
    expect(html.indexOf('data-kind="changes" data-id="r1"')).toBeLessThan(html.indexOf('data-cx="wfile"'))
    expect(html).toContain('data-cx="wfile" data-src="task:n|cx|t1" data-i="0" data-tip="src/&lt;app&gt;.ts"><span class="wfl__op is-edited"><svg class="lucide lucide-pencil-line wfl__ic"')
    expect(html).toContain("edited</span><b>&lt;app&gt;.ts</b><small>src</small>")
    expect(html).toContain('data-i="1" data-tip="README.md"')
    expect(html).toContain("<b>report.pdf</b><small>application/pdf · sent with the answer</small>")
    expect(html).toContain("<b>shot.png</b><small>you attached it</small>")
    expect(html).not.toContain("<script")
  })

  it("says so when nothing was touched", () => {
    expect(filesTabHtml({ files: [], artifacts: [], attached: [] }, { key: "k" })).toContain("No files yet")
  })

  it("shows one file's changes as removed and added lines", () => {
    const html = runFileHtml(r.files[0])
    expect(html).toContain("<code>src/&lt;app&gt;.ts</code> · edited")
    expect(html).toContain('<tr class="is-del"><td class="wdf__c">a</td></tr><tr class="is-add"><td class="wdf__c">b</td></tr>')
    expect(runFileHtml(r.files[1])).toContain("Read by the run. Its log keeps the path, not the content.")
    expect(runFileHtml(undefined)).toContain("not in the list any more")
  })

  it("has line icons and motion that stops under reduced motion (U1)", () => {
    expect(wflIcon("read")).toContain('stroke="currentColor"')
    expect(wflIcon("nope")).toBe(wflIcon("files"))
    expect(WALL_FILES_CSS).toContain("@keyframes wfl-in")
    expect(WALL_FILES_CSS).toContain("prefers-reduced-motion: reduce")
  })
})

// #2101 R17: the agent's workspace, read only, never outside it.
describe("Files tab: every side asset opens on click (#3186)", () => {
  const open = { node: "http://mac.local:7171", agent: "coder" }
  const art = (file: string, ws = open) => "/api/task/artifact?" + new URLSearchParams({ node: ws.node, agent: ws.agent, file }).toString().replace(/&/g, "&amp;")
  const sent = (filename: string, mime = "") => filesTabHtml({ files: [], artifacts: [{ filename, mime }], attached: [] }, { key: "k", open })
  const linkTo = (href: string) => `<a class="wfl__i" href="${href}" target="_blank" rel="noopener noreferrer"`

  it("opens a sent image, PDF, video and text file through the dashboard, in a new tab", () => {
    for (const [file, mime] of [["out/chart.png", "image/png"], ["report.pdf", "application/pdf"], ["clips/demo.mp4", "video/mp4"], ["notes.md", "text/markdown"]]) {
      const html = sent(file, mime)
      expect(html).toContain(linkTo(art(file)))
      expect(html).toContain(`<b>${file}</b><small>${mime} · sent with the answer</small></a>`)
      expect(html).not.toContain('<span class="wfl__i">')
    }
  })

  it("opens a sent http or https link as itself", () => {
    expect(sent("https://github.com/acme/shop/pull/12")).toContain(linkTo("https://github.com/acme/shop/pull/12"))
    expect(sent("http://example.com/a?b=1&c=2")).toContain(linkTo("http://example.com/a?b=1&amp;c=2"))
  })

  it("never makes a link of another scheme", () => {
    const html = sent("javascript:alert(1)")
    expect(html).toContain(linkTo(art("javascript:alert(1)")))
    expect(html).not.toContain('href="javascript:')
  })

  it("opens an attached file from the path its prompt names, and by its own path", () => {
    const byName = filesTabHtml({ files: [], artifacts: [], attached: ["shot.png"], attachedPaths: { "shot.png": "/ws/uploads/2026-12-09-ab12cd34-shot.png" } }, { key: "k", open })
    expect(byName).toContain(linkTo(art("/ws/uploads/2026-12-09-ab12cd34-shot.png")))
    expect(byName).toContain("<b>shot.png</b><small>you attached it</small></a>")
    const byPath = filesTabHtml({ files: [], artifacts: [], attached: ["/ws/uploads/x-brief.pdf"] }, { key: "k", open })
    expect(byPath).toContain(linkTo(art("/ws/uploads/x-brief.pdf")))
    expect(byPath).toContain("<b>x-brief.pdf</b>")
  })

  it("lists an attached file whose path is not known, without a dead link", () => {
    const html = filesTabHtml({ files: [], artifacts: [], attached: ["shot.png"] }, { key: "k", open })
    expect(html).toContain('<li><span class="wfl__i"><span class="wfl__op is-att">')
    expect(html).not.toContain("<a ")
  })

  it("lists sent files only when it does not know their machine (the wall page), links still open", () => {
    expect(filesTabHtml({ files: [], artifacts: [{ filename: "report.pdf", mime: "" }], attached: [] }, { key: "k" })).toContain('<li><span class="wfl__i">')
    expect(filesTabHtml({ files: [], artifacts: [{ filename: "https://x.test/a", mime: "" }], attached: [] }, { key: "k" })).toContain(linkTo("https://x.test/a"))
  })

  it("escapes a file name in the link and the row", () => {
    const html = sent('a"<b>.png')
    expect(html).toContain("<b>a&quot;&lt;b&gt;.png</b>")
    expect(html).not.toContain('a"<b>')
  })

  it("reads where attached files were saved from the prompt, and keeps them across runs", () => {
    const prompt = "Look\n\nAttached: shot.png, brief.pdf\n(saved on this computer; open them with your tools when they matter)\n- shot.png: /ws/uploads/1-shot.png\n- brief.pdf: /ws/uploads/2-brief.pdf\n- not a path: here"
    expect(attachedPathsOf([prompt])).toEqual({ "shot.png": "/ws/uploads/1-shot.png", "brief.pdf": "/ws/uploads/2-brief.pdf" })
    expect(attachedPathsOf(["FILES THEY ATTACHED (saved on this computer):\n- a b.png: /ws/uploads/3-a b.png\n"])).toEqual({ "a b.png": "/ws/uploads/3-a b.png" })
    expect(attachedPathsOf([])).toEqual({})
    const merged = mergeRunFiles([
      { files: [], artifacts: [], attached: ["shot.png"], attachedPaths: { "shot.png": "/ws/uploads/1-shot.png" } },
      { files: [], artifacts: [], attached: ["brief.pdf"], attachedPaths: { "brief.pdf": "/ws/uploads/2-brief.pdf" } },
    ])
    expect(merged.attachedPaths).toEqual({ "shot.png": "/ws/uploads/1-shot.png", "brief.pdf": "/ws/uploads/2-brief.pdf" })
    expect(mergeRunFiles([{ files: [], artifacts: [], attached: [] }])).not.toHaveProperty("attachedPaths")
  })
})

describe("Workspace files: reading inside the workspace only (#2101 R17)", () => {
  let base: string, ws: string
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "agentx-ws-"))
    ws = join(base, "ws")
    mkdirSync(join(ws, "src", "deep"), { recursive: true })
    mkdirSync(join(ws, ".git"))
    mkdirSync(join(ws, "node_modules"))
    writeFileSync(join(ws, "README.md"), "# Hello\nworld")
    writeFileSync(join(ws, "src", "a.ts"), "export const a = 1\n")
    writeFileSync(join(ws, ".env"), "SECRET=1")
    mkdirSync(join(ws, ".secrets"))
    writeFileSync(join(ws, ".secrets", "api.txt"), "SECRET=2")
    writeFileSync(join(ws, "server.pem"), "key")
    writeFileSync(join(ws, "bin.dat"), Buffer.from([1, 2, 0, 3]))
    writeFileSync(join(ws, "big.txt"), "x".repeat(WORKSPACE_FILE_MAX + 1))
    writeFileSync(join(base, "outside.txt"), "not yours")
    mkdirSync(join(base, "elsewhere"))
    writeFileSync(join(base, "elsewhere", "x.txt"), "not yours")
    symlinkSync(join(base, "outside.txt"), join(ws, "leak.txt"))
    symlinkSync(join(base, "elsewhere"), join(ws, "leakdir"))
    symlinkSync(join(ws, "src", "a.ts"), join(ws, "alias.ts"))
    symlinkSync(join(ws, ".env"), join(ws, "env-link"))
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  it("lists the top folder: folders first, no .git, node_modules, secrets or links that lead out", () => {
    const r = readWorkspace(ws, "")
    expect(r.ok).toBe(true)
    if (!r.ok || r.kind !== "dir") throw new Error("not a dir")
    expect(r.root).toBe(realpathSync(ws))
    expect(r.entries.map((e) => `${e.kind}:${e.name}`)).toEqual([
      "dir:src", "file:alias.ts", "file:big.txt", "file:bin.dat", "file:README.md",
    ])
    expect(r.entries.find((e) => e.name === "README.md")!.size).toBe(13)
  })

  it("neither lists nor opens a .secrets folder (#2101 R17)", () => {
    expect(readWorkspace(ws, ".secrets")).toMatchObject({ ok: false, status: 403 })
    expect(readWorkspace(ws, ".secrets/api.txt")).toMatchObject({ ok: false, status: 403 })
    expect(readWorkspace(ws, ".SECRETS/api.txt")).toMatchObject({ ok: false })
  })

  it("lists a sub-folder and reads a text file", () => {
    const d = readWorkspace(ws, "src")
    expect(d.ok && d.kind === "dir" && d.entries.map((e) => e.name)).toEqual(["deep", "a.ts"])
    const f = readWorkspace(ws, "src/a.ts")
    expect(f).toMatchObject({ ok: true, kind: "file", path: "src/a.ts", content: "export const a = 1\n" })
    // A link that stays inside reads as its target.
    expect(readWorkspace(ws, "alias.ts")).toMatchObject({ ok: true, kind: "file", content: "export const a = 1\n" })
    expect(readWorkspace(ws, "./src//a.ts")).toMatchObject({ ok: true, path: "src/a.ts" })
  })

  it("refuses .., absolute paths, ~ and NUL", () => {
    expect(readWorkspace(ws, "../outside.txt")).toMatchObject({ ok: false, status: 403 })
    expect(readWorkspace(ws, "src/../../outside.txt")).toMatchObject({ ok: false, status: 403 })
    expect(readWorkspace(ws, "src\\..\\..\\outside.txt")).toMatchObject({ ok: false, status: 403 })
    expect(readWorkspace(ws, join(base, "outside.txt"))).toMatchObject({ ok: false, status: 400 })
    expect(readWorkspace(ws, "/etc/passwd")).toMatchObject({ ok: false, status: 400 })
    expect(readWorkspace(ws, "C:\\Windows")).toMatchObject({ ok: false, status: 400 })
    expect(readWorkspace(ws, "~/.ssh/id_rsa")).toMatchObject({ ok: false, status: 400 })
    expect(readWorkspace(ws, "README.md\0")).toMatchObject({ ok: false, status: 400 })
  })

  it("refuses a link that leads out of the workspace, to a file or a folder", () => {
    expect(readWorkspace(ws, "leak.txt")).toMatchObject({ ok: false, status: 403 })
    expect(readWorkspace(ws, "leakdir")).toMatchObject({ ok: false, status: 403 })
    expect(readWorkspace(ws, "leakdir/x.txt")).toMatchObject({ ok: false, status: 403 })
  })

  it("never reads what usually holds secrets, by name or through a link", () => {
    expect(readWorkspace(ws, ".env")).toMatchObject({ ok: false, status: 403 })
    expect(readWorkspace(ws, "server.pem")).toMatchObject({ ok: false, status: 403 })
    expect(readWorkspace(ws, ".git/config")).toMatchObject({ ok: false, status: 403 })
    expect(readWorkspace(ws, "env-link")).toMatchObject({ ok: false, status: 403 })
    for (const n of [".env.local", "id_ed25519", "credentials.json", "secrets.yaml", "tokens.json", ".npmrc"]) expect(isHiddenName(n)).toBe(true)
    for (const n of ["README.md", "env.ts", "token-store.ts", "src"]) expect(isHiddenName(n)).toBe(false)
  })

  it("hides more secret names: .envrc, *.env, .env-*, .gnupg, *credentials.json, multi-extension secrets (#2315 C1)", () => {
    for (const n of [".envrc", "prod.env", ".env-local", ".ENV-prod", ".gnupg", "application_default_credentials.json",
      "secrets.prod.json", "credentials.yml.enc", "tokens.dev.yaml", "Secret.json", ".env", ".env.local"]) expect(isHiddenName(n), n).toBe(true)
    for (const n of ["README.md", "token-utils.ts", "secretsauce.md", "env.ts", "environment.md", "hosts.yml", "gh"]) expect(isHiddenName(n), n).toBe(false)
    expect(isGhHosts("hosts.yml", "gh")).toBe(true)
    expect(isGhHosts("hosts.yml", "config")).toBe(false)
    expect(workspaceParts("gh/hosts.yml")).toMatchObject({ status: 403 })
    expect(workspaceParts(".config/gh/hosts.yml")).toMatchObject({ status: 403 })
    expect(workspaceParts("deploy/hosts.yml")).toEqual(["deploy", "hosts.yml"])
  })

  it("hides gh/hosts.yml in a list, by path and through a link, and keeps other hosts.yml (#2315 C1)", () => {
    mkdirSync(join(ws, "gh"))
    writeFileSync(join(ws, "gh", "hosts.yml"), "oauth_token: x")
    writeFileSync(join(ws, "gh", "config.yml"), "editor: vim")
    mkdirSync(join(ws, "deploy"))
    writeFileSync(join(ws, "deploy", "hosts.yml"), "web: 1")
    symlinkSync(join(ws, "gh", "hosts.yml"), join(ws, "gh-login.txt"))
    for (const n of [".envrc", "prod.env", ".env-local", "secrets.prod.json"]) writeFileSync(join(ws, n), "s")
    mkdirSync(join(ws, ".gnupg"))
    const gh = readWorkspace(ws, "gh")
    expect(gh).toMatchObject({ ok: true, kind: "dir" })
    if (gh.ok && gh.kind === "dir") expect(gh.entries.map((e) => e.name)).toEqual(["config.yml"])
    expect(readWorkspace(ws, "gh/hosts.yml")).toMatchObject({ ok: false, status: 403 })
    expect(readWorkspace(ws, "gh-login.txt")).toMatchObject({ ok: false, status: 403 })
    expect(readWorkspace(ws, "deploy/hosts.yml")).toMatchObject({ ok: true, kind: "file", content: "web: 1" })
    const top = readWorkspace(ws, "")
    if (top.ok && top.kind === "dir") {
      const names = top.entries.map((e) => e.name)
      for (const n of [".envrc", "prod.env", ".env-local", "secrets.prod.json", ".gnupg", "gh-login.txt"]) expect(names, n).not.toContain(n)
      expect(names).toContain("gh")
    } else throw new Error("expected a folder")
    expect(readWorkspace(ws, ".gnupg")).toMatchObject({ ok: false, status: 403 })
  })

  it("checks the real path's names as stored on disk: a link to a hidden folder, a folded spelling (B1, B2)", () => {
    mkdirSync(join(ws, ".ssh"))
    writeFileSync(join(ws, ".ssh", "id"), "key")
    symlinkSync(join(ws, ".ssh"), join(ws, "notes"))
    symlinkSync(join(ws, ".ssh", "id"), join(ws, "plain.txt"))
    expect(readWorkspace(ws, "notes")).toMatchObject({ ok: false, status: 403 })
    expect(readWorkspace(ws, "notes/id")).toMatchObject({ ok: false, status: 403 })
    expect(readWorkspace(ws, "plain.txt")).toMatchObject({ ok: false, status: 403 })
    const top = readWorkspace(ws, "")
    expect(top.ok && top.kind === "dir" && top.entries.some((e) => e.name === "notes" || e.name === "plain.txt" || e.name === ".ssh")).toBe(false)
    // On a case-insensitive file system (APFS by default) these reach .ssh.
    for (const p of [".SSH/id", ".\u017f\u017fh/id", "NOTES/id"]) {
      expect(readWorkspace(ws, p).ok).toBe(false)
    }
  })

  it("never shows git, Claude, MCP, Python, Docker or Kubernetes logins", () => {
    for (const n of [".git-credentials", ".credentials.json", ".mcp.json", ".pypirc"]) writeFileSync(join(ws, n), "x")
    mkdirSync(join(ws, ".claude")); writeFileSync(join(ws, ".claude", "settings.local.json"), "{}"); writeFileSync(join(ws, ".claude", "settings.json"), "{}")
    mkdirSync(join(ws, ".docker")); writeFileSync(join(ws, ".docker", "config.json"), "{}")
    mkdirSync(join(ws, ".kube")); writeFileSync(join(ws, ".kube", "config"), "x")
    for (const p of [".git-credentials", ".credentials.json", ".mcp.json", ".pypirc", ".claude/settings.local.json", ".docker/config.json", ".kube/config", ".docker", ".kube"]) {
      expect(readWorkspace(ws, p)).toMatchObject({ ok: false, status: 403 })
    }
    expect(readWorkspace(ws, ".claude/settings.json")).toMatchObject({ ok: true, kind: "file" })
    const top = readWorkspace(ws, "")
    const names = top.ok && top.kind === "dir" ? top.entries.map((e) => e.name) : []
    for (const n of [".git-credentials", ".credentials.json", ".mcp.json", ".pypirc", ".docker", ".kube"]) expect(names).not.toContain(n)
    const cl = readWorkspace(ws, ".claude")
    expect(cl.ok && cl.kind === "dir" && cl.entries.map((e) => e.name)).toEqual(["settings.json"])
  })

  it("caps the size and refuses binary files", () => {
    expect(readWorkspace(ws, "big.txt")).toMatchObject({ ok: false, status: 413 })
    expect(readWorkspace(ws, "bin.dat")).toMatchObject({ ok: false, status: 415 })
    expect(readWorkspace(ws, "nope.txt")).toMatchObject({ ok: false, status: 404 })
  })

  it("says so for a missing workspace or none", () => {
    expect(readWorkspace(join(base, "gone"), "")).toMatchObject({ ok: false, status: 404 })
    expect(readWorkspace("", "")).toMatchObject({ ok: false, status: 404 })
  })

  it("resolves a relative workspace against the daemon's folder", () => {
    expect(readWorkspace("ws", "README.md", base)).toMatchObject({ ok: true, content: "# Hello\nworld" })
  })

  it("keeps the path parts as asked, or the reason", () => {
    expect(workspaceParts("")).toEqual([])
    expect(workspaceParts("a/./b/")).toEqual(["a", "b"])
    expect(workspaceParts("a/../b")).toEqual({ status: 403, error: "the path leaves the workspace" })
  })
})

describe("Workspace files: in the panel (#2101 R17)", () => {
  it("shows the folder in view with a path to climb, folders and files", () => {
    const html = workspaceHtml({ dir: "src/deep", loading: false, error: "", list: { root: "/w", more: false, entries: [{ name: "lib", kind: "dir", size: 0 }, { name: "a<b>.ts", kind: "file", size: 2048 }] } }, "chat:t1")
    expect(html).toContain('data-cx="wsdir" data-src="chat:t1" data-path="">workspace</button>')
    expect(html).toContain('data-cx="wsdir" data-src="chat:t1" data-path="src">src</button>')
    expect(html).toContain('data-cx="wsdir" data-src="chat:t1" data-path="src/deep/lib"')
    expect(html).toContain('data-cx="wsfile" data-src="chat:t1" data-path="src/deep/a&lt;b&gt;.ts"')
    expect(html).toContain("<b>a&lt;b&gt;.ts</b><small>2 KB</small>")
    expect(workspaceHtml(null, "k")).toBe("")
    expect(workspaceHtml({ dir: "", loading: true, error: "", list: null }, "k")).toContain("Reading the workspace…")
    expect(workspaceHtml({ dir: "", loading: false, error: "node down", list: null }, "k")).toContain("Workspace not available: node down.")
    expect(workspaceHtml({ dir: "", loading: false, error: "", list: { root: "/w", more: false, entries: [] } }, "k")).toContain("This folder is empty.")
  })

  it("never lists dot files or dot folders, in the old panel too (#2455)", () => {
    const entries = [
      { name: ".agentx", kind: "dir" as const, size: 0 }, { name: ".claude", kind: "dir" as const, size: 0 },
      { name: ".DS_Store", kind: "file" as const, size: 6148 }, { name: "state", kind: "dir" as const, size: 0 },
      { name: "CLAUDE.md", kind: "file" as const, size: 10 },
    ]
    const html = workspaceHtml({ dir: "", loading: false, error: "", list: { root: "/w", more: false, entries } }, "k")
    expect(html).not.toContain(".agentx")
    expect(html).not.toContain(".claude")
    expect(html).not.toContain(".DS_Store")
    expect(html).toContain("<b>state</b>")
    expect(html).toContain("<b>CLAUDE.md</b>")
    const onlyDots = workspaceHtml({ dir: "", loading: false, error: "", list: { root: "/w", more: false, entries: entries.slice(0, 3) } }, "k")
    expect(onlyDots).toContain("This folder is empty.")
  })

  it("shows a workspace file with its line numbers, escaped", () => {
    const html = workspaceFileHtml({ path: "src/a.ts", content: "a <b>\nc" })
    expect(html).toContain("<code>src/a.ts</code> · as it is now in the workspace")
    expect(html).toContain('<tr><td class="wdf__n">1</td><td class="wdf__c">a &lt;b&gt;</td></tr><tr><td class="wdf__n">2</td><td class="wdf__c">c</td></tr>')
    expect(workspaceFileHtml({ path: "x", error: "the file is too big" })).toContain("Not shown: the file is too big.")
    expect(workspaceFileHtml({ path: "x", loading: true })).toContain("Reading the file…")
  })

  it("loads as grey lines and fails with Retry when the panel asks for it (Hub review batch 6)", () => {
    // Loading: the Hub's skeleton lines, the words for a screen reader only.
    const skel = workspaceFileHtml({ path: "x", loading: true })
    expect(skel).toContain('<div class="wfl__skel" role="status" aria-busy="true"><span class="ax-sr">Reading the file…</span><span class="ax-af-skeleton"></span>')
    expect(skel).not.toContain("ax-af-loader")
    expect(workspaceHtml({ dir: "", loading: true, error: "", list: null }, "k")).toContain('class="wfl__skel"')
    // Failing: Retry only when the caller names what it re-reads.
    const err = workspaceFileHtml({ path: "a.ts", error: "node down" }, undefined, 'data-cx="wsfile" data-src="k" data-path="a.ts"')
    expect(err).toContain('<div class="wfl__err" role="alert"><span>Not shown: node down.</span><button type="button" class="wcx__re" data-cx="wsfile" data-src="k" data-path="a.ts">')
    expect(err).toContain("lucide-refresh-cw")
    expect(workspaceFileHtml({ path: "a.ts", error: "node down" })).not.toContain("Retry")
    const dir = workspaceHtml({ dir: "src", loading: false, error: "node down", list: null }, "k", { retry: true })
    expect(dir).toContain('data-cx="wsdir" data-src="k" data-path="src">')
    expect(dir).toContain("Retry</button>")
    expect(workspaceHtml({ dir: "src", loading: false, error: "node down", list: null }, "k")).not.toContain("Retry")
  })

  it("maps a run's path into the workspace, or not", () => {
    expect(workspaceRel("/w/ws/src/a.ts", "/w/ws")).toBe("src/a.ts")
    expect(workspaceRel("/w/other/a.ts", "/w/ws")).toBeNull()
    expect(workspaceRel("/w/wsx/a.ts", "/w/ws")).toBeNull()
    expect(workspaceRel("./src/a.ts", "")).toBe("src/a.ts")
    expect(workspaceRel("../a.ts", "/w/ws")).toBeNull()
    expect(workspaceRel("", "/w/ws")).toBeNull()
  })
})
