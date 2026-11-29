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
