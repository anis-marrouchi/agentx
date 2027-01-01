<script setup lang="ts">
// The desktop simulator's scene (#2639): a calm made-up desktop where a
// Terminal and the AgentX app window open and a scenario plays. The steps
// run in player.ts; the AgentX window is a real Hub build in an iframe,
// driven through an AppBridge made by `bridgeFactory`.
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue"
import DesktopWindow from "./DesktopWindow.vue"
import SimCursor from "./SimCursor.vue"
import SimTerminal from "./SimTerminal.vue"
import SimChat from "./SimChat.vue"
import SimFiles from "./SimFiles.vue"
import SimBrowser from "./SimBrowser.vue"
import OrbSim from "./OrbSim.vue"
import { NOTES } from "./orb/host"
import { createGate, runScenario, type AppOrigin, type RunResult, type SceneApi } from "./player"
import { createStubBridge } from "./stub-bridge"
import type { AppBridge, Form, Scenario, Win } from "./types"

const props = defineProps<{
  scenarios: Scenario[]
  /** The app's page, e.g. withBase('/try/app/index.html'). */
  appSrc: string
  /** Makes the bridge for the app iframe. Without it a stand-in is used. */
  bridgeFactory?: (iframe: HTMLIFrameElement) => AppBridge
  /** Recording mode (/try/record): no toolbar, the scene fills the browser
   *  window, nothing plays until play() is called. */
  record?: boolean
  /** The example that starts on its own, by id. Default: the first. */
  first?: string
  /** Phone or computer. Default: phone when the scene is 640 px wide or less. */
  form?: Form
}>()

type PlayState = "idle" | "playing" | "paused" | "done"

const root = ref<HTMLElement | null>(null)
const stage = ref<HTMLElement | null>(null)
const iframe = ref<HTMLIFrameElement | null>(null)
const appBody = ref<HTMLElement | null>(null)
const term = ref<InstanceType<typeof SimTerminal> | null>(null)
const chat = ref<InstanceType<typeof SimChat> | null>(null)
const orb = ref<InstanceType<typeof OrbSim> | null>(null)
const orbOn = ref(false)

const current = ref(0)
const state = ref<PlayState>("idle")
const step = ref(0)
const caption = ref("")
const termOpen = ref(false)
const termTitle = ref("Terminal")
const appRunning = ref(false)
/** The chat app window (a simulated Telegram, #2664). */
const chatOn = ref(false)
const chatTitle = ref("Telegram (simulated)")
const focused = ref<Win | null>(null)
const z = ref<Record<Win, number>>({ terminal: 1, app: 2, chat: 1, files: 1, browser: 1 })
const files = ref<InstanceType<typeof SimFiles> | null>(null)
const browser = ref<InstanceType<typeof SimBrowser> | null>(null)
const filesOpen = ref(false)
const browserOpen = ref(false)
// The docs site's home, for the Browser's docs tab: the app page sits at <base>try/app/index.html.
const docsSrc = computed(() => props.appSrc.replace(/try\/app\/index\.html$/, ""))
const cursor = ref({ x: 0, y: 0, pulse: 0, shown: false })
const reduced = ref(false)
const isDark = ref(false)
const fullscreen = ref(false)
const expanded = ref(false)
const body = ref({ w: 0, h: 0 })
/** The last example stopped on a missing target (data-sim-stopped). */
const stopped = ref(false)

const rootW = ref(0)

const scenario = computed(() => props.scenarios[current.value])
const big = computed(() => fullscreen.value || expanded.value)
const form = computed<Form>(() => props.form ?? (rootW.value && rootW.value <= 640 ? "phone" : "computer"))
const phone = computed(() => form.value === "phone")

// On a computer the Hub is drawn 1280 px wide and scaled into the window, so
// it always shows the full side menu (above 1180 px, src/hub/pages/ShellPage.tsx)
// and the examples' targets are on screen. On a phone it is drawn at the
// phone's own width, so the Hub shows its phone layout (menu in a sheet).
const APP_W = 1280
const iframeStyle = computed(() => {
  const { w, h } = body.value
  if (!w || phone.value) return { width: "100%", height: "100%" }
  const k = w / APP_W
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
  const others = (Object.keys(z.value) as Win[]).filter((w) => w !== win).map((w) => z.value[w])
  const top = Math.max(...others)
  if (z.value[win] <= top) z.value = { ...z.value, [win]: top + 1 }
}

/** An element's centre in scene px. */
function centre(el: Element) {
  const { r, x, y } = stagePoint(el)
  return { x: x + r.width / 2, y: y + r.height / 2 }
}

// --- Files and Browser (#2665): from a step, or a click on the dock ---
async function windowOpen(win: "files" | "browser", page?: string) {
  if (win === "files") { filesOpen.value = true; if (page) files.value?.choose(page) }
  else { browserOpen.value = true; if (page) browser.value?.show(page) }
  focus(win)
  await pause(200)
}
async function windowClose(win: "files" | "browser") {
  if (win === "files") filesOpen.value = false
  else browserOpen.value = false
  if (focused.value === win) focused.value = appRunning.value ? "app" : termOpen.value ? "terminal" : null
  await pause(140)
}
/** A dock tile: opens its window, or brings it to the front. */
function dockClick(win: Win) {
  if (win === "files" || win === "browser") { void windowOpen(win); return }
  if (win === "terminal") { termOpen.value = true; focus("terminal"); return }
  if (win === "chat") { if (chatOn.value) focus("chat"); return }
  if (appRunning.value) focus("app")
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
    focused.value = appRunning.value ? "app" : chatOn.value ? "chat" : null
    await pause(140)
  },
  async chatOpen(chats, title) {
    chatTitle.value = title || "Telegram (simulated)"
    chat.value?.setChats(chats)
    chatOn.value = true
    focus("chat")
    await pause(240)
  },
  async chatSelect(id) {
    const c = chat.value!
    // Another chat is open: the pointer is on its back arrow (chatPoint);
    // back to the list, then over to the chat.
    if (c.isOpen()) {
      await c.back()
      const row = c.el({ chat: id })
      if (row) { const p = centre(row); await scene.moveCursorTo(p.x, p.y); await scene.clickPulse() }
    }
    await c.select(id)
  },
  async chatSend(text, perCharMs) { focus("chat"); await chat.value!.send(text, perCharMs) },
  async chatReceive(id, text, typingMs) { await chat.value!.receive(id, text, typingMs) },
  chatPoint(spot) {
    const el = chat.value?.el(spot)
    return el ? centre(el) : null
  },
  async orb(cmd) {
    if (cmd.show !== undefined) orbOn.value = cmd.show
    await orb.value?.apply(cmd)
  },
  async appOpen() {
    appRunning.value = true
    focus("app")
    await pause(200)
  },
  focus,
  windowOpen,
  windowClose,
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
  chat.value?.reset()
  orb.value?.reset()
  orbOn.value = false
  termOpen.value = false
  chatOn.value = false
  appRunning.value = false
  filesOpen.value = false
  browserOpen.value = false
  focused.value = null
  caption.value = captionBefore = ""
  const s = stage.value?.getBoundingClientRect()
  cursor.value = { x: s ? s.width * 0.55 : 0, y: s ? s.height * 0.55 : 0, pulse: 0, shown: false }
}

// --- the orb is the visitor's (#2664): a press on it stops the example, and it
// answers as the app's does. Play goes on where the example stopped.
let captionBefore = ""
function orbTouched() {
  if (state.value !== "playing" || props.record) return
  gate.pause()
  state.value = "paused"
  captionBefore = caption.value
  caption.value = NOTES.paused
}
function resume() {
  orb.value?.resume()
  if (captionBefore) caption.value = captionBefore
  captionBefore = ""
  gate.resume()
  state.value = "playing"
}

/** Plays example `i` (or the one with this id); resolves when it ends. */
async function play(i: number | string = current.value): Promise<RunResult | "stopped"> {
  if (typeof i === "string") i = Math.max(0, props.scenarios.findIndex((s) => s.id === i))
  ac?.abort()
  gate.resume()
  resetScene()
  current.value = i
  step.value = 0
  stopped.value = false
  const s = props.scenarios[i]
  if (!s) return "stopped"
  const app = ensureBridge()
  const mine = (ac = new AbortController())
  state.value = "playing"
  try {
    const r = await runScenario(s, scene, app, { signal: mine.signal, gate: gate.wait, form: form.value, onStep: (n) => (step.value = n) })
    if (ac === mine && r === "done") state.value = "done"
    return r
  } catch (err) {
    if (ac !== mine) return "aborted"
    console.warn("[desktop sim] the example stopped:", err)
    caption.value = props.record ? "" : "This example stopped. Press Restart to run it again."
    state.value = "done"
    stopped.value = true
    return "stopped"
  }
}
defineExpose({ play })

function togglePlay() {
  if (state.value === "playing") { gate.pause(); state.value = "paused" }
  else if (state.value === "paused") resume()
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

  ro = new ResizeObserver((entries) => {
    for (const e of entries) {
      if (e.target === root.value) rootW.value = e.contentRect.width
      else body.value = { w: e.contentRect.width, h: e.contentRect.height }
    }
  })
  if (appBody.value) ro.observe(appBody.value)
  if (root.value) ro.observe(root.value)

  resetScene()
  if (props.record) return
  io = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return
    io?.disconnect(); io = null
    if (state.value === "idle") void play(props.first ?? 0)
  }, { threshold: 0.4 })
  if (stage.value) io.observe(stage.value)

  document.addEventListener("fullscreenchange", onFullscreenChange)
  window.addEventListener("keydown", onKey)
})

// Turning a phone or resizing across 640 px changes the screen: the example
// plays again from the start in the other layout.
watch(form, () => { if (state.value !== "idle" && !props.record) void play() })

onBeforeUnmount(() => {
  ac?.abort()
  io?.disconnect(); ro?.disconnect(); mo?.disconnect()
  mq?.removeEventListener("change", onMotion)
  document.removeEventListener("fullscreenchange", onFullscreenChange)
  window.removeEventListener("keydown", onKey)
  if (expanded.value) setExpanded(false)
})

const playLabel = computed(() => (state.value === "playing" ? "Pause" : state.value === "paused" ? "Resume" : "Play"))
const WIN_NAMES: Record<Win, string> = { app: "AgentX", terminal: "Terminal", chat: "Telegram", files: "Files", browser: "Browser" }
const topName = computed(() => (focused.value ? WIN_NAMES[focused.value] : ""))
</script>

<template>
  <div
    ref="root"
    class="dsim"
    :class="{ big, expanded, record, phone, 'is-dark': isDark }"
    :data-sim-state="state"
    :data-sim-form="form"
    :data-sim-stopped="stopped ? 'true' : null"
    :data-sim-step="step"
    :data-sim-scenario="scenario?.id"
    data-slot="desktop-sim"
  >
    <div v-if="!record" class="dsim-bar">
      <div v-if="scenarios.length > 1" class="dsim-picker" role="group" aria-label="Examples">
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

    <div ref="stage" class="dsim-stage" :class="{ 'app-on': appRunning, 'chat-on': chatOn, 'orb-on': orbOn, driving: state === 'playing' }">
      <div class="dsim-wall" aria-hidden="true" />

      <div v-if="phone" class="dsim-status" aria-hidden="true">
        <span class="dsim-status-time">9:41</span>
        <span class="dsim-status-icons">
          <svg viewBox="0 0 18 12"><rect x="0" y="8" width="3" height="4" rx="1" /><rect x="5" y="5.5" width="3" height="6.5" rx="1" /><rect x="10" y="3" width="3" height="9" rx="1" /><rect x="15" y="0" width="3" height="12" rx="1" /></svg>
          <svg viewBox="0 0 26 12"><rect x="0.5" y="0.5" width="22" height="11" rx="3" fill="none" stroke="currentColor" opacity="0.4" /><rect x="2.5" y="2.5" width="16" height="7" rx="1.5" /><rect x="24" y="4" width="1.6" height="4" rx="0.8" opacity="0.4" /></svg>
        </span>
      </div>
      <div v-else class="dsim-top">
        <span class="dsim-top-app">
          <svg class="dsim-mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 18 12 6l5.5 12M8.6 13.6h6.8" /></svg>
          <span v-if="topName">{{ topName }}</span>
        </span>
        <span class="dsim-clock">Mon 09:41</span>
      </div>

      <DesktopWindow class="dsim-term-win" :title="termTitle" :open="termOpen" :focused="focused === 'terminal'" :z="z.terminal" dark @focus="focus('terminal')">
        <SimTerminal ref="term" :instant="reduced" />
      </DesktopWindow>

      <DesktopWindow class="dsim-app-win" title="AgentX" :bare="phone" :open="appRunning" :focused="focused === 'app'" :z="z.app" @focus="focus('app')">
        <div ref="appBody" class="dsim-app-body" :class="{ driven: state === 'playing' }">
          <iframe ref="iframe" class="dsim-iframe" :style="iframeStyle" title="AgentX app (simulated)" />
        </div>
      </DesktopWindow>

      <DesktopWindow class="dsim-chat-win" :title="chatTitle" :bare="phone" :open="chatOn" :focused="focused === 'chat'" :z="z.chat" @focus="focus('chat')">
        <SimChat ref="chat" :instant="reduced" />
      </DesktopWindow>

      <DesktopWindow v-if="!phone" class="dsim-files-win" title="Files" :open="filesOpen" :focused="focused === 'files'" :z="z.files" closable @focus="focus('files')" @close="windowClose('files')">
        <SimFiles ref="files" />
      </DesktopWindow>

      <DesktopWindow v-if="!phone" class="dsim-web-win" title="Browser" :open="browserOpen" :focused="focused === 'browser'" :z="z.browser" closable @focus="focus('browser')" @close="windowClose('browser')">
        <SimBrowser ref="browser" :docs-src="docsSrc" />
      </DesktopWindow>

      <OrbSim ref="orb" :base="docsSrc" :instant="reduced" :phone="phone" @touched="orbTouched" @note="(t) => (caption = t)" />

      <div class="dsim-caption-wrap" aria-live="polite">
        <Transition name="dsim-cap" mode="out-in">
          <p v-if="caption" :key="caption" class="dsim-caption">{{ caption }}</p>
        </Transition>
      </div>

      <div v-if="!phone" class="dsim-dock" role="toolbar" aria-label="Dock">
        <button type="button" class="dsim-tile t-term" :class="{ on: termOpen }" title="Terminal" aria-label="Terminal" @click="dockClick('terminal')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 8 4 4-4 4M12 17h7" /></svg>
        </button>
        <button type="button" class="dsim-tile t-agentx" :class="{ on: appRunning }" title="AgentX" aria-label="AgentX" @click="dockClick('app')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 18 12 6l5.5 12M8.6 13.6h6.8" /></svg>
        </button>
        <button v-if="chatOn" type="button" class="dsim-tile t-chat on" title="Telegram (simulated)" aria-label="Telegram (simulated)" @click="dockClick('chat')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a8.5 8.5 0 0 1-12.4 7.6L3.5 21l1.4-4.8A8.5 8.5 0 1 1 21 12z" /></svg>
        </button>
        <button type="button" class="dsim-tile t-files" :class="{ on: filesOpen }" title="Files" aria-label="Files" @click="dockClick('files')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" /></svg>
        </button>
        <button type="button" class="dsim-tile t-web" :class="{ on: browserOpen }" title="Browser" aria-label="Browser" @click="dockClick('browser')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.4 3.6 5.2 3.6 8.5s-1.2 6.1-3.6 8.5c-2.4-2.4-3.6-5.2-3.6-8.5s1.2-6.1 3.6-8.5" /></svg>
        </button>
      </div>

      <SimCursor :x="cursor.x" :y="cursor.y" :pulse="cursor.pulse" :instant="reduced" :hidden="!cursor.shown" :touch="phone" />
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
/* The AgentX window opens maximised (#2639 review C1): it takes the whole
   desktop under the top bar and the dock slides away, so the Hub is drawn
   as large as the scene allows and can be read without Full screen. The
   caption moves to the top, clear of the app's message box. */
.dsim:not(.phone) .app-on .dsim-app-win { inset: 26px 0 0 0; width: auto; border-radius: 0; }
/* The chat app (#2664): a narrow window on the left; with the AgentX window
   open, the two share the desktop side by side, chat 30 %, Hub the rest. */
.dsim-chat-win { left: 3%; top: calc(26px + 3%); bottom: 106px; width: 30%; }
.dsim:not(.phone) .app-on.chat-on .dsim-chat-win { inset: 26px auto 0 0; width: 30%; border-radius: 0; }
.dsim:not(.phone) .app-on.chat-on .dsim-app-win { left: 30%; }
.dsim-dock { transition: transform 220ms ease-out, opacity 220ms ease-out; }
.dsim:not(.phone) .app-on.driving .dsim-dock { opacity: 0; transform: translate(-50%, 140%); pointer-events: none; }
/* Between examples the dock comes back under the app, so Files and Browser
   can be opened (#2665); while one plays the app has the whole desktop. */
.dsim:not(.phone) .app-on:not(.driving) .dsim-app-win { bottom: 64px; }
.dsim-files-win { left: 6%; top: calc(26px + 8%); bottom: 96px; width: 52%; }
.dsim-web-win { right: 5%; top: calc(26px + 5%); bottom: 90px; width: 62%; }
.dsim:not(.phone) .app-on .dsim-caption-wrap { top: 38px; bottom: auto; }
/* The orb opens from the lower corner: its words and buttons stay free. */
.dsim:not(.phone) .orb-on .dsim-caption-wrap { top: 38px; bottom: auto; }
/* Inline, the wide scene fits the browser window's height with its toolbar. */
.dsim:not(.big):not(.record):not(.phone) .dsim-stage { aspect-ratio: auto; height: min(calc(100cqw * 10 / 16), calc(100vh - 160px)); }
@media (prefers-reduced-motion: reduce) { .dsim-dock { transition: none; } }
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
  padding: 0;
  cursor: pointer;
  transition: transform 160ms cubic-bezier(0.23, 1, 0.32, 1);
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 9px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  border: 1px solid color-mix(in srgb, var(--vp-c-text-1) 10%, transparent);
}
.dsim-tile:hover { transform: translateY(-2px); }
.dsim-tile:active { transform: scale(0.96); }
.dsim-tile:focus-visible { outline: 2px solid var(--dsim-accent); outline-offset: 2px; }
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

/* recording (/try/record): the scene is the whole browser window */
.dsim.record { position: fixed; inset: 0; display: flex; margin: 0; border: 0; border-radius: 0; }
.dsim.record .dsim-stage { flex: 1; aspect-ratio: auto; min-height: 0; }

/* phone: the AgentX app takes the screen under a status bar, in the Hub's
   own phone layout; the caption has its own line under the app */
@container dsim (max-width: 640px) {
  .dsim-picker { flex: 1 1 100%; }
  .dsim-seg { flex: 1 1 auto; padding: 0 6px; font-size: 12px; }
}
.dsim.phone .dsim-stage { aspect-ratio: 9 / 18; max-height: 86vh; }
.dsim.phone.big .dsim-stage, .dsim.phone.record .dsim-stage { aspect-ratio: auto; max-height: none; }
.dsim.phone .dsim-wall { background: var(--vp-c-bg); }
.dsim.phone .dsim-term-win { display: none; }
.dsim.phone .dsim-app-win, .dsim.phone .dsim-chat-win { inset: 28px 0 44px 0; width: auto; }
.dsim-status {
  position: absolute;
  inset: 0 0 auto 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 28px;
  padding: 0 22px;
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--vp-c-text-1);
}
.dsim-status-icons { display: flex; gap: 6px; align-items: center; }
.dsim-status-icons svg { height: 11px; width: auto; fill: currentColor; }
.dsim.phone .dsim-caption-wrap {
  inset: auto 0 0 0;
  transform: none;
  width: auto;
  max-width: none;
  height: 44px;
  display: grid;
  place-items: center;
  padding: 0 12px;
  border-top: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-soft);
}
.dsim.phone .dsim-caption { font-size: 12px; padding: 0; background: none; box-shadow: none; color: var(--vp-c-text-1); backdrop-filter: none; }
.dsim.phone.is-dark .dsim-caption { background: none; color: var(--vp-c-text-1); }
</style>
