<script setup lang="ts">
// The desktop simulator's scene (#2639): a calm made-up desktop where a
// Terminal and the AgentX app window open and a scenario plays. The steps
// run in player.ts; the AgentX window is a real Hub build in an iframe,
// driven through an AppBridge made by `bridgeFactory`.
import { computed, onBeforeUnmount, onMounted, ref } from "vue"
import DesktopWindow from "./DesktopWindow.vue"
import SimCursor from "./SimCursor.vue"
import SimTerminal from "./SimTerminal.vue"
import { createGate, runScenario, type AppOrigin, type SceneApi } from "./player"
import { createStubBridge } from "./stub-bridge"
import type { AppBridge, Scenario } from "./types"

const props = defineProps<{
  scenarios: Scenario[]
  /** The app's page, e.g. withBase('/try/app/index.html'). */
  appSrc: string
  /** Makes the bridge for the app iframe. Without it a stand-in is used. */
  bridgeFactory?: (iframe: HTMLIFrameElement) => AppBridge
}>()

type Win = "terminal" | "app"
type PlayState = "idle" | "playing" | "paused" | "done"

const root = ref<HTMLElement | null>(null)
const stage = ref<HTMLElement | null>(null)
const iframe = ref<HTMLIFrameElement | null>(null)
const appBody = ref<HTMLElement | null>(null)
const term = ref<InstanceType<typeof SimTerminal> | null>(null)

const current = ref(0)
const state = ref<PlayState>("idle")
const step = ref(0)
const caption = ref("")
const termOpen = ref(false)
const termTitle = ref("Terminal")
const appRunning = ref(false)
const focused = ref<Win | null>(null)
const z = ref<Record<Win, number>>({ terminal: 1, app: 2 })
const cursor = ref({ x: 0, y: 0, pulse: 0, shown: false })
const reduced = ref(false)
const isDark = ref(false)
const fullscreen = ref(false)
const expanded = ref(false)
const body = ref({ w: 0, h: 0 })

const scenario = computed(() => props.scenarios[current.value])
const big = computed(() => fullscreen.value || expanded.value)

// The Hub is always drawn 1280 px wide and scaled into the window, so every
// size shows the computer layout with the full side menu (above 1180 px,
// src/hub/pages/ShellPage.tsx) and the examples' targets are on screen.
// The phone's own layout is phase 2 (#2639).
const APP_W = 1280
const appScale = computed(() => {
  const { w } = body.value
  return w ? w / APP_W : 1
})
const iframeStyle = computed(() => {
  const k = appScale.value
  const { w, h } = body.value
  if (!w) return { width: "100%", height: "100%" }
  return { width: `${APP_W}px`, height: `${h / k}px`, transform: `scale(${k})` }
})

// --- the bridge, made once the scene is first needed ---
let bridge: AppBridge | null = null
function ensureBridge(): AppBridge {
  if (bridge) return bridge
  const el = iframe.value!
  el.src = props.appSrc
  bridge = (props.bridgeFactory ?? createStubBridge)(el)
  bridge.theme(isDark.value)
  return bridge
}

// --- the scene the player drives ---
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, reduced.value ? 0 : ms))

function focus(win: Win) {
  focused.value = win
  const top = Math.max(z.value.terminal, z.value.app)
  if (z.value[win] !== top || z.value.terminal === z.value.app) z.value = { ...z.value, [win]: top + 1 }
}

function stagePoint(el: Element) {
  const s = stage.value!.getBoundingClientRect()
  const r = el.getBoundingClientRect()
  return { r, x: r.left - s.left, y: r.top - s.top }
}

const scene: SceneApi = {
  caption(text) { caption.value = text },
  async terminalOpen(title) {
    termTitle.value = title || "Terminal"
    termOpen.value = true
    focus("terminal")
    await pause(200)
  },
  async terminalType(text, output, delayMs, perCharMs) {
    if (!termOpen.value) await scene.terminalOpen()
    focus("terminal")
    await term.value?.type(text, output, delayMs, perCharMs)
  },
  async terminalClose() {
    termOpen.value = false
    focused.value = appRunning.value ? "app" : null
    await pause(140)
  },
  async appOpen() {
    appRunning.value = true
    focus("app")
    await pause(200)
  },
  focus,
  async moveCursorTo(x, y) {
    cursor.value = { ...cursor.value, x, y, shown: true }
    await pause(460)
  },
  async clickPulse() {
    cursor.value = { ...cursor.value, pulse: cursor.value.pulse + 1 }
    await pause(160)
  },
  appOrigin(): AppOrigin {
    const el = iframe.value!
    const { r, x, y } = stagePoint(el)
    return { x, y, scale: el.offsetWidth ? r.width / el.offsetWidth : 1 }
  },
}

// --- playing ---
const gate = createGate()
let ac: AbortController | null = null

function resetScene() {
  term.value?.reset()
  termOpen.value = false
  appRunning.value = false
  focused.value = null
  caption.value = ""
  const s = stage.value?.getBoundingClientRect()
  cursor.value = { x: s ? s.width * 0.55 : 0, y: s ? s.height * 0.55 : 0, pulse: 0, shown: false }
}

async function play(i = current.value) {
  ac?.abort()
  gate.resume()
  resetScene()
  current.value = i
  step.value = 0
  const s = props.scenarios[i]
  if (!s) return
  const app = ensureBridge()
  const mine = (ac = new AbortController())
  state.value = "playing"
  try {
    const r = await runScenario(s, scene, app, { signal: mine.signal, gate: gate.wait, onStep: (n) => (step.value = n) })
    if (ac === mine && r === "done") state.value = "done"
  } catch (err) {
    if (ac !== mine) return
    console.warn("[desktop sim] the example stopped:", err)
    caption.value = "This example stopped. Press Restart to run it again."
    state.value = "done"
  }
}

function togglePlay() {
  if (state.value === "playing") { gate.pause(); state.value = "paused" }
  else if (state.value === "paused") { gate.resume(); state.value = "playing" }
  else play()
}

// --- full screen: the real API, or a page-filling mode where it is missing (iOS) ---
async function toggleFullscreen() {
  if (fullscreen.value) { await document.exitFullscreen?.(); return }
  if (expanded.value) { setExpanded(false); return }
  const el = root.value!
  if (document.fullscreenEnabled && el.requestFullscreen) {
    try { await el.requestFullscreen(); return } catch { /* fall through */ }
  }
  setExpanded(true)
}
function setExpanded(on: boolean) {
  expanded.value = on
  document.documentElement.style.overflow = on ? "hidden" : ""
}
const onFullscreenChange = () => { fullscreen.value = document.fullscreenElement === root.value }
const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && expanded.value) setExpanded(false) }

// --- wiring ---
let io: IntersectionObserver | null = null
let ro: ResizeObserver | null = null
let mo: MutationObserver | null = null
let mq: MediaQueryList | null = null
const onMotion = () => { reduced.value = !!mq?.matches }

onMounted(() => {
  mq = window.matchMedia("(prefers-reduced-motion: reduce)")
  onMotion()
  mq.addEventListener("change", onMotion)

  isDark.value = document.documentElement.classList.contains("dark")
  mo = new MutationObserver(() => {
    const d = document.documentElement.classList.contains("dark")
    if (d !== isDark.value) { isDark.value = d; bridge?.theme(d) }
  })
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })

  ro = new ResizeObserver(([e]) => { body.value = { w: e.contentRect.width, h: e.contentRect.height } })
  if (appBody.value) ro.observe(appBody.value)

  resetScene()
  io = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return
    io?.disconnect(); io = null
    if (state.value === "idle") play(0)
  }, { threshold: 0.4 })
  if (stage.value) io.observe(stage.value)

  document.addEventListener("fullscreenchange", onFullscreenChange)
  window.addEventListener("keydown", onKey)
})

onBeforeUnmount(() => {
  ac?.abort()
  io?.disconnect(); ro?.disconnect(); mo?.disconnect()
  mq?.removeEventListener("change", onMotion)
  document.removeEventListener("fullscreenchange", onFullscreenChange)
  window.removeEventListener("keydown", onKey)
  if (expanded.value) setExpanded(false)
})

const playLabel = computed(() => (state.value === "playing" ? "Pause" : state.value === "paused" ? "Resume" : "Play"))
const topName = computed(() => (focused.value === "app" ? "AgentX" : focused.value === "terminal" ? "Terminal" : ""))
</script>

<template>
  <div
    ref="root"
    class="dsim"
    :class="{ big, expanded, 'is-dark': isDark }"
    :data-sim-state="state"
    :data-sim-step="step"
    :data-sim-scenario="scenario?.id"
    data-slot="desktop-sim"
  >
    <div class="dsim-bar">
      <div class="dsim-picker" role="group" aria-label="Examples">
        <button
          v-for="(s, i) in scenarios"
          :key="s.id"
          type="button"
          class="dsim-seg"
          :aria-pressed="i === current"
          @click="play(i)"
        >{{ s.title }}</button>
      </div>
      <div class="dsim-actions">
        <button type="button" class="dsim-btn" :aria-label="playLabel" :title="playLabel" @click="togglePlay">
          <svg v-if="state === 'playing'" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5.5v13l11-6.5z" /></svg>
        </button>
        <button type="button" class="dsim-btn" aria-label="Restart" title="Restart" @click="play()">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /></svg>
        </button>
        <button type="button" class="dsim-btn dsim-fs" :aria-label="big ? 'Exit full screen' : 'Full screen'" @click="toggleFullscreen">
          <svg v-if="big" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" /></svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" /></svg>
          <span>{{ big ? "Exit full screen" : "Full screen" }}</span>
        </button>
      </div>
      <p v-if="scenario" class="dsim-blurb">{{ scenario.blurb }}</p>
    </div>

    <div ref="stage" class="dsim-stage" :class="{ 'app-on': appRunning }">
      <div class="dsim-wall" aria-hidden="true" />

      <div class="dsim-top">
        <span class="dsim-top-app">
          <svg class="dsim-mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 18 12 6l5.5 12M8.6 13.6h6.8" /></svg>
          <span v-if="topName">{{ topName }}</span>
        </span>
        <span class="dsim-clock">Mon 09:41</span>
      </div>

      <DesktopWindow class="dsim-term-win" :title="termTitle" :open="termOpen" :focused="focused === 'terminal'" :z="z.terminal" dark @focus="focus('terminal')">
        <SimTerminal ref="term" :instant="reduced" />
      </DesktopWindow>

      <DesktopWindow class="dsim-app-win" title="AgentX" :open="appRunning" :focused="focused === 'app'" :z="z.app" @focus="focus('app')">
        <div ref="appBody" class="dsim-app-body" :class="{ driven: state === 'playing' }">
          <iframe ref="iframe" class="dsim-iframe" :style="iframeStyle" title="AgentX app (simulated)" />
        </div>
      </DesktopWindow>

      <div class="dsim-caption-wrap" aria-live="polite">
        <Transition name="dsim-cap" mode="out-in">
          <p v-if="caption" :key="caption" class="dsim-caption">{{ caption }}</p>
        </Transition>
      </div>

      <div class="dsim-dock" aria-hidden="true">
        <span class="dsim-tile t-term" :class="{ on: termOpen }" title="Terminal">
          <svg viewBox="0 0 24 24"><path d="m5 8 4 4-4 4M12 17h7" /></svg>
        </span>
        <span class="dsim-tile t-agentx" :class="{ on: appRunning }" title="AgentX">
          <svg viewBox="0 0 24 24"><path d="M6.5 18 12 6l5.5 12M8.6 13.6h6.8" /></svg>
        </span>
        <span class="dsim-tile t-files" title="Files">
          <svg viewBox="0 0 24 24"><path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" /></svg>
        </span>
        <span class="dsim-tile t-web" title="Browser">
          <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.4 3.6 5.2 3.6 8.5s-1.2 6.1-3.6 8.5c-2.4-2.4-3.6-5.2-3.6-8.5s1.2-6.1 3.6-8.5" /></svg>
        </span>
      </div>

      <SimCursor :x="cursor.x" :y="cursor.y" :pulse="cursor.pulse" :instant="reduced" :hidden="!cursor.shown" />
    </div>
  </div>
</template>

<style scoped>
.dsim {
  --dsim-accent: #2563eb;
  container: dsim / inline-size;
  margin: 16px 0;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  overflow: hidden;
  background: var(--vp-c-bg);
}
.dsim.is-dark { --dsim-accent: #3b82f6; }

/* --- toolbar --- */
.dsim-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-soft);
}
.dsim-picker {
  display: flex;
  min-width: 0;
  padding: 2px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--vp-c-text-1) 6%, transparent);
  overflow-x: auto;
  scrollbar-width: none;
}
.dsim-seg {
  flex: none;
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 500;
  color: var(--vp-c-text-2);
  white-space: nowrap;
  transition: background-color 150ms ease-out, color 150ms ease-out;
}
.dsim-seg[aria-pressed="true"] {
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.08), 0 0 0 1px var(--vp-c-divider);
}
@media (hover: hover) { .dsim-seg:hover { color: var(--vp-c-text-1); } }
.dsim-actions { display: flex; gap: 4px; margin-left: auto; }
.dsim-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 32px;
  height: 32px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 500;
  color: var(--vp-c-text-1);
  transition: background-color 150ms ease-out;
}
@media (hover: hover) { .dsim-btn:hover { background: color-mix(in srgb, var(--vp-c-text-1) 8%, transparent); } }
.dsim-fs { border: 1px solid var(--vp-c-divider); background: var(--vp-c-bg); }
.dsim-btn svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.dsim-btn svg rect, .dsim-btn svg path[d^="M7 5.5"] { fill: currentColor; stroke: none; }
.dsim-seg:focus-visible, .dsim-btn:focus-visible { outline: 2px solid var(--dsim-accent); outline-offset: 1px; }
.dsim-blurb {
  flex-basis: 100%;
  margin: 0;
  padding: 0 2px;
  font-size: 13px;
  line-height: 1.4;
  color: var(--vp-c-text-2);
}

/* --- stage --- */
.dsim-stage {
  position: relative;
  aspect-ratio: 16 / 10;
  overflow: hidden;
  isolation: isolate;
  font-family: var(--vp-font-family-base);
  user-select: none;
}
.dsim-wall {
  position: absolute;
  inset: 0;
  z-index: -1;
  background:
    radial-gradient(120% 90% at 12% 8%, #eef0f4 0%, transparent 55%),
    radial-gradient(90% 80% at 88% 92%, #dfe4ec 0%, transparent 60%),
    radial-gradient(60% 50% at 70% 30%, rgb(37 99 235 / 0.06) 0%, transparent 70%),
    linear-gradient(160deg, #f4f5f7 0%, #e6e8ec 100%);
}
.dsim.is-dark .dsim-wall {
  background:
    radial-gradient(120% 90% at 12% 8%, #23252b 0%, transparent 55%),
    radial-gradient(90% 80% at 88% 92%, #16171b 0%, transparent 60%),
    radial-gradient(60% 50% at 70% 30%, rgb(59 130 246 / 0.08) 0%, transparent 70%),
    linear-gradient(160deg, #1b1c20 0%, #101114 100%);
}

.dsim-top {
  position: absolute;
  inset: 0 0 auto 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 26px;
  padding: 0 12px;
  font-size: 12px;
  font-weight: 500;
  color: var(--vp-c-text-1);
  background: color-mix(in srgb, var(--vp-c-bg) 55%, transparent);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid color-mix(in srgb, var(--vp-c-text-1) 6%, transparent);
}
.dsim-top-app { display: flex; align-items: center; gap: 8px; }
.dsim-mark { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; }
.dsim-clock { font-variant-numeric: tabular-nums; color: var(--vp-c-text-2); }

/* windows: the terminal lower-left, the app large and to the right */
/* both end above the caption line and the dock (106px) */
.dsim-term-win { left: 3%; top: calc(26px + 26%); bottom: 106px; width: 40%; }
.dsim-app-win { right: 3%; top: calc(26px + 3%); bottom: 106px; width: 74%; }
.dsim-app-body { position: absolute; inset: 0; overflow: hidden; background: var(--vp-c-bg); }
.dsim-app-body.driven { pointer-events: none; }
.dsim-iframe { display: block; border: 0; transform-origin: 0 0; background: var(--vp-c-bg); }

/* caption */
.dsim-caption-wrap {
  position: absolute;
  left: 50%;
  bottom: 74px;
  z-index: 45;
  transform: translateX(-50%);
  width: max-content;
  max-width: 86%;
  pointer-events: none;
}
.dsim-caption {
  margin: 0;
  padding: 6px 14px;
  border-radius: 999px;
  font-size: 13px;
  line-height: 1.4;
  text-align: center;
  color: #fafafa;
  background: rgb(24 24 27 / 0.86);
  box-shadow: 0 6px 20px -6px rgb(0 0 0 / 0.35);
  backdrop-filter: blur(8px);
}
.dsim.is-dark .dsim-caption { background: rgb(250 250 250 / 0.92); color: #18181b; }
.dsim-cap-enter-active, .dsim-cap-leave-active { transition: opacity 150ms ease-out; }
.dsim-cap-enter-from, .dsim-cap-leave-to { opacity: 0; }

/* dock */
.dsim-dock {
  position: absolute;
  left: 50%;
  bottom: 10px;
  z-index: 40;
  transform: translateX(-50%);
  display: flex;
  gap: 8px;
  padding: 6px 8px 8px;
  border-radius: 14px;
  background: color-mix(in srgb, var(--vp-c-bg) 60%, transparent);
  border: 1px solid color-mix(in srgb, var(--vp-c-text-1) 8%, transparent);
  backdrop-filter: blur(14px);
  box-shadow: 0 8px 24px -10px rgb(0 0 0 / 0.25);
}
.dsim-tile {
  position: relative;
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 9px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  border: 1px solid color-mix(in srgb, var(--vp-c-text-1) 10%, transparent);
}
.dsim-tile svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.dsim-tile.t-term { background: #18181b; color: #e4e4e7; border-color: #27272a; }
.dsim-tile.t-agentx { background: var(--dsim-accent); color: #fff; border-color: transparent; }
.dsim-tile.t-agentx svg { stroke-width: 2.4; }
.dsim-tile.on::after {
  content: "";
  position: absolute;
  bottom: -6px;
  left: 50%;
  width: 4px;
  height: 4px;
  margin-left: -2px;
  border-radius: 50%;
  background: var(--vp-c-text-1);
}

/* full screen (API) and expanded (fallback): the scene fills the screen */
.dsim.big { display: flex; flex-direction: column; margin: 0; border-radius: 0; border: 0; }
.dsim:fullscreen { width: 100vw; height: 100vh; }
.dsim.expanded { position: fixed; inset: 0; z-index: 200; height: 100dvh; }
.dsim.big .dsim-stage { flex: 1; aspect-ratio: auto; min-height: 0; }

/* phone width: windows stack, the app takes the whole desktop */
@container dsim (max-width: 640px) {
  .dsim-picker { flex: 1 1 100%; }
  .dsim-seg { flex: 1 1 auto; padding: 0 6px; font-size: 12px; }
  .dsim-stage { aspect-ratio: 3 / 4; }
  .dsim-term-win { left: 8px; right: 8px; width: auto; top: 34px; bottom: auto; height: 46%; }
  .dsim-app-win { left: 8px; right: 8px; width: auto; top: 34px; bottom: 66px; height: auto; }
  /* the caption sits over the window's title bar, clear of the app's composer */
  .dsim-caption-wrap { top: 32px; bottom: auto; max-width: 92%; }
  .dsim-caption { font-size: 12px; padding: 4px 12px; border-radius: 12px; }
  .dsim-tile { width: 34px; height: 34px; }
}
</style>
