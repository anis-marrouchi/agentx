<script setup lang="ts">
// Recording mode of the desktop simulator (#2639 phase 2), for AgentX Studio
// clips and screenshots: /try/record?example=<id>[&form=phone|computer]
// [&theme=light|dark][&autoplay=1]. No toolbar, no docs page around it; the
// scene fills the browser window, so the window size is the clip size
// (1280x720 at 1.5x = 1920x1080, 390x844 at 3x = a phone). Nothing plays until
// window.simPlay() is called (it resolves "done" when the example ends), or at
// once with autoplay=1. docs/.scripts/record-sim.mjs records it to an MP4.
import { onMounted, ref } from "vue"
import { withBase } from "vitepress"
import DesktopSim from "../sim/DesktopSim.vue"
import { createAppBridge } from "../sim/bridge"
import type { Form, Scenario } from "../sim/types"
import { scenarios } from "../sim/scenarios"

declare global { interface Window { simPlay?: () => Promise<string> } }

const q = typeof location === "undefined" ? new URLSearchParams() : new URLSearchParams(location.search)
const example = q.get("example") || scenarios[0].id
const formQ = q.get("form")
const form: Form | undefined = formQ === "phone" || formQ === "computer" ? formQ : undefined
const dark = q.get("theme") === "dark"
const sim = ref<InstanceType<typeof DesktopSim> | null>(null)
const list = scenarios as Scenario[]

onMounted(() => {
  document.documentElement.classList.toggle("dark", dark)
  window.simPlay = async () => String(await sim.value!.play(example))
  if (q.get("autoplay") === "1") setTimeout(() => void window.simPlay?.(), 600)
})
</script>

<template>
  <DesktopSim
    ref="sim"
    record
    :form="form"
    :scenarios="list"
    :app-src="withBase('/try/app/index.html')"
    :bridge-factory="(f: HTMLIFrameElement) => createAppBridge(f, () => dark)"
  />
</template>
