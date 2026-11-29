<script setup lang="ts">
// "See AgentX on a desktop" (#2639): the simulated desktop with the real
// Hub in its AgentX window, on a fake backend. The examples are the files
// in ../sim/scenarios/ (how to add one: docs/.vitepress/theme/sim/README.md).
import { withBase } from "vitepress"
import DesktopSim from "../sim/DesktopSim.vue"
import { createAppBridge } from "../sim/bridge"
import type { Scenario } from "../sim/types"
import askAnAgent from "../sim/scenarios/ask-an-agent.json"
import sayYes from "../sim/scenarios/say-yes.json"
import aTeam from "../sim/scenarios/a-team.json"

const scenarios = [askAnAgent, sayYes, aTeam] as Scenario[]
</script>

<template>
  <DesktopSim :scenarios="scenarios" :app-src="withBase('/try/app/index.html')" :bridge-factory="(f: HTMLIFrameElement) => createAppBridge(f)" />
</template>
