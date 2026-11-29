---
layout: false
title: AgentX simulator, recording mode
description: The desktop simulator alone, for recording clips. Open /try to watch it.
head:
  - - meta
    - name: robots
      content: noindex
search: false
---

<ClientOnly>
  <TryRecord />
</ClientOnly>

# Recording mode

The desktop simulator alone, for clips: `/try/record?example=<id>`. How to record one is in `docs/.vitepress/theme/sim/README.md`.

## Check it worked

- The scene fills the window and stays still until `window.simPlay()` runs, or plays at once with `&autoplay=1`.

## If something is wrong

- **Another example plays**: the id is not one of `ask-an-agent`, `say-yes`, `a-team`, so the first one plays.
- **The example stops early**: open the page without `autoplay`, run `window.simPlay()` in the browser console, and read the error it logs.
