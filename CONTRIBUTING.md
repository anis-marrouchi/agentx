# Contributing

AgentX works and is used every day, but it is still before version 1.0 (its version numbers start with 0): there is still work to do. Settings and configuration flows especially need testing, fixes, and polish.

## Start here

New to the code? Read these two pages first:

1. **[How AgentX fits together](docs/architecture/overview.md).** One picture follows a Telegram message from arrival to reply, and each step names the `src/` folder that does it.
2. **[Glossary › Words in the code](docs/reference/glossary.md#words-in-the-code).** The words you will meet in the code, in issues and in pull requests (request, plan step, job state, home, situation…), one plain line each, with where each lives under `src/`.

Then the [repo layout](#repo-layout) and [setup](#setup) below get you running.

## Where help matters most

1. **Testing and issue reporting.** Try the [demo](docs/see-it-first.md) or follow the [installation guide](docs/install.md). Test setup, Settings, and a real task. Report broken behavior and confusing instructions; no code contribution is required.
2. **Triage and workflow/pipeline management.** Reproduce issues, check for duplicates, record affected versions, and help prioritize fixes. Help track work from a report through a PR, CI checks, and a release; include failing run links when reporting pipeline problems.
3. **Code and documentation.** Fix reproducible bugs, polish Settings, improve guides, or contribute tests that cover reported failures. Discuss larger changes before implementing them.

**Mesh-level and agent-level role-based access control (RBAC) are still missing.** Use cases and design contributions are welcome: describe who needs access to which nodes or agents, what actions they should be allowed to take, and what must be denied. This is planned capability, not an existing multi-user authorization guarantee.

The guide below covers the repo layout, how to run tests, and the PR conventions.

## Support and triage

Read the [support guide](.github/SUPPORT.md) for supported environments, reporting routes, and upgrade expectations. Questions belong in Discussions; reproducible problems belong in issues. Support is best effort.

The [maintainer runbook](.github/maintainer/TRIAGE.md) defines priorities and the agent-assisted triage process. The agent gathers context before planning; public replies start as drafts, and humans own merges, releases, and closure decisions. We do not automatically close old issues.

`node scripts/maintainer-context.mjs` gathers a read-only repository snapshot. `node scripts/smoke-package.mjs` installs a packed build in a temporary directory and checks the installed CLI and SQLite binding. The package smoke workflow also checks the published package on Linux and macOS.

## Repo layout

```
src/
├── agent/ · agents/      # registry, runtime, landscape, heartbeat, bootstrap
├── a2a/                  # mesh client + server
├── business/             # day-cycle, work-pool, KPI, reporter (optional layer)
├── channels/             # Telegram, WhatsApp, GitLab, GitHub, webhooks, router
├── commands/             # Commander CLI subcommands
├── crons/                # scheduler, retry, onError pipeline
├── daemon/               # main HTTP server, SSE, config loader
├── git/                  # git-log / commit helpers
├── hooks/                # hook registry + types
├── mcp/                  # MCP server (exposes agentx as an MCP to Claude Code / Cursor)
├── memory/               # Haiku-based cross-session memory
├── observability/        # SSE events, debug mode, usage tracker
├── permissions/          # permission manager for Claude Code
├── services/             # deterministic pre-LLM matcher
├── wiki/                 # ingest/absorb/query/sync (Karpathy flat + graph)
├── cli.ts · index.ts     # entry points
```

An agent has a workspace directory and a configured model — see [What it is](docs/what-it-is.md).

## Prerequisites

- Node.js 22.19 or newer, up to 26
- pnpm 10+

## Setup

```bash
git clone https://github.com/anis-marrouchi/agentx.git
cd agentx
pnpm install
pnpm build          # tsup → dist/
pnpm typecheck
pnpm test           # vitest
```

Hot-reload during development:

```bash
pnpm dev            # tsup --watch
```

## Running the docs site locally

```bash
pnpm docs:dev       # http://localhost:5173
pnpm docs:build     # static site → docs/.vitepress/dist/
pnpm docs:preview
```

## Commit style

Conventional Commits — `<type>(<scope>): <subject>` with a body that explains **why** over **what**.

```
feat(daemon): business layer + multi-value cron onError
fix(voice): use claude-haiku-4-5 alias
refactor(wiki): split absorb prompt per mode
```

## Writing a channel adapter

Each channel lives under `src/channels/`. Use the current `ChannelAdapter` interface in [src/channels/types.ts](src/channels/types.ts) and an existing adapter as a starting point. The following sketch illustrates the lifecycle; the interface defines the complete contract:

```ts
export class MyAdapter implements ChannelAdapter {
  name = "my-channel"
  async start() { /* open sockets */ }
  async stop() { /* cleanup */ }
  onMessage(cb: (msg: InboundMessage) => void) { /* register */ }
  async send(chatId: string, text: string, opts?: SendOpts) { /* outbound */ }
}
```

Wire the adapter into `src/daemon/index.ts` and add its Zod schema under `channelsConfigSchema` in `src/daemon/config.ts`.

## Docs conventions

Every docs change follows these rules.

- Write for a non-technical reader. Use plain words, and explain a term the first time it appears (or avoid it).
- Write procedures as numbered steps, one action per step. Label terminal and browser steps explicitly.
- Show, don't only tell: add a screenshot wherever a step touches a screen (dashboard, System Settings, a phone app). Store them under `docs/public/screenshots/<page>/`.
- Document everything we ship. Every feature, setting, CLI command and integration has a page or section; no setting exists only in code. A change that adds or renames a setting or command updates the docs in the same PR.
- End every page with a **Check it worked** section and an **If something is wrong** section.
- Use neutral examples only: no real company, people, agent names, hosts, IPs or tokens. Take screenshots from a demo instance, never a live fleet.
- Keep reference pages concise and validate examples against the current code.
- Run `pnpm docs:check` before submitting a documentation change.

### Diagrams

A page that describes a flow between two people or two machines opens with one diagram: who does what, in which order, and what happens when it fails. Every diagram shares one look (white ground, black text, the AgentX blue; steps appear in order, then stay), and that look lives in one file, `docs/.scripts/diagrams/kit.mjs`. Never draw one by hand or in another tool.

To add a diagram (in a terminal, from the repo root):

1. Copy `docs/.scripts/diagrams/teammate-join.mjs` to `docs/.scripts/diagrams/<name>.mjs`.
2. Edit the copy: the title, the rows of steps, and the extras (`callout` for the exception, `window` for what the reader ends up seeing, `list` for what to do when it fails). Put three steps on a row. Keep a step's title and its note to three lines in all.
3. Build it: `pnpm docs:diagrams`. It writes `docs/public/diagrams/<name>.svg`.
4. Open the file in a browser and watch it build once. Check that no text leaves its card and nothing overlaps.
5. Add it to the page, with a sentence of alt text that says what the picture shows: `![…](/diagrams/<name>.svg)`.
6. Run `pnpm docs:dev`, open the page, and read the diagram there: every line must be readable at the page's width without zooming.
7. Commit the spec and the built file together. When you rename or remove a spec, delete its built file too: `pnpm docs:check` fails on a built file that has no spec.

The rules of the look:

- Blue numbers are the reader of the page; black numbers are the other person. Say so in the legend.
- Motion explains order and nothing else: steps rise in one after the other, a line draws from one row to the next, then each number pulses in turn. Nothing loops back to an empty picture. A reader who turned on reduced motion sees the finished diagram, still.
- Colours come from `C` in the kit. A new colour or shape goes into the kit first, so every diagram gets it.
- Neutral examples only, as on every page.
- The kit's width and type sizes go together. Keep the width; a diagram up to 1300 high also prints on one A4 page.

`pnpm docs:check` fails when a built file no longer matches its spec, and names the file.

### Docs gate

Every pull request runs the **Docs gate** check (`.github/workflows/docs-gate.yml`). It enforces the rules above without any AI: the same input always gives the same result. All paths, patterns and lists live in one file, `scripts/docs-gate.config.json`.

The gate runs four checks:

1. **Code changes come with docs.** If the PR changes something users see (CLI commands, the config schema, `agentx.example.json`, dashboard pages, `skills/`, `apps/`, or a new `process.env.` variable) and adds or edits no page under `docs/`, the check fails. Tests, CI files and internal code do not count. PRs titled `refactor:`, `test:` or `ci:` pass.
2. **Removed things leave the docs.** The gate reads every CLI command, flag and setting before and after the PR. If the PR removes or renames one that a page still mentions, the check fails and names the page and line. This applies even when docs are skipped.
3. **Removals are marked as breaking** ([upgrade promise](docs/reference/releases.md#upgrade-promise)). If the PR removes or renames a command, flag or setting, its title needs `!` (for example `feat(daemon)!: drop oldKnob`) and its description a line `BREAKING CHANGE: <what to do when upgrading>`. That line becomes the upgrade note in the changelog. When nothing breaks, for example because the old name still works, a maintainer adds the `not-breaking` label and a line `Not breaking because …`.
4. **Changed pages follow the docs rule.** Every page the PR adds or edits must end with **Check it worked** then **If something is wrong**, use numbered lists for steps, point only at images that exist, and contain no tokens, personal home paths or real company hosts.

A fourth step lists every command, flag and setting that no page mentions. It only warns for now; it will block once the docs catch up.

A new run never cancels an older one. Editing the description or a label starts another run. Each run checks the description and labels as they were when it started, and runs can finish out of order. So if the result does not match the PR as it is now, re-run the newest **Docs gate** run (in the browser: open the check, then **Re-run jobs**).

**Skip docs for one PR.** Use this when a user-facing file changed but users see no difference, such as a reworded help string:

1. In the browser, ask a maintainer to add the `no-docs-needed` label to the PR.
2. Add a line of its own to the PR description: `Docs: not needed because <reason>`.
3. Wait for the check to run again; editing the description or the labels restarts it.

The label without a reason still fails, and so does a reason without the label.

**Older pages.** Pages written before the gate are listed in `rules.baseline` in the config file. On those pages, missing ending sections and unnumbered steps show as warnings instead of errors. Images and private data are always errors. When you fix a listed page, remove it from the list; the gate reminds you, so the list only shrinks.

**Organisation names.** Checks for a team's own host and agent names go in the `DOCS_GATE_EXTRA_FORBIDDEN` repository secret, as a JSON list of `{ "pattern": "…", "why": "…" }`. They never go in the public config file.

**Own names in the code.** `src` holds nothing that belongs to one team: no person, company, agent id, city or private project. Such values come from `agentx.json`. CI checks this with `scripts/own-names-check.mjs`. Its word list is the `OWN_NAMES_FORBIDDEN` repository secret, a JSON list of `{ "pattern": "…", "why": "…" }`. Without the secret, as on a pull request from a fork, the check passes and says it did not run.

**Run it locally** (in a terminal, from the repo root):

1. Check your branch's changed pages: `node scripts/docs-gate.mjs rules --base origin/main --head HEAD`
2. Check every page: `node scripts/docs-gate.mjs rules --all`
3. Check the docs change: `PR_TITLE="feat: my change" node scripts/docs-gate.mjs impact --base origin/main --head HEAD`
4. List undocumented commands and settings: `pnpm exec tsx scripts/docs-surface.mts > /tmp/surface.json`, then `node scripts/docs-gate.mjs coverage --surface /tmp/surface.json`

#### Check it worked

The **Docs gate** check on your PR is green. Its log ends with `Checked N page(s) against the docs rule: 0 error(s)`.

#### If something is wrong

- **It says users see a change but you only refactored.** Title the PR `refactor: …`, or use the label and reason above.
- **It names a page that mentions a removed setting.** Edit that line of the page; the log gives the file and line.
- **It flags a word that is fine.** Adjust the pattern in `scripts/docs-gate.config.json` in the same PR and say why in the description.

### UI evidence check

Every pull request runs the **ui-evidence** check (`.github/workflows/ui-evidence.yml`). If the PR changes a screen people look at, its description must show it: a screenshot or a short recording under a `## Evidence` heading. The list of screen folders lives in one file, `scripts/ui-evidence.config.json`. Today it covers the dashboard (`src/daemon/ui/`, the dashboard panels, `src/web/`), the wiki viewer, the approval cards and pop-ups, voice (`src/voice/`), the desktop installer (`src/desktop/`), the terminal app (`src/tui/`), the source folders of the Mac, Android and phone apps under `apps/` (not their build files or lockfiles), and the Raycast extension. Tests and Markdown files in those folders do not count.

The check gives one of five results:

- **No UI paths changed**: the PR touches no screen folder, so it passes.
- **Evidence found**: the `## Evidence` section holds an image or video, so it passes.
- **Overridden**: a maintainer approved skipping evidence, so it passes and the reason is shown in the check.
- **UI evidence missing**: the heading or the picture is missing. The check says which, and lists the screen files the PR changed.
- **Switched off**: a maintainer turned the check off (see the table below), so it passes.

The heading may also read `## Evidence:` or carry a note in brackets, such as `## Evidence (before and after)`.

What counts as evidence:

- A file dragged into the PR description in the browser (GitHub stores it as an attachment).
- A link to a `.png`, `.jpg`, `.gif`, `.webp`, `.mp4`, `.mov` or `.webm` file.
- A picture committed in the PR, such as `![after](docs/public/screenshots/live/after.png)`.

Hints inside `<!-- -->` comments never count.

**Add evidence** (in the browser):

1. Open your PR and click **Edit** on the description.
2. Find the `## Evidence` heading, or type it on a line of its own.
3. Drag a screenshot or recording below the heading.
4. Click **Update comment**. The check runs again.

**Skip evidence for one PR.** Use this when a screen file changed but users see no difference, such as a renamed variable:

1. In the browser, ask a maintainer to add the `no-ui-evidence-needed` label to the PR.
2. Add a line of its own to the PR description: `UI evidence: not needed because <reason>`. Replace `<reason>` with your words; the placeholder itself is not accepted.
3. Wait for the check to run again; editing the description or the labels restarts it.

The label without a reason still fails, and so does a reason without the label.

**Advisory or required.** The repository variable `QUALITY_UI_EVIDENCE_ENABLED` (the `quality.uiEvidence.enabled` switch) sets how strict the check is. A maintainer sets it in the browser under **Settings › Secrets and variables › Actions › Variables**:

| Value | What happens when evidence is missing |
| --- | --- |
| not set, or `advisory` | The **ui-evidence** check shows a grey "neutral" result. The PR can still merge. This is the default. |
| `required` | The **ui-evidence** check fails. Make it a required check in branch protection to block the merge. |
| `false`, `off` or `0` | The **ui-evidence** check shows a green "Switched off" result. It still appears, so a required check never waits forever. |

Any other value counts as `advisory`.

**Which version of the check runs.** The check uses the scripts and `scripts/ui-evidence.config.json` from the base branch (usually `main`), not from your PR. A PR that edits the list of screen folders is judged by the old list; the new list applies to the PRs that come after it is merged. Each run reads the PR description and labels when it starts, and again just before it posts its result, so a slow run that finishes after a newer one still judges the newer text. Two edits less than a second apart can, rarely, still leave the older text's result; edit the description again to re-run the check.

**Pull requests from forks.** GitHub gives a fork PR a read-only token, so its run cannot post the separate **ui-evidence** check. The job, **UI evidence job**, still runs and gives the result in its log and summary. Before making the check required, pick one of these:

- Require **ui-evidence** and accept that fork PRs wait for a maintainer to merge them by hand.
- Or require **UI evidence job** instead. In `required` mode it fails exactly when evidence is missing, and it works for forks. In the other modes it always passes, so it cannot show the grey "neutral" result.

**Run it locally** (in a terminal, from the repo root):

1. Run `PR_BODY="$(cat my-description.md)" node scripts/ui-evidence.mjs --base origin/main --head HEAD`
2. Read the first line of the output: it gives the result.

#### Check it worked

The PR shows a **ui-evidence** check. Click it: the title gives the result, and the details list the screen files and the evidence it found, or the override reason.

#### If something is wrong

- **It says the heading is missing, but it is there.** Make sure the heading is a line of its own that reads `## Evidence`, outside any `<!-- -->` comment.
- **Your picture is not found.** Drag the file into the description again, or link the file itself (ending in `.png`, `.mp4` and so on), not a page that shows it.
- **A folder is missing from the list, or should not be on it.** Edit `paths` or `ignorePaths` in `scripts/ui-evidence.config.json` in the same PR and say why in the description.
- **There is no ui-evidence check on a PR from a fork.** Forks cannot post the separate check. Open the **UI evidence / UI evidence job** job instead; its log and summary give the same result.
- **The check says "Could not run the check".** GitHub's API returned an error, so the PR was not judged. In the browser, open the **UI evidence / UI evidence job** job and click **Re-run jobs**. In `required` mode this result blocks the merge until the re-run passes.
- **Your change to the folder list has no effect on your own PR.** That is expected: the check uses the list from the base branch. It applies once the PR is merged.

### Hub page check

A pull request that changes the dashboard (`src/daemon/ui/`, the Hub's server files) runs the **Hub page check** (`.github/workflows/wall-pages.yml`). It starts the demo, opens every Hub view on a phone-sized screen (390 pixels wide) and on a desktop screen, and fails if a view shows an error in the browser console, a request fails, or the view never appears. It saves a screenshot of each view.

Every Hub page uses this one check; do not write your own. Every Hub write is also covered by one owner-only guard on the server, tested in `test/wall-owner-guard.test.ts`: put a new write under `/api/admin/wall/` and it is covered.

**Add a new Hub view to the check** (in your editor):

1. Open `scripts/wall-page-check.json`.
2. Add one line to `views`: a short `name`, the `path` that opens the view (for example `/hub#status=open&view=cost`), and a `ready` selector that exists once the view has drawn (for example `#wall-cost > *`).
3. Commit it in the same pull request as the view.

**Run it locally** (in a terminal, from the repo root, with Chrome or Chromium installed):

1. Run `pnpm build`, then `pnpm docs:demo`, and leave it running.
2. In a second terminal, run `pnpm docs:seed`.
3. Run `WALL_CHECK_TOKEN=docs-demo-only-token node scripts/wall-page-check.mjs`. Add `--only cost` to check one view.

#### Check it worked

The last line reads `32/32 passed` (sixteen views, two sizes each). On a pull request, the **Hub pages / Hub page check** job is green, and its **wall-pages** artifact holds the screenshots.

#### If something is wrong

- **`not drawn within 20s`.** The view's `ready` selector never appeared. Check the selector in `scripts/wall-page-check.json`, or open the screenshot to see what the page showed.
- **`HTTP 401`.** The check had no token. Set `WALL_CHECK_TOKEN` to the demo's dashboard token.
- **`Set CHROME_PATH`.** Chrome was not found. Set `CHROME_PATH` to the Chrome or Chromium program.

### Reproduce the screenshots

With Node.js 22.19 or newer, up to 26, and Chrome or Chromium installed:

```sh
pnpm build
pnpm docs:demo
# In a second terminal:
pnpm docs:seed
pnpm docs:shots
```

The demo uses scripted replies and fictional review fixtures. Its channels and
schedules stay disabled. The seed switches one schedule on for a single run and
then off again, so it can take up to two minutes. The last shot, a running task
on the Live tab, starts a scripted task that takes a minute. The capture script only accepts the isolated dashboard
at `http://127.0.0.1:18931`. Set `CHROME_PATH` if your browser is elsewhere, or
`DOCS_SHOTS=live,operations` to capture a subset. Stop the demo with Ctrl-C.

#### The phone app

The phone pictures under `docs/public/screenshots/mobile-app/` come from a
small stand-in server, not from the demo: it answers the app's API with
scripted data (two computers, two agents, a few conversations) and binds only
to this machine. No agent runs and no device is paired. In a terminal, from
the repo root:

```sh
pnpm docs:shots:mobile
```

It starts the stand-in (`test/fixtures/mobile-app-preview.ts`), opens the
app in a headless browser at the size of a 390 × 844 phone, walks through
every documented screen (chat, voice, fleet, activity, alerts, the camera
sheet and the pairing page) and writes the pictures. The camera pictures use
the browser's built-in test pattern, never a real camera.
`DOCS_SHOTS=chat,fleet pnpm docs:shots:mobile` captures a subset; the names
are the file names without `.png`. One picture, `camera-watch.png`, is the
watch page on a computer and is not part of this set.

The same stand-in serves `node scripts/check-mobile-ui.mjs`, the browser
regression check for the phone app (it expects a browser listening for
DevTools on port 9222).

### Social preview image

The social preview is the card a chat app or social site shows when someone pastes a link to the repository. GitHub shows its own default card until the repository owner uploads an image in the repository settings. GitHub has no API for this setting, so a script or an agent cannot do it.

The image is built from a page, not drawn by hand: `docs/.scripts/social-preview/template.html` holds the words, the AgentX mark and the palette, and `docs/public/social-preview.png` is the built file, 1280×640 (the size GitHub recommends). The headline is the README's first line, word for word; when that line changes, change the template too. The headline is set in Archivo Black and the rest in Archivo; both fonts ship in `docs/.scripts/social-preview/fonts/` under the SIL Open Font License. Edit the template, never the PNG.

To change the words or the look (in a terminal, from the repo root, with Chrome or Chromium installed):

1. Edit `docs/.scripts/social-preview/template.html`.
2. Run `pnpm docs:social-preview`. It writes `docs/public/social-preview.png`, and stops with a message if a text colour falls under the WCAG AA contrast ratio (4.5:1) or if text leaves the card. Set `CHROME_PATH` if your browser is elsewhere.
3. Open the PNG and read it at a small size, as it will appear in a chat.
4. Commit the template and the PNG together. `pnpm docs:social-preview --check` fails when they no longer match. The comparison is byte for byte, so another Chrome version or OS can fail it with an unchanged template; rebuild and look at the result before you commit it.

To put it on the repository (in the browser, as the repository owner):

1. Download `docs/public/social-preview.png` from the `main` branch.
2. Open the repository on GitHub and click **Settings**.
3. On the **General** page, scroll to **Social preview** and click **Edit**, then **Upload an image…**.
4. Choose the downloaded file and wait for the preview to update.

#### Check it worked

1. Paste the repository link into a Slack or Discord message, or into any link-preview tool. The card shows the AgentX image.
2. Run `pnpm docs:social-preview --check`. It prints `social-preview.png matches its template.`

#### If something is wrong

- **The old card still shows.** Link previews are cached. Try again after a few hours, or use the site's own cache refresh (for example the X or LinkedIn post inspector).
- **The image looks cropped.** Some sites crop the card to 1.91:1. The script stops when text comes within 72px of the left, right or bottom edge; keep it inside that margin when you edit.
- **The script says a font did not load.** The font files are missing from `docs/.scripts/social-preview/fonts/`; restore them from git.
- **The script says Chrome did not start.** Set `CHROME_PATH` to the Chrome or Chromium binary.

## Filing issues

People are the heart of this project, and every contribution is equally welcome, however it was written. There are two ways to open an issue.

**Write it yourself**

1. Open the [new issue page](https://github.com/anis-marrouchi/agentx/issues/new/choose).
2. Pick a form: Bug report, Enhancement, Feature, Integration (channel, MCP server, skill or model provider), Idea, or Docs.
3. Fill it in and press **Create**.

**Let your agent help**

1. Install the skill in your agent's workspace: `agentx skill install anis-marrouchi/agentx/agentx-contribute`
2. Ask your agent to help you file an AgentX issue.
3. Review the draft together. The agent checks for duplicates and gives you a link to a filled-in form.
4. Open the link, check it, and press **Create** yourself. Nothing is posted for you.

The helper drafts only with a model from [`contrib/models.json`](contrib/models.json), which keeps drafts clear and consistent. With another model it kindly points you to the web form. The [contribute guide](docs/guides/contribute.md) has the details.

For a bug, include your AgentX version (`agentx --version`), operating system, installation method, steps to reproduce, and what you expected. Remove secrets and private data from logs and config first.

### Voting

The community decides together what matters most.

1. Open the [open requests, most voted first](https://github.com/anis-marrouchi/agentx/issues?q=is%3Aissue+is%3Aopen+sort%3Areactions-%2B1-desc).
2. Add a 👍 reaction under the first message of each request you care about. That is your vote; comments do not count, so discussion stays free.
3. Before you open a new request, you are warmly invited to vote on a few open ones. It is never required.

The issue author's own reaction, bots, and accounts younger than 7 days are not counted. Bugs are fixed by severity, as described in the [maintainer runbook](.github/maintainer/TRIAGE.md), not by votes. Every day a GitHub Action updates the **Most requested** list in the README (top 5 with at least 5 votes) and the [full ranked list](docs/community/most-requested.md). The numbers live in [`contrib/voting.json`](contrib/voting.json). Votes help guide the roadmap; maintainers make the final decisions and explain them.

## Security

Do **not** open public issues for vulnerabilities. Follow the [security reporting instructions](SECURITY.md#reporting-a-vulnerability).

## Branch protection

`main` only accepts a pull request whose **CI** checks passed. The rules live in `scripts/branch-protection.mjs`, so they are written down and can be put back the same way:

- Every job in `.github/workflows/ci.yml` is a required check, and only GitHub Actions can satisfy it. Today that is `test`, which also builds the package.
- `test` always reports. When a PR changes only pages and pictures under `docs/`, Markdown files in `notes/` or the repo root, or files under `apps/`, CI skips the four test parts and the build, and runs only the tests that read those files. Any other changed file, any deleted file and every push to `main` run everything. The rule is in `scripts/ci-scope.mjs`.
- The checks are not strict: a PR does not have to be brought up to date with `main` before it merges.
- The rules apply to admins too. Every PR here is opened and merged by one admin account, and without this that account skips every rule.
- No approving review is required, because an author cannot approve their own PR.
- Nobody can force-push to `main` or delete it.

Changing these rules is a repository settings change. Run the script only with the owner's go, signed in to `gh` as a repo admin.

**Turn it on** (in a terminal, from the repo root):

1. Preview the request: `node scripts/branch-protection.mjs --dry-run`
2. Apply it: `node scripts/branch-protection.mjs`

**Turn it off** (rollback):

1. Preview the request: `node scripts/branch-protection.mjs --off --dry-run`
2. Remove it: `node scripts/branch-protection.mjs --off`

Release PRs get the same checks as any other PR, so they still merge. A new job in `ci.yml` becomes required the next time the script runs. A job with a `matrix` posts one check per combination; the script stops and asks you to list those names by hand.

#### Check it worked

1. In a terminal, run `gh api repos/anis-marrouchi/agentx/branches/main/protection`.
2. The answer lists `test` under `required_status_checks.checks` and shows `"enforce_admins": { "enabled": true, … }`.
3. In the browser, a PR with a red `test` check shows **Merging is blocked**; once `test` is green, the merge button works.

#### If something is wrong

- **The script says `Not Found` or `Resource not accessible`.** Your `gh` login is not a repo admin. Run `gh auth status` and sign in with an admin account.
- **A PR waits forever on `test`.** CI did not run on it. In the browser, open **Actions**, find the **CI** run for the PR and approve it, or start **CI** on the PR's branch with **Run workflow**. Do not remove the protection to get one PR in.
- **An older commit shows a cancelled `test`.** CI stops its run on a branch when a newer push arrives. Only the PR's latest commit counts for merging, so you can ignore it.
- **The script says `--repo needs a value`.** A flag was given without its value, or with another flag in its place. Write it as `--repo owner/name` or `--branch name` (`--repo=owner/name` also works).
- **`--off` says `Branch not protected`.** There was nothing to remove; `main` is already unprotected.

## Releases

Use Conventional Commits (`fix:`, `feat:`, and `!` / `BREAKING CHANGE:` for incompatible changes; see the [upgrade promise](docs/reference/releases.md#upgrade-promise)). Release Please opens a PR on `main` with the next package version and generated `CHANGELOG.md`. Merge that release PR to create the tag and start npm publication in the same workflow. The pull request that finishes an issue closes it: its description says `Closes #N` (see the pull request template), and a PR that does only part says `Refs #N` and what is left. Merging a release PR closes no issue: the workflow rewrites Release Please's ", closes #N" notes as ", refs #N". The publish job checks types, tests, docs, build output, and package contents first. After it publishes, the **Install matrix** workflow installs the new version with npm, `install.sh` and Docker on Linux and macOS, and records the pass rate the README badge shows on the `install-matrix-status` branch.

Configure npm trusted publishing for package `agentix-cli`, repository `anis-marrouchi/agentx`, workflow `release.yml`, using [npm's setup guide](https://docs.npmjs.com/trusted-publishers/). The workflow uses OIDC and does not require an npm token secret. A failed publication can be retried by dispatching **Release** with the existing `vX.Y.Z` tag. The workflow checks that the tag matches the package version and belongs to `main`.

Release Please uses the built-in GitHub token unless `RELEASE_PLEASE_TOKEN` is configured. With the built-in token, release PR checks may be suppressed or require approval. Inspect Actions: approve the individual generated-PR runs when they show `action_required`, or dispatch checks on the release branch when no run exists. Do not weaken repository-wide protections just to make checks run. Publication always runs its own validation. [Release Please documentation](https://github.com/googleapis/release-please-action).
