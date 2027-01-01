<script setup lang="ts">
// The orb and Lumen's drawing in the /try scene (#2664). One shape: the ball,
// the words beside it and the drawing grow out of the ball, as in the app
// (apps/desktop/resources/orb). It only shows what a step tells it: nothing
// listens, speaks or sends. Words come one at a time, as a voice would say them.
import { computed, ref } from "vue"
import { pictureSvg, type OrbPicture } from "./orb-pictures"
import type { OrbSize, OrbState } from "./types"

const props = defineProps<{ instant?: boolean }>()

const shown = ref(false)
const size = ref<OrbSize>("orb")
const state = ref<OrbState>("idle")
const you = ref("")
const say = ref("")
const picture = ref<OrbPicture | "">("")

const svg = computed(() => (picture.value ? pictureSvg(picture.value) : ""))
const label = computed(() => ({ idle: "Talk to AgentX", listening: "Listening", thinking: "Thinking", speaking: "Speaking" })[state.value])

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, props.instant ? 0 : ms))

/** The words come a few at a time, so the eye can follow them. */
async function speak(text: string, perWordMs = 150) {
  say.value = ""
  for (const w of text.split(/\s+/).filter(Boolean)) {
    say.value += (say.value ? " " : "") + w
    await sleep(perWordMs)
  }
}

async function apply(cmd: { show?: boolean; size?: OrbSize; state?: OrbState; you?: string; say?: string; draw?: OrbPicture | "" }) {
  if (cmd.show !== undefined) shown.value = cmd.show
  if (cmd.state) state.value = cmd.state
  if (cmd.draw !== undefined) picture.value = cmd.draw
  if (cmd.you !== undefined) you.value = cmd.you
  if (cmd.size) size.value = cmd.size
  if (cmd.say !== undefined) await speak(cmd.say)
  await sleep(300)
}

function reset() {
  shown.value = false
  size.value = "orb"
  state.value = "idle"
  you.value = ""
  say.value = ""
  picture.value = ""
}

defineExpose({ apply, reset, el: () => document.querySelector<HTMLElement>("[data-slot=orb-sim]") })
</script>

<template>
  <div v-if="shown" class="orb" :class="[`is-${size}`, `st-${state}`, { instant }]" data-slot="orb-sim" :data-orb-size="size" :data-orb-state="state">
    <div class="orb-shape">
      <div v-if="svg && (size === 'picture' || size === 'full')" class="orb-pic" v-html="svg" />
      <p v-if="size !== 'orb'" class="orb-words" aria-live="polite">
        <span v-if="you" class="orb-you">{{ you }}</span>
        <span>{{ say }}</span>
      </p>
    </div>
    <button type="button" class="orb-ball" :aria-label="label" tabindex="-1"><span class="orb-core" /></button>
  </div>
</template>

<style scoped>
.orb { position: absolute; right: 22px; bottom: 86px; z-index: 40; width: 0; height: 0; pointer-events: none }
.orb-ball { position: absolute; right: 0; bottom: 0; width: 44px; height: 44px; margin: 0; padding: 0; border: 0; border-radius: 50%; background: #0e1220; box-shadow: 0 6px 20px #0006, 0 0 0 1px #ffffff26; pointer-events: auto }
.orb-core { position: absolute; inset: 7px; border-radius: 50%; background: radial-gradient(circle at 35% 30%, #9ecbff, #2563eb 70%); transition: transform .4s ease, filter .4s ease }
.st-listening .orb-core { animation: orb-pulse 1.4s ease-in-out infinite; filter: hue-rotate(-20deg) }
.st-thinking .orb-core { animation: orb-spin 1.6s linear infinite; background: conic-gradient(#2563eb, #9ecbff, #2563eb) }
.st-speaking .orb-core { animation: orb-pulse .8s ease-in-out infinite }
.orb-shape { position: absolute; right: -6px; bottom: -6px; overflow: hidden; display: flex; flex-direction: column; justify-content: flex-end; border-radius: 28px; background: rgb(14 18 32 / .92); color: #eaf3ff; box-shadow: 0 16px 40px #0005, 0 0 0 1px #ffffff1f; width: 56px; height: 56px; transition: width .45s cubic-bezier(.2, .8, .2, 1), height .45s cubic-bezier(.2, .8, .2, 1), border-radius .45s ease }
.is-words .orb-shape { width: 340px; height: 132px; border-radius: 22px }
.is-picture .orb-shape { width: 340px; height: 340px; border-radius: 22px }
.is-full .orb-shape { width: min(86cqw, 760px); height: min(80cqh, 560px); border-radius: 22px }
.orb-pic { flex: 1; min-height: 0 }
.orb-pic :deep(svg) { display: block; width: 100%; height: 100% }
.orb-words { margin: 0; padding: 10px 64px 12px 16px; font-size: 14px; line-height: 1.45; min-height: 64px }
.orb-you { display: block; margin-bottom: 3px; color: #a9b6cc; font-size: 12.5px }
.instant .orb-shape, .instant .orb-core { transition: none; animation: none }
@keyframes orb-pulse { 50% { transform: scale(.82) } }
@keyframes orb-spin { to { transform: rotate(360deg) } }
@media (prefers-reduced-motion: reduce) { .orb-shape, .orb-core { transition: none; animation: none } }
</style>
