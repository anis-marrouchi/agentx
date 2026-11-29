---
title: Try AgentX in your browser
description: A real Linux shell in this tab, with a demo agentx command. Nothing to install.
---

# Try AgentX in your browser

Press **Start Linux**. A real Linux kernel ([unkernel](https://github.com/pithings/unkernel)) boots Alpine Linux in this tab, on your device. Then type `agentx demo`.

<ClientOnly>
  <TryShell />
</ClientOnly>

- **The replies are scripted.** No model and no key run on this page, and nothing leaves your device. The real AgentX uses the coding agent you already have.
- **What to type:** `agentx status`, `agentx ask "is CI green?"`, `agentx demo`, `agentx install`. Normal Linux commands work too (`uname -a`, `ls /`).
- **Browsers:** Chrome or Edge 137+, Firefox 153+, Safari 27+. It works best on a desktop.
- **No internet in the shell.** `apk add` needs a network proxy this page doesn't have.

To run the real AgentX on your own machine, see [Install](/install).

## Check it worked

- The status line above the shell says **Running in this tab**.
- `agentx status` lists two agents, CX and Builder, and says `model none (scripted demo replies)`.

## If something is wrong

- **"Could not start: … JSPI …"**: the browser is too old. Use Chrome or Edge 137+, Firefox 153+ or Safari 27+.
- **The shell stopped**: press **Start again**. Each start is a fresh system, and nothing is kept.
- **A command is missing**: the shell has no internet, so `apk add` can't install anything. Try the real AgentX with [Install](/install).
