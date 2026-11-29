<script setup lang="ts">
// One live example on a docs page (#2664): the simulated desktop of /try
// playing only the example `example` (a file in ../sim/scenarios/), in the
// text column. On a phone-sized column it plays its phone layout.
//   <ClientOnly><DocDemo example="connect-telegram" /></ClientOnly>
import { computed } from "vue"
import { withBase } from "vitepress"
import DesktopSim from "../sim/DesktopSim.vue"
import { createAppBridge } from "../sim/bridge"
import { scenario } from "../sim/scenarios"

const props = defineProps<{ example: string }>()
const list = computed(() => [scenario(props.example)])
</script>

<template>
  <DesktopSim :scenarios="list" :app-src="withBase('/try/app/index.html')" :bridge-factory="(f: HTMLIFrameElement) => createAppBridge(f)" />
</template>
