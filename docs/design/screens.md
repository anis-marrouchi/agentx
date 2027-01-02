# Hub screen register

This page lists every Hub and phone screen: where its current code lives, the last merged pull request (PR) that set its approved design, and what is left of its old page. Read it with the [Hub vision](./vision.md) before you design, build or review a screen. When builders and reviewers work from their own memory of a screen, superseded designs come back after merges (issue #2616). This page is the one record they share.

**Current** means what the owner sees by default: the React Hub (`src/hub/`), unless a row says otherwise. The old HTML pages (`src/daemon/ui/pages/wall*.ts`) are still served to people who are not the owner, with `?legacy=1`, and for pages listed in `dashboard.hub.legacyPages`. So they are frozen, not removed yet (#2457 removes them as their React page lands).

## Screens

| Screen | Current code | Last approved PR (sha) | Old page |
|---|---|---|---|
| Chat (agent conversation) | `src/hub/pages/ShellPage.tsx`, agent turn (steps, thinking) `src/hub/shell/AgentTurn.tsx` | #2462 (46694ca1), agent turn Hub review batch 7 (this PR); empty chat asks you to talk, with the mic outlined and the agent count (#3734) | `wall-chat.client.ts`: frozen |
| Composer card (ask box; on the Task page, Pause beside Stop, then Resume) | `src/hub/shell/Composer.tsx`, recorder `src/hub/shell/Mic.tsx` | #2462 (46694ca1), mic #2267 (8b29cdcb), recorder shared in #2616, Pause and Resume of #2365 restored for #2101 (#2682), Pause / Stop / Mute while an answer is said aloud (phone #224, 30233186) restored for #2101 (#2683) | `wall-chat-input.client.ts`: frozen |
| Shell frame (Back and Forward in the bar, side menu and right column resize and fold) | `src/hub/pages/ShellPage.tsx`, `src/hub/shell/panels.ts`, `src/hub/shell/PanelGrip.tsx` | #2339 (fb0d8c13), restored in the React shell (#2101, this PR) | `hub-panels.ts`: old frame's own controls, still drawn for the old pages |
| Side menu | `src/hub/shell/SideMenu.tsx`, `src/hub/shell/EngineMark.tsx`, on old pages `src/hub/shell/HubMenuFrame.tsx` | #2602 (9efa5927), engine logo on each agent row with a hover popover: engine, state, what it is on (or asks, or last answered), how long its run has gone, model, computer (#2641), the engine and model the run really used with **Set to** and **Why** when a chat moved (this PR), then Chat, Open run, Pause / Resume (owner) and Stop run with confirm, the status bar's R28f actions (Machines rows #2374 9e10233d, #2615 2280879d) restored for #2101 (#2683) | old rows in `wall.ts` step aside (`.is-react-menu`) |
| On this Mac (Claude Code, Codex and Gemini CLI sessions in the side menu and in the chat's agent switch, and one session's thread; a box to write to a Claude Code session, answered with /inbox there) | `src/hub/shell/LocalSessions.tsx`, `src/hub/pages/ShellLocalSession.tsx`, `src/hub/shell/AgentSwitch.tsx`, data `src/hub/local-sessions.ts`, daemon `src/attach/local-sessions.ts`, `src/attach/hub-talk.ts`, hooks `src/attach/install-other.ts` | #2776 (#2109 PR1), #3170 (#2109 PR2), #2109 PR3 (this PR) | none |
| Live sidebar (need you, unread, working) | `src/daemon/ui/pages/hub-agents.ts` (shared with React) | #2562 (bedc8ffc) | none |
| Feed and List | `src/hub/feed/FeedPage.tsx` (`#page=feed-preview`) | #2596 (f205213a), an open request's plan step under the card's text and under the List's status word, in the Tasks words (#3562, this PR) | `wall-feed.client.ts`: frozen; its List got the same stage line (#3562) |
| Tasks (by project) | `src/hub/pages/ShellTasks.tsx` | #2601 (cd41cb37), stage line #3466 | none |
| Task page (one per request, as a chat: thread, composer with Pause, Stop and Resume, panel tabs) | `src/hub/task/TaskPage.tsx`, `src/hub/task/TaskRuns.tsx` | #2586 (5b5e8dba), stage line #3466, runs #2478 (4656e42c), links #2532 (e6432bad), chat R18, Pause and Resume of #2365 restored for #2101, one due time with "no estimate yet", a guess's author and the history fold (#3340, PR #3944) | `wall-task.client.ts`, `wall-task-ctl.ts`, `wall-task-session.ts`: frozen |
| Session tab and Files (Run artifacts, Project, Workspace, Session, Changes, File) | `src/hub/shell/SessionTab.tsx`, `src/hub/shell/FilesPanel.tsx`, `src/hub/shell/ChangesTab.tsx` | #2612 (e022a422), Changes and File tabs of #2188 restored for #2101 (this PR); #3261: the Session tab's first line says `Runs on <computer>` for a moved chat | `wall-context.client.ts`, `wall-diff.client.ts`: old right panel |
| Waiting on you (Desk) | `src/hub/pages/ShellWaiting.tsx`, `src/hub/pages/NeedsWizard.tsx` | #2559 (1bbe88ef) | none |
| Jobs | `src/daemon/ui/pages/wall-jobledger.ts` (old page, still current) | #2574 (db904e78), the chain and root id in an opened job #3341 (this PR) | current: not moved to React yet |
| Agents (add, edit, remove) | `src/daemon/ui/pages/wall-agents.ts` (old page, still current) | #2698 (14aae479) | current: not moved to React yet |
| Events (event types, listeners, history: who each event woke, replies) | `src/daemon/ui/pages/wall-events.client.ts` (old page, still current), data `src/daemon/wall-events.ts`, catalog and listeners `src/events/catalog.ts` | #3095 PR (rows, folds and state pills of Jobs #2574); #3096 PR (Event types and Listeners folds, closed at first) | current: not moved to React yet |
| Settings (including local Whisper setup and the R6 Add agent template picker) | `src/hub/settings/` (ST1 to ST5), picker in `AddAgentDialog.tsx` | #2580 (9da50467), one menu #2481 (b38b435b); #3396: Voice › Hears with and Speaks with list This computer, a provider without its key reads "(needs a key)"; #3612: This computer's Hears with model lists Whisper, Whisper small and Whisper base; #3693: Voice › Share my screen with Gemini, off by default, shown only when Talk engine is Gemini Live; #3668: Talk engine lists Captions only, with Hears with and no Speaks with; #3802: Voice › More talk settings and Spoken answers, two closed folds under Talking with the orb; #3833: Voice › Talk model (shown with Captions only, else in More talk settings) and Talk model effort (in the fold); #3894: Voice › More talk settings has Early answer and Act while I speak, both off by default, Agent voice only; #3908: Voice › Speech to text per language, a closed fold after More talk settings, one row each for Arabic, French and English, all on Same as the main setting; #3962: a Decisions pane under Work, after Approvals: one main switch, the services with their keys, and one Off / Watch only / On row per decision, three rows open and the rest in closed folds; #3962: Voice › Orb and Lumen, on a Mac only: the three switches of the app's menu, each grey with its reason while Lumen or the app is closed | `wall-settings*.client.ts`: frozen |
| Workflows | `src/hub/pages/ShellWorkflows.tsx` | #2590 (5b8379bc) | `wall-workflows.client.ts`: frozen |
| Activity | `src/hub/pages/ShellActivity.tsx` | #2491 (d63a0e79) | `wall-activity.client.ts`: frozen |
| Org | `src/hub/pages/ShellOrg.tsx` | #2622 | `wall-org.client.ts`: frozen |
| Wiki (in the shell, the Hub's look on `/admin/wiki/`) | `src/hub/pages/ShellWiki.tsx`, data `src/hub/wiki.ts`; the wiki itself `src/wiki/serve.ts` | #2457 Wiki PR | none: `/admin/wiki/` stays the wiki's own page |
| Sessions (running now, paused, machines, coming up) | `src/hub/pages/ShellSessions.tsx`, data `src/hub/sessions.ts` | #2457 Sessions PR | `wall-live.client.ts`: frozen; Spaces still play there |
| Usage (cost and monthly caps) | `src/hub/pages/ShellUsage.tsx`, data `src/hub/usage.ts` | #2457 Usage PR | `wall-cost.client.ts`: frozen |
| Queue (what holds new work, sensor incidents with their owner, waiting and running runs, messages held, planned work with its slot, a status line per agent) | `src/hub/pages/ShellQueue.tsx`, data `src/hub/queue.ts`; toasts `src/hub/IncidentToasts.tsx` (#3178) | #3192 (1b4657592), #3221 (60d51950c), run details and links (#3365), wait reasons, estimates and agents #3298, who asked first on passed-on work #3341, up next with slots #3342 (this PR) | none |
| Projects | `src/hub/pages/ShellProjects.tsx` | #2461 (abada158) | none |
| Ideas (the owner's inbox, Start dialog) | `src/hub/pages/ShellIdeas.tsx`, data `src/hub/ideas.ts`; phone `src/daemon/ui/pages/app-ideas.client.ts` | #2156 PR 2 | none |
| Mobile app page | `src/hub/pages/ShellMobile.tsx`, `src/hub/pages/PhonePreview.tsx` | #2520 (13bee1e4), Copy-to-check and phone scroll #2947 (Hub review batch 14) | `hub-nav.ts` (`hubMobilePageHtml`, served at `/hub#page=mobile`): live, not frozen |
| Talks (saved live talks; one marked Nothing heard when no words from you came in) | `src/hub/pages/ShellTalks.tsx`, data `src/hub/talks.ts` | #2979, Nothing heard #3911 (this PR) | none |
| Phone app | `src/daemon/ui/pages/app*.ts` | Chat #2576 (a097f37e), Desk #2600 (a1cea5aa), Settings #3891, live talk in Chat #3269, mute #3929 | none |
| Desktop orb (the one voice element: a small ball of bright colours in a polished silver rim at the side of the screen, completely still and without a glow at rest. The ball, its words, the two mutes and Lumen's drawing are one dark glass shape in both themes: ball, words, picture, full. It grows out of the ball inwards and goes back into it with one motion that can be cut in on; the ball moves by itself only off the text cursor (a hand on the ball, on the picture or on the bar under it moves it all), and Reduce motion changes it at once. On macOS it is the ball while you type, and takes the other side when it would cover the text cursor. One microphone and one speaker button, always at the same place next to the ball, red and in view while off; names show inside the shape; close, shrink and full screen in the far corner, in sight while a drawing is open; beside plain words only the size button, under the pointer. Shrink and close never end a live talk. The ball talks, stops and ends. Listening cyan, thinking violet, speaking orange, in a live talk too; words in Geist and IBM Plex Sans Arabic) | `apps/desktop/resources/orb/` (the shape and its control: `orb-shape.js`), `apps/desktop/src/orb-picture.ts`, menus `apps/desktop/src/menu.ts` | hover words #3576, the two mutes and Lumen #3918, the side snap #3922, the bright colours and fonts #3923, the still ball and the silver rim #3925, the still idle orb and the glow that follows the real state #3927, one shape for the ball, the words and the drawing #3946, the drawing opens again in the next talk #3948, the drawing moves when pulled #3951, its window buttons #3952, out of the way of typing #3941, drawings on spoken lines #3967, a drawing to play with #3980, graphs with a grid, numbers and fixed colours #3988, touch, circle and point on a drawing #3993, cards of a GitHub or GitLab issue (#4001), of a pull or merge request, of a test case, and of what is being worked on in a project, apart from what waits #3982, class and sequence diagrams, mind maps and diagrams that change while you talk #3995, solids that turn and open #3988, one shared card for all of these cards, which opens into detail and turns over, light or dark with the system #4012 (this PR) | The words card beside the ball, its Mute and End buttons, and the marks' labels outside the ball (before #3946). Cards drawn on the picture, with a progress bar (before #4012). AgentX Voice's orb (`apps/mac-voice/`): being replaced, still installable |

Jobs, Agents and Events are the three screens still built on old pages. Until #2457 moves them, their old files are current: change them there, not in a new React copy.

## Frozen old files

The **Hub screen gate** check (`scripts/hub-screen-gate.mjs`) reads this table from the base branch. It fails a PR that changes one of these files unless the PR body has a line `Old page change: <reason, with the issue number>`. Use that line only for a fix that people who still get the old page need, such as a guest or a `legacyPages` user.

| Old file | Status | Replaced by |
|---|---|---|
| `src/daemon/ui/pages/wall-chat.client.ts` | frozen | Chat in `ShellPage.tsx` |
| `src/daemon/ui/pages/wall-chat-input.client.ts` | frozen | `Composer.tsx` |
| `src/daemon/ui/pages/wall-feed.client.ts` | frozen | `FeedPage.tsx` |
| `src/daemon/ui/pages/wall-task.client.ts` | frozen | `TaskPage.tsx` |
| `src/daemon/ui/pages/wall-task-ctl.ts` | frozen | `TaskPage.tsx` |
| `src/daemon/ui/pages/wall-task-session.ts` | frozen | `TaskRuns.tsx` |
| `src/daemon/ui/pages/wall-settings*.client.ts` | frozen | `src/hub/settings/` |
| `src/daemon/ui/pages/wall-workflows.client.ts` | frozen | `ShellWorkflows.tsx` |
| `src/daemon/ui/pages/wall-activity.client.ts` | frozen | `ShellActivity.tsx` |
| `src/daemon/ui/pages/wall-org.client.ts` | frozen | `ShellOrg.tsx` |
| `src/daemon/ui/pages/wall-live.client.ts` | frozen | `ShellSessions.tsx` (joining and starting a Space still open the old Live page) |
| `src/daemon/ui/pages/wall-cost.client.ts` | frozen | `ShellUsage.tsx` |

Files the React Hub still imports (`hub-agents.ts`, `hub-folds.ts`, `wall-cost.ts`, `wall-feed-model.ts`, `wall-files.ts`, `wall-sidebar.ts`, `wall-tree.ts`) are shared code, not frozen.

## Boxes you write to an agent in

Every one of them has the mic, from the one recorder in `src/hub/shell/Mic.tsx`. `test/hub-screen-contract.test.ts` reads this table and fails when a box loses it.

| Box | File | Form label |
|---|---|---|
| Composer card (agent chat, and the Task page's comment and run steer, #2101 R18) | `src/hub/shell/Composer.tsx` | `data-shell="composer"` |
| Feed new task | `src/hub/feed/FeedPage.tsx` | `aria-label="Give an agent a task"` |
| A Claude Code session on this Mac (waits for /inbox there, #2109 S3) | `src/hub/pages/ShellLocalSession.tsx` | `aria-label="Write to this session"` |

## Keep this page true

1. A PR that changes a screen updates its row: the code path, and the PR number with its merge sha once merged.
2. A PR that adds a box you write to an agent in adds a row to the boxes table and uses `MicButton` or `BoxMic` from `Mic.tsx`.
3. A PR that moves a screen to React marks the old file `frozen` here; the PR that deletes it marks it `removed`.

## Before you start older queued UI work

When a UI issue, review note or follow-up has waited more than 24 hours, check its screen's row here before you build. If its last approved PR is newer than the note, or its old file is frozen, the work may target a superseded screen. Say so on the issue, with the row, and stop until the requester confirms. Rebase UI PRs on current main before review.

## Check it worked

1. Open a PR that changes a frozen file without an `Old page change:` line: the **Hub screen gate** check fails and names the file.
2. Run `npx vitest run test/hub-screen-contract.test.ts`: it passes on main.

## If something is wrong

- The gate fails on a file that is current, not frozen: fix its row here in its own PR first; the gate reads the base branch.
- A screen's row points at a PR that was reverted or replaced: update the row to the PR now on main, and name the reason in that PR.
