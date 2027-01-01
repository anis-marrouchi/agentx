---
title: Try AgentX in your browser
description: Watch AgentX on a desktop in this tab, then try a real Linux shell with a demo agentx command. Nothing to install.
aside: false
sidebar: false
---

# Try AgentX in your browser

Pick an example and watch. Press **Full screen** to see it large.

<ClientOnly>
  <TryDesktop />
</ClientOnly>

- **This is the real AgentX app.** The window shows the same Hub you get when you install AgentX. Only the agents' answers are made up, and nothing leaves your device.
- **The five examples:** ask an agent to fix a bug and watch the request run step by step until it is done, say yes before an agent publishes, two agents working on one request, connect Telegram, with a simulated Telegram window beside the Hub (the same steps as [Connect Telegram](/connect-telegram)), and talk to the orb and see Lumen draw the answer.
- **The orb is yours to try.** It is the desktop app's own orb: click it to talk, drag it, open the drawing, make it full size, shrink it and close it. With the keyboard, press Tab to reach it, Enter to talk and Escape to stop. The talk is simulated: no microphone is used, and nothing is recorded or sent. More in [Desktop app](/guides/desktop-app).
- **On a phone** the app shows its phone layout, as on your own phone.
- **Pause** stops after the step that is playing. **Restart** plays the example from the start.

To run AgentX on your own computer, see [Install](/install).

## For developers: a real Linux shell

Press **Start Linux**. A real Linux kernel ([unkernel](https://github.com/pithings/unkernel)) boots Alpine Linux in this tab, on your device. Then type `agentx demo`.

<ClientOnly>
  <TryShell />
</ClientOnly>

- **The replies are scripted.** No model and no key run on this page, and nothing leaves your device. The real AgentX uses the coding agent you already have.
- **What to type:** `agentx status`, `agentx ask "is CI green?"`, `agentx demo`, `agentx install`. Normal Linux commands work too (`uname -a`, `ls /`).
- **Browsers:** Chrome or Edge 137+, Firefox 153+, Safari 27+. It works best on a desktop.
- **No internet in the shell.** `apk add` needs a network proxy this page doesn't have.

## Check it worked

- The desktop example starts on its own when it comes into view. The caption says what is happening, and the AgentX window fills the desktop when it opens.
- In the shell, the status line says **Running in this tab**, and `agentx status` lists two agents, CX and Builder, with `model none (scripted demo replies)`.

## If something is wrong

- **The AgentX window stays empty**: press **Restart**. If it is still empty, reload the page.
- **"Could not start: … JSPI …"**: the browser is too old for the shell. Use Chrome or Edge 137+, Firefox 153+ or Safari 27+.
- **The shell stopped**: press **Start again**. Each start is a fresh system, and nothing is kept.
- **A command is missing**: the shell has no internet, so `apk add` can't install anything. Try the real AgentX with [Install](/install).
