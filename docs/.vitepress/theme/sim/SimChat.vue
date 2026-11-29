<script setup lang="ts">
// The chat app window of the desktop simulator (#2664): a simulated
// Telegram, drawn in our own quiet style (no Telegram logo, colours or
// artwork), with "simulated" in its header. One pane at a time: the list of
// chats, or one open chat with a back arrow, the same on a computer and a
// phone. The scene (DesktopSim.vue) drives it through the exposed calls.
import { computed, nextTick, ref } from "vue"
import type { ChatSpot } from "./player"
import type { SimChat } from "./types"

const props = defineProps<{ instant?: boolean }>()

interface Msg { me: boolean; text: string; at: string }

const chats = ref<SimChat[]>([])
const msgs = ref<Record<string, Msg[]>>({})
const typing = ref<Record<string, boolean>>({})
const openId = ref<string | null>(null)
const draft = ref("")
const listEl = ref<HTMLElement | null>(null)
const startEl = ref<HTMLElement | null>(null)
const boxEl = ref<HTMLElement | null>(null)
const feedEl = ref<HTMLElement | null>(null)
const backEl = ref<HTMLElement | null>(null)

const open = computed(() => chats.value.find((c) => c.id === openId.value) ?? null)
const openMsgs = computed(() => (openId.value ? msgs.value[openId.value] ?? [] : []))
const showStart = computed(() => !!open.value?.bot && openMsgs.value.length === 0)

/** The scene's clock reads 09:41; messages follow it a minute at a time. */
let minute = 41
const clock = () => `09:${String(Math.min(59, minute++)).padStart(2, "0")}`
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, props.instant ? 0 : ms))
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("")
const last = (id: string) => {
  const m = msgs.value[id]
  return m?.length ? (m[m.length - 1]!.me ? "You: " : "") + m[m.length - 1]!.text.split("\n")[0] : chats.value.find((c) => c.id === id)?.line ?? ""
}

async function scrollDown() {
  await nextTick()
  const f = feedEl.value
  if (f) f.scrollTop = f.scrollHeight
}

function add(id: string, m: Msg) {
  msgs.value = { ...msgs.value, [id]: [...(msgs.value[id] ?? []), m] }
  if (id === openId.value) void scrollDown()
}

defineExpose({
  /** Puts these chats in the list (keeps the messages of known ones). */
  setChats(list: SimChat[]) {
    const known = new Set(chats.value.map((c) => c.id))
    chats.value = [...chats.value, ...list.filter((c) => !known.has(c.id))]
  },
  async select(id: string) {
    openId.value = id
    draft.value = ""
    await scrollDown()
    await wait(160)
  },
  /** Types into the open chat's box and sends. */
  async send(text: string, perCharMs: number) {
    const id = openId.value
    if (!id) throw new Error("no chat is open")
    if (perCharMs > 0 && !props.instant) {
      for (const ch of text) { draft.value += ch; await wait(perCharMs) }
      await wait(220)
    }
    draft.value = ""
    add(id, { me: true, text, at: clock() })
    await wait(200)
  },
  async receive(id: string, text: string, typingMs: number) {
    typing.value = { ...typing.value, [id]: true }
    if (id === openId.value) void scrollDown()
    await wait(typingMs)
    typing.value = { ...typing.value, [id]: false }
    add(id, { me: false, text, at: clock() })
    await wait(160)
  },
  /** The element a spot is on, or null when it is not shown. */
  el(spot: ChatSpot): Element | null {
    if (spot === "start") return showStart.value ? startEl.value : null
    if (spot === "composer") return open.value && !showStart.value ? boxEl.value : null
    // Another chat is open: the way to the list is its back arrow.
    if (open.value) return backEl.value
    return listEl.value?.querySelector(`[data-chat="${CSS.escape(spot.chat)}"]`) ?? null
  },
  /** Whether a chat is open (the list is hidden). */
  isOpen: () => !!open.value,
  /** Back to the list. */
  async back() { openId.value = null; draft.value = ""; await wait(220) },
  reset() {
    chats.value = []; msgs.value = {}; typing.value = {}; openId.value = null; draft.value = ""; minute = 41
  },
})
</script>

<template>
  <div class="schat" data-slot="sim-chat">
    <!-- the list -->
    <div v-if="!open" class="schat-pane">
      <header class="schat-head">
        <span class="schat-title">Chats</span>
        <span class="schat-sim">Telegram · simulated</span>
      </header>
      <ul ref="listEl" class="schat-list">
        <li v-for="c in chats" :key="c.id" :data-chat="c.id" class="schat-row">
          <span class="schat-face" aria-hidden="true">{{ initials(c.name) }}</span>
          <span class="schat-row-text">
            <span class="schat-row-name">{{ c.name }}</span>
            <span class="schat-row-line">{{ typing[c.id] ? "typing…" : last(c.id) }}</span>
          </span>
        </li>
      </ul>
    </div>

    <!-- one chat -->
    <div v-else class="schat-pane">
      <header class="schat-head">
        <span ref="backEl" class="schat-back-wrap"><svg class="schat-back" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg></span>
        <span class="schat-face sm" aria-hidden="true">{{ initials(open.name) }}</span>
        <span class="schat-who">
          <span class="schat-title">{{ open.name }}</span>
          <span class="schat-sub">{{ typing[open.id] ? "typing…" : open.bot ? "bot" : "online" }}</span>
        </span>
        <span class="schat-sim">simulated</span>
      </header>
      <div ref="feedEl" class="schat-feed">
        <p v-if="showStart" class="schat-empty">{{ open.line || "Send /start to begin." }}</p>
        <div v-for="(m, i) in openMsgs" :key="i" class="schat-msg" :class="{ me: m.me }">
          <p class="schat-bubble">{{ m.text }}<span class="schat-at">{{ m.at }}</span></p>
        </div>
        <div v-if="typing[open.id]" class="schat-msg"><p class="schat-bubble schat-dots" aria-label="typing"><i /><i /><i /></p></div>
      </div>
      <footer class="schat-foot">
        <span v-if="showStart" ref="startEl" class="schat-start">Start</span>
        <template v-else>
          <span ref="boxEl" class="schat-box" :class="{ empty: !draft }">{{ draft || "Message" }}</span>
          <span class="schat-send" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
          </span>
        </template>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.schat { position: absolute; inset: 0; display: flex; font-size: 13px; color: var(--vp-c-text-1); background: var(--vp-c-bg); }
.schat-pane { flex: 1; display: flex; flex-direction: column; min-width: 0; }
.schat-head {
  display: flex; align-items: center; gap: 8px; min-height: 48px; padding: 0 12px;
  border-bottom: 1px solid var(--vp-c-divider);
}
.schat-title { font-weight: 600; }
.schat-who { display: flex; flex: 1; flex-direction: column; min-width: 0; line-height: 1.25; }
.schat-who > span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.schat-sub { font-size: 11.5px; color: var(--vp-c-text-2); }
.schat-sim {
  margin-left: auto; padding: 1px 7px; border-radius: 999px; font-size: 11px; white-space: nowrap;
  color: var(--vp-c-text-2); border: 1px solid var(--vp-c-divider);
}
.schat-back-wrap { display: grid; place-items: center; width: 22px; height: 28px; margin-left: -4px; }
.schat-back { width: 18px; height: 18px; flex: none; fill: none; stroke: var(--vp-c-text-2); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.schat-face {
  display: grid; place-items: center; flex: none; width: 36px; height: 36px; border-radius: 50%;
  font-size: 12px; font-weight: 600; color: var(--vp-c-text-1);
  background: color-mix(in srgb, var(--vp-c-text-1) 9%, transparent);
}
.schat-face.sm { width: 28px; height: 28px; font-size: 11px; }
.schat-list { margin: 0; padding: 4px 0; list-style: none; overflow: hidden; }
.schat-row { display: flex; align-items: center; gap: 10px; padding: 8px 12px; }
.schat-row-text { display: flex; flex-direction: column; min-width: 0; line-height: 1.3; }
.schat-row-name { font-weight: 500; }
.schat-row-line { font-size: 12px; color: var(--vp-c-text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.schat-feed { flex: 1; min-height: 0; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 6px; scrollbar-width: none; }
.schat-empty { margin: auto; max-width: 80%; text-align: center; font-size: 12px; color: var(--vp-c-text-2); }
.schat-msg { display: flex; }
.schat-msg.me { justify-content: flex-end; }
.schat-bubble {
  margin: 0; max-width: 84%; padding: 6px 10px 5px; border-radius: 12px; line-height: 1.4;
  white-space: pre-wrap; overflow-wrap: anywhere;
  background: var(--vp-c-bg-soft); border: 1px solid var(--vp-c-divider);
}
.schat-msg.me .schat-bubble { background: var(--vp-c-text-1); color: var(--vp-c-bg); border-color: transparent; }
.schat-at { float: right; margin: 4px 0 0 8px; font-size: 10.5px; font-variant-numeric: tabular-nums; opacity: 0.55; }
.schat-dots { display: flex; gap: 3px; padding: 9px 11px; }
.schat-dots i { width: 5px; height: 5px; border-radius: 50%; background: var(--vp-c-text-2); animation: schat-dot 1s ease-in-out infinite; }
.schat-dots i:nth-child(2) { animation-delay: 0.15s; }
.schat-dots i:nth-child(3) { animation-delay: 0.3s; }
@keyframes schat-dot { 0%, 60%, 100% { opacity: 0.3; } 30% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .schat-dots i { animation: none; } }
.schat-foot { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-top: 1px solid var(--vp-c-divider); }
.schat-start {
  flex: 1; display: grid; place-items: center; height: 34px; border-radius: 8px; font-weight: 500;
  background: var(--vp-c-text-1); color: var(--vp-c-bg);
}
.schat-box {
  flex: 1; min-width: 0; height: 34px; padding: 0 12px; display: flex; align-items: center; border-radius: 8px;
  border: 1px solid var(--vp-c-divider); white-space: nowrap; overflow: hidden;
}
.schat-box.empty { color: var(--vp-c-text-3); }
.schat-send { display: grid; place-items: center; width: 34px; height: 34px; border-radius: 8px; background: var(--vp-c-text-1); }
.schat-send svg { width: 16px; height: 16px; fill: none; stroke: var(--vp-c-bg); stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
</style>
