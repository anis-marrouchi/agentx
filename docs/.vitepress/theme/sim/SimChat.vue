<script setup lang="ts">
// The chat app window of the desktop simulator (#2664): a simulated
// Telegram that looks like the real app, so people know it at a glance
// (light theme: chat list with round colour avatars, a header with "bot"
// under a bot's name, the patterned green wallpaper, white and light-green
// bubbles with time and ticks, the input bar with Menu, paperclip and send).
// All drawn here in HTML/CSS: no Telegram logo, image or font. "simulated"
// stays in its header. One pane at a time: the list of chats, or one open
// chat with a back arrow, the same on a computer and a phone. The scene
// (DesktopSim.vue) drives it through the exposed calls.
import { computed, nextTick, ref } from "vue"
import { chatHue, chatParts } from "./chat-text"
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
const lastMsg = (id: string) => msgs.value[id]?.at(-1)
const last = (id: string) => {
  const m = lastMsg(id)
  return m ? (m.me ? "You: " : "") + m.text.split("\n")[0] : chats.value.find((c) => c.id === id)?.line ?? ""
}
const hue = chatHue
const parts = chatParts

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
  <div class="tg" data-slot="sim-chat">
    <!-- the list -->
    <div v-if="!open" class="tg-pane tg-list-pane">
      <header class="tg-head">
        <svg class="tg-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
        <span class="tg-title">Telegram</span>
        <span class="tg-sim">simulated</span>
        <svg class="tg-ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></svg>
      </header>
      <ul ref="listEl" class="tg-list">
        <li v-for="c in chats" :key="c.id" :data-chat="c.id" class="tg-row">
          <span class="tg-face" :class="hue(c.id)" aria-hidden="true">{{ initials(c.name) }}</span>
          <span class="tg-row-text">
            <span class="tg-row-top">
              <span class="tg-row-name">{{ c.name }}</span>
              <span v-if="lastMsg(c.id)?.me" class="tg-ticks sm" aria-hidden="true"><svg viewBox="0 0 18 12"><path d="m1 6.5 3.2 3.2L10 3.8M7.4 9.2l.5.5L13.8 3.8" /></svg></span>
              <span class="tg-row-at">{{ lastMsg(c.id)?.at ?? "" }}</span>
            </span>
            <span class="tg-row-line" :class="{ typing: typing[c.id] }">{{ typing[c.id] ? "typing…" : last(c.id) }}</span>
          </span>
        </li>
      </ul>
    </div>

    <!-- one chat -->
    <div v-else class="tg-pane">
      <header class="tg-head">
        <span ref="backEl" class="tg-back"><svg class="tg-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5m6-6-6 6 6 6" /></svg></span>
        <span class="tg-face sm" :class="hue(open.id)" aria-hidden="true">{{ initials(open.name) }}</span>
        <span class="tg-who">
          <span class="tg-name">{{ open.name }}</span>
          <span class="tg-sub" :class="{ typing: typing[open.id] }">{{ typing[open.id] ? "typing…" : open.bot ? "bot" : "online" }}</span>
        </span>
        <span class="tg-sim">simulated</span>
        <svg class="tg-ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5.5" r="1.3" /><circle cx="12" cy="12" r="1.3" /><circle cx="12" cy="18.5" r="1.3" /></svg>
      </header>
      <div ref="feedEl" class="tg-feed">
        <div v-if="showStart" class="tg-intro">
          <b>What can this bot do?</b>
          <span>{{ open.line || "Send /start to begin." }}</span>
        </div>
        <span v-else class="tg-day">Today</span>
        <div v-for="(m, i) in openMsgs" :key="i" class="tg-msg" :class="{ me: m.me, tail: openMsgs[i + 1]?.me !== m.me }">
          <p class="tg-bubble"><template v-for="(p, j) in parts(m.text)" :key="j"><span v-if="p.link" class="tg-link">{{ p.t }}</span><template v-else>{{ p.t }}</template></template><span class="tg-meta">{{ m.at }}<span v-if="m.me" class="tg-ticks" aria-label="read"><svg viewBox="0 0 18 12"><path d="m1 6.5 3.2 3.2L10 3.8M7.4 9.2l.5.5L13.8 3.8" /></svg></span></span></p>
        </div>
        <div v-if="typing[open.id]" class="tg-msg tail"><p class="tg-bubble tg-dots" aria-label="typing"><i /><i /><i /></p></div>
      </div>
      <footer class="tg-foot">
        <span v-if="showStart" ref="startEl" class="tg-start">START</span>
        <template v-else>
          <span v-if="open.bot" class="tg-menu"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M5 12h14M5 17h14" /></svg>Menu</span>
          <svg v-else class="tg-ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9.5 10h.01M14.5 10h.01" /></svg>
          <span ref="boxEl" class="tg-box" :class="{ empty: !draft }">{{ draft || "Message" }}</span>
          <svg class="tg-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="m20 11.5-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8" /></svg>
          <span v-if="draft" class="tg-send" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 12 20 4l-3 16-5-6-8-2z" /></svg></span>
          <svg v-else class="tg-ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></svg>
        </template>
      </footer>
    </div>
  </div>
</template>

<style scoped src="./sim-chat.css"></style>
