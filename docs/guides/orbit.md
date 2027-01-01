# Orbit on your Mac

**Orbit** is our name for talking to your AgentX agents by voice on your Mac and letting them work on your screen. On the Mac it is two parts:

- **AgentX Voice**, the small assistant in the menu bar. Hold **Option–Space**, speak, let go, and an agent answers out loud. See the [AgentX Voice guide](./agentx-voice.md).
- **Computer use** through **AgentX Helper**, which lets an agent point at, click and type in the apps on your screen. See [Computer use](../requirements.md#computer-use).

The **orb** is the glowing ball at the left end of AgentX Voice's floating pill. It shows who is answering and what they are doing. You install it with `desktop install` below, on an Intel Mac or a Mac with Apple Silicon.

This page takes you from a new Mac to your first spoken question, in order. Do the steps in the order shown.

## Before you start

You need:

- a Mac with Apple Silicon (M1 or newer) or an Intel chip, and macOS 12.3 or newer. Check **Apple menu → About This Mac**;
- Node.js 22.19 or newer, up to 26 (see [Install Node.js](../requirements.md#install-node-js-for-the-demo));
- a connection to an AI model for your agent: a signed-in Claude Code, or a model API key. On macOS 14 or newer this is the only account you need: voice itself needs no account and no key on this page;
- on macOS 12 or 13, a cloud speech key as well, such as [ElevenLabs](../requirements.md#option-a-elevenlabs). The speech model on this page needs macOS 14 or newer;
- about 500 MB of free disk space for the speech model, on top of Apple's tools.

Every Terminal step on this page uses `npx agentix-cli`, so you don't need anything else installed. If you installed AgentX globally (`npm install -g agentix-cli@latest`), you can type `agentx` in place of `npx agentix-cli`.

## Step 1: Install the Apple command-line tools

The desktop apps are built on your Mac, and building them needs Apple's tools. The download is large, so start it first.

1. **Terminal:** run:

   ```sh
   xcode-select --install
   ```

2. **Mac:** in the window that opens, choose **Install** and wait for it to finish. If it says the tools are already installed, go on.
3. **Terminal:** check:

   ```sh
   xcrun --find swiftc
   ```

   It prints a path that ends in `swiftc`.

## Step 2: Install AgentX and connect your model

1. **Terminal:** make a folder for AgentX and go into it:

   ```sh
   mkdir -p ~/agentx && cd ~/agentx
   ```

2. **Terminal:** start AgentX:

   ```sh
   npx agentix-cli start
   ```

   The first download takes about a minute. It creates `agentx.json` in this folder, with one agent whose ID is `assistant`, and opens the setup page in your browser.

3. **Browser:** on the setup page, connect your model and send the first task. See [Install](../install.md) and [Your first agent](../first-agent.md) for the details.

Run every following Terminal step **from this same folder** (`cd ~/agentx`). The desktop commands read `agentx.json` from the folder you are in.

## Step 3: Install AgentX Voice and AgentX Helper

1. **Terminal:** install both apps:

   ```sh
   npx agentix-cli desktop install
   ```

   It builds **AgentX Voice** and **AgentX Helper** and puts them in the Applications folder of your home folder (`~/Applications`). AgentX Voice then starts every time you log in. It builds for your Mac's own chip, Intel or Apple Silicon; on an Intel Mac this takes a few minutes. You don't need to name an agent here: you pick it from the menu-bar icon in Step 6.

2. **Mac:** look for the AgentX icon (a small waveform) in the menu bar at the top of the screen.

![The AgentX Voice menu in the menu bar](/screenshots/voice/menu-bar.png)

If the install prints `ffmpeg was not found`, you can ignore it on this page: Parakeet, the speech engine used below, does not need it.

## Step 4: Get the speech model, with no account

**On macOS 12 or 13, skip this step.** Parakeet does not load there. Set up [ElevenLabs](../requirements.md#option-a-elevenlabs) instead (any Mac), or [local Whisper](../requirements.md#option-b-local-whisper) (Apple Silicon only), then go on to Step 5.

AgentX Voice can turn your speech into text on the Mac itself with **Parakeet**, which is built into the app and needs macOS 14 or newer. It needs no account, no key, no Python and no FFmpeg. It understands 25 European languages, including English and French, but **not Arabic**. If you speak Arabic, use [ElevenLabs](../requirements.md#option-a-elevenlabs) (any Mac) or [local Whisper](../requirements.md#option-b-local-whisper) (Apple Silicon only) instead.

1. **Terminal:** download Parakeet now (483 MB), so your first question does not wait for it:

   ```sh
   ~/Applications/"AgentX Voice.app"/Contents/MacOS/agentx-voice-local fetch parakeet
   ```

   It prints its progress and `parakeet: installed in …` when done.

2. **Mac:** click the AgentX icon in the menu bar and choose **Settings…**.
3. **Mac:** open the **Speech** tab.
4. **Mac:** leave **Speech to text** on **Automatic**. With no ElevenLabs key, Automatic uses the engine on this Mac.
5. **Mac:** set **On-this-Mac engine** to **Parakeet**, then choose **Save**.

![The Speech tab of AgentX Voice's settings, with Speech to text and On-this-Mac engine](/screenshots/voice/settings-speech.png)

## Step 5: Turn on each macOS permission

macOS asks before an app may use the microphone or control the screen. An app shows up in **System Settings** only after it has asked, so each step below makes the app ask first.

| Permission | App to turn on | What it is for | Needed for your first question? |
|---|---|---|---|
| Microphone | **AgentX Voice** | Hearing your question | Yes |
| Accessibility | **AgentX Helper** | Clicking and typing in other apps, and keeping the desktop app's orb off your text cursor | No, only for computer use |
| Screen Recording | **AgentX Helper** | Reading what is on the screen | No, only for computer use |

**Microphone**

1. **Mac:** hold **Option–Space** for a second, then let go.
2. **Mac:** macOS asks whether **AgentX Voice** may use the microphone. Choose **Allow**.

<!-- Screenshot needed: the macOS microphone prompt for AgentX Voice. It appears only once per Mac, so it needs a fresh demo account. -->

**Accessibility**

1. **Terminal:** make AgentX Helper ask for it:

   ```sh
   ~/Applications/"AgentX Helper.app"/Contents/MacOS/agentx-mac-helper ask-access accessibility
   ```

2. **Mac:** in the macOS prompt, choose **Open System Settings**.
3. **Mac:** in **Privacy & Security → Accessibility**, switch on **AgentX Helper**.

**Screen Recording**

1. **Terminal:** make AgentX Helper ask for it:

   ```sh
   ~/Applications/"AgentX Helper.app"/Contents/MacOS/agentx-mac-helper ask-access screen
   ```

2. **Mac:** in the macOS prompt, choose **Open System Settings**.
3. **Mac:** in **Privacy & Security → Screen Recording** (called **Screen & System Audio Recording** on newer macOS), switch on **AgentX Helper**.

<!-- Screenshot needed: Privacy & Security › Accessibility with AgentX Helper switched on, from a demo account. -->

## Step 6: Ask your first question

1. **Mac:** click the AgentX icon in the menu bar and choose the agent to talk to (`assistant` if you kept the default).
2. **Mac:** hold **Option–Space**. The floating pill appears in the bottom-right corner and says **Listening**.
3. Say "What can you do?" while you keep holding the keys.
4. Let go. The pill says **Sent. Ask the next one**.
5. When the answer is ready, you hear a soft sound and the pill shows an amber **1 new**.
6. Point at the pill for half a second, then click the row that says **Waiting on you**. The agent says its answer out loud with a free Mac voice, and the pill shows its text.

![The floating pill: listening, working on a request, saying an answer, and at rest](/screenshots/voice/pill-states-light.png)

That is Orbit's first example. From now on, hold **Option–Space** from any app to ask again. The [AgentX Voice guide](./agentx-voice.md) shows the rest: the pill, the menu, History, and asking another agent by name.

## Check it worked

1. **Terminal:** run `npx agentix-cli desktop status`. It shows the login service and a line `AgentX Voice <version> → …/AgentX Voice.app`.
2. **Terminal:** run:

   ```sh
   ~/Applications/"AgentX Voice.app"/Contents/MacOS/agentx-voice-local status
   ```

   It shows `parakeet: installed`. On macOS 12 or 13 it shows `parakeet: not available`, and your speech goes through the key you set up instead.
3. **Terminal:** run:

   ```sh
   ~/Applications/"AgentX Helper.app"/Contents/MacOS/agentx-mac-helper trusted
   ```

   It prints `"trusted":true` (Accessibility) and `"screen":true` (Screen Recording).
4. **Mac:** hold **Option–Space**, ask "What can you do?", and hear the answer.

## If something is wrong

- **`command not found: agentx`:** you started AgentX with `npx`. Type `npx agentix-cli` in place of `agentx`, or install it globally with `npm install -g agentix-cli@latest`.
- **`No agents` or `agentx.json` not found:** you are not in the folder where you ran `npx agentix-cli start`. Run `cd ~/agentx` (or your folder) and try again.
- **The install says `AgentX Voice needs macOS 12.3 or newer`:** update macOS, or talk to your agents from the [phone app](../dashboard/mobile-app.md).
- **The install says Apple's tools are missing:** finish [Step 1](#step-1-install-the-apple-command-line-tools), then run the install again.
- **Nothing happens on Option–Space:** check the AgentX icon is in the menu bar. If not, run `npx agentix-cli desktop start`.
- **The pill shows an error that mentions `whisper`:** Parakeet is not chosen or not downloaded yet, so the app fell back to Whisper, which is not installed. Repeat [Step 4](#step-4-get-the-speech-model-with-no-account) and check `agentx-voice-local status`.
- **The agent never answers:** the model connection is the problem, not voice. Send a message in the browser dashboard first; see [It's not answering](../help/its-not-answering.md).
- **AgentX Helper is not in the Accessibility or Screen Recording list:** run its `ask-access` command from [Step 5](#step-5-turn-on-each-macos-permission) again; the app shows in the list only after it has asked.
- More help: [AgentX Voice: If something is wrong](./agentx-voice.md#if-something-is-wrong) and [macOS permissions](../requirements.md#macos-permissions).
