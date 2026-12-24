# Before you start

**Install only what you plan to use.** Start with AgentX and one working agent. Add voice, desktop control, or a second machine later.

## Choose your starting point

| I want to… | What I need | Start here |
|---|---|---|
| Explore without a model account | Node.js only (see [below](#install-node-js-for-the-demo)); `npx agentix-cli demo` uses scripted replies | [Demo](see-it-first.md) |
| Run agents and use the browser dashboard | Node.js; a model connection | [Core setup](#core-setup) |
| Chat inside the dashboard | Running dashboard, daemon, and configured agent | [In-page chat](dashboard/chat.md) |
| Use the OpenCode terminal interface | Core setup + OpenCode v2 or newer | [Terminal setup](#terminal-interface) |
| Talk to agents on my Mac (Orbit) | Apple's command-line tools (`xcode-select --install`, a large download) + core setup + compatible Mac + speech setup | [Orbit on your Mac](guides/orbit.md), step by step |
| Point at controls or inspect my screen | Desktop helper + permissions + relevant model credentials | [Computer use](#computer-use) |
| Connect agents on two machines | Core setup on both + private network + pairing the machines | [Networking](#two-machines-and-a2a) |

The **daemon** is the background service that runs agents. The **dashboard** is the browser interface connected to it. A **provider** supplies the AI model. An **API key** is a private credential for that provider. The examples below use an agent with the ID `support`; use your own agent's ID.

## Operating systems

AgentX runs on **macOS and Linux**. Windows is untested: on Windows, try it inside [WSL](https://learn.microsoft.com/en-us/windows/wsl/install) (Windows Subsystem for Linux, a Linux system that runs inside Windows), or use Docker. The desktop assistant needs a Mac.

## Install Node.js for the demo

The demo needs only Node.js (the program that runs AgentX), version **22.19 or newer, up to 26**. It doesn't need Git, pnpm or Docker.

1. **Browser:** download Node.js from [nodejs.org](https://nodejs.org/en/download) and install it. Any version from 22.19 up to 26 works; the "LTS" (long-term support) version offered there is a safe choice.
2. **Terminal:** check the version:

   ```sh
   node --version
   ```

3. Confirm it prints `v22.19` or higher, up to `v26`, then follow [See it first](see-it-first.md).

## Core setup

Each way to install needs something different. Prepare only the one you use.

| Way to install | What it needs | Git? |
|---|---|---|
| **One command** (`npx agentix-cli start`), the usual way | Node.js 22.19 or newer, up to 26 | No |
| Installer script | `curl` and `bash`; it installs Node.js if needed | No |
| Docker | Docker Desktop or Docker Engine with Compose | Yes |
| From source | Node.js, pnpm 10, Git | Yes |

### One command

1. Install Node.js as in [Install Node.js for the demo](#install-node-js-for-the-demo) above. It is the same Node.js.
2. Follow [Install with one command](install.md#install-with-one-command).

**Ready when:** `node --version` prints a version from `v22.19` up to `v26`. You don't need Git, pnpm or Docker for this way.

### Installer script

Nothing to prepare on macOS or Linux: `curl` and `bash` come with the system. Follow [Installer script](install.md#installer-script).

### Docker

1. [Install Docker Desktop or Docker Engine](https://docs.docker.com/get-started/get-docker/). Start Docker before continuing.
2. Install [Git](https://git-scm.com/downloads/) if running `git --version` in a terminal says the command is not found. The Docker steps use Git to download AgentX.
3. **Terminal:** check that Docker answers:

   ```sh
   docker version
   docker compose version
   ```

4. Follow [Install AgentX with Docker](install.md#docker).

**Ready when:** `docker version` shows a responding server and the dashboard opens after starting Compose. You do not need host Node.js for this way. Native macOS desktop tools must be installed on the Mac itself; they do not run inside the Linux container.

### From source

1. Install **Node.js 22.19 or newer, up to 26**, from [Node.js downloads](https://nodejs.org/en/download). Node 22 is what the maintainers run day to day.
2. Install [Git](https://git-scm.com/downloads/) if running `git --version` in a terminal says the command is not found.
3. **Terminal:** install pnpm 10 (the package manager AgentX is built with) and check both versions:

   ```sh
   npm install -g pnpm@10
   node --version
   pnpm --version
   ```

4. Confirm Node reports a version from `v22.19` up to `v26`, and pnpm reports `10.…`, then follow [Run from source](install.md#run-from-source).

**Help:** [pnpm installation](https://pnpm.io/installation). If installation reports a native compilation error, follow [node-gyp's platform prerequisites](https://github.com/nodejs/node-gyp#installation) for Python and a C/C++ toolchain.

::: tip Commands in these guides
The guides use the `agentx` command. After `npx agentix-cli start`, type `npx agentix-cli` in its place, or install it with `npm install -g agentix-cli@latest`. From source, type `node dist/cli.js` after `pnpm build`. Run commands from the folder that holds your settings file, `agentx.json`.
:::

### Connect one model

For a first setup, the browser wizard's **Anthropic API (BYO key)** option is a direct route:

1. Follow [Anthropic's getting-started guide](https://platform.claude.com/docs/en/get-started) to obtain API access and a key.
2. **Browser:** open AgentX `/setup`, select that engine, and enter the key.
3. Save the agent and restart the daemon as described in [Your first agent](first-agent.md).
4. Send a short test message.

**Ready when:** the agent returns a real response. Other engines need their own installed runtime and authentication. Installing OpenCode, Docker, or the desktop app does not provide model credentials. Provider usage and account requirements are separate from AgentX; see [costs](help/costs.md).

## Desktop assistant

**Required:** a Mac with Apple Silicon or an Intel chip, macOS **12.3 or newer**, Node.js 22.19 or newer (up to 26), configured AgentX agent, and Apple's command-line tools. Check **Apple menu → About This Mac** for your chip and macOS version. For the whole path from a new Mac to the first spoken question, in order, follow [Orbit on your Mac](guides/orbit.md).

If you started AgentX with `npx agentix-cli start`, there is no `agentx` command: type `npx agentix-cli` in its place in the steps below, or install it with `npm install -g agentix-cli@latest`.

1. **Terminal:** install Apple's tools if needed:

   ```sh
   xcode-select --install
   ```

   Complete the macOS installer, then check `xcrun --find swiftc`. See [Apple's developer tools help](https://developer.apple.com/xcode/resources/).

2. **Terminal:** from the folder that holds your `agentx.json`, install and start the assistant:

   ```sh
   agentx desktop install
   ```

   You pick the agent from the menu-bar icon afterwards. To pin one instead, add `--agent <id>`: the agent that `npx agentix-cli start` creates is `assistant`, and `agentx agent list` lists the others.

3. Complete [speech setup](#voice-input-and-spoken-replies) if you want voice, and [permissions](#macos-permissions) for the features you use.
4. **Terminal:** run `agentx desktop status` to check that the assistant is set to start at login.

**The installer handles:** building both native apps, installing them under `~/Applications`, remembering your agent and daemon URL, and starting the assistant at login.

**You handle:** installing Apple's tools, configuring the daemon/model, setting up a speech backend, and accepting macOS permissions. The installer does not download Whisper or grant permissions.

## Voice input and spoken replies

Choose **one** transcription option. You can later configure both for fallback.

### Option A: ElevenLabs

1. Create an API key following [ElevenLabs' key guide](https://elevenlabs.io/docs/overview/administration/workspaces/api-keys). Enable the access needed for speech-to-text and, if used, text-to-speech.
2. **Terminal:** create the local configuration folder and open a key file:

   ```sh
   mkdir -p ~/.agentx
   touch ~/.agentx/elevenlabs-key.txt
   chmod 600 ~/.agentx/elevenlabs-key.txt
   nano ~/.agentx/elevenlabs-key.txt
   ```

3. Paste **only the key**, save with Control–O, press Enter, and exit with Control–X. A key file works for login-launched apps without relying on terminal environment variables.
4. **Terminal:** restart the assistant:

   ```sh
   agentx desktop stop
   agentx desktop start
   ```

**Ready when:** holding Option–Space, speaking a short question, and releasing produces a transcript and reply. This option needs internet access and available provider quota. Official help: [ElevenLabs quickstart](https://elevenlabs.io/docs/eleven-api/quickstart).

### Option B: local Whisper

This is an optional local transcription setup for Apple Silicon only. On an Intel Mac, use Option A, or, on macOS 14 or newer, let AgentX Voice download its on-device Parakeet model. Local Whisper needs Python, FFmpeg, and the `mlx-whisper` package. The [MLX Whisper project](https://github.com/ml-explore/mlx-examples/tree/main/whisper) documents installation and model downloads.

1. **Terminal:** install Python and FFmpeg (an audio converter). If you use [Homebrew](https://brew.sh/):

   ```sh
   brew install python ffmpeg
   ```

2. **Terminal:** install Whisper into its own Python environment (a *venv*: a private folder of Python packages that doesn't affect the rest of your Mac):

   ```sh
   python3 -m venv ~/.agentx/whisper-env
   ~/.agentx/whisper-env/bin/python -m pip install mlx-whisper
   ```

3. **Terminal:** create a launcher at the path AgentX expects. It also makes Homebrew's FFmpeg available to the login app:

   ```sh
   mkdir -p ~/.local/bin
   if [ ! -e ~/.local/bin/mlx_whisper ] && [ ! -L ~/.local/bin/mlx_whisper ]; then
   cat > ~/.local/bin/mlx_whisper <<'SH'
   #!/bin/sh
   export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
   exec "$HOME/.agentx/whisper-env/bin/mlx_whisper" "$@"
   SH
   chmod +x ~/.local/bin/mlx_whisper
   fi
   ~/.local/bin/mlx_whisper --help
   ```

   If you already have a launcher there, keep it and check that it works instead of replacing it.

4. **Terminal:** test with a short audio file of your own:

   ```sh
   ~/.local/bin/mlx_whisper /path/to/test.wav --model mlx-community/whisper-large-v3-turbo
   ```

   Replace the audio path. The first run downloads the model and needs internet access and free disk space. Let it finish before testing the desktop hotkey.

5. In the terminal, run the desktop install again so the assistant can find FFmpeg when it starts at login:

   ```sh
   agentx desktop install --agent support
   ```

   A login app does not see your terminal's settings. The installer records the folder where it found FFmpeg. If it prints `ffmpeg was not found`, finish step 1 and run it again.

6. In the terminal, run `agentx doctor`. Under **Desktop**, it should report `ffmpeg reachable by the desktop app`.

**Ready when:** the test creates a text transcript. Restart the desktop assistant and test Option–Space. Without ElevenLabs, spoken replies use macOS `say`. Local transcription does not make a remotely hosted agent model work offline.

### Option C: Parakeet, built into the app

**Needs macOS 14 or newer**, on Apple Silicon or Intel. On macOS 12 or 13 the model does not load, so AgentX Voice does not download it: use Option A, or Option B on Apple Silicon.

AgentX Voice can also transcribe with Parakeet, which needs no account, no key, no Python and no FFmpeg. It downloads a 483 MB model the first time and has no Arabic. Whisper answers while Parakeet downloads or loads; to go without Whisper, download Parakeet first, as in [Orbit on your Mac](guides/orbit.md#step-4-get-the-speech-model-with-no-account). Parakeet runs only in AgentX Voice: the phone app uses Option A or B. If you speak Arabic, stay on Whisper. See [Speech to text on this Mac](./dashboard/voice.md#speech-to-text-on-this-mac) to switch it on.

## macOS permissions

1. Open **System Settings → Privacy & Security**.
2. Select the permission from the table below.
3. Turn on access for the app named in the macOS prompt.
4. Relaunch the app if macOS asks.

![Privacy & Security › Accessibility with access turned on for AgentX, which macOS lists as node](/screenshots/requirements/accessibility.png)

| Permission | Needed for | App normally requesting it |
|---|---|---|
| Microphone | Recording your spoken request | AgentX Voice |
| Accessibility | Reading controls and interacting with apps | AgentX Helper / the invoking app |
| Screen Recording or Screen & System Audio Recording | Reading text off the screen (OCR, optical character recognition) and screen captures | AgentX Helper / the invoking app |

Official help: [Accessibility access](https://support.apple.com/guide/mac-help/allow-accessibility-apps-to-access-your-mac-mh43185/mac), [microphone access](https://support.apple.com/en-au/102071), [screen recording access](https://support.apple.com/en-om/guide/mac-help/mchld6aa7d23/mac). An app may appear only after it first requests access. A running desktop login service alone does not prove these permissions are enabled.

## Computer use

Computer use runs on macOS today; Windows support is in progress (see [Desktop helper and Windows](reference/desktop-helper.md)). Install the desktop helper and grant the permissions above first. Then choose the capability:

| Capability | Additional requirement | Check |
|---|---|---|
| Locate and highlight a control (`point`) | Available `ui-element` decision seat (see below) | `agentx point "the search field"` while that field is visible |
| Describe the screen (`look`) | OpenRouter key and access to a vision model | `agentx look "What window is visible?"` |
| Verify a visible result | Vision setup; optional `screen-state` seat | `agentx look "The command palette is open" --verify` |
| Run a guided lesson | Dependencies needed by that lesson | `agentx teach` lists the available lessons |

For `look`, create a key using the [OpenRouter quickstart](https://openrouter.ai/docs/quickstart), then save it as a single line in `~/.agentx/openrouter-key.txt` with owner-only permissions, following the key-file steps above. Screen captures are sent to the vision provider. Test using a demo workspace.

Some features hand a small, fixed-choice question to a fast "decision" model instead of the main agent. Each such question is a **seat** (for example `ui-element`: which control on screen matches your words). **Jev** is the decision model AgentX uses for seats. To set it up, follow [the decision-seat setup](architecture/jev.md). The current `jev` backend reads `OPENROUTER_API_KEY`; the direct `typesafe` backend reads `TYPESAFE_API_KEY`. Put the appropriate variable in your AgentX `.env`, enable the desired seats, and restart the daemon. The vision key file is not a substitute for the decision backend's environment variable. Confirm backend access before enabling a seat in active mode.

**Ready when:** the specific command you intend to use works. `point` highlights without clicking; lessons can click and type. [The computer-use walkthrough](tutorials/record-vscode.md) explains how to check results.

### Computer use on Linux and Windows

Computer use runs on macOS only today. A Windows version and an Ubuntu version are planned. On Linux, what is allowed depends on the **display session** you log in to: the part of the desktop that draws windows. Ubuntu offers two at the login screen, Wayland (the default) and Xorg, also called X11.

| Session | Read the screen | Press controls | Move the pointer and draw over other apps |
|---|---|---|---|
| X11 ("Ubuntu on Xorg") | Yes | Yes | Yes |
| Wayland (Ubuntu's default) | Yes | Yes, through accessibility only | No |
| No desktop (a server or SSH shell) | No | No | No |

To see what your machine allows:

1. **Terminal:** open a terminal inside your desktop session, not over SSH.
2. **Terminal:** run `agentx daemon status`. The daemon can be running or stopped.
3. Read the **Computer use** line. On a Mac it says `available (AgentX Helper)`. On Linux it names your session and what that session allows.

`agentx daemon status --json` gives the same answer under `computerUse`.

## Terminal interface

1. Install OpenCode (a terminal-based coding assistant) using its [official v2 instructions](https://opencode.ai/v2/docs).
2. **Terminal:** run `opencode --version`. AgentX's integration requires **v2 or newer**.
3. **Terminal:** start your daemon.
4. **Terminal:** run `agentx tui --agent support`.

**Ready when:** OpenCode opens with the AgentX agent selected. If OpenCode is missing or too old, AgentX uses its built-in TUI. `agentx tui --legacy` selects that fallback directly. See [TUI connection limits](dashboard/tui.md#connections-and-limits) before using an authenticated remote daemon.

## Two machines and A2A

A2A (agent-to-agent) is how an agent on one machine hands work to an agent on another. The connected machines form a **mesh**.

1. Install AgentX and configure a model on each machine that will run agents.
2. Install Tailscale using the [official setup guide](https://tailscale.com/docs/install), and join your private network (Tailscale calls it a *tailnet*).
3. Follow [AgentX's Tailscale guide](jobs/tailscale.md) to configure reachable addresses, pair peers, and load matching tokens.
4. **Terminal:** run `agentx mesh list`. Each peer shows `healthy`.
5. Send a small [task to the other machine](reference/a2a.md).

**Ready when:** the remote agent answers. Tailscale is one private-network option; it is not required for a single-machine setup. The separate standalone A2A server needs its own provider runtime and authentication; it does not automatically use a configured daemon agent.

## Channels and workflows

For Telegram, you need a Telegram account and bot token; follow [Connect Telegram](connect-telegram.md). Other channels need their own account, credentials, and event-delivery configuration; use [Channels](reference/channels.md) to choose a supported integration. Test one incoming message before scheduling work that depends on it.

For the workflow assistant, you need a configured agent and workflows turned on. **Terminal:**

```sh
agentx config set workflows.enabled true
```

Follow the command's reload/restart result, then use [Describe an automation](automations/describe-it.md). **Ready when:** the assistant returns a proposal and you can inspect it before applying or running it. A webhook or scheduled workflow also needs the corresponding channel or schedule configured.

## Recording a tutorial

Screen Studio is optional. For the Screen Studio example, install the app and follow its [recording guide](https://screen.studio/guide/starting-finishing-the-recording), including macOS capture permissions. Confirm that a playable clip was saved.

`agentx teach --record` uses macOS `screencapture` instead. It does not require Screen Studio. See [record a VS Code walkthrough](tutorials/record-vscode.md).

## Check it worked

- [ ] My chosen installation path works.
- [ ] My daemon is running and one agent answers a short message.
- [ ] I installed only the optional features I want.
- [ ] Each optional feature passes its own “Ready when” check.

There is no measured universal RAM or disk minimum for AgentX yet. Local speech models, several agents running at once, and kept recordings all change what you need.

## If something is wrong

- **`docker version` shows no server:** Docker Desktop isn't running. Start it and try again.
- **`node --version` is below `v22.19` or above `v26`:** install Node.js 22 from [nodejs.org](https://nodejs.org/en/download). AgentX doesn't run on other versions: every `agentx` command stops with `AgentX needs Node.js 22.19 or newer, up to 26`.
- **Installing reports a native compilation error:** install the [node-gyp platform prerequisites](https://github.com/nodejs/node-gyp#installation), then install again.
- **An app is missing from System Settings › Privacy & Security:** use the feature once so the app asks for access, then look again.
- **`ffmpeg was not found` during `agentx desktop install`:** finish the FFmpeg step under local Whisper, then run the install again.
- **Anything else:** run `agentx doctor` and follow [It's not answering](help/its-not-answering.md).

