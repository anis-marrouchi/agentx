# The desktop simulator (#2639)

The /try page shows a simulated desktop: a terminal, a dock, and the AgentX
app window. The app window runs **the real Hub** (`src/hub`, the same build
the daemon serves) on a fake backend, so every screen looks exactly like
the installed app. No daemon, no model, no network: the examples are data
files.

## How it fits together

| Part | File | What it does |
|---|---|---|
| Scene | `DesktopSim.vue`, `DesktopWindow.vue`, `SimTerminal.vue`, `SimCursor.vue` | Desktop, windows, pointer, caption, the toolbar (examples, Play/Pause, Restart, Full screen) |
| Player | `player.ts` | Runs a scenario's steps in order; abortable; tested in `test/docs-sim-player.test.ts` |
| Bridge | `bridge.ts` | The scene's line to the app window (postMessage) |
| App page | `app/sim.ts`, `app/dom.ts` | Inside the app window: starts the Hub, finds/clicks/types on the targets |
| Fake backend | `app/backend.ts` | Answers the Hub's `/api/...` reads and writes from the scenario's seed |
| Examples | `scenarios/*.json` | One file per example (`types.ts` has the shape) |
| Build | `docs/.scripts/build-sim-app.mjs` | Builds the Hub + app page into `docs/public/try/app/` (not committed); `docs:dev`, `docs:build` and `docs:check` run it |

## Add an example

1. Copy `scenarios/ask-an-agent.json` to `scenarios/<id>.json`. Set `id`, `title` (a few words) and `blurb` (one sentence).
2. **seed**: the agents (`status`: `idle`, `working` or `done`), any chat `threads` they already have, and the questions `waiting` on you.
3. **steps**, in order. Each is one of:
   - `{"do":"caption","text":"…"}`: the line at the bottom. `""` hides it.
   - `{"do":"wait","ms":1500}`
   - `{"do":"terminal.open"}`, `{"do":"terminal.type","text":"agentx …","output":["…"]}`, `{"do":"terminal.close"}`
   - `{"do":"app.open","hash":"#page=home&agent=<id>"}`: opens the app on a Hub page.
   - `{"do":"app.go","hash":"#page=home&pane=waiting"}`
   - `{"do":"app.click","target":"text:Waiting on you"}`: the pointer moves there and clicks.
   - `{"do":"app.type","target":"placeholder:Message","text":"…"}`
   - `{"do":"app.push","event":{…}}`: something happens on the backend:
     `{"kind":"reply","thread":"<thread id or agent id>","text":"…"}` (streams word by word; markdown works),
     `{"kind":"waiting","item":{…}}`, `{"kind":"agent","agent":"<id>","status":"working"}`.
   - Targets: `text:<words on it>`, `label:<aria-label>`, `placeholder:<start of the placeholder>`, `css:<selector>`.
4. Add the file to the list in `../components/TryDesktop.vue`.
5. Run `pnpm docs:dev`, open `/try`, and play it. A target that is not on screen stops the example with its name in the caption.

Only invented people, companies and projects in examples.

## Screenshots and clips

The scene root carries `data-sim-state` (`idle`, `playing`, `paused`, `done`), `data-sim-scenario` and `data-sim-step`, so a headless browser can wait for a step and take a shot. The app window always draws the Hub at 1280 × 800 and scales it, so shots match at every size.

## Keeping it current

The app window is built from `src/hub` on every docs build, and `docs.yml` also runs on `main` when `src/hub/**` changes, so the live demo follows the Hub. When the Hub starts reading a new `/api/...` path that an example needs, add it to `app/backend.ts` (unknown paths answer 404, which the Hub shows as "nothing yet").
