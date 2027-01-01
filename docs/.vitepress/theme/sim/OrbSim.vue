<script setup lang="ts">
// The orb in the /try scene (#2664): the desktop app's own orb page
// (apps/desktop/resources/orb, copied by docs/.scripts/build-sim-orb.mjs) in a
// frame over the whole scene, as the app's own see-through window lies over the
// whole screen. orb/host.ts plays the app's side of it. The frame is cut to
// what the orb draws, so everything around it still takes the clicks.
import { onBeforeUnmount, onMounted, ref } from "vue"
import { createOrbHost, type OrbHost } from "./orb/host"
import type { OrbCmd, OrbSize, OrbState } from "./types"

const props = defineProps<{
  /** The docs site's home; the orb's page is at <base>try/orb/orb.html. */
  base: string
  instant?: boolean
  phone?: boolean
}>()
const emit = defineEmits<{ touched: []; note: [text: string] }>()

const frame = ref<HTMLIFrameElement | null>(null)
const shown = ref(false)
const size = ref<OrbSize>("orb")
const state = ref<OrbState>("idle")
const clip = ref("inset(100%)")
const full = ref(false)

// The bars of the scene, which the orb keeps clear of, as of the menu bar and the Dock.
const BARS = { computer: { top: 26, bottom: 64 }, phone: { top: 28, bottom: 0 } }
// What the orb draws, and the room its shadow takes: as a ball, and opened.
const PARTS = ["#shape", ".orb-wrap", "#frame", "#line", "#chip", ".mark"].join()
const ROOM = { ball: 16, open: 40 }

type OrbWindow = Window & { agentxElement?: (ask: { size: string }, by: string) => unknown }

let host: OrbHost | null = null
let ready: Promise<void> | null = null
let resized: ResizeObserver | null = null
let drawn: MutationObserver | null = null

/** The frame's page is loaded with the first step that needs it. */
function load(): Promise<void> {
  const el = frame.value
  if (ready || !el) return ready ?? Promise.resolve()
  host = createOrbHost({
    now: () => performance.now(),
    after: (ms, fn) => {
      const t = setTimeout(fn, ms)
      return () => clearTimeout(t)
    },
    soon: queueMicrotask.bind(window),
    pictureUrl: (name) => `picture-${name}.html`,
    touched: () => emit("touched"),
    note: (text) => emit("note", text),
    full: (on) => (full.value = on),
    element: (ask, by) => (el.contentWindow as OrbWindow).agentxElement?.(ask, by),
  })
  Object.assign(el, { orbHost: host }) // orb/sim-bridge.js reads it there
  ready = new Promise((done) => {
    el.addEventListener("load", () => {
      fit()
      const doc = el.contentDocument!
      drawn = new MutationObserver(cut)
      drawn.observe(doc.body, { attributes: true, childList: true, subtree: true })
      doc.addEventListener("transitionend", cut) // a button is seen only once it has faded in
      cut()
      done()
    }, { once: true })
  })
  el.src = `${props.base}try/orb/orb.html?room=1`
  return ready
}

function fit() {
  const el = frame.value
  if (el) host?.fit({ width: el.clientWidth, height: el.clientHeight, ...BARS[props.phone ? "phone" : "computer"] })
}

function cut() {
  const doc = frame.value?.contentDocument
  const view = doc?.defaultView
  if (!doc || !view) return
  let box: { l: number; t: number; r: number; b: number } | null = null
  for (const el of doc.querySelectorAll<HTMLElement>(PARTS)) {
    if (el.hidden) continue
    const look = view.getComputedStyle(el)
    if (look.visibility === "hidden" || Number(look.opacity) < 0.02) continue
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) continue
    box = box
      ? { l: Math.min(box.l, r.left), t: Math.min(box.t, r.top), r: Math.max(box.r, r.right), b: Math.max(box.b, r.bottom) }
      : { l: r.left, t: r.top, r: r.right, b: r.bottom }
  }
  if (!box) return void (clip.value = "inset(100%)")
  const room = box.b - box.t > 90 ? ROOM.open : ROOM.ball
  const edge = (px: number) => `${Math.max(0, Math.floor(px - room))}px`
  clip.value = `inset(${edge(box.t)} ${edge(view.innerWidth - box.r)} ${edge(view.innerHeight - box.b)} ${edge(box.l)})`
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, props.instant ? 0 : ms))

async function apply(cmd: OrbCmd) {
  await load()
  if (cmd.show !== undefined) shown.value = cmd.show
  if (cmd.state) state.value = cmd.state
  if (cmd.size) size.value = cmd.size
  const ms = host?.apply(cmd) ?? 0
  await sleep(ms + 300)
}

function reset() {
  shown.value = false
  size.value = "orb"
  state.value = "idle"
  host?.reset()
}

onMounted(() => {
  resized = new ResizeObserver(fit)
  if (frame.value) resized.observe(frame.value)
})
onBeforeUnmount(() => {
  resized?.disconnect()
  drawn?.disconnect()
  host?.reset()
})

defineExpose({ apply, reset, resume: () => host?.resume() })
</script>

<template>
  <iframe
    ref="frame"
    class="orb"
    :class="{ shown, phone, full }"
    :style="{ clipPath: clip }"
    title="The AgentX orb (simulated)"
    allow="microphone 'none'; camera 'none'"
    data-slot="orb-sim"
    :data-orb-size="size"
    :data-orb-state="state"
  />
</template>

<style scoped>
/* dark, as the orb's own page: a frame of another scheme gets a solid ground. */
.orb { position: absolute; inset: 0; z-index: 40; width: 100%; height: 100%; border: 0; background: none; color-scheme: dark; visibility: hidden }
.orb.shown { visibility: visible }
/* In full size it covers the Dock too, as the app's own. */
.orb.full { z-index: 41 }
/* A phone has its caption on a line of its own under the screen. */
.orb.phone { height: calc(100% - 44px) }
</style>
