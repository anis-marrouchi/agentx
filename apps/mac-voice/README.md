# AgentX Voice

Install and activate from your AgentX configuration directory:

```sh
agentx desktop install --agent writer
```

This installs the desktop app and native computer-use helper and saves the chosen
agent for login startup. Use `agentx desktop status`, `start`, or `stop` afterward.
From a source checkout, build the CLI and use `node dist/cli.js desktop install`.
See [the desktop guide](../../docs/dashboard/voice.md).

The remaining sections describe developer builds of the voice component.

## Voice component

A floating push-to-talk widget for macOS. Hold **⌥Space**, speak, release —
your words go to an agentx agent and its answer is spoken back.

## What it is

A thin client over the daemon's existing `/ask` endpoint. The server
already prepends a VOICE MODE instruction and flattens its reply for TTS
(`toSpeakable`), so this app deliberately does no prompt shaping — two
places deciding how an agent sounds is how they drift apart.

```
⌥Space held  →  mic capture (16 kHz mono WAV)
             →  STT   ElevenLabs Scribe, falling back to on-device whisper.cpp (through the daemon),
                      or Parakeet (Core ML) when voice.localStt says so
             →  POST /ask  { message, agent }      [loopback: no token needed]
             →  TTS   the agent's macOS voice via `say`; ElevenLabs when the
                      daemon says the agent uses it, falling back to `say`
```

The native helper supplies computer-use capabilities; the desktop app supplies
voice, hotkeys, and status UI. See the public guide for the current boundaries.

## Build

```bash
./build.sh
open "build/AgentX Voice.app"
```

Run the binary directly to watch what it's doing:

```bash
"./build/AgentX Voice.app/Contents/MacOS/AgentXVoice"
```

## Configuration

All optional; every one has a working default.

| variable | default | meaning |
|---|---|---|
| `AGENTX_DAEMON_URL` | `http://127.0.0.1:18800` | daemon to ask |
| `AGENTX_VOICE_AGENT` | — | pins the agent that answers; unset: the one picked in the menu bar, else the daemon's default, else its first agent |
| `AGENTX_DASHBOARD_URL` | `http://127.0.0.1:4202` | opened by the menu's Dashboard… and the History window's Open task in dashboard |
| `AGENTX_LUMEN_URL` | `http://127.0.0.1:18882` | the Lumen answer window to pass answers to; nothing there → the pill shows them as usual |
| `AGENTX_LUMEN_ID` | `tn.noqta.lumen` | bundle id of that app, used to open it and to read its visible name |
| `ELEVENLABS_API_KEY` | `~/.elevenlabs/key` | STT, and TTS for `elevenlabs` agents; absent → local fallbacks |
| `AGENTX_VOICE_ID` | Rachel | ElevenLabs voice for an `elevenlabs` agent with no `voice.elevenlabsVoiceId` |
| `AGENTX_VOICE_PROVIDER` | `system` | engine for lines spoken before the daemon names one |
| `AGENTX_MODELS_DIR` | `~/.agentx/models` | where Silero VAD and Parakeet are downloaded |

The ElevenLabs key is read from the environment first, then key files: an app launched from
Finder inherits nothing from your login shell, so an env-only design works
from a terminal and fails mysteriously when double-clicked.

## Talking to other agents

Say "talk to Researcher" (or "switch to Ops", "put me through to …") and the
following turns go to that agent, local or on a mesh peer, until "back to
Writer". The daemon does the switch, per voice session, and answers at
once in the new agent's voice. A remote agent runs its turn on its own node
over the mesh; its voice is spoken here. Name or pin a remote voice in
`agentx.json`:

```json
"meshVoices": { "researcher": { "name": "Researcher", "elevenlabsVoiceId": "…", "style": "calm" } }
```

Unset, a remote agent's intro comes from its agent card and it gets a
system voice (and an ElevenLabs voice, for the `elevenlabs` provider) that no
local agent and no other remote uses.

## Incoming calls

An agent the owner allowed (`calls.allow`) can ring from inside its own run:
`agentx call request --reason "…"`, or the MCP tool `agentx_call_owner`. `Calls.swift` polls
`/calls/ringing` every two seconds (the poll is also how the daemon knows the
widget is running; without it the daemon falls back to `agentx notify`). The
poll says `busy=1` while the pill cannot ring (a turn, the microphone, another
call), so the daemon keeps a new call waiting instead of counting it missed. A
ringing call summons the pill, pulses the orb in the caller's colours, loops
`calls.ringSound` (Submarine for `"Phone"`, the desktop app's own ring), and shows Answer, Later (5 / 15 / 30 min) and Decline.
Answer sends the daemon's opener through `/ask`, so the agent speaks first,
then the hands-free loop runs with the caller as the agent until Hang up,
"bye", or closing the pill. Decisions are in `CallModel.swift`, tested in
`Tests/Calls`. See [the calls guide](../../docs/dashboard/calls.md).

## The pill and its orb

The pill (`Panel.swift`) is the one floating widget. Its head is a 36 pt
SwiftUI orb (`Orb.swift`: MeshGradient on macOS 15, a two-gradient fallback
on 14) in the answering agent's nature palette: `/agents` `palette.colors`
(the daemon's `src/voice/orb-palettes.ts` is the only list), else shades of
`/agents` `color`, else the same id hash as the daemon's `presenceLook`
(`OrbMath.swift`, tested in `Tests/Orb`). It follows the microphone level while listening, turns a ring
while thinking, and pulses in a synthetic rhythm while speaking (the daemon
plays the audio). Idle or hidden, its timeline is paused and the level
timer stopped; Reduce Motion, or "Animated orb" off in the menu
(UserDefaults `animatedOrb`), makes it still.

With `voice.look` set to `"character"` (#458), the pill has no orb and the
character stands in for it (`CharacterHost` in `Character.swift`): the orb grown into a small
creature in the same palette, in a click-through window of its own above
the bottom edge of the main screen, or where it was dragged to (#502):
its window takes the mouse only on its body with ⌘ held, the place is
kept in UserDefaults `characterPlace` and made safe by
`PillPlacement.character` (tested in `Tests/Pill`), and it hides and
comes back with the pill. A state is a small set of numbers
(`CharacterMath.swift`), so every change is a blend, eyes first and body
after; `CharacterSim.swift` steps it once a frame (which state, where it is
along the edge, the trail dots and stars) and `CharacterDraw.swift` draws
the frame with Core Graphics. Both are free of AppKit windows and tested in
`Tests/Character`. Reduce Motion or "Animated orb" off stops its frames: a
still picture per state, and ten checks a second for the ⌘-drag.

Guiding (#482): while the character is on screen, `GuideWatcher` (`Guide.swift`)
waits on the daemon's `GET /voice/guide` and hands each command to
`CharacterHost.guide(to:mark:)`: the character stands beside the rectangle
(`GuideMath.stand`), glides up or down to it while its spring takes it
along, and `GuideMark` draws the box, oval or underline on a click-through
window of its own. Home, a ⌘-drag or hiding ends it. The wait is also how
the daemon knows a character is there; without one, `agentx point` and
lessons use the helper's cursor. The geometry is tested in `Tests/Guide`.

Play mode (part of #505, off by default; UserDefaults `playMode`, ticked as
"Play mode" in the menu) adds "Play on this page": the character plays a short script on
a frozen picture of the screen it is on, then the picture goes. `PlayRead.swift`
takes the picture and reads its lines of text with Vision, on the Mac;
`PlayMath.swift` lays a script out in time (jump, walk, eat, wipe, kick,
stomp, carry, rest); `PlayActs.swift` makes a different script for each seed
(a line near the middle to walk, then one act each on up to four others,
never the same act twice) and holds the pieces that move: kicked letters and
stomped words are cut from the picture, fall and stay on its bottom edge, and
a carried word is put down after the walked line. Both are pure and tested in
`Tests/Play`. `PlayMotion.swift` is how it all moves (tested in
`Tests/PlayMotion`): a jump crouches first, stretches in the air and lands
squashed, a walk and a wipe start and stop, kicked letters leave one after
the other, and what falls bounces once. `PlayStage.swift` owns
the window over everything, the drawing and the exits; the picture goes up
at once and the character waits on it while the text is read. Any key, click or
scroll, the talk key, a change of Space, or the assistant starting to
listen, speak or ring ends it. Nothing is sent to any app: eaten words are
painted over on the picture, which lives in memory only and is dropped when
play ends. Letters are a word's box cut in equal parts.

With play mode ticked, the idle character also plays with the pointer
(part of #505), in its own window on its own edge: `PointerPlay.swift`
picks a game when the pointer moves in its sight (follow it, crouch and
jump at it, run from it; a click makes it jump), then rests five to
thirteen seconds. It only says where the character wants to be and how it
crouches and hops; `CharacterSim` moves it with the spring it already
has. Pure and tested in `Tests/PointerPlay`. The button is read with
`NSEvent.pressedMouseButtons`, so no click is taken and no permission is
needed.

Dragging it anywhere saves the position (UserDefaults `pillOrigin`); on
launch and when screens change it is clamped onto a connected screen, and
"Reset position" puts it back bottom-right. The close button (on hover), Esc
after a click, and "Hide pill" hide it and stop speech until the next talk
key or "Show floating pill", which is unchecked while the pill is closed
(`PillMenu.swift`). An answer worth reading grows the pill itself
(`PanelAnswer.swift`, `AnswerView.swift`): up or down from its row,
whichever has more room, then back to the same place `voice.card.timeout`
seconds after it is spoken (not while hovered), at most
`voice.card.maxHeight` tall. `PillPlacement.swift` holds that geometry,
tested in `Tests/Pill`. `Surface.swift` is the native background (popover
vibrancy, continuous corners, hairline, Increase Contrast). The panel is
non-activating and only becomes key when clicked.

"Reduce to orb" (#457) makes the pill its orb alone, a circle with its own
saved place (`orbOrigin`); with the character, which has no orb in its
bubble, "Reduce to character" hides the bubble instead and the character
shows the state. The reduced form is a choice (`PillForm.swift`, tested in
`Tests/Pill`): a click, a call, an answer to read or a caption opens the
full pill over it, and once that turn is over it goes back by itself.
`voice.startReduced` starts the app reduced. On the orb (#3573), an answer
or a caption waits for the pointer: hovering the orb peeks the full pill and
leaving puts the orb back, unless a call holds it; a call always opens.
`voice.orbTextAlways` turns that off, so the words open by themselves.

While Lumen (a separate answer window) runs with answers on, the orb is its
button: `Lumen.swift` follows its `/button` events and `LumenLine.swift`
passes on each line as the queue starts it. The sound stays with the daemon's
queue, so an answer is heard once. The orb then never opens on its words
(`PillForm.alone`), a call still does, and `PillBusy.behind` makes it show an
agent that thinks or speaks while nobody talks to it. Lumen off or gone puts
everything back. Its visible name is read from the installed app
(`Lumen.name`), never written here.

The two marks on the orb (`MuteMark.swift`, `Mutes.swift`) turn off the
microphone (this app sends silence) and the speaker (the daemon plays the
queue silently, in time: `POST /voice/queue/mute`). They show on hover, and
stay while off. Tested in `Tests/Lumen`.

## On-device models

Core ML only, no package dependency, nothing bundled. `ModelStore.swift`
pins each model to a Hugging Face revision and every file to a SHA-256,
downloads into `~/.agentx/models` on first use, and stamps a model
installed only after every file checked out.

- **Silero VAD** (`SileroVAD.swift`, 0.9 MB, MIT): scores each 32 ms of the
  microphone. `TurnEnd.swift` turns the scores into "speaking" and
  "ended" (1.2 s of non-speech after at least 0.25 s of speech, with
  hysteresis), so a noisy room neither ends a turn nor holds it open.
  Without the model, the same struct runs the old volume threshold. On an
  Intel Mac the model needs macOS 26: before that its first prediction
  fails, and on macOS 12 it crashes the app (#3699), so it is never loaded.
- **Parakeet TDT 0.6B v3** (`Parakeet.swift`, 483 MB, CC-BY-4.0):
  preprocessor, encoder, decoder and joint models from FluidInference's
  Core ML export, decoded greedily in Swift. 25 European languages; no
  Arabic. The model needs macOS 14 (`minMacOS` in `ModelStore.swift`); an
  older Mac never downloads it. `LocalSTT.swift` never makes a turn wait for the download or the
  first load (about 30 s, cached by Core ML); whisper.cpp answers meanwhile.

`agentx-voice-local` (built next to the app from the same sources) fetches
the models, transcribes WAVs and shows where a turn would end;
`serve` keeps Parakeet loaded and writes down each WAV path it reads on
stdin (one JSON line back), which is how the daemon hears a command while
it is still being said (`voice.live.actWhileSpeaking`, #3894);
`scripts/voice-stt-bench` uses it to compare engines.

## Permissions

Microphone only, unless play mode is used. The hotkey uses Carbon's
`RegisterEventHotKey`, which needs no Accessibility permission — an
`NSEvent` global monitor would have.
Each shortcut has its own handler, which must pass on a press that is not
its own or the shortcuts registered before it go dead (`Hotkey.swift`,
tested in `Tests/Hotkey`). Every registration is logged with its result.

"Play on this page" needs Screen Recording, asked the first time it is
chosen; the app must be quit and opened again after the grant.

With play mode ticked and `voice.stroll` on, a stroll stops short of the
side of a window that stands on the character's line (#539): `Meets.swift`
reads the window list once a second (rectangles only, no picture, title or
text, so no permission; tested in `Tests/Character`).

`build.sh` signs ad hoc unless `AGENTX_SIGN_IDENTITY` names a
code-signing certificate in the keychain. An ad-hoc grant holds for that
one build only; with a certificate (self-signed is enough) the grants carry
over to the next build.

## Known limits

- Push-to-talk only; no wake word. To cut a voice off, press ⌥Space (and
  talk) or ⌘⌥. (just stop), or use *Stop speaking* in the right-click menu.
- One question per agent at a time. Outside a call, a request no longer
  holds the pill (#1455): it runs on its own and the pill is free at once,
  so several agents think in parallel. A second request for an agent that
  is still thinking waits behind the first. Answers wait as "not heard" in
  the open-requests list (`OpenRequests.swift`, `RequestsWindow.swift`,
  tested in `Tests/OpenRequests`) until picked, with one soft sound;
  `voice.answers: "play"` (Settings › General, or "Play answers at once"
  in the menu) plays them as they come, as before; the soft sound is
  `voice.readySound`. Picking a row makes its agent the target, so the
  next words continue that agent's conversation. Rows close with ×, ⌘⌫ or
  "Close heard"; a thinking row asks first, and only "Stop …" stops the
  agent. A failed row, picked, says why and offers "Ask again". The list
  is kept by the daemon (`/voice/requests`,
  `src/daemon/voice-requests-api.ts`): it survives a restart of the app or
  the daemon. While the daemon doesn't answer, the list says so, with "Try
  now". A row that was thinking when the daemon stopped turns to
  "Couldn't answer". A request to one of this computer's agents runs in
  the phone app's newest conversation with that agent
  (`src/daemon/voice-phone-thread.ts`): same session, and the question and
  answer show on the phone. Heard is one state: heard on the Mac reads it
  on the phone, opened on the phone it is heard on the Mac. Agents on a
  mesh peer keep their own voice conversation, and a thinking request
  shows on the phone only once it has answered. During a call the turn
  works as before.
- ⌥Space is the default talk key (`⌃Space` is commonly bound to
  input-source switching). Talk, stop, paste and per-agent shortcuts are
  set in Settings… and stored in agentx.json (`voice.hotkeys`,
  `agents[].voice.hotkey`); ⌘⌥A, which opens the menu, and ⌘⌥O, which opens
  the open-requests list, are fixed.

## Settings window

`SettingsWindow.swift` edits per-agent voices (provider, voice, preview,
speed, narration, queue priority, shortcut, orb colour and palette) and the general
shortcuts, speech-to-text engine, default provider, answer time and height
(`SettingsLook.swift`) and launch at login.
Everything but launch at login (SMAppService, and read-only when the
installer's LaunchAgent starts the app) is read from `GET /voice/settings`
and saved with `POST /voice/settings`, which validates and writes
agentx.json in place. The app keeps no copy. `VoiceSettings.swift` computes
the patch and `HotkeySpec.swift` maps shortcuts to Carbon key codes; both
are tested in `Tests/Settings`.
