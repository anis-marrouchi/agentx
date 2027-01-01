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
| Fake backend | `app/backend.ts` | Answers the Hub's `/api/...` reads and writes the examples drive (chat, feed, Task page, Waiting on you) from the scenario's seed |
| Seed modules | `app/seed-settings.ts` (+ `-state`, `-data`), `app/seed-pages.ts` (+ `-data`) | Everything else the Hub reads (Settings, side pages, the menu, the feed's past requests), made up for Olive & Co from the example's agents (`app/seed-types.ts`) |
| Old frame | `app/frame.ts` | The old Hub frame's slot, so the feed and the Task page get the side menu (desktop column, phone sheet) |
| Files, Browser | `SimFiles.vue`, `SimBrowser.vue`, `desktop-content.ts` | The dock's Files and Browser windows: the project folder and three browser tabs |
| Orb | `OrbSim.vue`, `orb/host.ts`, `orb/sim-bridge.js`, `orb/picture.js`, `orb-pictures.ts` | The desktop app's own orb page (`apps/desktop/resources/orb`) in a frame over the scene. `orb/host.ts` plays the app's side of it with the app's own rules for the place (`orb-place.ts`), and the simulated talk a visitor starts. Tested in `test/docs-sim-orb.test.ts` |
| Examples | `scenarios/*.json` | One file per example (`types.ts` has the shape) |
| Orb build | `docs/.scripts/build-sim-orb.mjs` | Copies the orb's files into `docs/public/try/orb/` (not committed), part of the build below. Nothing in them is redrawn here: a change to the app's orb shows on /try with the next docs build |
| Build | `docs/.scripts/build-sim-app.mjs` | Builds the Hub + app page into `docs/public/try/app/` (not committed); `docs:dev`, `docs:build` and `docs:check` run it |

## Add an example

1. Copy `scenarios/ask-an-agent.json` to `scenarios/<id>.json`. Set `id`, `title` (a few words) and `blurb` (one sentence).
2. **seed**: the agents (`status`: `idle`, `working` or `done`; `model` optional, default the current Sonnet from `src/agents/conventions/seed-models.ts`), any chat `threads` they already have, the questions `waiting` on you, the `requests` already on the feed, and `loadMs`: how long each page's first read takes (default 60), so the Hub's own loading skeletons show.
3. **steps**, in order. Each is one of:
   - `{"do":"caption","text":"…"}`: the line at the bottom. `""` hides it.
   - `{"do":"wait","ms":1500}`
   - `{"do":"terminal.open"}`, `{"do":"terminal.type","text":"agentx …","output":["…"]}`, `{"do":"terminal.close"}`
   - `{"do":"window.open","window":"files","page":"reports/sales-week-48.md"}` or `{"do":"window.open","window":"browser","page":"issue"}` (tabs `issue`, `shop`, `docs`), and `{"do":"window.close","window":"files"}`: the Files and Browser windows (their content is in `desktop-content.ts`). Computer only.
   - `{"do":"app.open","hash":"#page=home&agent=<id>"}`: opens the app on a Hub page.
   - `{"do":"app.go","hash":"#page=home&pane=waiting"}`
   - `{"do":"app.click","target":"text:Waiting on you"}`: the pointer moves there and clicks.
   - `{"do":"app.type","target":"placeholder:Message","text":"…"}`
   - `{"do":"app.push","event":{…}}`: something happens on the backend:
     `{"kind":"reply","thread":"<thread id or agent id>","text":"…"}` (streams word by word; markdown works),
     `{"kind":"waiting","item":{…}}`, `{"kind":"agent","agent":"<id>","status":"working"}`,
     `{"kind":"request","request":{"id":"req-…","headline":"…","agent":"<id>","plan":[{"name":"…"}]}}` (a new row on the feed, under Working),
     `{"kind":"run","request":"req-…","lines":[…],"result":"…"}`: a run of that request. Each line streams on the Task page `lineMs` apart (default 900):
     a string is reply text, `{"tool":"Read","input":"{…}","result":"…"}` a tool call that folds with its result, `{"thought":"…"}` a thought,
     `{"plan":0,"state":"active"|"done"}` ticks a plan step. With `result` the request ends Done and the text (markdown) is in the Result tab.
     The run plays on while the next steps run (open the Plan tab while it works); `"await":true` waits for its end.
   - `{"do":"orb","show":true}` shows the orb. Then any of: `"state"` (`idle`, `listening`, `thinking`, `speaking`), `"size"` (`orb`, `words`, `picture`, `full`), `"you":"…"` (the question beside the ball), `"say":"…"` (the answer, in step with the voice it would have), `"draw":"rain"` (a drawing from `orb-pictures.ts`, `""` takes it away). A visitor can click and drag the orb at any moment: the example pauses, and Play brings back what it showed.
   - Add `"on":"computer"` or `"on":"phone"` to a step that is for one screen only. On a phone the terminal steps are left out.
   - Targets: `text:<words on it>`, `label:<aria-label>`, `placeholder:<start of the placeholder>`, `css:<selector>`. A step waits up to 5 s for its target (a page may still show its skeleton).
4. Add the file to the list in `scenarios/index.ts`.
5. Run `pnpm docs:dev`, open `/try`, and play it. A target that is not on screen stops the example with its name in the caption.

Only invented people, companies and projects in examples.

## Screenshots and clips

The scene root carries `data-sim-state` (`idle`, `playing`, `paused`, `done`), `data-sim-scenario`, `data-sim-step`, `data-sim-form` (`computer`, `phone`) and `data-sim-stopped` (an example stopped on a missing target), so a headless browser can wait for a step and take a shot. On a computer the AgentX window opens maximised and draws the Hub 1280 px wide, scaled, so shots match at every size; on a phone the Hub draws at the phone's width, in its own phone layout.

**Recording mode** is `/try/record?example=<id>[&form=phone|computer][&theme=dark][&autoplay=1]`: the scene alone, filling the browser window, no toolbar. `window.simPlay()` plays it and resolves `"done"` at the end. To make a clip (needs ffmpeg and a docs server, `pnpm docs:dev`):

```sh
node docs/.scripts/record-sim.mjs --example ask-an-agent --size 1080p   # 1920 × 1080 MP4
node docs/.scripts/record-sim.mjs --example say-yes --size phone        # 1170 × 2532 MP4
```

If the Hub changes in a way the simulator cannot follow (its QueryClient is no longer found on the React root), the example stops at its first step with a message naming `app/sim.ts`, instead of playing on with a screen that does not update.

## Keeping it current

The app window is built from `src/hub` on every docs build, and `docs.yml` also runs on `main` when `src/hub/**` changes, so the live demo follows the Hub. When the Hub starts reading a new `/api/...` path that an example needs, add it to `app/backend.ts` (unknown paths answer 404, which the Hub shows as "nothing yet").
