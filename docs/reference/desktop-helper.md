# Desktop helper and Windows

Computer use is AgentX reading your screen, pointing at things on it, and clicking and typing for you. The commands are `agentx point`, `agentx teach`, live lessons, and acting on a screen. AgentX does this through a small separate program called the **desktop helper**. AgentX asks the helper for one thing at a time ("read the window", "point here", "click") and the helper answers with a short text reply.

This page explains where AgentX looks for the helper, what works on which computer today, and what a helper for a new system has to do.

## What works where

| | macOS | Windows | Linux |
|---|---|---|---|
| Point, teach, act (computer use) | Yes, with the AgentX Helper app | Not yet: the Windows helper is still being built ([#1594](https://github.com/anis-marrouchi/agentx/issues/1594)) | Not yet |
| Notification banners | Yes | Yes, posted through Windows PowerShell | No |
| System sounds | Yes | Yes, from the Windows sound files | No |
| Idle time (how long since you last touched the keyboard or mouse) | Yes | Yes | No |
| Reminders, notes, Focus | Yes | No | No |
| Lesson screen recording (`agentx teach --record`) | Yes | No: the lesson runs without a recording | No |

When something is not available, AgentX says so in plain words instead of failing silently. To see what your computer offers, run `agentx doctor`.

## Where AgentX looks for the helper

AgentX picks the helper for your system, in this order:

1. The path in the `AGENTX_DESKTOP_HELPER` environment variable, if it is set. This works on every system.
2. On a Mac only, the path in `AGENTX_MAC_HELPER`. This is the older name and still works.
3. The installed helper:
   - **macOS:** `~/Applications/AgentX Helper.app`
   - **Windows:** `%LOCALAPPDATA%\Programs\AgentX\agentx-helper.exe` (`%LOCALAPPDATA%` is your own app-data folder, usually `C:\Users\<you>\AppData\Local`)
4. A helper built inside the AgentX installation:
   - **macOS:** `apps/mac-helper/build`
   - **Windows:** `apps\win-helper\build\agentx-helper.exe`

To use a helper from another folder:

1. **Terminal (macOS):** run `export AGENTX_DESKTOP_HELPER=/path/to/agentx-mac-helper`.
2. **PowerShell (Windows):** run `$env:AGENTX_DESKTOP_HELPER = "D:\tools\agentx-helper.exe"`.
3. Run the AgentX command again from the same window.

## What a helper does

Every helper, on every system, answers the same requests, so `point`, `teach` and lessons work the same everywhere. Each request is the helper's name followed by a word (the **verb**) and options, for example `agentx-helper point --x 100 --y 200 --w 80 --h 24`. The helper prints one JSON reply (a small block of structured text). When something goes wrong it exits with an error and prints `{"ok":false,"error":"..."}`.

An option's value is always the word right after it, even when that value starts with `--`. A banner whose message is `--help` shows the text `--help`.

Positions are screen points measured from the top-left corner, the same for every verb, so a position from `read` can go straight to `point` or `click`. On Windows the helper reports positions in scaled pixels, so a 150% display gives the same numbers as the Mac would.

| Verb | What it does | Needed for |
|---|---|---|
| `read` | Lists the controls in the window you are using. When the AgentX orb is in front, it reads the window under the orb instead (macOS) | point |
| `ocr` | Reads text off the screen, on the computer | point |
| `icons` | Names the buttons in the window you are using that are only a picture, such as a gear or a star, on the computer. `--refuse "App,App"` names apps it must not look at (macOS) | point, acting |
| `point` | Moves the cursor to a control and highlights it | point |
| `focused`, `hittest` | Says what has keyboard focus, or what is on top at a spot | lessons |
| `click`, `type`, `key`, `scroll`, `drag`, `hold` | Presses, types, scrolls and holds; `click`, `drag` and `hold` take `--button` (`left`, `right`, `middle`, `back` or `forward`); `drag --mod` and `hold --mod` keep modifiers down; `drag --path "x,y;x,y;…"` presses where the cursor is, moves through each point and lets go at the last; `key --step down` leaves a key down until `key --step up`; `type --field NAME --at "x,y"` types only when the cursor is in the field with that name or at that spot (macOS) | lessons, acting |
| `press` | A plain click on the control at `--x --y` through Accessibility, without moving the pointer; `--expect` names the control. It refuses when nothing there takes a press (macOS) | acting |
| `bgclick` | A plain left click at `--x --y`, sent to the app there without moving the pointer or bringing the app to the front. `--expect` names the control. It says whether the window changed, and refuses before anything is sent when it cannot do it (macOS) | acting |
| `mouse` | `--do` (`down`, `move` or `up`) at `--x --y`, with `--button` (`left`, `right`, `middle`, `back` or `forward`) and `--mod`: one step of a press in parts. A move with the button down is a drag (macOS) | acting |
| `keys` | Presses a list of keys in one go, and says whether the window changed (macOS) | acting |
| `bgkeys` | The same as `keys`, sent to the app named with `--app` (and `--title`, words of its window's title) while another app is in front. `--refuse "App,App"` names apps that never get any (macOS) | acting |
| `window` | `minimize`, `maximize`, `fullscreen` or `close` with `--app NAME`: the voice's window commands, on that app's main window, never a floating panel such as the orb (macOS) | acting |
| `serve` | Stays running and answers `key`, `click`, `press`, `bgclick`, `point`, `window`, `read`, `icons`, `scroll`, `glide` (the voice's scroll of the front window, answered as soon as the window moves), `front` (the app in front) and `held` (keys, a mouse button and steady movement that stay on until they are stopped), one JSON line in and one out, so an action does not start a new helper (macOS) | acting |
| `typing` | Stays running and tells the desktop app, on the socket named with `--socket`, that you type and where the text cursor is, so the orb steps aside. One JSON line per change: `{"typing":true,"caret":{"x":205,"y":418,"width":1,"height":18}}`, with `caret` `null` when it is not known. It counts key presses and never learns which key or what the text is. It ends when the app closes the socket (macOS) | the orb |
| `grid` | Reads a region as a grid of average colours, one per cell, in one capture (macOS) | reading |
| `hud`, `presence` | Shows the lesson panel and the agent's own cursor with its name tag | lessons |
| `capture`, `screens`, `buffer` | Takes screenshots and reports the size of each display | looking, checks |
| `camera-hands` | Watches the Mac's camera and reads rock, paper or scissors from your hand, on the computer. No picture is kept or sent (macOS) | games |
| `notify`, `notify-status` | Posts a banner, and says whether banners are allowed | banners |
| `trusted` | Says whether the helper may read and act | setup checks |

On a Mac, `point --dx -20 --dy 0` moves the mouse that many points from where it is, and `--hover` also tells the app under it that the mouse arrived, so a tooltip or a hover menu opens. The desktop helper app must be built from a version that has these: update the daemon, then run `agentx desktop install` again.

On a Mac, `type` checks the field before it types, and with `--draft` (you said yes to the draft) it keeps new lines in the body of an email. It presses Shift+Return for each new line, so nothing is sent. With an older helper, the agent's answer says the field was not checked. The desktop helper app must be built from a version that has this: update the daemon, then run `agentx desktop install` again.

On a Mac, `point` and the agent's cursor take the AgentX look and follow the Mac's light or dark appearance. The control gets the same focus ring as the dashboard, and its label is a small card above the control, or below it near the top of the screen. A click shows the ring with a small press.

On a Mac, marks an agent draws with `agentx_computer` `draw` stay where they were drawn on the screen. Give a shape `follow: true` and it moves with the page when you scroll, so a circle around a word stays on that word. Trackpad scrolling moves the mark by exactly what you scrolled. A mouse wheel moves it about 10 points per notch, an estimate, so a mark can drift a little on a long wheel scroll. Focus and panel marks never follow. The desktop helper app must be built from a version that has this: update the daemon, then run `agentx desktop install` again.

While an agent acts, a small card beside your mouse says what is happening: **Typing**, the keys pressed, or **Scrolling down**. Typed text shows only when the focus is in a text field, search field or combo box that is not a password field. Everywhere else, including terminals, it shows as dots. Pass `--quiet` to show no card. With **Reduce motion** on in macOS settings, everything only fades.

On a Mac, an agent can press many keys at once: `agentx_computer` `key` with a `sequence` such as `up,left,cmd+z`, a `delayMs` between presses (20 to 1000, 60 by default) and `forSeconds` to repeat the list (up to 30). A list holds up to 50 keys, and each key gets the same safety checks as a single key. The keys go out at the `delayMs` you ask for: at 25 ms, about 40 keys a second. The helper compares the front window before and after. During a timed burst it looks at the window a few times a second, and stops only when the window has stayed the same for a second, or for one pass of the list if that is longer. A few keys that change nothing (in 2048, "up" when nothing can move up) do not stop it. When the AgentX orb has the keyboard focus, for example after you pressed its Mute button, the burst gives the focus back to the window under the orb and sends the keys there. Holding one key (`hold` with `keys`) works the same way: it goes to the window under the orb, and the reply says "hold had no effect" when nothing in the window changed. That reply is marked as failed, but the key was still held for the time asked: do not hold it again before you look at the screen. A held key does not repeat the way a key held on a real keyboard does. To scroll far, use `scroll` with `until`; to repeat a key, use a `sequence`. Every click, key, key sequence and held key answers `effect`: `changed`, `no change`, or `unknown` when the window could not be watched. A click that changed nothing is refused as not done, so the agent looks before going on; pass `expectNoChange: true` for a click that is meant to change nothing. The click still happened, so do not click again before you look. One key is not refused, since a shortcut such as cmd+c rightly changes nothing you can see; its reply says `no change` with a note. A spoken "click Play Again" that changes nothing answers "I couldn't click play again" and is not handed to the agent, so nothing is clicked twice. When a dialog is open, the refusal gives its title. A click the helper refuses (another control covers the place) is tried once more on the words read off the window, never when a dialog is open; the reply says whether the click went through Accessibility, in the background, or with the pointer. After `type`, and after `select` with `edit`, the field is read back: `changed` means the text is there, `unknown` means the field could not be checked, and text that is not there is refused as not done. Password fields are never read. Every press first sends a mouse move to its point, so a web canvas such as Chili3D sees where it lands. For a press in parts, `agentx_computer` takes `down`, `move` and `up` at an `x`, `y`, with `button` (left, right, middle, back or forward) and `modifiers`: a move while the button is down is a drag. Only one button stays down at a time, and it is let go by itself after 15 seconds. Back and forward are the side buttons of a mouse. `click`, `hold` and `drag` take the same five buttons; a `drag` with the right or middle button orbits or pans a 3D view.

On a Mac, when an agent clicks a named button, link, checkbox, tab or menu item with a plain left click, the helper presses it through Accessibility first. Your mouse pointer stays where you left it, and only the agent's drawn cursor shows the click. If the control takes no press, or the agent clicks words read off the screen or an exact spot, the helper sends the click to that app **in the background**: your pointer still does not move, and the app you are working in stays in front. If that cannot be done either, the agent clicks with the real pointer. The daemon log says each time why the next way was used. When something else covers the spot, nothing is clicked.

Some apps ignore a click sent in the background. The answer then says that nothing changed, and the agent can click again with **drive mode**: `agentx_computer` `click` with `drive: true` moves and presses the real pointer. Use it too when you want to see the mouse move. Typing, right, double and modifier clicks, and lessons always use the real pointer.

The desktop helper app must be built from a version that has background clicks and keys: update the daemon, then run `agentx desktop install` again. With an older helper the agent uses the real pointer, and keys for an app that is not in front are refused.

On a Mac, the daemon keeps one helper running with `serve` for keys, clicks, pointing, the voice's window commands, reading the window's controls and scrolling, so these answer in well under a tenth of a second (a key about 60 ms, a click about 80 ms, with the check whether the window changed). A minimize takes about 0.6 s, the time macOS takes to animate the window into the Dock; a helper without `window` uses the older osascript path, which took 1 to 1.7 s. A click that changes nothing still waits about half a second, to be sure. The helper leaves when the daemon stops, or after 10 minutes with no action. An older helper without `serve` still works: each action then starts the helper as before. A helper whose `serve` does not yet answer `read` or `scroll` runs those two the old way, one helper each. One without `glide` or `front` still scrolls and minimizes by voice, only slower. The desktop helper app must be built from a version that has this: update the daemon, then run `agentx desktop install` again.

To keep keys down across other actions, call `down` with `keys` and no point, for example `shift`, `space` or `w+d`. Several keys can be down together, with one mouse button beside them. Modifiers are added to every click and drag. `down` again adds more keys. `up` with `keys` lets those go; `up` with nothing named lets go of everything. Enter and other keys that may send still need the person's yes, also when the key and its modifier are pressed in two steps.

To keep the mouse moving, for example to look around in a game, call `steer` with a direction and a speed in points a second (`text: "left"`, `"up and right 300"`), then `faster`, `slower` or another direction while it moves. `straight` stops the movement and keeps the keys down. `dx` and `dy` give the exact speed instead.

`stop` lets go of every key and button and ends the movement at once. The same happens by itself when:

- you say "stop", press **Esc** twice, or the voice talk ends;
- an action fails or is refused, or the helper or the daemon stops;
- another app comes to the front;
- 15 seconds pass with no new held key, button or `steer`.

The daemon log has one line for each start and each stop, starting with `[held]`. It says how long the step took and, when you spoke, how long after your last word it was.

`key` knows every key of a full Mac keyboard: letters, digits and punctuation, `f1` to `f20`, `capslock`, a modifier on its own (`shift`, `cmd`, `alt`, `ctrl`, `fn`, and `rightshift` and the like), `help`, the keypad (`keypad0` to `keypad9`, `keypadenter`, `keypadplus`, `keypadminus`, `keypadmultiply`, `keypaddivide`, `keypaddecimal`, `keypadequals`, `keypadclear`; `numpad5` works too), and the media row: `volumeup`, `volumedown`, `mute`, `brightnessup`, `brightnessdown`, `playpause`, `nexttrack`, `previoustrack`, `keyboardlightup` and `keyboardlightdown`.

`key` can carry `app`, and `title` with words of the window's title, to name the window it is meant for. The daemon reads what is in front just before the press:

- **The named app is in front:** the key is pressed there. If you also gave a `title` and another window of that app is in front, it is refused.
- **Another app is in front:** the key is sent to the named app in the background, and you can keep working where you are. The reply says so. It is refused when that app has no window on screen, or its window does not match `title`.
- **Only `title` is given:** the key is refused unless that window is in front.
- **What is in front cannot be read:** the key is refused.

Notes, Messages, Mail and the apps in `voice.excludedApps` never get a key in the background. With `drive: true`, a key is pressed only when the named app is in front. A `sequence` is checked once, before its first key. Without `app` or `title`, a key goes to whatever is in front.

To read a board with no readable text (a game like 2048), `agentx_computer` `screenshot` with `grid: {cols, rows}` (each 1 to 32) answers one colour per cell, as hex `rrggbb`, from one capture and no text reading. It is refused when a private window is in the area.

A `click`, `key`, `drag` or `hold` can carry `board: {cols, rows, rect?}` for the same kind of board. The colours are read just before and just after the act, and the answer says how many cells changed, the box around them, the first twelve with their old and new colour, the whole new grid, and `frameAgeMs`, how old that newest frame is. The next act is decided from it, not from an older look. A press that moved no cell says so. If the board cannot be read first (a private window in the area, no grid on this computer), nothing is pressed.

`wait` presses nothing. With `target` it waits until those words show on screen; with none, until the screen stops changing; at most `seconds` (1 to 30, 10 by default). If the time runs out the answer says the page or app is slow, and the agent tells the person and asks before pressing anything.

When two or more things read the same (`open it` with two matches), a click or type is refused with the matches listed, and the agent asks the person one short question, which one they mean, instead of guessing.

On a Mac, an agent can play rock, paper, scissors with you using `agentx_camera_hands`. The camera reads the shape of your hand with Apple Vision on the Mac, so no picture leaves it and the model is not paid for any picture. A round has three calls: `open` turns the camera on (it ends by itself after `seconds`, 120 by default, 600 at most), `commit` fixes the agent's move before you say go, and `read` looks at the frame from the moment of the go (`goAgoMs`, 0 to 1000) and says who won. A move fixed after the go is refused, so the agent cannot change its move to win. A hand that is not clear (a different number of fingers, a low reading) answers `unsure`, never a guess. `close` turns the camera off. The first time, macOS asks to let AgentX Helper use the camera; the macOS camera light is on while it watches. The desktop helper app must be built from a version that has this: update the daemon, then run `agentx desktop install` again.

The full list, with what each system uses underneath, is kept in `src/computer-use/contract.ts`. A test checks that this list and the Mac helper answer the same verbs.


### Buttons that are only a picture

Some buttons have no name: the app shows a gear or a star and says nothing else about it. On a Mac, `agentx_computer` can still find such a button when you ask for "the gear icon" or "the star".

1. It looks for the name in what the app says about its controls, then in the words on the screen. A button with a name is found this way, and the next steps do not run.
2. If both give nothing, and your words are a common name for an icon (in English), the helper takes a picture of the front window. A small **icon model** (a program trained to recognise icons) names the icons in it. This happens on your Mac: the picture is not saved or sent.
3. The answer is marked as a **guess**, with how sure it is, from 0 to 100%.
4. The agent clicks only when it is at least 80% sure and no other icon in the window could be the one you mean. Otherwise it presses nothing and asks you which one.
5. A guess that would send, delete or close something needs the same yes from you as a button with a name.

Notes, Messages, Mail and the apps in `voice.excludedApps` are refused before any picture is taken. `agentx point` and lessons do not use the icon model. The desktop helper app must be built from a version that has this: update the daemon, then run `agentx desktop install` again.

## Check it worked

1. **Terminal:** run `agentx point "the search field"` while a search field is on screen.
2. On a Mac with the helper installed, the cursor moves to the field and it is highlighted: a blue focus ring and a small label card.
3. On Windows or Linux today, the command prints a line saying the helper is not found or computer use is not available yet, and does nothing else.
4. **Terminal:** run `agentx doctor`. On Windows it lists banners and sounds as available.
5. **Mac, from a checkout:** run `apps/mac-helper/bench/bench.sh`. It opens a small window of its own for a few seconds and prints the median time of 50 keys and 50 clicks; both are under 100 ms, and the clicks on its grey strip say `changed=0/10`.
6. **Mac:** open a page with a game such as 2048 in Chrome, then click into another app. Ask the agent to press the arrow keys in Chrome. The tiles move, and your app stays in front.
7. **Mac, from a checkout:** end any voice talk, run `sleep 70 && pnpm bench:computer`, and leave the keyboard and mouse alone. It clicks a fixed list of things in Chrome, a drawing app, VS Code, Finder and System Settings, using test pages and temporary files. Then it prints how many clicks were right for each app, and how long they took.

## If something is wrong

- **`Not started: …`** (from `pnpm bench:computer`): a voice talk may be going on, or the Mac was used less than 60 seconds ago. The test takes over the screen, so it waits for a free Mac. End the talk, leave the Mac alone, and run it again.
- **`Going by the pictures, it may be: … nothing was pressed`** (macOS): the button has no name, and the icon model was not sure enough or saw more than one that fits. Tell the agent which one you mean, for example "the star at the top right".
- **The agent says nothing reads "the gear icon", but you can see it** (macOS): the icon model did not recognise it, or the helper is older than this feature. Run `agentx desktop install` again, or say what is next to the button.
- **`helper not built`** (macOS): run `agentx desktop install`, or build it with `apps/mac-helper/build.sh`. Both build for this Mac's chip only.
- **`Windows helper not found`:** the Windows helper is not released yet. If you have a test build, put `agentx-helper.exe` in `%LOCALAPPDATA%\Programs\AgentX`, or set `AGENTX_DESKTOP_HELPER` to its path.
- **`AGENTX_MAC_HELPER` is ignored on Windows:** that name only works on a Mac. Use `AGENTX_DESKTOP_HELPER`.
- **No banner appears on Windows:** open **Settings → System → Notifications** and check that notifications are on, and that **Windows PowerShell** is allowed to show them.
- **A sound name is not accepted on Windows:** use the name of a `.wav` file in `C:\Windows\Media` without the `.wav`, for example `tada`.
- **`refusing to click: … something is covering it`** (macOS): a click names the control it expects (`--expect`), and the helper checks what is on top at that spot first. When the spot shows a layer with no name, or a browser's page area (`AXWebArea`, named after the page title), the helper looks in the front window for a control with the expected name that covers the spot, and clicks if it finds one. It also finds a control that the page nests inside a container reporting the wrong size, such as the links in the Hub's Settings menu. It still refuses when another named control or another app's window is on top, or when no control with that name is at the spot. A see-through overlay on a web page that the browser leaves out of the accessibility tree also looks like the page area, so the click goes through; the click's reply then says whether the screen `changed`.
- **`Clicked "…", but nothing in the window changed, so it is not done`** (macOS): the click happened, but the front window looks the same. A dialog may be in the way, or the click missed. Look at the screen before clicking again. When the click is meant to change nothing, pass `expectNoChange: true`.
- **`It was sent in the background, which some apps ignore`** (macOS): the app may not take clicks while it is behind another one. Look at the screen first. If nothing is in the way, ask for the click with the real mouse (`drive: true`).
- **`… has no window on screen, so no key is pressed`** (macOS): the named app is closed, minimized or on another desktop. Open its window and try again.
- **`the desktop helper app is too old to send keys to an app that is not in front`** (macOS): update the daemon, then run `agentx desktop install` again.
- **`keys had no effect: nothing in the window changed`** (macOS): the keys were pressed but the front window looks the same, so something may be in the way, such as a dialog. Look at the screen and close it, then try again. A timed burst that stops changing the window stops early with `keys stopped having an effect`. A page with moving parts (an animated advert, a video) keeps changing, so the burst then runs its full time even when the keys do nothing.
- **`Board: 0 of N cells changed`** or a note that no cell changed: the act was made, but the board looks the same. Look at it before going on; it may be a dialog, a move the game refuses, or a board area (`rect`) that is not where the play happens.
- **`board: … Nothing was pressed.`**: the colours could not be read before the act, so the act was not made. A private window in the area or a computer with no colour grid does this.
- **`the page or app is slow`** (from `wait`): the words did not show, or the screen kept changing, for the whole wait. Ask the person whether to wait more.
- **`The Mac helper is too old to steer the pointer`** (macOS): update the daemon, then run `agentx desktop install` again.
- **A held key is let go too early** (macOS): another app came to the front, or 15 seconds passed. The `[held]` line in the daemon log says why. Bring the app back to the front and hold the key again.
- **A burst sends far fewer keys than `forSeconds` and `delayMs` allow** (macOS): the desktop helper app is older than this fix. Update the daemon, then run `agentx desktop install` again.
- **Lumen shows `Failed to fetch dynamic imported module` after an update**: the Lumen server was still the old one while its files were replaced. A small keeper now starts the server and starts it again when the files on disk change (never while an answer plays). The open page loads again when the server is newer, and tries again when loading failed. Open Lumen once after the release that brings this, because the server running then is still the old one. Two environment variables belong to the keeper: `LUMEN_KEPT` is set by the keeper itself on the server it starts (do not set it by hand), and `LUMEN_LOOK_MS` is how often, in milliseconds, it looks for changed files (default 2000).
