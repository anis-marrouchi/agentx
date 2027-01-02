# Desktop app

::: warning Advanced
What you need first:

- AgentX already installed and running on this computer, with the dashboard opening in a browser. If not, start with [Install](../install.md).
- Permission to install an **unsigned** preview build. macOS and Windows warn you before they open it.

You don't need the desktop app to use AgentX: everyday work happens in the browser dashboard.
:::

The AgentX desktop app opens the **Hub** in its own window. The Hub is the dashboard page where you chat with your agents and see what they are doing. The app also puts an AgentX icon in the top bar of your screen. On macOS that is the menu bar. On Windows and Ubuntu it is the notification area next to the clock. The same app runs on macOS, Windows and Ubuntu.

The app does not run your agents. The AgentX **daemon** runs them: it is the background program you start with `agentx daemon start`. The app is a window onto that daemon's dashboard on the same computer.

## Before you start

- AgentX is installed and the daemon is running on this computer. The dashboard opens in a browser at `http://127.0.0.1:4202`.
- A microphone, if you want to talk to your agents from the Hub.
- A GitHub account, signed in. GitHub lets only signed-in people download build files (see [Install](#install)).

### Which computers it runs on

| System | Runs on |
|---|---|
| macOS | macOS 13 (Ventura) or newer, on Apple silicon (M1 and later) or Intel. There is one `.dmg` for each. |
| Windows | Windows 10 or 11, 64-bit (x64). |
| Ubuntu | 64-bit (x64). |

[Switch a Mac from AgentX Voice to the orb](#switch-a-mac-from-agentx-voice-to-the-orb) (`agentx desktop orb`) builds the app on your Mac, for its own chip, so its limits differ:

| Your Mac | `agentx desktop orb` needs |
|---|---|
| Apple silicon | macOS 14 (Sonoma) or newer |
| Intel | macOS 12.3 (Monterey) or newer |

On macOS 12 the command builds the app with Electron 43 (Electron is the toolkit the app is made with), because newer Electron versions need macOS 13. The orb looks and works the same. The `.dmg` does not open on macOS 12: use the command there.

## Install

The app is still in preview. Each change to it is built for all three systems by the **Desktop app** job on GitHub, and the builds are not signed yet.

1. Sign in to GitHub. Without it, GitHub shows the files but does not let you download them.
2. Open the repository's **Actions** tab on GitHub, choose **Desktop app** in the list on the left, set the **Branch** filter to `main`, and open the latest run with a green tick. Without the filter, the newest run can be a build of someone's unfinished branch.
3. At the bottom of the run, under **Artifacts**, download the file for your system: `agentx-desktop-macos`, `agentx-desktop-windows` or `agentx-desktop-linux`. Each one is a `.zip` file of about 120 to 250 MB. GitHub keeps them for 90 days after the run; for an older run, take a newer one.
4. Open the `.zip`. Inside are:
   - **macOS**: two `.dmg` files. `AgentX-<version>-arm64.dmg` is for Apple silicon. `AgentX-<version>.dmg` is for Intel. To see which Mac you have, open the Apple menu › **About This Mac**: **Chip** means Apple silicon, **Processor** means Intel.
   - **Windows**: an `.exe` installer.
   - **Ubuntu**: an `.AppImage` and a `.deb`.
5. Install it:
   - **macOS**: open the `.dmg` and drag **AgentX** into **Applications**. Then do the [first open on a Mac](#first-open-on-a-mac) below.
   - **Windows**: run the `.exe`. If SmartScreen warns you, click **More info**, then **Run anyway**.
   - **Ubuntu**: run `sudo apt install ./agentx-desktop_*.deb` in a terminal, or make the `.AppImage` executable and open it.

### First open on a Mac

The build is not signed by Apple. When you open a downloaded copy the first time, macOS says **"AgentX" is damaged and can't be opened. You should move it to the Trash.** The app is not damaged: macOS says this about an app with no Apple signature that came from the internet. Right-click › **Open** does not help, and **Open Anyway** does not show in System Settings for it. (Checked on an Apple silicon Mac with macOS 15.6.1 and the Desktop app build of 2026-12-03.)

On an Intel Mac the message may instead say that Apple could not check AgentX for malware (not checked yet: the Intel build is not signed at all). The steps below work for both messages.

1. Click **Cancel**. Do not click **Move to Trash**.
2. Open **Terminal** (in Applications › Utilities) and run:

   ```bash
   xattr -dr com.apple.quarantine /Applications/AgentX.app
   ```

   This removes the "downloaded from the internet" mark from AgentX only. It prints nothing when it works.
3. Open **AgentX** from Applications again. It opens, and macOS does not ask again for this copy.

You do this once per downloaded copy. A copy built on your own Mac by `agentx desktop orb` or [Build it yourself](#build-it-yourself) has no such mark and opens straight away.

## Use it

1. Start the app. The Hub opens in a window, already signed in, because the dashboard trusts its own computer.
2. To talk to an agent, click the microphone next to **Send** in the Hub. The first time, the system asks whether AgentX may use the microphone. Click **Allow** (macOS: **OK**).
3. Close the window when you are done. The app keeps running in the top bar, unless you chose **Closing the window › Quit the app** (see below).
4. To bring the window back, click the AgentX icon in the top bar and choose **Show AgentX**. On Windows and Ubuntu you can also click the icon once. Choose **Hide AgentX** to put it away again.
5. To stop the app, choose **Quit AgentX** from the icon's menu.

### The welcome

On a Mac, the orb needs three switches in **System Settings › Privacy & Security**. The **Welcome to AgentX** window walks you through them ([#3512](https://github.com/anis-marrouchi/agentx/issues/3512)). On a new install, it opens by itself when the app starts while one of the three is still off, until you click **Done**. After an upgrade it does not open by itself. To open it at any time, click the AgentX icon in the top bar and choose **Welcome…**. Windows and Ubuntu do not have it.

1. Under **Allow three switches**, click **Allow…** on the first switch that is not on yet. The blue button is always the next one to allow.
   - **Microphone** is for AgentX itself: it hears you only while you hold the orb or the talk key. The first time, macOS asks; click **OK**. After that, **Allow…** opens the Microphone page of System Settings.
   - **Accessibility** and **Screen Recording** are for **AgentX Helper**, which clicks, types and reads the screen when you ask. With Accessibility it also sees where your text cursor is, so the orb does not cover it; it never reads what you type. The first **Allow…** makes macOS ask about AgentX Helper. If the switch is still off, click **Allow…** again to open the right page of System Settings, and turn on **AgentX Helper** there.
2. Come back to the window. It checks every second, and each switch shows **Allowed** once it is on. You do not need to restart anything.
3. Click **See it work** to watch a short show on the orb: it reads out, phrase by phrase, how a talk goes. It records nothing, sends nothing and clicks nothing. Tap the orb to put it away early.
4. Read **What is sent, and to whom**: where your voice, your words, your typing, your screen and the answers go.
5. Click **Done**. Once all three switches are on, **Done** is the blue button and Enter presses it. Escape closes the window without **Done**, so it opens again at the next start while a switch is off.

<!-- Screenshot needed: the Welcome to AgentX window, light and dark, and the orb during See it work. Not captured: the window shows this Mac's own privacy switches and needs a live run of the built app. -->

### The icon's menu

| Item | What it does |
|---|---|
| **Show AgentX** / **Hide AgentX** | Shows or hides the Hub window. |
| **Show orb** / **Hide orb** | Shows or hides the floating orb (see [The orb](#the-orb)). |
| **Orb talks to** | The agent the orb sends your words to. |
| **Talk: …** | Says how the talk key works now: off, hold to talk, or press twice, with the reason. |
| **Global talk key** | Turns on ⌥Space (Alt+Space on Windows and Ubuntu) from any app. Off by default. |
| **Orb sounds** | Turns the orb's sound cues on or off (see [The orb](#the-orb)). On by default. |
| **Orb makes room by itself** | During a talk the orb moves off your windows, picks its own size, and goes along when something on your screen is explained. Shown only on a Mac, when your AgentX has the `orb-side` seat on. On by default there. See [The orb makes room by itself](#the-orb-makes-room-by-itself). |
| **Mute microphone** | The orb hears nothing until you turn it on again. See [Turn the microphone or the speaker off](#turn-the-microphone-or-the-speaker-off). |
| **Mute speaker** | Voices play without sound, and the answer's words keep running. |
| **Open Lumen** | Shows Lumen's window. The three Lumen items show only on a Mac where Lumen is installed. See [Answers in Lumen](#answers-in-lumen). |
| **Answers in Lumen** | Shows spoken answers in Lumen's window too. It can be changed while Lumen is running. |
| **Open when an agent speaks** | Opens Lumen's window by itself when an answer starts. Off by default. Shown while **Answers in Lumen** is ticked. |
| **Daemon: running** / **stopped** | Whether the daemon answers. Checked every 5 seconds. |
| **Start** | Runs `agentx daemon start --detach` in the folder of `AGENTX_CONFIG`. Off, with the reason in brackets, while a launchd job or systemd unit for the daemon is loaded (**Start (kept by launchd tn.noqta.agentx)**): the service starts it, and a second daemon would run next to it. Once the app has seen the daemon run under launchd or systemd, Start stays off while it is down (for example during an upgrade), until the app restarts. Also off when `AGENTX_CONFIG` is not set (**Start (set AGENTX_CONFIG)**). |
| **Stop** | Stops the daemon. It finishes its running tasks first. Only for a daemon you started from a terminal: a daemon kept running by launchd or systemd would start again at once, so the menu says so and leaves Stop off. Use **Restart** for it. Stop is also off for a daemon on another machine (`AGENTX_DAEMON_URL` not on 127.0.0.1, ::1 or localhost), and it refuses when the process the daemon names is not an `agentx` process on this computer (a port forwarded from another machine). |
| **Restart…** | Asks first, then runs `agentx daemon restart --when-idle --abort-on-timeout`: it waits until no task is running (up to 30 minutes) and then restarts. If tasks are still running after 30 minutes, it does not restart. It works for both kinds. |
| **Open at login** | Starts the app when you log in. macOS and Windows only. On Ubuntu it is greyed out and says **Not available on Linux**. The first time the app starts, the tick copies the system: ticked if AgentX is already in **System Settings › General › Login Items** (Mac) or the startup apps (Windows), unticked if not. After that, the app keeps the system in line with the tick. If the system refuses a change, the tick goes back and the [log file](#log-file) says so. |
| **Show the window at launch** | Off: the app starts in the top bar only. |
| **Closing the window** | **Hide to the tray** (the default) or **Quit the app**. |
| **Welcome…** | macOS only. Opens the [welcome](#the-welcome): the three switches, **See it work**, and what is sent to whom. |
| **Restart AgentX** | Closes this app and opens it again, for when the window or the orb stops answering. The daemon and the dashboard keep running, and running work goes on. Also in the app menu (macOS: **AgentX › Restart AgentX**; Windows and Ubuntu: **File › Restart AgentX**). The [log file](#log-file) has `restart asked from the menu`, then a new `started:` line. |
| **AgentX 0.322.0 · 1a2b3c4d · built …** | Which build this app is: the AgentX release, its commit and when it was built. **build not stamped** means it was built before stamps, so it is older than the release. `agentx daemon upgrade` rebuilds the app when a release changes it ([move to a new release](../jobs/restart-safely.md#move-to-a-new-release-mac)). |
| **Quit AgentX** | Closes the app. The daemon keeps running. |

Start, Stop and Restart act on this computer only. When the app points at a daemon on another machine (`AGENTX_DAEMON_URL` not on 127.x.x.x, ::1 or localhost; `0.0.0.0` counts as another machine), all three are off and say **(on another machine)**, whether that daemon is up or down.

### The orb

A small ball of bright colours in a polished silver rim, the orb, rests at the side of your screen, above your other windows, on every desktop, also over full-screen apps on macOS. It floats over the Hub window too. The orb itself is not in the taskbar or the Dock. The app is: on a Mac, AgentX stays in the Dock and in Command–Tab while the orb is shown, and a click on its Dock icon brings the Hub window to the front.

- **Move it** ([#3920](https://github.com/anis-marrouchi/agentx/issues/3920)): drag the orb and let go. It glides to the nearest side of the screen, left or right, and stays there. A quick throw sends it to the side you throw it to. While the orb is at rest, a plain drag is enough; while it works or speaks, drag the thin ring around it (a dashed line when the pointer is over the orb), or hold Option (Alt on Windows and Linux) and drag. Moving never starts a recording. An open drawing moves too: pull anywhere on the picture (not on a photo in it, where you draw a circle). It stays open while you pull, also in a live talk, and the talk goes on. Let go, and it glides to the nearest side at the height where you left it, whole on the screen; on a second screen it stays there. In full screen it does not move. It comes back to the same place next launch. If that screen is gone, it goes to the bottom right of the main screen.
- **One shape** ([#3941](https://github.com/anis-marrouchi/agentx/issues/3941)): the orb, its words, its two buttons and a drawing are one dark glass shape. It grows out of the ball and goes back into it. The ball stays where it is, and the shape opens towards the middle of the screen: to the right when the ball rests on the left side, to the left when it rests on the right side, upwards in the lower half and downwards in the upper half. It never goes off the screen. It closes into the ball while you drag the ball; pulled by its picture, it stays open. The glass is dark in light mode too.
- **Out of your way while you type** ([#3941](https://github.com/anis-marrouchi/agentx/issues/3941)), on a Mac: while you type, the shape is only the ball, and it comes back about a second and a half after your last key. It never covers the text cursor: it goes to the other side of the screen, and back when the cursor has left. An incoming call still shows. AgentX Helper notices that keys are pressed and where the text cursor is. It never reads which keys or what you write, and nothing of it is kept or sent. The cursor part needs the **Accessibility** switch; the typing part does not.
- **Over the Hub** ([#3769](https://github.com/anis-marrouchi/agentx/issues/3769)): the orb rests on top of the Hub window too when the Hub is at that side. It never moves or resizes the Hub. If it covers something you need, drag it to the other side.
- **Words on hover** ([#3576](https://github.com/anis-marrouchi/agentx/issues/3576)): the orb's words show while the pointer is on the orb. A call and its ring show them by themselves. A live talk follows the setting ([#3605](https://github.com/anis-marrouchi/agentx/issues/3605)): its words show while you point at the orb, and close when you move away. Clicks beside the shape go to the app beneath. Point at a button and its name shows inside the shape. Move back while the shape closes and it turns round from where it is. With **Reduce motion** on in your system's settings, the shape changes at once, without moving. To keep them open all the time, turn on **Always show the orb's text** in the Hub's **Settings › Voice**; the orb follows within about 5 seconds. Check it: point at the orb while it has words, and the shape opens; move away, and it closes. The [log file](#log-file) has `orb: words always shown (voice.orbTextAlways)` or `orb: words shown on hover (voice.orbTextAlways)` when it changes.
- Hold the orb (or the talk key) to talk. Your words show in the shape as you speak. Let go to send. Once sent, the shape shows the last phrase of what you said; point at it (or press Tab to reach it) to read all of it, and move away or press Escape to close it ([#2723](https://github.com/anis-marrouchi/agentx/issues/2723)).
- The words go to the agent named in the icon's menu under **Orb talks to** (until you pick one: the node's default agent, else its first). They join one Hub conversation, so you can read it in the Hub later.
- **See who answers, and switch** ([#2721](https://github.com/anis-marrouchi/agentx/issues/2721)): while an agent works on your words and answers, the shape names it next to the buttons, with a small arrow. Click the name, or right-click the orb at any time, and the list of agents opens (the same list as **Orb talks to**). The right-click menu also has the two mutes and, where Lumen is installed, its items. Click another agent: your next question goes to it, in a new conversation. In a live talk the shape shows the agent before the engine, for example **Nadia · Qwen Live**.

  ![The orb's shape names the answering agent, Nadia, with an arrow to switch to another agent](/screenshots/desktop-app/orb-agent.png)

- While the agent works, a violet light turns around the orb. It does not show the agent's words until the answer is done ([#2523](https://github.com/anis-marrouchi/agentx/issues/2523)). Then it says the answer in the agent's voice. In the shape, the whole answer shows phrase by phrase, fading from one phrase to the next; nothing is cut off ([#2597](https://github.com/anis-marrouchi/agentx/issues/2597)). The phrases follow the voice: the first one waits until the voice starts, each next one comes up as the voice reaches it, and the text stops when the voice stops ([#2708](https://github.com/anis-marrouchi/agentx/issues/2708)). The answer shows as rich text: bold, italics, `code` and lists look as they do in the Hub chat, and a link shows underlined, with its address when you point at it (it does not open from the orb) ([#2722](https://github.com/anis-marrouchi/agentx/issues/2722)). Tap the orb (or press Escape) to stop it. A notice or an error, which has no voice, reads at reading speed (about 220 words a minute, each phrase at least 1.8 seconds); tap the orb to put it away early.
- **What I asked:** while the answer shows, a speech-bubble button sits next to the agent's name (**What I asked** when you point at it). Press it to see, in place of the answer, one line that sums up your request and your full words under it; a request that fits on one line shows once. Press it again or press Escape to see the answer again. While it is open, the shape stays after the voice ends, until you close it. The one line is the same one the [Hub chat](../dashboard/hub.md) shows under that answer: it is made once when you send the request; until a long request's summary is ready, the first line of your words shows ([#2724](https://github.com/anis-marrouchi/agentx/issues/2724)).
- When the agent does not simply answer, the orb shows the whole reason in plain words, never a cut-off error or a bare `HTTP 502`. There are two kinds of message ([#2598](https://github.com/anis-marrouchi/agentx/issues/2598)):
  - **Notices** (calm): the agent is still on your last request; your message waits for room on the machine (for example, low disk space) and starts on its own; AgentX is upgrading, with how long it will take (a message sent then waits; if the restart stops it, it shows as interrupted and you send it again). During an upgrade's last minutes, and while AgentX restarts, your question is kept (see the next point).
  - **Errors**: the model or the run failed (in the same words the Hub chat uses), the dashboard or the machine did not answer, or the app is not signed in to the dashboard.
- **While AgentX restarts** (for example during `agentx daemon upgrade`, which takes one to three minutes), the orb keeps your question ([#2731](https://github.com/anis-marrouchi/agentx/issues/2731)). The shape says **AgentX is restarting** (or **AgentX is upgrading**, with the time) and "Your question is kept. It is sent when AgentX is back." The orb tries again by itself, a little less often each time (after 2, 4, 8, then every 15 seconds), for up to 5 minutes. Once AgentX answers, your question goes to the agent and the answer comes as usual. Tap the orb to give up early.

  ![The orb's shape says AgentX is restarting: your question is kept and sent when AgentX is back](/screenshots/desktop-app/orb-restarting.png)

  - Your question is never sent twice. The orb sends it again only when AgentX surely did not get it (it refused the connection, or said it was restarting). If the line was cut after AgentX may have got it, the orb first looks in the conversation: if your question is there, it waits for that answer instead. With no conversation to look in, the orb says **AgentX is not answering** and you ask again.
  - If AgentX restarts while the agent is answering, the orb waits for it to come back and then shows the answer.
  - On an agent call, the call stays on. What you said is sent once AgentX is back.
  - After 5 minutes the shape says **AgentX is still away** and that your question was not sent. Ask again later.
- While the agent works and has said nothing yet, the shape shows what it is doing, in plain words: **Searching the web**, **Reading a file**, **Messaging another agent** ([#2838](https://github.com/anis-marrouchi/agentx/issues/2838)). The line names the step, never a file path, a command or a key. It changes when the agent moves to another step, and the answer replaces it as soon as it starts. With **Agent voice** on, a live talk shows the same line while an agent is on it, and while it is quiet the voice says a short human line such as **One moment, I'm checking that**, never the step itself and never over you.

  ![The orb's shape says Coder, Searching the web, while the agent works](/screenshots/desktop-app/orb-doing.png)
- **Bring another agent into a live talk** ([#2979](https://github.com/anis-marrouchi/agentx/issues/2979)). With **Agent voice** on, say **invite Nadia** (or **bring Nadia in**, **Nadia, join us**) during the talk. Nadia says hello in her own voice and the shape's title names everyone in the talk. Name her at the start or the end of a sentence to ask her (**Nadia, is the copy ready?**); every other sentence goes to the agent you opened the talk with, which is told what Nadia said. Each line in the shape starts with the name of the agent who says it. Say **remove Nadia** (or **Nadia, you can go**) to let her go. Only agents on this computer can join for now.
- **Read a talk again later** ([#2979](https://github.com/anis-marrouchi/agentx/issues/2979)). Each live talk, with or without guests, is saved when it ends, however it ends: you stop it, the agent ends an idle talk, or the connection drops. The record holds who was in the talk, who said what in order with the time of each line, when it started and ended, and why it ended. Words only, never audio. Open it in the Hub: press ⌘K and type **Talks**, or use the talk's own link `/hub#page=home&pane=talks&open=<talk id>`, which the daemon log writes as `[voice-live] live-… talk saved: /hub#page=home&pane=talks&open=live-…`. Only the owner can see talks. They are kept on the daemon's computer in `~/.agentx/voice-talks/`, one file per talk, for 90 days and at most 500 talks. A talk where none of your words were heard is listed too, marked **Nothing heard** ([#3911](https://github.com/anis-marrouchi/agentx/issues/3911)).

  ![The Talks list: one talk is marked Nothing heard](/screenshots/talks/nothing-heard-list-light.png)
- Notices and errors show the same way, in full, and stay until all of it was shown. Live words while you speak show your newest phrase.
- Live words come from the node's own speech to text, one pass at a time, on the first 30 seconds of a recording only. Past 30 seconds the orb shows your voice level, and the whole recording is written down when you let go. A recording stops by itself after two minutes. The last writing-down waits for a live pass that is still running, so the two never run at once. A pass that takes more than 60 seconds is stopped.
- The first time, the system asks for the microphone for AgentX. If you let go before the microphone opens (for example while that question is on screen), the orb goes back to rest and sends nothing. If the recording cannot be read when you let go, the orb says so.
- The light around the orb says what is going on: see [What the glow means](#what-the-glow-means).
- Sound cues ([#2626](https://github.com/anis-marrouchi/agentx/issues/2626)), short and quiet: two rising notes when the microphone is open (start speaking then), two falling notes when you let go and the words are sent, a soft note every 1.6 seconds while the answer is on its way (it stops when the answer starts, when the shape shows a calm notice such as **AgentX is restarting**, and by itself after two minutes), and two low notes when something fails. Turn them off with **Orb sounds** in the icon's menu.
- **Global talk key**: on macOS the system asks you to allow AgentX under **Privacy & Security › Accessibility** the first time you turn it on. AgentX looks at that one key only. It does not keep or send any other key. Until you allow it, and on Ubuntu with Wayland, the key works as press once to start and press again to send. The menu says which.
- On Ubuntu with Wayland, the app runs through XWayland so the orb can stay on top.

#### The orb makes room by itself

On a Mac, the orb can look for a free place during a talk, choose its size, and go along when something on your screen is shown or explained ([#3942](https://github.com/anis-marrouchi/agentx/issues/3942)). It is off until you turn it on in your AgentX.

- **Place**: fixed rules choose it, on your Mac. The orb goes to the nearest of six places that covers the least: a free spot first, then a window behind, and never under the pointer if it can help it.
- **Size**: a small, fast AI model chooses it from the words of the talk: the ball, the words, or the drawing.
- **Goes along**: the same model chooses one of three. The orb stays at its place (the normal case), follows your pointer while you are shown something, or goes beside the thing that is explained. That thing gets a blue frame while the voice names it.
- **You win**: move or resize the orb yourself, and it stays as you left it until the talk ends. A press that does not move it changes nothing. After the talk, the orb goes back to where it was. In full screen it stays where it is, and goes back a few seconds after you leave full screen.
- It moves at most once in 4 seconds. While it follows your pointer it takes small steps, and stops near it, never on it. While you type it does nothing. The talk never waits for it. If the first service fails or is late, a second one is asked, both inside 2 seconds. If that fails too, the rules still choose the place, the size stays as it is, and an orb that goes along goes on with that.

![The orb over the window in use, then on the free side with the answer's words, then small again after a thank you, and left alone where the person put it](/screenshots/desktop-app/orb-makes-room.png)

![The orb at its own place, then beside the pointer during a tour, then beside the Save button, which has a blue frame while the voice names it](/screenshots/desktop-app/orb-goes-along.png)

What it reads: where your windows are, which one is in front, and where the pointer is. When it explains something on your screen, it also reads the names of the buttons and texts in the front window, to find the one the voice names. Private browser windows and the apps in `voice.excludedApps` are not read. All of that stays on your Mac and is not kept. It takes no picture of the screen. **The words of the talk do leave your Mac**: they go to OpenRouter, and to TypeSafe when OpenRouter fails or is late, and only to choose the size and whether the orb stays, follows or goes beside something.

Which services are asked depends on your keys and your settings:

- With both keys, OpenRouter goes first and TypeSafe stands in. To swap them, pick **TypeSafe** as the service on the page below.
- A service without a key gets nothing. To use only one of the two, set up only its key.
- Another backend, such as `local` or a server of your own, is asked alone. The words then go to neither service.

The note on the **Orb makes room by itself** row in the icon's menu names every service that may get the words.

To turn it on:

1. Open **Settings**, then **Decisions** under **Work**.
2. Under **Services**, paste the key of OpenRouter, TypeSafe or both, and select **Save**.
3. On **Orb makes room for what you talk about**, select **On**.
4. Turn on **Fast decisions** at the top of the page.

It works from the next talk, with no restart. The page is described in [Decisions](../dashboard/settings.md#decisions).

To turn it off on one Mac, untick **Orb makes room by itself** in the icon's menu, or turn it off in **Settings › Voice**, under [Orb and Lumen](../dashboard/settings.md#orb-and-lumen). If the row is not in the menu, the seat is off.

The orb, the talk key, the orb sounds, **Orb makes room by itself**, the last three choices and whether you clicked **Done** in the welcome are kept in `settings.json` in the app's data folder and survive a restart.

Links to other websites open in your usual browser, not in the app. The app lets only the dashboard's own pages use the microphone. It never lets any page use the camera.

#### What the glow means

The colours in the orb and the light around it show its status, and the icon inside says the same without colour ([#3920](https://github.com/anis-marrouchi/agentx/issues/3920)). Each picture shows light mode, then dark mode. The rim is silver, except on a call (all green) and an error (all red). At rest the orb is completely still, so it does not distract you while you work; when something happens, light appears around it and the colours move. When it is over, the light fades and the colours settle in under a second.

| Status | Colours and glow | Icon | Picture |
|---|---|---|---|
| **Idle**: nothing is going on | Every colour, no light around, nothing moves | Microphone | ![The idle orb: cyan, violet, pink, orange and blue, with no light around it](/screenshots/desktop-app/orb-status-idle.png) |
| **Listening**: it hears you | Cyan and blue with a cyan light; both grow as you speak louder | Microphone | ![The listening orb in cyan and blue with a cyan glow](/screenshots/desktop-app/orb-status-listening.png) |
| **Thinking**: an agent works on it | Violet; the colours and an arc of light turn fast | Microphone, dimmed | ![The thinking orb in violet with a violet glow](/screenshots/desktop-app/orb-status-thinking.png) |
| **Speaking**: the answer is read out | Orange and pink, with orange rings leaving the orb; the colours follow the voice | Moving bars | ![The speaking orb in orange and pink with an orange glow](/screenshots/desktop-app/orb-status-speaking.png) |
| **Incoming call**: an agent calls you | Green only, a fast pulse | Phone | ![The orb on an incoming call, all green](/screenshots/desktop-app/orb-status-call.png) |
| **Live talk**: the talk is open | What happens in the talk: **speaking** while the voice plays, **thinking** while an agent works for you (you can still talk), else **listening**. With the microphone off it rests like **idle** | As the status it shows | ![The orb in a live talk while the voice speaks, orange and pink, with the spoken line and the two buttons](/screenshots/desktop-app/orb-status-live.png) |
| **Error or offline**: something failed, or AgentX does not answer | Red only, a slow blink | Warning sign | ![The orb after an error, all red](/screenshots/desktop-app/orb-status-error.png) |

If your computer is set to **Reduce Motion**, the orb keeps its colours and its light for each status, and nothing turns or drifts in it. It changes from one status to the next at once, and it is at the side of the screen at once when you let go. The shape opens, closes and changes size at once too.

#### The orb's words

The orb's words use the same typeface as the Hub, Geist. Arabic has its own, IBM Plex Sans Arabic, and reads from right to left. Both come with the app: there is nothing to install or set.

![The orb answers in Arabic, in light mode then dark mode](/screenshots/desktop-app/orb-arabic.png)

#### Turn the microphone or the speaker off

1. Point at the orb. It stretches, and a speaker button and a microphone button show next to the ball.
2. Click the one you want off. It turns red with a line through it, and stays in view when you move away.
3. Click it again to turn it back on.

![The orb under the pointer with both buttons, then with the microphone off, the speaker off, and both off](/screenshots/desktop-app/orb-mutes-light.png)

![The same four in dark mode](/screenshots/desktop-app/orb-mutes-dark.png)

There is one button for each, always at the same place next to the ball: at rest, in a talk, on a call and with a drawing open. Each turns off its own side only:

- **Microphone off**: the orb hears nothing. If you turn it off in the middle of a sentence, what you said before is sent. In a live talk or on a call, the talk stays open and the agent hears silence.
- **Speaker off**: the orb and the agents' other voices on this computer go silent. An answer keeps running in time, so its words stay in step. Turn the speaker on and you hear the rest.

The same two switches are in the icon's menu and in the orb's right-click menu. With the keyboard, press Tab to reach a button and Space to press it. In a live talk, **M** turns the microphone off and on while the orb has the keyboard. Both sides are on each time the app starts, and quitting the app turns the speaker on again.

#### Talk, stop and end

The ball does it all, in the same way in every state:

- **At rest**: hold it to talk, and let go to send. With live talk on, press it once to start.
- **While it thinks or speaks**: press it to stop.
- **In a live talk**: press it to end the talk.
- **When an agent calls**: press it to answer. **Later** and **Decline** are in the shape.

Point at the ball and its name for now shows inside the shape, for example **Hold to talk**, **Stop**, **End the live talk** or **Answer the call**. Escape stops too.

#### Answers in Lumen

**See it first, without installing anything:** the example [Talk to the orb, see Lumen](/try?example=talk-to-lumen) on the demo page plays the whole path on a made-up desktop: you ask, the words show beside the ball, and the drawing grows out of it. Click or drag the orb there to try it yourself: it is the same orb, with a simulated talk.

**What you need, in order:**

1. **The Lumen app.** Lumen is a separate Mac app. It is not in the AgentX release files, so installing AgentX does not give you Lumen. Ask the person who gave you this build for it. Without it, the orb works as described above and these menu items do not show.
2. **A live talk may not feed it yet.** A **live talk** does not send its words to Lumen until the release with the fix for [#3941](https://github.com/anis-marrouchi/agentx/issues/3941) is installed. Until then, test with a normal question (not a live talk): those answers do reach Lumen.
3. **Tick the two settings** below, then ask something that has a drawing.

Lumen shows an answer's words and drawings in a window while you hear it. When it is installed, the orb is its button:

1. Right-click the orb and tick **Answers in Lumen**. If it is grey, choose **Open Lumen** first. The same switch is in **Settings › Voice**, under [Orb and Lumen](../dashboard/settings.md#orb-and-lumen).
2. Ask the orb something. You hear the answer once, and Lumen shows its words in step.
3. To see the window, right-click the orb and choose **Open Lumen**.

An answer can bring a drawing with it: bars, a curve, steps, a comparison, a few lines of code, a calculation and so on. Each part of it appears with the word it belongs to, and the words run under it. A drawing with numbers says under it where they come from, or **Example** when they are made up to explain something. A drawing that comes too late or is not valid is left out, and the words show as usual: the voice never waits for it.

The agent decides for each answer, short or long, whether a drawing helps you understand it. It is asked to do so only when Lumen is on and can show it. In a live talk with **Agent voice** the drawing comes with the first line of the answer, and work the agent did in the background brings its drawing when its result is said. Live talks with another voice engine, and talks on the phone, show no drawings.

![Four drawings an agent sent with its spoken answers: a snowball for compound interest, a half-lit ball for the moon, a pot with steam for rain in Arabic, and the first step of a sum marked Example](/screenshots/desktop-app/lumen-agent-drawings.png)

**Code, line by line.** Ask "Explain a loop in Python" and the agent can show a few lines of code while it talks:

- A highlight moves to the line, or the part of a line, it is speaking about.
- A short note, or the value of a variable after that step, stands beside the line until the next step.
- What the code prints shows under it. A line can also change into a new one in front of you.
- Code always reads left to right, also in an Arabic answer.

The code is only shown, never run: the values are worked out by the agent. More than 10 lines, or a line of more than 44 letters, is not shown, and you get the words only.

![Code in four spoken answers: a highlighted part with a note and a value, a changed line with its output, notes in Arabic beside code, and ten lines of JavaScript](/screenshots/desktop-app/lumen-code.png)

**Math, step by step.** Ask "How do I solve 2x + 3 = 11?" and the agent can write the calculation while it talks:

- Each line is written when it is spoken about, under the one before, with the equal signs under each other.
- The part that changes has its own colour, and the highlight moves on with the words. It can also walk through one formula without writing a new line.
- Fractions, roots, powers, sums and matrices are set as in a book, also without internet.
- Math reads left to right, also in an Arabic answer. Notes beside it are in the language of the answer.

The agent works out the lines itself, so check a result that matters. Math that cannot be set, or would be too small to read, is not shown, and you get the words only.

![Math in four spoken answers: an equation solved in four lines, the highlight on one part of a formula, a sum with a note in Arabic, and matrices](/screenshots/desktop-app/lumen-math.png)

**Graphs.** Ask "Show me the curve of x squared minus 4, and where it crosses zero" and the agent can draw the graph while it talks:

- A light grid with numbers stands behind the curve. Up to three curves each keep their own colour, and the same colour stands beside their name. A fourth is drawn in the colour of the words.
- A curve with a gap, such as 1/x, is drawn on both sides of the gap.
- The agent can mark where a curve crosses zero, its highest and lowest points, and where two curves meet. It can also shade an area, draw the line that touches the curve at a point (the tangent) with its slope, and dash a line the curve comes close to but never reaches (an asymptote).
- Lumen works out these places and values from the formula; the agent does not place them by hand. **≈** before a value means it is rounded.
- The axes read left to right, also in an Arabic answer. Names are in the language of the answer.

Lumen can draw formulas with plus, minus, times, divide, powers, roots, sine, cosine, exponentials and logarithms. A mark that does not exist, such as a zero the curve never reaches, is left out and the rest of the graph stays. A graph Lumen cannot read is not shown, and you get the words only.

![Four graphs in spoken answers: a curve with its zeros, top, bottom and slope, the area between two curves, a curve in two parts with dashed lines it never reaches, and a graph with Arabic names](/screenshots/desktop-app/lumen-graphs.png)

**Check it worked:** ask "Draw x squared minus 4 and mark where it crosses zero". The curve appears with a dot at −2 and one at 2.

**Variation tables.** Ask "Show me how x cubed minus 3x goes up and down" and the agent can draw a table with three rows: the places where the curve turns, the sign of its slope between them, and its values with an arrow up or down. Lumen works the turns out from the formula; the agent only says which rows to show and when. **≈** before a place or a value means it is rounded. A formula with a gap (such as 1 divided by x), one that turns in more than four places, or one that never changes is refused, and the agent answers in words.

![A variation table for x cubed minus 3x between minus 3 and 3](/screenshots/desktop-app/lumen-variation.png)

**Check it worked:** ask "Draw the variation table of x cubed minus 3x". Rows for x, f′(x) and f(x) appear, with turns at −1 and 1.

**Cards.** An issue, a test, a pull request or a whole project comes as a card. Every card works the same way:

1. Click a row with an arrow. It opens into more detail in the same place. The words above the rows show where you are: click **Overview** to go back.
2. Click the round button at the top right. The card turns over and shows the facts on its back, such as the project and the number. Click it again to turn it back.
3. Click the speech bubble on a row. The agent explains that row.

Opening a row and turning the card never ask the agent anything; only the speech bubble does. While the agent talks, the row it speaks about lights up.

You can also do it by voice or with the keys:

- **By voice:** say "Open the checks" or "Turn it over".
- **With the keys:** the up and down arrows go through the rows, Enter opens one, and Esc goes back one step.

A card is light or dark like your Mac. Colour shows only what matters: a failed check is red, a merged change is purple.

![A merge request card three times: its front with the failed checks first, the checks opened one level down, and its back with the facts](/screenshots/desktop-app/lumen-card-open-turn.png)

**Check it worked:** ask "Show me pull request 14 of the shop", with one of your own. Click **Checks**: the number that failed and the number that passed appear. Press Esc: the whole card is back.

**Issue cards.** An issue is one written piece of work on GitHub or GitLab, the sites where teams keep their code and tasks. Ask "Show me issue 12 of the shop" and the agent can show it as a card while it talks:

- The card has the title, open or closed, who it is given to, how much of its checklist is ticked, and the last thing that happened.
- AgentX reads these facts from GitHub or GitLab at that moment; the agent does not write them. Under the card stand the site and the time it was read.
- To open the issue, write a comment, give it to someone or close it, say so. The agent is told to say first exactly what it will write or change, and to do it only after your yes.

Cards work for github.com and for the one GitLab this AgentX is connected to. For private projects AgentX needs the GitHub or GitLab connection set up: see [GitHub](../reference/config-channels.md#github) and [GitLab](../reference/config-channels.md#gitlab).

![Four issue cards: an open issue on GitHub, one on GitLab, one in Arabic, and a closed one with a long title](/screenshots/desktop-app/lumen-issue-cards.png)

**Check it worked:** ask about an issue you know: "Show me issue 12 of the shop on GitHub". The card shows the same title and the same number of ticked boxes as the page on GitHub.

**Test cards.** A test case is an issue that says how to try something and what should happen. Ask "Show me test 15 of the shop":

- At the top left stands the result: passed, failed, or no result yet. AgentX takes it from the label **Pass** or **Fail** on the issue, or else from the ticked box **Pass** or **Fail** in its text.
- **Steps** is how many steps the test has. When some are ticked, it says how many.
- **Tested by** is who set the result label, and when. Before there is a result, it says who the test is given to.
- **Proves** is the issue the test was written for: the one named in its title or its text, or else linked to it.

AgentX knows a test by the label **Test Case**, by a title that begins with "Test Case:", or by a title that begins with "Test:" together with the label **QA**.

![Four test cards: one that passed on GitLab, one that failed on GitHub, one in Arabic, and one without a result yet](/screenshots/desktop-app/lumen-test-cards.png)

**Check it worked:** ask about a test you know. The card shows the same result as the label on its page.

**What is being worked on now.** Ask "What is being worked on in the shop?" and the agent can show one card for the whole project, or on GitLab for a group of projects:

- The title says how many issues are being worked on: the open ones with a label such as **Doing** or **In progress**. Below it stand the three that changed last, each with the person it is given to. Open one to read its whole title.
- **Waiting** is the last row: how many issues are blocked, on hold or in review, by their labels. An issue that is blocked counts here only, even when it also has the label **Doing**.
- When no issue has such a label, the card shows the open pull or merge requests instead, each with the person who wrote it.
- **100+** means at least that many.

![Three cards: issues being worked on in a GitLab project, open pull requests in a GitHub project, and one in Arabic](/screenshots/desktop-app/lumen-work-cards.png)

**Check it worked:** ask about a project you know. On GitLab, open its issues and filter on your label for work in progress: the card shows the same number, less the ones that are also blocked, on hold or in review.

**Cards for changes that wait to go in.** A pull request (GitHub) or merge request (GitLab) is a set of changes that somebody wants to add to a project; adding them is called merging. Ask "Show me pull request 14 of the shop":

- **Changes** is how many files it touches. On GitHub it also says how many lines are added and removed.
- **Checks** is how many of the automatic tests passed or failed. When one failed, this row comes first.
- **Blocked by** is what holds the merge back: a review, changes somebody asked for, a check that failed or still runs, conflicts with newer work, or a rule of the project. Once it is merged or closed, this row says when.
- To open, review or merge it, say so. The agent is told to say first exactly what it will do, and to do it only after your yes.

![Four cards: an open pull request on GitHub, a merge request on GitLab with failed checks, one in Arabic, and a merged one](/screenshots/desktop-app/lumen-change-cards.png)

**Check it worked:** ask about a pull request you know. The card shows the same title and the same number of files as its page.

**Diagrams.** Ask "Draw a class diagram of an order" or "Show me step by step what happens when I log in", and the agent can draw it while it talks:

- **A class diagram** shows boxes with what each one holds and what it can do, and the links between them: is a, implements, owns, has and uses. Each has its own line and end, as in UML. At most 8 boxes with 6 lines each.
- **A sequence diagram** shows who takes part, side by side, and the messages between them from top to bottom. A reply has a dashed line. At most 6 taking part and 12 messages.
- **A mind map** shows one topic in the middle and what belongs to it on both sides. Ask "Make a mind map of our move". At most 24 parts, up to 4 levels below the topic. A closed branch shows only how many parts are inside, such as +2.
- Every box and every link appears when the agent speaks about it. Lumen places them itself, so lines go around boxes and words stay readable. In Arabic a diagram begins at the right.
- You can touch a box, one line in it or a link, and ask about exactly that part. See [Point at a part of a drawing](#answers-in-lumen).

![Four diagrams on spoken lines: the classes of an order, a login as messages, a shop with eight classes, and an Arabic class diagram](/screenshots/desktop-app/lumen-diagrams.png)

**Solids.** Ask "Why is the area of a ball the same as the side of the can around it?" or "Show me a cone and cut it open". The agent can draw a sphere, a cylinder, a cone, a cube or a pyramid with a square base:

- It turns slowly by itself while the agent speaks. Drag it with the mouse or a finger to turn it yourself; then it stays as you left it. If your computer is set to reduce motion, it moves only when you drag it.
- Lines that lie behind are dashed. The radius, the height and the other parts appear when the agent names them, and their names stand beside the body.
- Lumen works out every area, volume and length from the sizes. The agent does not write them itself.
- It can be cut down the middle, so you see inside.
- Click a part without dragging to choose it. To circle parts, start beside the body.

![Four solids on spoken lines: a sphere in a cylinder with the same area, a cone with its measures, a cylinder cut open, and an Arabic sphere](/screenshots/desktop-app/lumen-solids.png)

**Check it worked:** ask "Show me a cube with an edge of 2 metres and the area of one face". A cube appears with "Edge = 2 m" and "Face = 4 m²". Drag it: it turns.

**A diagram can change while you talk about it.** Say "Open the money", "Add insurance to it", "Take the gift out", "Show only the money" or "Show all of it again". The agent changes the diagram that is on your screen: what stays moves to its new place, and nothing is drawn twice. The agent can also build a diagram up this way while it explains. If your computer is set to reduce motion, the change is there at once.

![One mind map that changes: a closed branch, the branch open, only that branch, and all of it again with a new part](/screenshots/desktop-app/lumen-mind-map.png)

**Check it worked:** ask "Draw a class diagram with an order, its lines and a product". Three boxes appear one after the other, with lines between them. Then say "Add a customer to it". A fourth box appears, and the others move to make room.

**If something is wrong:**

- **The graph has no marks:** the agent chooses what to mark. Ask for it: "Mark the highest point" or "Shade the area under it".
- **Only words show:** the formula may use something Lumen cannot draw. Ask the agent to write it in a simpler way.
- **A change does not show:** the diagram may be full, or the agent named a part that is not on it. Say the name as it stands on the diagram, or ask for the part you need: "Show only the money".
- **A large diagram is missing:** it may have more boxes or messages than fit. Ask for one part: "Only the payment classes".
- **A row has no arrow:** there is no more detail for it. Ask about it with its speech bubble.
- **"Open the checks" does nothing:** the card must still be on the screen. Ask for it again, then say it.
- **Checks says "Not known":** AgentX may not read the checks of that project. Set up the GitHub or GitLab connection, or give its token the right to read them.
- **A test shows as a plain issue card:** give the issue the label **Test Case**.
- **A test says "No result yet" though somebody tested it:** nobody set the label **Pass** or **Fail**, or both are set and AgentX cannot tell which came last. Set the right one.
- **The card of a project shows requests, not issues:** no open issue has a label for work in progress. Give those issues the label **Doing** or **In progress**.
- **No card shows for an issue, a pull request, a merge request or a project:** AgentX could not read it within five seconds, or has no access to that project. The AgentX log has a line with `card:` and the reason.

To turn drawings off, set `visualAnswers` to `false` in `agentx.json`: at the top level for all agents, or in one agent's settings for that agent. See [Settings: agents and runtime](../reference/config-agents.md).

**Check it worked:** press the orb and ask "Explain how a bicycle stays up". You hear the answer, and a drawing appears in Lumen in step with the words.

**If something is wrong:**

- **Only words show:** not every answer gets a drawing. Ask for one: "Show me with a drawing how tea is made". If there is still none, check that **Answers in Lumen** is ticked and that `visualAnswers` and `richMessages` are not `false` for the agent.
- **A drawing was left out:** the AgentX log has a line with `drawing of` and `left out`, with the reason. Usual ones: figures without a source, or a kind of drawing Lumen does not know.
- **The drawing comes late:** the words start before it is written. On a very short answer it can come after the last word, and is then left out.

![Six drawings on spoken lines: steps, a curve, two sides, bars, a number and steps in Arabic](/screenshots/desktop-app/lumen-spoken-drawings.png)

**A drawing you can play with.** Some things are easier to understand when you try them. Ask "Why does a ball roll faster down a steep hill?" and the agent can show a ball on a hill that you play with. You guess first, then you see what really happens.

1. Wait until Lumen shows **Draw where the ball will land**.
2. With the mouse or a finger, draw a line from the edge down to the ground, to the place where you think the ball will land.

   ![A ball on top of a hill, with the question Draw where the ball will land](/screenshots/desktop-app/lumen-living-guess.png)

3. The ball rolls by itself. Its real path is drawn beside your dashed line, and the gap between the two is shown in metres.

   ![The ball has landed 0.87 metres further than the dashed guess, and the gap is marked on the ground](/screenshots/desktop-app/lumen-living-gap.png)

4. Pull the blue handle at the top of the hill up or down to make the hill steeper or flatter. You can do this while the ball rolls: it changes speed at once. A ball that is already in the air keeps its flight.
5. Once the ball rolls, press **Why?**. The ball stops, and the agent tells you aloud what is happening at that moment. Press **Go on** to let it roll on. You can also ask "Why?" with your voice; in a live talk that needs **Agent voice**.
6. Press the round arrow to roll the ball again with the same guess.

Without a mouse: press **Tab** to reach the drawing, and use the arrow keys to set the guess and the height of the hill. When **Reduce motion** is on in the Mac's settings, the ball does not run: the real path and the gap show at once.

The ball is a worked example, without air or slipping. Your guess is not saved. What the drawing shows is sent in words to AgentX on your own computer while it is open, and to the agent together with your question, so the answer is about what you see.

**Check it worked:** after your guess the ball rolls, and Lumen says how much further or less far it went than you guessed.

**If something is wrong:**

- **Lumen says "Draw on, down to the ground":** your line stopped in the air. Draw again, down to the ground.
- **The agent shows an ordinary drawing:** it chooses. Ask "Let me play with a ball on a hill".
- **Nobody answers Why?:** the AgentX app is not open. Open it and press **Why?** again.

**Point at a part of a drawing.** You can touch a bar, a curve, a step or a line of code and ask about exactly that part. This works while the agent is still talking, in a live talk too. The agent can also point back: it draws a circle or an arrow on the same drawing.

1. Click a part of the drawing, or tap it with a finger. It stays bright, the others go quiet, and its name and exact value show beside it. On a curve you get the value at the place you touched. On a card you can touch the title and each row; in a list of work, each piece of work.

   ![Three bars: the bar Sweet is lit, and a small tag beside it says Sweet 40 and Explain](/screenshots/desktop-app/lumen-touch-part.png)

2. To choose more than one, hold the button or your finger down and draw a circle around them.

   ![The bars Red and White are lit together, and the tag says 2 parts, Red 6, White 2](/screenshots/desktop-app/lumen-touch-circle.png)

3. Press **Explain**, or ask in your own words, such as "Why is this one so much longer?". In a live talk, asking aloud needs **Agent voice**.
4. Listen. Your part stays on the screen while the agent answers, and the agent may circle or point at what it means.

   ![The agent has drawn a blue circle around the bar Sweet while it says that this one is far longer](/screenshots/desktop-app/lumen-agent-points.png)

5. Click an empty place to let go.

Without a mouse: make Lumen the front window. The up and down arrows go from part to part, left and right move along a curve, **Enter** asks, and **Esc** lets go.

What you chose goes in words, its name and its exact value, to AgentX on your own computer, and to the agent together with your question. Photos cannot be touched in this way, and the ball on the hill has its own handles.

**Check it worked:** ask "Compare 6, 2 and 40 with bars", then click the tallest bar. It stays bright, and the small tag says its name and 40. Press **Explain**: the answer is about that bar.

**If something is wrong:**

- **Nothing lights up:** the part is not drawn yet, or the page is from before the update. Wait for the part; if it still does not light, quit Lumen and open it again.
- **Lumen says "Nothing is inside that circle":** draw it again, all the way around the part.
- **The agent answers about the whole drawing:** the part was let go before you asked. A choice is kept for three minutes after you last touched it. Choose it again, then ask.
- **Nobody answers Explain:** the AgentX app is not open. Open it and press **Explain** again.

**Which drawings help.** Lumen keeps a small count on your own computer, so the drawings can be made better from facts. For each drawing it notes the time, its kind (bars, a curve, steps and so on) and what happened: it was shown, you played it again, you closed it before the end, or you asked for another kind of drawing or another explanation. Correcting a word is not counted. While an agent is talking live, only shown and closed are counted. No words, no question and no answer are kept, and nothing is sent anywhere. The count changes nothing by itself.

1. While Lumen is open, see the count: `curl http://127.0.0.1:18882/drawn`
2. To start again from zero, delete the file `drawn.jsonl` in the data folder (see the table below).

**Check it worked:** the answer has `since` (when counting began) and `kinds`, with the counts for each kind. Before the first drawing, `kinds` is empty.

**If something is wrong:** when `curl` cannot connect, Lumen is not open. When it answers "not found", Lumen still runs an older page: update the app, then quit Lumen and open it again.

The page Lumen shows and its small server are part of the app, in `resources/lumen`. What is your own stays outside it, in a data folder. All of it is optional:

| Setting (environment variable of Lumen's server) | What it is | If not set |
| --- | --- | --- |
| `LUMEN_DATA` | The data folder: Lumen's settings, recorded answers, photos and your own typefaces | `~/.agentx/lumen` |
| `LUMEN_AUDIO` | The folder with the sound of recorded answers | `audio` in the data folder |
| `LUMEN_CLAUDE` | The Claude program that explains a part you tap in a recorded answer | `~/.local/bin/claude` |

The drawing can show **inside the orb's own shape** instead of a window of its own. This needs the Lumen app that can join the orb, with joining turned on:

1. Quit Lumen.
2. In a terminal, run `defaults write tn.noqta.lumen joined -bool true`.
3. Open Lumen, and ask the orb something that has a drawing.

![A drawing inside the orb's shape, with the close, shrink and full screen buttons at the left, and the two sound buttons and the ball at the right](/screenshots/desktop-app/orb-picture.png)

- The shape grows out of the ball and shows the drawing.
- **Move**: pull the drawing, or the dark bar under it, and let go. It glides to the nearest side and stays open.
- **Shrink** (the minus button): only the ball is left. The voice or the live talk goes on. To see the drawing again in a live talk, point at the ball and press **Show the picture**. Outside a talk, right-click the ball and choose **Open Lumen**.
- **Close** (the X button): the drawing goes away. An answer being read out stops; a live talk goes on. To see it again, right-click the ball and choose **Open Lumen**.
- **Full screen** (the arrows button): press it again to go back.
- **Escape** makes it one step smaller: from full screen to the drawing, then to the ball. A live talk goes on.
- To end a live talk, press the ball. With no drawing open, **Escape** on the ball ends it too.
- Play, back and seek show inside the drawing while you point at it.

To go back to the separate window, run the same command with `false` and open Lumen again. With an older Lumen nothing changes: its own window shows, as described above.

Only talks on this Mac show here. A talk on your phone shows on the phone.

The window stays put away when an agent speaks. To have it open by itself, right-click the orb and tick **Open when an agent speaks** (it shows only while **Answers in Lumen** is ticked). Without it you see nothing open and think Lumen is broken: choose **Open Lumen** to look. It then opens once for each live talk, at the first words. If you put it away during a talk, it stays away until the next one. With **Answers in Lumen** unticked, or Lumen closed, the orb works as described above.

On macOS, the AgentX Voice app keeps its floating pill and the ⌥Space shortcut until you switch. See the [AgentX Voice guide](/guides/agentx-voice).

### Switch a Mac from AgentX Voice to the orb

```bash
agentx desktop orb --dry-run   # see what changes
agentx desktop orb
```

It builds this app, puts it in `~/Applications/AgentX.app`, sets it to start at login with the orb shown and no window, and turns off the AgentX Voice login item, so only one of them runs. If another copy of this app is already installed (for example `/Applications/AgentX.app`), the switch quits it and renames it to `AgentX.app.disabled-orb-<date>`, so only one copy runs and starts at login; rename it back to use it again. An app with the same name but another bundle id is left alone. The AgentX Voice app and the computer-use helper stay installed. Allow the microphone when macOS asks.

After the switch, Option–Space does nothing until you turn on the talk key in the AgentX menu (macOS then asks for Input Monitoring). Until then, hold the orb to talk. Smart paste (Command–Option–V) was part of AgentX Voice and is off too.

An agent's call rings on the orb while the orb is shown.

To go back:

```bash
agentx desktop orb --undo --dry-run   # see what changes
agentx desktop orb --undo
```

It turns off **Open at login** for the AgentX app and hides its orb, quits it, turns the AgentX Voice login item back on and starts AgentX Voice. Only the app can remove its own login item, so the undo starts it once in the background for a few seconds and quits it again. AgentX.app stays installed, and a copy the switch renamed stays renamed. To check, look under System Settings → General → Login Items.

### Open a page from a link

A link of the form `agentx://open?path=/hub/...` opens that dashboard page in the app's window. For example, `agentx://open?path=/hub` opens the Hub. The app registers `agentx://` links with the system when it starts.

The link only opens pages. A path must start with one `/` and stay on the dashboard; any other link, or any other command after `agentx://`, is ignored and written to the log file. A link that starts the app opens its page once the window is ready.

### Machine problems

When something is wrong with the computer that runs AgentX, the Hub shows a small toast at the bottom right of the window. These are the node's [incidents](/jobs/sensor-incidents): each toast says what is wrong, which agent is handling it (or has yet to start) and what you can do. It stays until the problem is gone, then goes away by itself. Each incident shows once, however often the sensors read.

| Toast | When it shows |
|---|---|
| Disk space low | Free disk is under `incidentSensors.diskLowMB` (5 GB). |
| Memory low / Swap high | Available memory is under its line, or swap in use is over it. |
| Claude session limit near | The Claude plan's 5-hour window is nearly used up. |
| A run is held in the queue | A run has waited to start longer than `queueHeldMinutes` (15). |
| A channel is down | A channel this computer runs (WhatsApp, Telegram, …) is down or switched off. A channel set up on another node is not counted. |

Close a toast with its **×** to hide it in this app: it closes at once. These toasts never time out, so a toast that goes away was closed or its problem is gone. When several show, they stand one above the other and stay put while the pointer is over them. The incident itself stays in `agentx incidents` until the reading is back to normal; if the problem comes back later, the toast shows again. The toasts are shown to the owner only. The daily digest and phone notifications work as before.

## Settings

| Setting | Where | Default | What it does |
|---|---|---|---|
| `AGENTX_DASHBOARD_URL` | environment variable, read when the app starts | `http://127.0.0.1:4202` | The dashboard the app opens. Set it if your dashboard uses another port. |
| `AGENTX_DAEMON_URL` | environment variable | `node.bind` of `AGENTX_CONFIG`, else `http://127.0.0.1:18800` | The daemon the menu checks and controls. |
| `AGENTX_CONFIG` | environment variable | none | The daemon's `agentx.json`. Start and Restart use it, and run in its folder. Without it, Start is off and Restart runs in the folder the running daemon was started in, with the config it reports (a relative path such as `-c agentx.json` is read from that folder); it never runs in your home folder. |
| `AGENTX_CLI` | environment variable | `agentx` | The AgentX command. On macOS and Ubuntu it is found through your login shell. A login shell does not read `~/.zshrc` or `~/.bashrc`: if `agentx` or its Node.js comes from there (for example nvm), set the full path here. |
| `AGENTX_SERVICE` | environment variable | none | The launchd label or systemd unit that runs your daemon, if its name does not end in `agentx` (such as `tn.noqta.agentx` or `agentx.service`). While it is loaded, Start is off. |

The window remembers its size and position between launches. They are saved about half a second after you move or resize it, and again when you close it.

## Log file

The app writes what it does to a log file, so a problem can be found later even when nobody watched it happen. Every request the orb makes is in it: when it was sent, whether it worked, the answer's status and how long it took. Your words, recordings and sign-in token are never written to it.

| System | Log file |
|---|---|
| macOS | `~/Library/Logs/AgentX/desktop.log` |
| Windows | `%APPDATA%\AgentX\logs\desktop.log` |
| Ubuntu | `~/.config/AgentX/logs/desktop.log` |

When the file passes 1 MB, it is renamed to `desktop.log.1` (replacing the older copy) and a new `desktop.log` starts, so the log never takes more than about 2 MB.

To read it on a Mac:

1. In a terminal, run `tail -n 50 ~/Library/Logs/AgentX/desktop.log` to see the last 50 lines.
2. Or open the **Console** app, choose **Log Reports** in the sidebar, and look under **AgentX**.

## Build it yourself

1. Install Node.js 22.19 or newer, up to 26.
2. In a terminal, go to the `apps/desktop` folder of the AgentX repository and run `npm ci`.
3. Run `npm start` to open the app from the source, or `npm run dist` to build the installer for the system you are on. It is saved in `apps/desktop/release`.

## Check it worked

- The AgentX icon is in the top bar.
- The window shows the Hub with your agents, not a sign-in page.
- The icon's menu shows **Daemon: running**. If launchd or systemd runs your daemon, it says **(kept by launchd)** or **(kept by systemd)**, and **Stop** is off.
- After you allow the microphone, the Hub's microphone button records.
- On a Mac, choose **Welcome…** in the icon's menu: the window lists Microphone, Accessibility and Screen Recording, and each one you turned on says **Allowed**. **See it work** makes the orb read out a short show.
- The orb rests at the bottom right of the screen with its colours still inside a silver rim and no light around it. Drag it towards the left side and let go: it glides to that side. Quit the app and start it again: it is still there.
- Hold the orb and speak: the orb turns cyan and blue. Let go: it turns violet while the agent works, then orange and pink while it answers. After the answer the light fades and the orb is still again.
- In a live talk, the orb is cyan while it listens and orange while the voice speaks.
- Ask the orb something in Arabic: the answer reads from right to left, and the full stop is at the left end.
- Point at the orb and click the speaker button next to the ball: it turns red. Ask something: the words run and you hear nothing. Click it again: the sound is back.
- Point at the orb, then move away and back quickly: the shape turns round from where it is, and the ball never moves.
- On a Mac, open a note and point away from the orb. Ask it something, and type in the note while it answers: the shape becomes the ball. Stop typing: its words or its drawing come back. Put the text cursor under the orb: the orb goes to the other side. Move the cursor away: it returns.
- Drag the orb to each side and near the top and the bottom, and point at it: the shape opens towards the middle and nothing goes off the screen.
- Where Lumen joins the orb, ask something that has a drawing: the drawing grows out of the ball, and no separate window opens.
- Pull that drawing by its picture, or by the bar under it, to the other side and let go: it stays open and glides to that side.
- With that drawing open, three buttons show in the bar, also when you do not point at it: close, shrink and full screen. Press shrink in a live talk: only the ball is left, and the talk goes on.
- Where Lumen is installed and **Answers in Lumen** is ticked, ask the orb something: you hear the answer once, and **Open Lumen** shows its words.
- Make the Hub window fill the screen: the orb stays on top of it, at its side. Drag the orb over it to the other side: the Hub keeps the size you gave it, also after you quit the app and start it again.
- After you ask the orb something, the shape names the agent next to the buttons. Click the name, pick another agent, and ask again: the shape now shows the new name.
- Ask the orb something of two lines or more. While it answers, press the speech-bubble button next to the agent's name: a one-line summary shows with your full words under it. Press it again: the answer is back.
- After you ask the orb something, the log file (see [Log file](#log-file)) has lines such as `orb: POST /api/assistant answered HTTP 200 in 85 ms`.
- On macOS, run `open 'agentx://open?path=/hub'` in a terminal: the window comes to the front on the Hub, and the log file has `deep link opens http://127.0.0.1:4202/hub`.
- In an Agent voice talk, say **invite** and another agent's name: it greets you in its own voice, the orb's title shows both names, and the daemon log has `[voice-live] … nadia joined the talk as a guest`.
- With a guest in, say one sentence to the host; when the host hands the guest the word, the guest can repeat your sentence. A guest hears you at its own turn: your words since its last turn come first in full, then what the others said. The daemon log has `[voice-live] … turn 12 nadia room note: owner 1, others 1` for each turn, with counts only, never the words ([#3311](https://github.com/anis-marrouchi/agentx/issues/3311)).
- Stop a live talk where you said something, then press ⌘K in the Hub and open **Talks**: the talk is at the top, and it opens on each line with the speaker's name and time.
- Mute the microphone and start an Agent voice talk: after about 20 seconds the voice says once **I can't hear you**, and the orb shows the same words. Stop the talk: **Talks** lists it as **Nothing heard**.

## If something is wrong

- **What I asked shows the first line of your words, not a summary**: the summary of a long request is made in the background and was not ready yet, or could not be made on that machine; the daemon log then says **recap not made**. Your full words still show under it. No button at all: the answer was a notice or an error, which has no request to show, or the app is older than this version.
- **The window says "AgentX is not answering"**: the daemon is not running, or it uses another port. Run `agentx daemon start` in a terminal, then click **Try again**. If you use another port, set `AGENTX_DASHBOARD_URL` before you start the app.
- **The Hub asks you to sign in**: the app is pointed at a dashboard on another computer. It signs in by itself only for the dashboard on its own computer.
- **The microphone does nothing on macOS**: open **System Settings › Privacy & Security › Microphone** and turn on **AgentX**, then quit and reopen the app.
- **macOS says the app is damaged, cannot be opened, or could not be checked for malware**: the build is not signed by Apple. Click **Cancel**, then do the [first open on a Mac](#first-open-on-a-mac).
- **`agentx desktop orb` says "apps/desktop is missing from this installation"**: your AgentX release is older than this fix. Run `agentx daemon upgrade`, then try again.
- **`agentx desktop orb` says "The desktop app with the orb needs macOS 14 or newer on Apple Silicon, or macOS 12.3 or newer on an Intel Mac."**: this Mac's macOS is too old for the switch. Update macOS, or run `agentx desktop install` for AgentX Voice, which needs macOS 12.3 or newer. On Apple silicon with macOS 13 you can also install the `.dmg` (see [Install](#install)).
- **After an upgrade on an Intel Mac, AgentX does not open**: an older AgentX rebuilt the app for Apple silicon only. Run `agentx desktop orb` once after the upgrade: it builds the app for your chip.
- **Start is off and says "kept by launchd …" or "kept by systemd …"**: the service runs the daemon and starts it again by itself. Wait a minute, or check it with `agentx daemon status` in a terminal.
- **Start is off and says "set AGENTX_CONFIG"**: set `AGENTX_CONFIG` to your `agentx.json` before you start the app, or start the daemon in a terminal.
- **Restart stays on "restarting when idle…"**: tasks are still running. The daemon restarts when they finish. After 30 minutes it gives up and says so.
- **Start or Restart says `agentx: command not found`**: set `AGENTX_CLI` to the full path of `agentx` (run `which agentx` in a terminal).
- **No orb**: choose **Show orb** in the icon's menu.
- **The orb does not stay in the middle of the screen**: it always rests at the left or the right side. Drag it up or down that side to where it is least in your way.
- **The orb does not step aside while you type**: AgentX Helper is missing or older than the app. Run `agentx desktop install`, then restart AgentX. If it becomes the ball but still covers the text cursor, turn on **AgentX Helper** under **Privacy & Security › Accessibility**. Some apps do not say where their cursor is; there, drag the orb to the other side.
- **The orb covers the text cursor in Chrome, VS Code or Slack while you are not typing**: these apps often do not tell where the cursor is. The orb still becomes the ball when you type.
- **The orb went to the other side by itself**: the text cursor was under it. It goes back when the cursor has left.
- **The orb has no silver rim**: on a call it is all green and on an error all red; the silver comes back after. If the rim is gold, or there is none, the app is older than this version: update it.
- **The orb moves or glows while nothing is going on**: point at it and read its words; a talk may still be open. If it says nothing, the app is older than this version: update it.
- **The orb looks idle in a live talk**: the microphone is off. Point at the orb and click the red microphone.
- **The orb glows red with a warning sign**: point at it and read its words. With no words, AgentX is not answering: choose **Start** in the icon's menu. The red goes away within a few seconds once AgentX answers.
- **The orb says "The microphone is off"**: point at the orb and click the red microphone, or untick **Mute microphone** in the icon's menu.
- **Agents are still silent after the app crashed**: start the app again; it turns the speaker on. Restarting the daemon does it too.
- **Mute speaker silences the orb but not the agents' other voices**: the daemon is older than the app, or runs on another computer. Run `agentx daemon upgrade`. The log file has a line about it.
- **Settings › Voice says the AgentX app is not running, but it is open**: the app is older than your AgentX. Update the app, then look again.
- **No Lumen items in the menu**: Lumen is not installed on this Mac. If **Answers in Lumen** is grey, Lumen is not running: choose **Open Lumen**.
- **An agent talks, but Lumen does not show its words**: Lumen follows the talk, but it is put away. Choose **Open Lumen** to see it now, or tick **Open when an agent speaks** to have it open at each talk.
- **Only words show, no drawing**: the answer had none, or it was left out because it was not valid or came after its words. Ask again, or ask for a drawing.
- **The drawing opens in its own window, not in the orb**: Lumen is not joined, or it is an older one. Do the steps in [Answers in Lumen](#answers-in-lumen), then quit Lumen and open it again.
- **The open drawing has no close and shrink buttons**: the app is version 0.503.0 or older: update it. If the drawing is in a window of its own, Lumen is not joined: see [Answers in Lumen](#answers-in-lumen).
- **The drawing stays away after you shrink or close it in a live talk**: that is your choice, kept until the talk ends. After shrink, or when a new drawing has come, point at the ball and press **Show the picture**. At any time, right-click the ball and choose **Open Lumen**.
- **The open drawing does not move when you pull it**: pull on the bar under it, or on the picture beside any photo in it, and not in full screen. If it still stays where it is, the app is version 0.503.0: update it.
- **The orb's shape changes with no movement**: **Reduce motion** is on in your system's settings. That is how it should be.
- **The welcome says "AgentX Helper is not installed"**: Accessibility and Screen Recording are asked through the helper. Run `agentx desktop install` in a terminal, then look at the welcome again: it checks every second.
- **A switch is on in System Settings but the welcome does not say Allowed**: macOS may list an older copy of AgentX or AgentX Helper. Remove it from the list with **−**, then click **Allow…** again. The log file has `welcome: helper trusted gave no answer` or a failed `open` line when the helper did not answer.
- **The welcome keeps opening at start**: one of the three switches is off. Turn it on, or click **Done** to stop it opening by itself; **Welcome…** in the icon's menu still opens it.
- **The orb or the window ignores clicks**: choose **Restart AgentX** in the icon's menu. Only the app starts again; the daemon and running work are not touched.
- **"Invite Nadia" is answered by the agent instead of bringing her in**: the talk runs on Qwen Live, which takes no guests; pick **Agent voice** in Settings › Voice. Or the name was not heard as an agent's: use the name, id or a mention the agent has in its settings. A sentence that goes on after the name (**get Nadia here please**) is not taken as an invite; say just **invite Nadia**.
- **A guest answers the host but not what you said**: read the guest's `room note: owner N` line for that turn in the daemon log. `owner 0` means none of your words reached its turn since its last one; words said before the guest joined are not passed on, so repeat them once it is in.
- **A click on the agent's name opens nothing**: the app has not read the agent list from the dashboard yet. It asks again at once; try again in a few seconds. The log file then has `orb: the agent list is empty`.
- **The orb failed and you do not know why**: read the end of the log file ([Log file](#log-file)). A line such as `failed after 3 ms (ECONNREFUSED)` means AgentX was not running then; `answered HTTP 503` means it was restarting.
- **A live talk stopped by itself**: the app may have missed the end of the old talk. The next press ends that old talk (and hangs up its call, if any) and opens a new live talk; the log file then has `orb live: an old talk was still held (the page had none); ending it`. A live talk whose connection fails ends at once and the orb goes on turn by turn, with `orb live: ended (socket error)` in the log ([#3106](https://github.com/anis-marrouchi/agentx/issues/3106)). Stopping a live talk while it is still opening ends that start at once: the orb goes quiet with no error, and a new live talk you open right after is not cut off when the old start's time limit would have run out ([#3112](https://github.com/anis-marrouchi/agentx/issues/3112)).
- **A press on the orb shows "AgentX is busy and did not answer in time"**: AgentX was too busy to say which voice engine is set (its log has `[loop] main thread blocked`). Press again in a moment. Once the app has had one answer, a busy AgentX no longer stops a press: it uses the last answer, with `orb live: the daemon's voice settings did not answer; using the last answer` in the log ([#3106](https://github.com/anis-marrouchi/agentx/issues/3106)).
- **The orb says "AgentX is restarting" for minutes**: AgentX is still starting again. Check it with `agentx daemon status` in a terminal. The orb gives up after 5 minutes and says your question was not sent.
- **A fix is out but the app does not have it**: compare the build line above **Quit AgentX** with the release, or open the daemon's `/health` and look at `desktop.stale`. If the line says **build not stamped**, or `stale` is `true`, run `agentx desktop orb` once (or the next `agentx daemon upgrade` rebuilds it).
- **The orb says "Transcribing on this Mac, slower"**: the cloud transcriber (ElevenLabs) failed or is not set up, so this computer writes your words down with Whisper. That can take close to a minute on a busy Mac. The orb waits up to almost 3 minutes.
- **The menu says "Talk: press ⌥Space, press again to send (macOS permission not given)"**: open **System Settings › Privacy & Security › Accessibility**, turn on **AgentX**, then turn **Global talk key** off and on.
- **⌥Space does two things on a Mac**: the AgentX Voice app also uses ⌥Space. Turn off **Global talk key** here, or quit AgentX Voice.
- **The menu says "is taken by another app"**: another app holds Alt+Space. Free it there, then turn **Global talk key** off and on.
- **An `agentx://` link does nothing**: read the log file. `deep link ignored (...)` says why the link was refused; only `agentx://open?path=/...` with a dashboard path opens. No line at all: the system does not send `agentx://` links to this app yet. Start the installed app once, then try the link again. A copy run from a checkout (`npm start`) registers itself instead of the installed app.
- **No icon in the Ubuntu top bar**: some GNOME versions hide notification-area icons. Install the **AppIndicator and KStatusNotifierItem Support** extension.
