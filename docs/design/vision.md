# Hub vision

This page says what the AgentX Hub is for, the rules every screen follows, and which old screens must not come back. Read it, and the screen register (`docs/design/screens.md`), before you design, build or review any Hub or phone screen.

A screen is "superseded" when a merged pull request (PR) replaced it. Do not rebuild a superseded screen, even when an old issue, review note or screenshot asks for it.

## What the Hub is for

The Hub is the one app, on the desktop and on the phone, where the owner talks to agents and sees their work. The middle of the screen is the chat with the chosen agent. Around it: what needs the owner, what is running, and the tasks, jobs and settings behind them. It follows the Orca layout and style (#2101), with the AgentX name and logo.

## Principles

Each line names the merged PRs that set it.

1. **One app, one look.** Screens are built in the React Hub shell only (#2240, #2430, #2602). The old HTML pages (`src/daemon/ui/pages/wall*.ts`) are frozen: no new work there. Desktop and phone share one set of styles (#2101).
2. **Chat in the middle.** The centre of the Hub is the chat with the selected agent (#2168, #2174).
3. **One ask box everywhere.** Every place where you write to an agent uses the approved composer card: text, mic with send on stop, files (#2182, #2267, #2365, #2462). A box without the mic is a bug.
4. **One side menu.** Short, grouped, the same on every page, following the saved menu (#2211, #2278, #2388, #2473, #2602).
5. **One place per thing.** One Task page per request (#2476, #2478, #2532). One live sidebar for what is running (#2562). One Settings (ST1 to ST5, #2409, #2481). Feed and List share one frame (#2387, #2596).
6. **Needs you first.** What waits on the owner is at the top, short, and opens on the question in one click (#2183, #2510, #2574).
7. **Simple by default, more on demand.** Extra controls stay behind a fold, chip or menu (Rule B in `CLAUDE.md`; #2313, #2430).
8. **Quiet Orca style.** Monochrome, dense, calm, built with the orca-design skill (#2394, #2432).

## Superseded, do not rebuild

| Old screen or part | Replaced by |
|---|---|
| Old HTML Hub pages (`wall*.ts`) as the main Hub | React shell: #2430, #2491, #2514, #2590, #2602 |
| Desktop view in the middle of the Hub | Agent chat: #2168, #2174 |
| Old composer bar | Composer card with mic: #2182, #2267, #2462 |
| Old Task page (wall chat) | React Task page: #2476, #2478, #2532 (mic restored in #2616) |
| Old Settings page | New Settings ST1 to ST5: #2409, #2417, #2418, #2443, #2450, #2416, #2481 |
| 19-item menu, a menu per page | One side menu: #2211, #2388, #2602 |
| Live, Running now and Happening now as three lists | One live sidebar: #2562 |
| Dashboard (`/mesh`) as a separate app | Hub Operations page: #2553 |
| Raw prompt text as row titles | Short task titles: #2183 |

## Changing the vision

A UI PR body has one line: `Vision: fits` or `Vision: changes <what>`. A change to this page, or a PR that goes against it, needs the owner's yes, quoted in the PR with its date. The reviewer refuses a UI PR without the line.

## Check it worked

1. Open the PR you are reviewing and find its `Vision:` line.
2. Check each screen it touches against the principles and the superseded table above.

## If something is wrong

- A PR rebuilds a screen from the superseded table: stop the review and point to the PR that replaced it.
- A principle here does not match what is merged: open an issue and ask the owner which one is right; do not change this page without that yes.
