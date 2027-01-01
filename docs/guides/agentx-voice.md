# AgentX Voice: talk to your agents from anywhere on your Mac

AgentX Voice is a small assistant that lives in your Mac's menu bar. Hold a key, say what you need, and let go. Your words go to one of your AgentX agents, and the agent answers out loud, in its own voice. You don't need to open a browser, a chat window or a terminal, whichever app you are in.

**Which copy do you have?** `agentx desktop install` puts **AgentX Voice** in the Applications folder of your home folder (`~/Applications`). If you built it from a source checkout with `apps/mac-voice/install.sh`, your copy is **AgentX Voice** in the main `/Applications` folder. It is the same app; only the folder differs. Older installs named the first copy **AgentX Desktop**; running `agentx desktop install` again replaces it.

This page is the user guide: install it, ask your first question, and learn the pill, the menu, the settings and History. The [Desktop assistant](../dashboard/voice.md) page is the full reference, and goes deeper into speech to text, talks between two agents, live lessons, task narration and automations.

## What it does

- **Ask any agent from any app.** Hold **Option–Space**, speak, let go. The ticked agent answers.
- **Ask, and move on.** As soon as your words are sent, the pill is free for the next request. Ask several agents in a row; each answer waits until you choose to hear it.
- **Hear the answer, and read it.** Pick an answer from the open-requests list and it plays in the agent's own voice, so you can tell who is talking without looking. When an answer has links or more to read, the pill opens to show it.
- **Stop it any time.** One key, **Command–Option–.** (the period key), silences everything.
- **Hear it again later.** History keeps every question you asked out loud, and replays any answer.

The agents do the work on the AgentX daemon (the background service that runs your agents). The Mac app only listens, shows what is happening, and plays the answers.

## Before you start

You need:

- a Mac with Apple Silicon or an Intel chip, and macOS 12.3 or newer;
- AgentX installed, with the daemon running and at least one agent (see [Install AgentX](../install.md) and [Create your first agent](../first-agent.md));
- a microphone (the one built into your Mac is fine).

Speech to text (turning your voice into words) runs through ElevenLabs if you have a key, or on your Mac otherwise. On an Intel Mac, "on your Mac" means the Parakeet model, which AgentX Voice downloads the first time and which needs macOS 14 or newer; local Whisper needs Apple Silicon. So an Intel Mac on macOS 12 or 13 needs a cloud speech key. See [Voice input and spoken replies](../requirements.md#voice-input-and-spoken-replies) to set one up. Answers use the free Mac voices unless you choose ElevenLabs.

## Install and first run

1. **Terminal:** check the daemon is running:
   ```sh
   agentx daemon status
   ```
   It prints `Status: running` and lists your agents.
2. **Terminal:** preview what the installer will do, without changing anything:
   ```sh
   agentx desktop install --dry-run
   ```
3. **Terminal:** install it:
   ```sh
   agentx desktop install
   ```
   This builds the app and puts it in the Applications folder of your home folder as **AgentX Voice** (`~/Applications/AgentX Voice.app`), with its helper, **AgentX Helper**, next to it. It starts AgentX Voice every time you log in; the helper starts when an agent needs it. If Apple's command-line tools are missing, it tells you how to install them. If `ffmpeg` is missing, it warns you: Whisper on your Mac needs it.
4. **Mac:** when macOS asks to let **AgentX Voice** use the microphone, choose **Allow**.
5. **Mac:** when the AgentX Helper asks, open **System Settings › Privacy & Security** and switch on **Accessibility** and **Screen Recording** for **AgentX Helper**. The helper lets agents point at things on your screen. See [macOS permissions](../requirements.md#macos-permissions).
6. **Mac:** look for the AgentX icon (a small waveform) in the menu bar at the top of the screen.
7. **Mac:** click it and choose the agent you want to talk to.

![System Settings › Privacy & Security › Accessibility with access turned on](/screenshots/requirements/accessibility.png)

<!-- Screenshot needed: the macOS microphone prompt for AgentX Voice. It appears only once per Mac and comes back only after resetting privacy settings (tccutil reset Microphone), so it needs a fresh demo account. -->

Developers building from a source checkout can also run `apps/mac-voice/install.sh`. It installs the same app, also named **AgentX Voice**, into `/Applications` instead, with its log in `~/Library/Logs/agentx-voice.err.log`. Both keep a single login item: each one takes over the login item the other made (even under an older name) and removes any duplicate, so whichever you ran last is the copy that starts at login. The other copy stays in its Applications folder but no longer starts. Use one way or the other, not both.

### Ask your first question

1. **Mac:** hold **Option–Space**. The floating pill appears in the bottom-right corner and says **Listening**.
2. Say "What can you do?" while you keep holding the keys.
3. Let go. The pill says **Sent. Ask the next one**. The agent works on it in the background.
4. When the answer is ready, you hear a soft sound and the pill shows an amber **1 new**.
5. Point at the pill for half a second. A list of your requests opens above it.
6. Click the row that says **Waiting on you**. The agent says its answer out loud, and the pill shows its text.

That's it. From now on, hold **Option–Space** from any app to ask again.

## The floating pill

The pill is the small bar that shows what the assistant is doing. It appears while the assistant listens, thinks or speaks, and goes away when it is done. The glowing ball at its left end is the **orb**, in the colours of the agent that is answering. Next to it, the pill names the agent and says what is happening.

The pill and the History, Requests and Settings windows share the dashboard's look: AgentX blue, the Geist font, and the same light and dark colours. They follow the Mac's light or dark setting.

![The pill in four states, light mode: Writer listening, Researcher reading files for 12 seconds with a ring round its orb, Ops saying its answer, and the idle pill reading HOLD ⌥SPACE](/screenshots/voice/pill-states-light.png)

![The same four states in dark mode](/screenshots/voice/pill-states-dark.png)

| What you see | What it means |
|---|---|
| The orb swells and shrinks with your voice, and the pill says **Listening** | The microphone is on and hears you |
| A white ring goes round the orb, and the pill shows what the agent is doing and for how long | The agent is thinking |
| The orb pulses, and the answer scrolls past in the pill | The agent is speaking |
| A still orb and **HOLD ⌥SPACE** | Idle. You only see this with **Show floating pill** ticked in the menu |
| An amber orb | Notifications are held (see [the menu](#the-menu-bar-menu)) |
| A red orb | Something went wrong. The pill says what |

Each agent has its own orb colours, taken from one of seven nature palettes (Sunrise, Desert, Forest, Lagoon, Ocean, Dusk and Blossom). You can pick one in the [settings window](#agents-tab). See [Orb palettes](../dashboard/voice.md#orb-palettes).

### Talk without holding a key

1. **Mac:** click the pill. It says **Listening**.
2. Say your question.
3. Stop talking. The app hears that you have finished and sends your words. To send sooner, click the pill again.

If you say nothing for a few seconds, the microphone closes and the pill says **Didn't catch that**. How the app hears the end of your turn is set by **End of a hands-free turn** on the [Speech tab](#speech-tab).

### Read the answer in the pill

Most answers are only spoken. A long answer is read aloud up to the end of a sentence, about 500 characters in, and ends with "The rest is on screen." When an answer has a link, a picture, or much more text than was read aloud, the pill grows to show it. The orb and its row stay where they were, and the answer opens above them when the pill is low on the screen, or below them when it is high.

![The pill grown into an answer, light mode: a release checklist with a list, two links and a Release page button above the pill's own row with the orb](/screenshots/voice/answer-open-light.png)

![The same answer in dark mode](/screenshots/voice/answer-open-dark.png)

1. **Mac:** read or scroll the answer. Click a link or a button to open it in your browser.
2. **Mac:** move the pointer over the answer. Three small buttons appear at its top-right corner: **Listen again** (a speaker), **Copy the answer** and **Open in chat** (which opens the agent's chat in the dashboard).
3. **Mac:** to hear the answer again, click **Listen again**. It is said from the start in the agent's voice, after anything already speaking. Click it again (it shows a stop square), or press **Command–Option–.**, to stop it.
   Stopping it is the same stop as **Command–Option–.**: answers from other agents still waiting to be spoken are dropped too. If you speak while it plays, it stops and is not said again; click **Listen again** to hear it.
4. **Mac:** to copy only part of it, select the text and press **Command–C**.
5. Move the pointer away. The pill shrinks back 30 seconds after the answer has been spoken, never while the pointer is over it.

![The answer with the pointer over it: the Copy the answer and Open in chat buttons at its top-right corner, and the close button at the right end of the pill](/screenshots/voice/answer-hover.png)

To keep answers open longer, or let them grow taller, change **Answer in the pill** on the [General tab](#general-tab).

### Move the pill

1. **Mac:** press anywhere on the pill and drag it where you want it.
2. Let go. The pill stays there, and comes back to the same place after a restart.

To put it back in the bottom-right corner, click the AgentX icon in the menu bar and choose **Reset position**.

### Close the pill

Closing the pill also stops the voice that is speaking, and closes an open answer.

1. **Mac:** move the pointer over the pill.
2. **Mac:** click the **×** that appears at its right end.

![The pill with the pointer over it and the close button showing](/screenshots/voice/pill-hover.png)

You can also press **Esc** after clicking the pill, or choose **Hide pill** in the menu. The pill comes back the next time you hold **Option–Space**.

## The menu-bar menu

Click the AgentX icon in the menu bar, press **Command–Option–A** from any app, or right-click the pill: all three open the same menu. The icon itself also shows the state: a waveform when idle, a microphone while listening, dots while thinking, a speaker while answering, a bell with a line through it when idle while notifications are held, and a warning triangle after an error. A number next to it counts the answers waiting to be spoken.

![The AgentX menu, light mode: Talk to with Writer ticked and queued 1, Researcher thinking and Ops speaking; three Recent questions to replay; then Stop speaking, Hold notifications, Show floating pill, Animated orb (ticked), Hide pill (greyed out), Reset position, Settings…, Dashboard…, History… and Quit AgentX Voice](/screenshots/voice/menu-bar.png)

![The same menu in dark mode](/screenshots/voice/menu-bar-dark.png)

| Item | What it does |
|---|---|
| **Talk to** (your agents) | The ticked agent answers your questions. Click another one, or press its number (**1** to **9**) while the menu is open. Each row shows what the agent is doing: **idle**, **thinking**, **answer ready** when its answer waits for you, **speaking**, **working** on something else, or **queued 2** when two answers wait to be spoken. An agent with its own shortcut shows it at the end of its row. The app remembers your choice |
| **Agent (set by AGENTX_VOICE_AGENT)** | Shown instead of **Talk to** when the app was installed with `--agent`. The agent can't be changed from the menu |
| **Loading agents…** | The app is asking the daemon for your agents |
| **No agents configured** | The daemon answered but has no agents. Add one to `agentx.json` |
| **AgentX daemon isn't reachable** and **Retry** | The app can't reach the daemon. Start it, then choose **Retry** (or press **R**) |
| **Recent · click to replay** | Your last three spoken questions and who answered. Click one to hear its answer again. Point at a row to see the start of its answer. Not shown until you have asked something |
| **Open requests…** | Opens the [open-requests list](#ask-several-agents-at-once) with the keyboard in it. Same as **Command–Option–O** from any app |
| **Play answers at once** | Plays each answer as soon as it is back, as before, instead of waiting until you pick it. Off by default |
| **Stop speaking** | Stops every voice on the Mac and drops the answers still waiting. Same as **Command–Option–.** |
| **Hold notifications** | A "don't interrupt me" switch. While ticked, agent notifications wait and the orb turns amber. Untick it to let them through |
| **Show floating pill** | Keeps the pill on screen when idle. Off by default |
| **Animated orb** | Lets the orb move with your voice and the answer. On by default. Untick it for a still orb |
| **Reduce to orb** | Makes the pill a small circle with only its orb, which you can drag anywhere. Click the orb once to talk: the full pill opens where the orb is and starts listening, and goes back to the orb by itself once your turn is over. With the character it reads **Reduce to character** and takes the speech bubble away. See [reduce the pill to its orb](../dashboard/voice.md#reduce-the-pill-to-its-orb) |
| **Hide pill** | Hides the pill and stops the voice. Greyed out when the pill isn't showing |
| **Reset position** | Puts the pill back in the bottom-right corner |
| **Settings…** | Opens the [settings window](#the-settings-window) (**Command–,**) |
| **Dashboard…** | Opens the dashboard's Settings page in your browser (**Command–D**) |
| **History…** | Opens the [History window](#history) (**Command–Y**) |
| **Version** | Greyed out, above Quit: the AgentX version this copy was built from, and its commit, for example *Version 0.250.0 (dc9d402)*. A copy built before this line was added shows no version row |
| **Quit AgentX Voice** | Closes the app (**Command–Q**). It stays closed until you next log in or run `agentx desktop start`. If the app crashes, it starts again on its own |

## The settings window

The settings window changes each agent's voice and the app's shortcuts without editing files. It saves your changes through the daemon into `agentx.json`, the AgentX settings file, and nothing needs a restart.

1. **Mac:** click the AgentX icon in the menu bar.
2. **Mac:** choose **Settings…**.
3. **Mac:** change what you need on the **Agents**, **General** or **Speech** tab.
4. **Mac:** choose **Save** (or press **Command–S**). **Revert** puts back what was saved.

If a value is refused, a red message at the bottom says what to fix, and nothing is saved.

### Agents tab

Pick an agent on the left. Its settings show on the right.

![The Agents tab, light mode: voice provider, Mac voice, speaking speed, narration, queue priority, shortcut, orb colour and orb palette for one agent](/screenshots/voice/settings-agents.png)

![The Agents tab in dark mode, with Researcher picked: its own Mac voice, a speed of 1.10×, narration on, a Control–Option–2 shortcut and the Dusk palette](/screenshots/voice/settings-agents-dark.png)

| Setting | What it does |
|---|---|
| **Voice provider** | **Mac voices (free)**, **ElevenLabs**, or **Default (Mac voices)** / **Default (ElevenLabs)**, which follows the Speech tab |
| **Mac voice** | Which Mac voice this agent uses. **Assigned automatically** gives every agent a different one. **The Mac's default voice** uses the voice set in System Settings, including Siri voices. An agent with one voice per language in `agentx.json` shows that instead |
| **ElevenLabs voice ID** | The ElevenLabs voice, when the provider is ElevenLabs |
| **Preview** | Plays a sample line in the voice as set in the window, before you save. The line beside it names the saved voice |
| **Speaking speed** | From 0.75× to 1.5×. **Normal** puts it back to 1×. ElevenLabs speaks between 0.7× and 1.2× at most |
| **Narration** | Short spoken updates while the agent works on a task: **Off**, **On, except scheduled jobs**, or **On, scheduled jobs too** |
| **Queue priority** | **High: ahead of waiting lines**, **Low: after waiting lines**, or **Normal**, which keeps the order they arrive in |
| **Ask with shortcut** | Hold this shortcut to ask this agent directly, without changing the ticked agent. Click the field and press the keys; **Esc** cancels, **Delete** or the **×** clears it |
| **Orb colour** | The colour of this agent's on-screen pointer, which also picks its orb palette. **Use default** goes back to the colour taken from the agent's id |
| **Orb palette** | The orb's colours: one of the seven palettes, or **Match the colour**, shown with the name of the palette nearest the orb colour (for example **Match the colour: Forest**) |

To try a voice before keeping it:

1. **Mac:** pick the agent on the **Agents** tab.
2. **Mac:** choose another **Mac voice** or **Speaking speed**.
3. **Mac:** choose **Preview**. The agent says a sample line.
4. **Mac:** choose **Save** to keep it, or **Revert** to go back.

### General tab

![The General tab, light mode: the Talk, Stop every voice and Smart paste shortcuts, the fixed Open the menu shortcut, Answer in the pill with Keep the answer open at 30 seconds and Tallest answer at 320 points, and Launch at login](/screenshots/voice/settings-general-light.png)

![The General tab in dark mode](/screenshots/voice/settings-general.png)

| Setting | What it does |
|---|---|
| **Talk (hold)** | Hold to speak, let go to send. Default **Option–Space** |
| **Stop every voice** | Silences everything. Default **Command–Option–.** |
| **Smart paste** | Reshapes what you copied for the app you are typing in, then pastes it. Default **Command–Option–V** |
| **Open the menu** | **Command–Option–A**. Fixed; shown so you don't reuse it |
| **Open requests** | **Command–Option–O**. Opens the list of your requests. Fixed; shown so you don't reuse it |
| **When an answer is ready** | **Wait until I pick it** (a soft sound and an amber dot, the default) or **Play it at once**, as before |
| **Soft sound** | The Mac sound played once when an answer waits for you. Default **Pop**; picking one plays it |
| **Open the list on hover** | Pointing at the pill for half a second opens the list of your requests. Default on |
| **Keep the answer open** | How long an [answer in the pill](#read-the-answer-in-the-pill) stays open after it has been spoken: from 10 seconds to 5 minutes, or **Until I close it**. Default 30 seconds |
| **Tallest answer** | How tall the answer grows before it scrolls, from 120 to 800 points. Default 320 |
| **Launch at login** | Starts the app when you log in. Greyed out and on when `agentx desktop install` already does it |

A shortcut needs **Control**, **Option** or **Command** (a function key such as **F5** can be used alone). Two actions can't share one shortcut.

![A refused save on the General tab: Smart paste is set to Control–Option–2, and the red message next to Revert and Save says that shortcut is used for both smart paste and asking Researcher](/screenshots/voice/settings-error.png)

### Speech tab

For local transcription on Apple silicon, follow the [Whisper installation and audio test](../requirements.md#option-b-local-whisper). In the Hub, choose **Settings › Voice › Talk engine › This computer**, then **Speech to text › Whisper on this Mac**. In the Mac app, choose **On this Mac** and **Whisper** in the Speech tab. Both controls save the same choice. Ask a short question to check the transcript. Choose **Automatic** to let the orb try ElevenLabs again.

![The Speech tab, light mode: Speech to text set to Automatic, the On-this-Mac engine set to Whisper, End of a hands-free turn set to Voice detection, and Default voice provider set to Mac voices](/screenshots/voice/settings-speech-light.png)

![The Speech tab in dark mode](/screenshots/voice/settings-speech.png)

| Setting | What it does |
|---|---|
| **Speech to text** | **Automatic** (ElevenLabs when a key is set, this Mac otherwise), **ElevenLabs**, or **On this Mac**, which keeps your voice on the Mac |
| **On-this-Mac engine** | **Whisper (whisper.cpp)**, the default, knows every language including Arabic. **Parakeet (downloads 483 MB)** is much faster but has no Arabic and needs macOS 14 or newer. It downloads the first time you pick it, and Whisper answers until it is ready. See [Speech to text on this Mac](../dashboard/voice.md#speech-to-text-on-this-mac) |
| **End of a hands-free turn** | How the app hears that you have finished when you are not holding a key. **Voice detection (Silero)**, the default, tells your voice apart from background noise. **Volume** stops when the room goes quiet. An Intel Mac before macOS 26 always uses **Volume** |
| **Default voice provider** | The provider for agents set to **Default** |

## Talking to agents

### Ask the ticked agent

1. **Mac:** hold **Option–Space**.
2. Say your question.
3. Let go. The pill names the agent that answers.

### Ask another agent by name

Start with an agent's name to send just that question to it. The ticked agent stays ticked.

1. **Mac:** hold **Option–Space**.
2. Say the agent's name first, then the question: "Researcher, what's the status?"
3. Let go. The pill shows the agent you named while it answers.

The name can be the agent's id, its name, or one of its mentions in `agentx.json`. Capital letters don't matter. Only the first word or two count, so "ask Researcher later" is an ordinary question for the ticked agent. If no agent matches, or more than one does, the ticked agent answers. An agent with its own **Ask with shortcut** can also be asked by holding that shortcut instead.

**A name heard slightly wrong.** Speech to text sometimes mishears a name, for example "Radia" for "Nadia". When no name matches exactly, a first word that is one letter away from exactly one agent's name still reaches that agent, if a comma or a pause follows it ("Radia, what's new?"). It works for names of four letters or more. Close to two agents, or an ordinary word such as "Okay" or "Really", and the ticked agent answers as before. For a name that is misheard in other ways, add the wrong spelling to that agent's `mentions` (see [Spoken aliases](#spoken-aliases)).

#### Spoken aliases

An agent answers to every entry in its `mentions` list, spoken or typed. To catch a name that speech to text often gets wrong:

1. **Mac:** ask the agent by name a few times and note how the pill writes the name when it goes to the wrong agent, for example "Nadya".
2. **Terminal:** open `agentx.json` in the folder you run AgentX from.
3. **Terminal:** add the spelling to the agent's `mentions`: `"mentions": ["@nadia", "nadya"]`. Save the file; a running daemon picks it up.
4. **Mac:** say "Nadya, what's new?". The agent answers.

**Agents on your other computers.** If you link several computers running AgentX (a *mesh*), you can ask any agent on them by name the same way: "Planner, what's the status?" reaches the agent called Planner on the other computer, and the answer is spoken here. Only computers that are online right now count. If two computers each have an agent with that name, the name is ambiguous and the ticked agent answers; ask by the agent's id instead.

### Ask several agents at once

You don't wait for an answer before asking the next thing.

1. **Mac:** ask one agent something that takes a while, and let go. The pill says **Sent. Ask the next one**.
2. **Mac:** hold **Option–Space** again at once and ask another agent by name ("Researcher, compare the two plans"). Both agents work at the same time.
3. When an answer is ready, you hear one soft sound and the pill shows an amber **1 new**. Nothing plays by itself.
4. **Mac:** point at the pill for half a second, or press **Command–Option–O**. The open-requests list opens beside the pill.
5. **Mac:** click the row that says **Waiting on you**, or move to it with the arrow keys and press **Return**. The answer plays and its text shows in the pill.

Each row in the list shows the agent, what it is doing, the first words of your request, and how long ago you sent it:

| A row says | What it means |
|---|---|
| **Working 1:12** | The agent is still working on it |
| **Working · waits its turn** | You asked that agent again; this one goes when the first is answered |
| **Working 3:40 · waits for room** | The computer is short of free memory, so the agent has not started yet. Nothing is lost: it starts on its own and the answer comes. See [the session queue](/jobs/session-queue) |
| **Waiting on you** | The answer is back and you haven't heard it. Pick it to hear it |
| **Done** | You have heard it. Pick it to read it again; **Listen again** plays it |
| **Failed** | Something went wrong. Pick it to see why, and choose **Ask again** to send the same words once more |

The words, icons and colours are the same as in the Hub's side menu, so a state reads the same on the Mac and in the browser.

With the list open from the keyboard, hold **Option–Space** to talk to the agent of the row you are on. Press **Escape** to close the list. Moving the pointer away closes a list you opened by pointing, until you click in it: from your first click the list stays open, so you can pick an agent and its rows without chasing it. It then closes when you press **Escape** or click somewhere else.

**Carry on with one agent.** Picking a row makes its agent the one you talk to next, and the pill says **Hold ⌥Space to continue it**. Hold **Option–Space** and say your follow-up: that agent still has your earlier question and its answer in mind. The follow-up goes in the same row, not a new one, until you close the row or talk to another agent.

**Many requests.** From six requests, the list shows one row per agent. Pick an agent to see its requests, and **History** at the top for its earlier conversations. **Left** arrow or **Escape** goes back.

**The same on your phone.** With the [phone app](../dashboard/mobile-chat.md) paired, what you ask an agent on the Mac goes into your last conversation with that agent on the phone, in the same session. Its answer shows there with a **New** chip. Hear it on the Mac and the chip goes; open it on the phone and the Mac row says **Done**. See [The same requests on the phone](../dashboard/voice.md#the-same-requests-on-the-phone).

**Close a row.** Point at a row and click its **×**, or press **Command–Delete** on it:

- An answered or failed row closes at once, with **Undo** for five seconds. The question and answer stay in **History…**.
- A row that is still thinking asks first. **Close, let it finish** (press **Return**) lets the agent finish; its answer goes to History with no sound. **Stop Writer** (press **Tab**, then **Return**) stops the agent; it is never the default. **Keep** (press **Escape**) changes nothing.
- **Close heard**, at the bottom of the list, closes every heard and failed row at once.

The list is kept by AgentX itself, so it is still there after you quit the app or restart AgentX. A request that was still thinking when AgentX restarted says **Failed**: ask it again. While AgentX doesn't answer, the list says **Can't reach AgentX on this Mac**, with **Try now**; your requests come back when it answers.

While agents are working, or answers wait for you, a row of small orbs appears in the pill, one per agent in its colours. The big orb on the left keeps following the agent that is listening or speaking.

![Three pills with mini orbs, light mode: Writer drafting with small Writer and Planner orbs, both with a ring going round; Ops saying its answer with an Ops orb, a Planner orb with a 1 badge for one more question waiting and a Researcher orb with a steady ring; and the idle pill with one Planner orb still thinking](/screenshots/voice/pill-mini-orbs-light.png)

![The same pills in dark mode](/screenshots/voice/pill-mini-orbs-dark.png)

| Small orb | What it means |
|---|---|
| A ring goes round it | The agent is thinking on your request |
| A steady ring and an amber dot | Its answer is ready and you haven't heard it |
| A red ring | It couldn't answer |
| It pulses | Its answer is being spoken |
| A number on it | More requests wait for that agent |

Point at a small orb to see the agent's name and the computer it runs on. Click the small orbs, or **1 new**, to open the list. Clicking anywhere else on the pill talks, and dragging moves it, as before.

Prefer the old way, where each answer plays as soon as it is back? Tick **Play answers at once** in the menu, or set **When an answer is ready** to **Play it at once** in **Settings… › General**. To open the list only with a click or **Command–Option–O**, turn off **Open the list on hover** there. More rules are in [Ask several agents at once](../dashboard/voice.md#ask-several-agents-at-once).

### Hear the first words sooner

Some questions make the agent look things up first, which can take a minute or two. So that you are not left waiting in silence, the agent first writes one short sentence: the answer, if it already knows it, or what it is about to do. You hear that sentence as soon as the agent writes it. The full answer follows when the work is done, without repeating it.

- **AgentX Voice:** you hear the first sentence during a call, and when **Play answers at once** is ticked. When answers wait in the list, nothing is said early; the written answer in the list starts with that sentence.
- **The desktop app's orb:** the first sentence shows under the orb while the agent works. The spoken answer at the end starts with it.
- **A question the agent answers without looking anything up:** nothing changes. You hear the whole answer once, when it is ready.

This is on unless you turn it off. To turn it off:

1. **Browser:** open **Settings › Voice › Spoken answers** and turn off **First sentence early**. Or, **Terminal:** in the folder with `agentx.json`, run `agentx config set voice.firstLine false`.
2. **Terminal:** run `agentx daemon restart`, so agents start again without the first-sentence rule.

### Interrupt or stop

- **Interrupt:** hold **Option–Space** while an agent is speaking. It goes quiet at once and listens to you.
- **Stop everything:** press **Command–Option–.**, or choose **Stop speaking** from the menu. Every voice stops and the answers still waiting are dropped.
- **Say "stop":** hold **Option–Space** and say "stop" (or "that's enough"). The question in flight is dropped and nothing more is said.
- **Close the pill:** click its **×**. The voice stops too.

### History

The History window lists the questions you asked out loud and the answers you got, by day, newest first. The daemon already keeps these as tasks, so nothing extra is stored on the Mac.

![The History window, light mode: questions grouped under Today and Yesterday, each with the agent, time and how long it took; on the right, the selected answer in full with Replay, Copy and Open task in dashboard](/screenshots/voice/history-light.png)

![The History window in dark mode](/screenshots/voice/history-dark.png)

1. **Mac:** click the AgentX icon in the menu bar.
2. **Mac:** choose **History…**.
3. **Mac:** select a question on the left. The answer shows in full on the right, with its links and buttons.
4. **Mac:** choose **Replay** (**Command–Return**) to hear it again, **Copy** (**Command–Shift–C**) to copy it, or **Open task in dashboard** to see every step the agent took.

To see one agent only, pick it in the **Agent** menu at the top; **All agents** shows everyone again. **Load older** at the bottom of the list shows more, and **Refresh** (**Command–R**) shows new questions. A replay waits for anything already speaking. For the last three questions, the menu's **Recent** section is quicker. More in [History of what you asked](../dashboard/voice.md#history-of-what-you-asked).

## Say a word the way it is said

A voice reads names the way its language would. An English voice may read "Okafor" or a French name wrongly. You can tell AgentX how to say a word. The word stays spelt the same everywhere you read it: in the pill, in chat, in History and in messages. Only what you hear changes.

This works for every voice that reads an answer: the Mac voices, ElevenLabs, AgentX Voice and the phone app.

### Say a person's name

1. **Terminal:** go to the folder that holds `agentx.json`.
2. **Terminal:** run `agentx people list` and find the person's id, for example `sam`.
3. **Terminal:** run `agentx people say sam "Sam Oh-kah-for"`. Write the name as it sounds, one spoken word for each written word.
4. **Mac:** ask an agent a question whose answer names the person. The voice says the name the new way.

The whole name is covered, and so is each part of it written with its capital letter. If the name is also an ordinary word ("Will"), that word is still read normally when it starts without a capital.

### Say any other word

1. **Terminal:** run `agentx voice pronounce "Okafor" "Oh-kah-for"`.
2. **Terminal:** to use it only in English answers, add `--lang en`. A French voice usually reads a French name well, so a French answer then keeps the word as written.
3. **Terminal:** run `agentx voice pronounce` with nothing after it. It lists every pair, people's names included.
4. **Terminal:** to take a pair away, run `agentx voice pronounce "Okafor" --remove`.

Matching ignores capitals and only takes whole words: a pair for "Ana" changes "Ana" but not "Banana". A running daemon uses a change on its next spoken line.

You can also write the list in `agentx.json` by hand:

```json
{
  "voice": {
    "pronunciations": [
      { "written": "Okafor", "spoken": "Oh-kah-for", "languages": ["en"] },
      { "written": "SQL", "spoken": "sequel" },
      { "written": "KSI-INT", "spoken": "K S I int", "heard": ["KSI and", "KSIANT"] }
    ]
  },
  "people": [
    { "id": "sam", "name": "Sam Okafor", "say": "Sam Oh-kah-for" }
  ]
}
```

If a word has a pair of its own and also belongs to a person's name, the pair wins.

### Names speech to text gets wrong

Speech to text may hear a project name as other words ("KSI and" for "KSI-INT"), and the agent then reads the wrong name. A pair can list what is heard instead:

1. **Terminal:** run `agentx voice pronounce "KSI-INT" "K S I int" --heard "KSI and,KSIANT,kasi"`.
2. **Mac:** start a new live talk and ask for something on that project. The agent gets "KSI-INT".

Each heard form, matched as whole words without capitals, is put back in its written form in:

- what a live talk hands to the agent, and the words kept in the chat. The log of the talk keeps what was really heard;
- recordings made in the phone app or the Hub, with any speech-to-text engine;
- WhatsApp triage voice notes;
- Telegram and WhatsApp voice notes to an agent, when AgentX writes them down because their language has [its own engine](/dashboard/voice#speech-to-text-per-language). Any other voice note is written down by the agent itself, and the pairs are not used.

**Arabic letters work too:** `--heard "مقتنيات"`. Only the whole word matches, so a form with a letter joined to it ("ومقتنيات", "and …") needs its own entry. A pair holds at most 10.

**When the heard form is also a real word**, limit it to a language. If Arabic notes give "HTML" for a project called "HTL", run `agentx voice pronounce "HTL" "H T L" --heard "ar:HTML"`. "HTML" then becomes "HTL" only in text that is mostly in Arabic letters; an English or French note about HTML stays as it is, and so does a text whose language is not clear. An Arabic note that really is about HTML is changed too. In `agentx.json` this is `"heard": [{ "text": "HTML", "languages": ["ar"] }]`.

A pair needs a spoken form too; give the written form again if the voice already says it well. A change is used from the next recording or live talk.

## Config reference

The settings window writes most of these for you. You can also edit `agentx.json` by hand; the daemon checks every value when it loads.

### Shared voice settings (`voice` in `agentx.json`)

| Key | Default | What it does |
|---|---|---|
| `voice.provider` | `"system"` | `"system"` (free Mac voices) or `"elevenlabs"` for every agent without its own |
| `voice.fallback` | `"system"` | When ElevenLabs can't speak: `"system"` uses a Mac voice, `"none"` stays silent |
| `voice.system` | not set: each agent gets its own voice | A Mac voice for every agent without its own. `"system"` means the Mac's default voice |
| `voice.locale` | `"en"` | The language of automatically assigned voices, for example `"fr-FR"` |
| `voice.listener` | not set: "the user" | What agents call you, for example your first name |
| `voice.pronunciations` | `[]` | How a word is said aloud without changing how it is written, and (`heard`) what speech to text hears instead. See [Say a word the way it is said](#say-a-word-the-way-it-is-said) |
| `voice.pointer` | `true` | `false` never draws an agent's pointer and name tag on screen; a lesson is then spoken only |
| `voice.stt` | `"auto"` | Speech to text: `"auto"`, `"elevenlabs"`, `"openai"`, `"gemini"`, `"google"` or `"local"`. The cloud choices need `OPENAI_API_KEY`, `GEMINI_API_KEY` or `GOOGLE_CLOUD_API_KEY`; with no key, or if the service fails, the next engine answers. `auto` never sends audio to OpenAI, Gemini or Google. Arabic, French and English work in all three |
| `voice.sttByLanguage` | `{}` | An engine for Arabic (`ar`), French (`fr`) or English (`en`) only, for example `{ "ar": "tinyasr" }`. For voice notes and the phone app. See [Speech to text per language](../dashboard/voice.md#speech-to-text-per-language) |
| `voice.localStt` | `"whisper-cpp"` | The engine on this Mac: `"whisper-cpp"` or `"parakeet"` (a saved `"mlx-whisper"` is read as `"whisper-cpp"`) |
| `voice.endOfTurn` | `"vad"` | How a hands-free turn ends: `"vad"` (voice detection) or `"volume"` |
| `voice.spokenMaxChars` | `500` | Longest answer read aloud, in characters, `300` to `1500`. A longer answer stops at the end of a sentence and says the rest is on screen. The written answer is always shown whole |
| `voice.firstLine` | `true` | When answering takes work, the agent first writes one short sentence and you hear it at once (during a call, or with **Play answers at once**). The desktop orb shows it while the agent works. `false`: only the whole answer, at the end. See [Hear the first words sooner](#hear-the-first-words-sooner) |
| `voice.phone.mode` | `"hold"` | How you talk in the phone app's **Chat**: `"hold"` (hold to talk, one turn at a time) or `"conversation"` (a [live talk](../dashboard/mobile-app.md#talk-live-in-chat): tap once, then talk freely) |
| `voice.noiseFilter.enabled` | `true` | A transcript with no words (empty, or only a marker such as `[background noise]`) gets the reply "I didn't catch that." and starts no agent turn. `false` sends every transcript to the agent |
| `voice.noiseFilter.markers` | `["background noise", "noise", "mumbling", "babbling", "unintelligible", "inaudible", "muffled speech", "pause", "silence", "music", "outro jingle", "blank audio"]` | What counts as a marker, written without the brackets. Capitals do not matter. Your list replaces the default one |
| `voice.hotkeys.talk` | `"opt+space"` | Hold to talk |
| `voice.hotkeys.stop` | `"cmd+opt+period"` | Stop every voice |
| `voice.hotkeys.paste` | `"cmd+opt+v"` | Smart paste |
| `voice.look` | `"orb"` | What shows the assistant's state: the `"orb"` in the pill, or the `"character"`, a small creature above the bottom edge of the screen. See [The character](../dashboard/voice.md#the-character) |
| `voice.startReduced` | `true` | Starts the app with the pill [reduced to its orb](../dashboard/voice.md#reduce-the-pill-to-its-orb): a small circle you can drag anywhere. With the character, as the [character alone](../dashboard/voice.md#reduce-the-character), without its speech bubble. `false` starts with the full pill |
| `voice.orbTextAlways` | `false` | With the pill [reduced to its orb](../dashboard/voice.md#reduce-the-pill-to-its-orb), `false` shows the words only while the pointer is on the orb; `true` opens the full pill by itself whenever there is something to read. A call always opens. [More](../dashboard/voice.md#always-show-the-orbs-text) |
| `voice.stroll` | `false` | `true` lets the [character](../dashboard/voice.md#the-character) take a [slow stroll](../dashboard/voice.md#let-the-character-stroll) when the assistant has nothing to do |
| `voice.answers` | `"wait"` | When an answer is ready: `"wait"` keeps it in the [open-requests list](#ask-several-agents-at-once) with a soft sound and an amber dot until you pick it; `"play"` plays it at once, as before. Same as **Play answers at once** in the menu |
| `voice.readySound` | `"Pop"` | The Mac alert sound played once when an answer waits: `"Pop"`, `"Tink"`, `"Glass"`, `"Ping"`, `"Purr"`, `"Bottle"`, `"Blow"`, `"Frog"`, `"Funk"`, `"Hero"`, `"Morse"`, `"Submarine"`, `"Basso"` or `"Sosumi"` |
| `voice.listOnHover` | `true` | `false`: pointing at the pill no longer opens the open-requests list; a click or **Command–Option–O** still does |
| `voice.animations` | `"sometimes"` | How often the character plays a [small animation by itself](../dashboard/voice.md#let-the-character-play-by-itself) when idle: `"off"`, `"rarely"`, `"sometimes"` or `"often"` |
| `voice.floor.enabled` | `true` | Lets a demo, a recording or a script take [the floor](../dashboard/voice.md#one-speaker-at-a-time-the-floor): while it is held, every other voice and bubble waits. `false`: nobody can take it |
| `voice.floor.defaultSeconds` | `120` | How long a holder keeps the floor when it names no time, `5` to `3600` |
| `voice.floor.maxSeconds` | `1800` | The longest one take or one renewal may ask for, in seconds, `5` to `14400`. A holder that needs longer renews |
| `voice.card.timeout` | `30` | Seconds an answer in the pill stays open once spoken, `0` to `600`. `0` keeps it open until you close it |
| `voice.card.maxHeight` | `320` | Tallest the answer grows before it scrolls, in points, `120` to `800` |
| `node.defaultAgent` | not set: the first agent | The agent that answers when none is ticked or pinned |

### Per-agent settings (in each agent's block)

| Key | Default | What it does |
|---|---|---|
| `voice.provider` | the shared `voice.provider` | This agent's provider |
| `voice.system` | assigned automatically | A Mac voice name, `"system"`, or one voice per language such as `{ "en": "Samantha", "fr": "Thomas" }` |
| `voice.elevenlabsVoiceId` | `AGENTX_VOICE_ID`, else ElevenLabs' default | The ElevenLabs voice |
| `voice.gender` | not set | `"female"`, `"male"` or `"neutral"`; an assigned voice matches it |
| `voice.style` | not set | A few words on manner, for example `"warm, calm"` |
| `voice.intro` | not set | The one-line introduction the agent uses the first time it speaks |
| `voice.rate` | `1` | Speaking speed, from `0.75` to `1.5`. ElevenLabs is held to `0.7`–`1.2` |
| `voice.narrate` | `"off"` | `"on"` (all tasks except scheduled jobs), `"all"`, or `"off"` |
| `voice.priority` | `"normal"` | `"high"`, `"normal"` or `"low"` in the speaking queue |
| `voice.hotkey` | none | A shortcut that asks this agent directly, for example `"ctrl+opt+1"` |
| `presence.color` | picked from the agent's id | Orb and pointer colour as `"#RRGGBB"` |
| `presence.palette` | the palette nearest `presence.color`; with no colour set, `voice.palette` (`lagoon`) | The orb's palette: `sunrise`, `desert`, `forest`, `lagoon`, `ocean`, `dusk` or `blossom` |

Agents on other AgentX computers in your mesh can get a voice here too, under `meshVoices.<agent-id>`, with the same keys except `rate`, `priority` and `hotkey`, plus `name` (what to call the agent aloud).

A shortcut is written as modifiers and a key joined by `+`. Modifiers are `ctrl`, `opt`, `shift` and `cmd`. Keys are a letter, a digit, `f1` to `f20`, or `space`, `period`, `comma`, `slash`, `semicolon`, `quote`, `minus`, `equal`, `leftbracket`, `rightbracket`, `backslash`, `grave`, `return` or `tab`. In `agentx.json`, use these names only. A character such as `.` or `,` in its place is not understood by the app. In the settings window you just press the keys, and it saves them by name.

### Settings kept on the Mac only

These are menu choices, not in `agentx.json`. macOS saves them for your user, except **Hold notifications**, which is kept in `~/.agentx/focus.json` so that `agentx notify` in the daemon and in your agents can read it. A macOS Focus also holds notifications, and the two don't override each other.

| Setting | Default |
|---|---|
| The ticked agent | the daemon's `node.defaultAgent`, else the first agent |
| **Show floating pill** | off |
| **Animated orb** | on |
| **Hold notifications** | off |
| Pill position | bottom-right corner of the main screen |
| **Launch at login** | off (on and fixed when installed with `agentx desktop install`) |

### Environment variables

| Variable | Default | What it does |
|---|---|---|
| `AGENTX_DAEMON_URL` | `http://127.0.0.1:18800` | The daemon the app talks to. `agentx desktop install` sets it from your `agentx.json` |
| `AGENTX_VOICE_AGENT` | not set | Pins one agent; the menu can't switch. Set by `agentx desktop install --agent` |
| `AGENTX_DASHBOARD_URL` | `http://127.0.0.1:4202` | Opened by **Dashboard…**, **Open in chat** and **Open task in dashboard** |
| `ELEVENLABS_API_KEY` | not set; the app also reads `~/.elevenlabs/key` and `~/.agentx/elevenlabs-key.txt` | ElevenLabs speech to text, and voices for ElevenLabs agents |
| `AGENTX_VOICE_ID` | ElevenLabs' default voice | ElevenLabs voice for agents without `voice.elevenlabsVoiceId` |
| `AGENTX_VOICE_PROVIDER` | `system` | The engine for lines spoken before the daemon names one, such as an error |
| `AGENTX_MODELS_DIR` | `~/.agentx/models` | Where voice detection and Parakeet are downloaded |
| `AGENTX_TINYASR_DIR` | a folder in `~/.cache/tinyasr` | Where the TinyASR and language detector files are downloaded |
| `AGENTX_STT_MODEL` | `scribe_v1` | The ElevenLabs speech-to-text model |
| `AGENTX_GEMINI_STT_MODEL` | `gemini-3.5-flash-lite` | The Gemini speech-to-text model, used when `voice.stt` is `gemini` |
| `AGENTX_TTS_MODEL` | `eleven_turbo_v2_5` | The ElevenLabs voice model |
| `AGENTX_PASTE_COMMAND` | the line in `~/.agentx/paste-command.txt`, else `agentx paste` | The command **Smart paste** runs. The app also uses it to find `agentx notify`. Set by `agentx desktop install` |
| `AGENTX_VOICE_PATH` | the folder of the first real `ffmpeg` program (wrapper scripts are skipped) plus macOS's standard folders | Read by the installer only: the `PATH` the app starts with |

An app started at login doesn't see variables set in your terminal. Keep keys in a key file rather than in your shell profile.

### Commands

| Command | What it does |
|---|---|
| `agentx desktop install` | Builds and installs the app and its helper, and starts the app at login; the helper starts when an agent needs it. `--agent <id>` pins one agent; `--dry-run` only shows the plan |
| `agentx desktop status` | Shows whether the app is installed and running, which copy starts at login and its version. Warns when that copy is older than the CLI, when its login item restarts it after every Quit, and when more than one copy is installed |
| `agentx desktop start` | Starts the installed app |
| `agentx desktop stop` | Stops it until you start it again or next log in |
| `agentx voice list` | Lists the Mac voices for your language. `--all` lists every language; `-c <path>` reads another `agentx.json` |
| `agentx voice set <agent> [voice]` | Sets an agent's voice: a Mac voice name, `siri:<name>` for a Siri voice, or `system` for the Mac's default. `--provider system\|elevenlabs`, `--lang en\|fr\|ar` for one language only, `--gender female\|male\|neutral`, `-c <path>` |
| `agentx voice palette [agent] [palette]` | Lists the orb palettes and who uses which, or picks one for an agent. `default` goes back to the one nearest its colour. `-c <path>` |
| `agentx voice look [orb\|character]` | Shows or changes what shows the assistant's state: the orb in the pill, or the character. `-c <path>` |
| `agentx voice start [full\|reduced]` | Shows or changes how the pill is when the app starts: full, or [reduced to its orb](../dashboard/voice.md#reduce-the-pill-to-its-orb). `-c <path>` |
| `agentx voice pronounce [written] [spoken]` | Lists the [pronunciations](#say-a-word-the-way-it-is-said), or sets one. `--lang en,fr,ar` limits it to lines in those languages, `--heard "a,ar:b"` lists what speech to text hears instead, `b` only in Arabic text ([names speech to text gets wrong](#names-speech-to-text-gets-wrong)), `--remove` takes it away, `-c <path>` |
| `agentx people say <id> [spoken]` | Sets how a person's name is said aloud; `none` clears it |
| `agentx voice card` | Shows or changes the answer in the pill. `--timeout <seconds>` (0 to 600, 0 keeps it open), `--max-height <points>` (120 to 800), `-c <path>` |
| `agentx voice floor` | Shows who holds [the floor](../dashboard/voice.md#one-speaker-at-a-time-the-floor). `--json` prints the daemon's reply |
| `agentx voice floor run --as <name> -- <command…>` | Holds the floor for as long as the command runs. `--sound` when it plays sound, `--hide` for a recording, `--seconds <n>`, `--agent <id>` |
| `agentx voice floor take --as <name>` | Takes the floor and prints its id. `--seconds <n>`, `--sound`, `--hide`, `--agent <id>`, `--pid <pid>`, `--json` |
| `agentx voice floor renew <id>` | Keeps the floor longer, from now. `--seconds <n>` |
| `agentx voice floor release <id>` | Lets go of the floor |
| `agentx voice floor stop` | Takes the floor back from whoever holds it |
| `agentx narrate <agent> on\|off\|default` | Switches task narration for an agent. `--task` targets one task id instead |
| `agentx talk <agentA> <agentB> <topic…>` | Two agents talk out loud. See [Talk mode](../dashboard/voice.md#talk-mode-two-agents-talk-out-loud) |

## Check it worked

1. **Terminal:** run `agentx desktop status`. It shows the app's login service running, not `Not installed`, then `AgentX Voice <version> → <the app>` with no `Warning:` line after it.
2. **Mac:** click the AgentX icon in the menu bar. Your agents are listed and one is ticked.
3. **Mac:** hold **Option–Space**, say "What can you do?", then let go.
4. **Mac:** the pill shows **Listening**, then **Sent. Ask the next one**. When you hear the soft sound, point at the pill and click the row that says **Waiting on you**: the answer is spoken aloud.
5. **Mac:** hold **Option–Space** again and say another agent's name before a question. The pill names that agent while it answers, and the ticked agent stays ticked in the menu.
6. **Mac:** ask one agent something long, then at once ask a second agent by name. The pill shows two small orbs. Press **Command–Option–O**: the list shows both requests, each **Working**.
7. **Mac (with a mesh):** ask an agent on another computer by name. While it thinks, the menu lists it with that computer's name in brackets.
8. **Mac:** while an answer plays, press **Command–Option–.**. The voice stops at once.
9. **Mac:** open **History…** from the menu. Your questions are listed under **Today**.
10. **Mac:** open **Settings…**, pick an agent, change its **Mac voice**, and choose **Preview**. The sample plays in the new voice.
11. **Terminal:** run `agentx voice pronounce "Okafor" "Oh-kah-for"`, then ask an agent to say "Okafor". You hear the new form and the pill shows "Okafor".
12. **Mac:** tick **Play answers at once** in the menu, then ask an agent something it must look up, such as "What are my open pull requests?". You hear one short sentence within a few seconds, and the full answer later.
13. **Terminal:** run `agentx daemon logs` and look for a line that starts with `[voice] first line`. It says how long the first sentence took, in milliseconds.
14. **Phone app:** if you set a pair with `--heard`, record a sentence with that name. The words show the written name.

## If something is wrong

- **A project name still comes out wrong in a recording:** add the exact words you see to the pair's `--heard` list. Setting a pair again replaces its list, so give every form. If the form is limited (`ar:HTML`), the text must be mostly in Arabic letters. See [Names speech to text gets wrong](#names-speech-to-text-gets-wrong).
- **The windows show the Mac's system font, not Geist:** the app was built without its font files. **Terminal:** run `agentx desktop install` to rebuild it.
- **`agentx desktop status` says the app is older than the CLI:** the copy that starts at login was built before your AgentX update, so recent fixes are missing. **Terminal:** run `agentx desktop install`.
- **`agentx desktop status` says two or more copies are installed:** only the copy it names starts at login. Move the others to the Bin, so Spotlight and the permission settings show one AgentX Voice.
- **`agentx desktop install` says "AgentX Voice needs macOS 12.3 or newer":** this Mac runs an older macOS. Update macOS in **System Preferences › Software Update**, or talk to your agents from the AgentX phone app.
- **`agentx desktop install` says "Building AgentX Voice failed":** the lines above it show the compiler error. **Terminal:** run `xcode-select --install` to update Apple's command-line tools, then run the install again. If the lines name `SwiftUIMacros` or say `'self' is immutable`, your AgentX is older than the fix for Apple's macOS 27 tools: update AgentX, then run the install again.
- **Intel Mac: "speech to text on an Intel Mac before macOS 14 needs a cloud key":** add an ElevenLabs key (see [Voice input and spoken replies](../requirements.md#voice-input-and-spoken-replies)). Parakeet does not load on macOS 12 or 13.
- **Intel Mac: "speech to text on an Intel Mac needs a cloud key":** add an ElevenLabs key (see [Voice input and spoken replies](../requirements.md#voice-input-and-spoken-replies)), or wait for the Parakeet model to finish downloading, then ask again.
- **No AgentX icon in the menu bar:** **Terminal:** run `agentx desktop status`. If it says it isn't running, run `agentx desktop start`. If it isn't installed, follow [Install and first run](#install-and-first-run).
- **The app opens again right after you quit it:** it was installed before Quit kept it closed, and its login item still restarts it after every exit. `agentx desktop status` and `agentx doctor` warn about this. **Terminal:** run `agentx desktop install` again once. To close it for now, run `agentx desktop stop`.
- **The menu says the daemon isn't reachable:** **Terminal:** run `agentx daemon status` and start the daemon, then choose **Retry** in the menu.
- **Nothing is heard, or "Sorry, I didn't hear that":** check **System Settings › Privacy & Security › Microphone** allows **AgentX Voice**, and keep holding the keys while you speak. If it still fails, speech to text isn't working: check your ElevenLabs key, or run `agentx doctor` to check Whisper and `ffmpeg` on this Mac. After installing `ffmpeg`, run `agentx desktop install` again.
- **The pill says "Too short — hold while speaking":** you let go before saying anything. Keep holding **Option–Space** until you have finished.
- **No first sentence before a long answer:** it is said only during a call or with **Play answers at once**, and only when the agent looks something up after writing it. Check the setting: **Terminal:** run `agentx config get voice.firstLine`; it should print `true`. Agents that were already running before the setting changed pick it up after `agentx daemon restart`. If the log has no `[voice] first line` line for the question, the agent started looking things up without writing a sentence first.
- **The first sentence is said twice:** the agent repeated it at the start of its answer in other words. Turn the first sentence off with `agentx config set voice.firstLine false`, then `agentx daemon restart`.
- **Parakeet is picked but answers are still slow:** it is still downloading (483 MB) or loading for the first time; Whisper answers meanwhile. Parakeet has no Arabic: for Arabic, set **On-this-Mac engine** back to Whisper. See [Switch to Parakeet](../dashboard/voice.md#switch-to-parakeet).
- **An answer is never spoken:** answers wait until you pick them. Point at the pill, or press **Command–Option–O**, and pick the row that says **Waiting on you**. To hear them as soon as they are back, tick **Play answers at once** in the menu.
- **The list of requests is empty after the app restarts:** the app keeps the list for now, not the daemon. Your questions and answers are in [History](#history).
- **No sound from the answer:** check the Mac's volume and output device. Then check an agent isn't waiting behind another: **Terminal:** run `curl -s http://127.0.0.1:18800/voice/queue`. If `paused` is `true` and you are not speaking, run `curl -s -X POST http://127.0.0.1:18800/voice/queue/resume`. An ElevenLabs agent without a key uses a Mac voice, or stays silent when `voice.fallback` is `"none"`.
- **An answer stops before the end:** a long answer is read aloud only up to `voice.spokenMaxChars` and then says "The rest is on screen": read the rest in the pill. If it stopped without that phrase, the daemon's log says why. **Terminal:** run `agentx daemon logs` and look for the lines that start with `[voice] answer`. Each one names how the line ended: `finished`, `paused` (you spoke or pressed the talk shortcut), `skipped`, `stopped`, `watchdog` (it ran far past its length) or `failed`.
- **The answer closes before you finish reading it:** keep the pointer over it, or raise **Keep the answer open** on the [General tab](#general-tab).
- **The pill doesn't show:** it was closed with **×**, **Esc** or **Hide pill**. Hold **Option–Space** to bring it back. If it is off screen, choose **Reset position** in the menu.
- **Option–Space does nothing:** another app already uses that shortcut. Pick another **Talk (hold)** shortcut in **Settings… › General**. The app log, `~/Library/Logs/agentx-desktop.err.log`, says `is taken by another app`.
- **The menu can't switch agents:** the app was installed with `--agent`. **Terminal:** run `agentx desktop install` again without it.
- **A question by name went to the ticked agent:** the name matched no agent, or more than one. Check names and mentions with `agentx agent list`. For an agent on another computer, check that computer is online: **Terminal:** run `agentx mesh list`; it should say `healthy`. Two computers with an agent of the same name make the name ambiguous; say the agent's id instead.
- **Two agents are busy but the pill shows no small orbs:** the pill was closed or **Show floating pill** hides it when idle; hold **Option–Space** to bring it back. The row also shows only questions asked from this Mac.
- **A name is still said the old way:** **Terminal:** run `agentx voice pronounce` and check the pair is listed. A pair with `--lang` is skipped in answers in another language. The written form must be the whole word as it appears in the answer: a pair for "Okafor" does not change "Okafors". Words are swapped only for what is said aloud, never in what is shown.
- **A misheard name went to the ticked agent:** a near match needs a comma or a pause after the name, a name of four letters or more, and only one agent that close. Add the wrong spelling to the agent's `mentions`; see [Spoken aliases](#spoken-aliases).
- **Listen again says nothing:** it waits behind anything already speaking, so another agent's answer may play first. Check the queue: **Terminal:** run `curl -s http://127.0.0.1:18800/voice/queue`. If `paused` is `true` and you are not speaking, run `curl -s -X POST http://127.0.0.1:18800/voice/queue/resume`.
- **History is empty or says the daemon isn't reachable:** History reads from the daemon. Start it, then choose **Refresh**.
- **Save in the settings window shows a red message:** a shortcut is used twice. Change one of them and save again.
- **Where to find the logs:** the app keeps its own log in `~/Library/Logs/agentx-voice.log`, whichever way you installed it. Crash messages and anything else it prints go to a second file that depends on how you installed it: `~/Library/Logs/agentx-desktop.err.log` after `agentx desktop install`, or `~/Library/Logs/agentx-voice.err.log` after `apps/mac-voice/install.sh`. The installer prints this second path when it finishes. **Terminal:** run `tail -n 50 <path>` to see the latest lines.
- **Anything else:** see [If something is wrong](../dashboard/voice.md#if-something-is-wrong) on the Desktop assistant page.
