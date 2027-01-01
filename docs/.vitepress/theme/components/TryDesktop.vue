<script setup lang="ts">
// "See AgentX on a desktop" (#2639): the simulated desktop with the real
// Hub in its AgentX window, on a fake backend. The examples are the files
// in ../sim/scenarios/ (how to add one: docs/.vitepress/theme/sim/README.md).
// Recording mode for clips is TryRecord.vue (/try/record).
import { withBase } from "vitepress"
import DesktopSim from "../sim/DesktopSim.vue"
import { createAppBridge } from "../sim/bridge"
import { scenarios } from "../sim/scenarios"

// /try?example=talk-to-lumen starts with that example.
const first = new URLSearchParams(location.search).get("example") ?? undefined
</script>

<template>
  <div class="try-wide">
    <DesktopSim :scenarios="scenarios" :first="first" :app-src="withBase('/try/app/index.html')" :bridge-factory="(f: HTMLIFrameElement) => createAppBridge(f)" />
  </div>
</template>

<style scoped>
/* The scene is wider than the text column (#2639 review C1): up to 1240 px,
   centred on the page, so the maximised AgentX window draws the Hub near
   its real size inline. Under 1000 px it is the column's width again. A
   margin, not a transform: a transform would trap the scene's fixed
   "expanded" fallback inside this box. */
@media (min-width: 1000px) {
  .try-wide { width: min(1240px, calc(100vw - 64px)); margin-left: calc(50% - min(620px, 50vw - 32px)); }
}
</style>
