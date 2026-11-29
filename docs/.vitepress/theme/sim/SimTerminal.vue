<script setup lang="ts">
// The simulated terminal's screen (#2639): a prompt, a command typed one
// character at a time, then its output line by line. Driven by DesktopSim.
import { nextTick, ref } from "vue"

const props = defineProps<{ prompt?: string; instant?: boolean }>()

interface Line { cmd: boolean; text: string }
const lines = ref<Line[]>([])
const typing = ref("")
const screen = ref<HTMLElement | null>(null)
let run = 0 // bumped by reset(), so an old typing loop stops

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const toEnd = () => nextTick(() => { const el = screen.value; if (el) el.scrollTop = el.scrollHeight })

async function type(text: string, output: string[], delayMs: number, perCharMs: number) {
  const me = ++run
  typing.value = ""
  if (props.instant) typing.value = text
  else for (const ch of text) {
    if (me !== run) return
    typing.value += ch
    await pause(perCharMs)
  }
  if (me !== run) return
  await pause(props.instant ? 0 : 180)
  if (me !== run) return
  lines.value.push({ cmd: true, text })
  typing.value = ""
  toEnd()
  for (const line of output) {
    await pause(delayMs)
    if (me !== run) return
    lines.value.push({ cmd: false, text: line })
    toEnd()
  }
}

function reset() { run++; lines.value = []; typing.value = "" }

defineExpose({ type, reset })
</script>

<template>
  <div ref="screen" class="sim-term" data-slot="sim-terminal">
    <div v-for="(l, i) in lines" :key="i" class="sim-term-line">
      <template v-if="l.cmd"><span class="sim-term-prompt">{{ prompt ?? "you@desktop ~ %" }}</span> {{ l.text }}</template>
      <template v-else>{{ l.text || " " }}</template>
    </div>
    <div class="sim-term-line">
      <span class="sim-term-prompt">{{ prompt ?? "you@desktop ~ %" }}</span> {{ typing }}<span class="sim-term-caret" aria-hidden="true" />
    </div>
  </div>
</template>

<style scoped>
.sim-term {
  position: absolute;
  inset: 0;
  overflow-y: auto;
  padding: 10px 12px;
  background: #131315;
  color: #e4e4e7;
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  line-height: 1.55;
  scrollbar-width: none;
}
.sim-term-line { white-space: pre-wrap; word-break: break-word; }
.sim-term-prompt { color: #8b8b94; }
.sim-term-caret {
  display: inline-block;
  width: 7px;
  height: 1.1em;
  margin-left: 1px;
  vertical-align: -2px;
  background: #d4d4d8;
  opacity: 0.8;
}
@container sim-stage (max-width: 640px) {
  .sim-term { font-size: 11px; padding: 8px 10px; }
}
</style>
