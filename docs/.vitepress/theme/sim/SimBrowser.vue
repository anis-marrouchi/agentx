<script setup lang="ts">
// The Browser window of the simulated desktop (#2665): tabs, an address bar,
// and three pages: the shop's issue that Coder and DevOps answered, the
// price page DevOps published, and these docs (the real site, in a frame).
// The first two are drawn here in a plain style of our own.
import { computed, ref } from "vue"
import { ISSUE, PAGES, PRICES } from "./desktop-content"

const props = defineProps<{ docsSrc: string; page?: string }>()
const tab = ref(props.page ?? "issue")
const page = computed(() => PAGES.find((p) => p.id === tab.value) ?? PAGES[0])
// The docs frame loads only once its tab is first opened.
const docsSeen = ref(tab.value === "docs")
function show(id: string) { tab.value = id; if (id === "docs") docsSeen.value = true }
defineExpose({ show })
</script>

<template>
  <div class="sb" data-slot="sim-browser">
    <div class="sb-tabs" role="tablist" aria-label="Tabs">
      <button
        v-for="p in PAGES"
        :key="p.id"
        type="button"
        role="tab"
        class="sb-tab"
        :aria-selected="p.id === tab"
        :data-page="p.id"
        @click="show(p.id)"
      >{{ p.title }}</button>
    </div>
    <div class="sb-address">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
      <span>{{ page.url }}</span>
    </div>
    <div class="sb-view">
      <article v-if="page.kind === 'issue'" class="sb-page sb-issue">
        <p class="sb-crumb">olive-co / shop · Issues</p>
        <h1>{{ ISSUE.title }} <span class="sb-num">#{{ ISSUE.number }}</span></h1>
        <p class="sb-state"><span class="sb-pill">{{ ISSUE.state }}</span><span v-for="l in ISSUE.labels" :key="l" class="sb-label">{{ l }}</span></p>
        <ol class="sb-thread">
          <li v-for="(c, i) in ISSUE.comments" :key="i" class="sb-comment">
            <p class="sb-who"><b>{{ c.who }}</b><span v-if="c.agent" class="sb-agent">AgentX agent</span><span class="sb-when">{{ c.when }}</span></p>
            <p>{{ c.text }}</p>
          </li>
        </ol>
      </article>
      <article v-else-if="page.kind === 'shop'" class="sb-page sb-shop">
        <p class="sb-brand">Olive &amp; Co</p>
        <h1>Prices</h1>
        <ul class="sb-prices">
          <li v-for="p in PRICES" :key="p.name"><span>{{ p.name }} <small>{{ p.size }}</small></span><b>{{ p.price }}</b></li>
        </ul>
        <p class="sb-note">Published Mon 09:40 by DevOps, after your yes.</p>
      </article>
      <iframe v-if="docsSeen" v-show="page.kind === 'docs'" class="sb-docs" :src="docsSrc" title="AgentX docs" loading="lazy" />
    </div>
  </div>
</template>

<style scoped>
.sb { position: absolute; inset: 0; display: flex; flex-direction: column; font-size: 12px; color: var(--vp-c-text-1); background: var(--vp-c-bg); }
.sb-tabs { display: flex; gap: 2px; padding: 6px 8px 0; background: var(--vp-c-bg-soft); border-bottom: 1px solid var(--vp-c-divider); overflow: hidden; }
.sb-tab { flex: 0 1 200px; min-width: 0; height: 28px; padding: 0 10px; border: 1px solid transparent; border-bottom: 0; border-radius: 7px 7px 0 0; background: none; color: var(--vp-c-text-2); font: inherit; font-size: 11.5px; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
.sb-tab[aria-selected="true"] { background: var(--vp-c-bg); color: var(--vp-c-text-1); border-color: var(--vp-c-divider); margin-bottom: -1px; }
.sb-address { display: flex; align-items: center; gap: 6px; margin: 6px 8px; padding: 0 10px; height: 26px; border-radius: 7px; background: var(--vp-c-bg-soft); color: var(--vp-c-text-2); font-size: 11.5px; }
.sb-address svg { width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 2; }
.sb-view { position: relative; flex: 1; min-height: 0; border-top: 1px solid var(--vp-c-divider); }
.sb-page { position: absolute; inset: 0; overflow: auto; padding: 18px 24px; }
.sb-page h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; line-height: 1.3; letter-spacing: -0.01em; }
.sb-crumb, .sb-brand { margin: 0 0 6px; font-size: 11.5px; color: var(--vp-c-text-2); }
.sb-brand { font-weight: 600; color: var(--vp-c-text-1); }
.sb-num { font-weight: 400; color: var(--vp-c-text-2); }
.sb-state { display: flex; gap: 6px; margin: 0 0 14px; }
.sb-pill, .sb-label { padding: 1px 8px; border-radius: 999px; font-size: 11px; border: 1px solid var(--vp-c-divider); }
.sb-pill { background: var(--vp-c-text-1); color: var(--vp-c-bg); border-color: transparent; }
.sb-thread { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 10px; }
.sb-comment { padding: 10px 12px; border: 1px solid var(--vp-c-divider); border-radius: 8px; }
.sb-comment p { margin: 0; line-height: 1.5; }
.sb-who { display: flex; align-items: center; gap: 8px; margin-bottom: 4px !important; }
.sb-agent { padding: 0 6px; border-radius: 4px; font-size: 10px; background: color-mix(in srgb, #2563eb 12%, transparent); color: #2563eb; }
.sb-when { margin-left: auto; font-size: 11px; color: var(--vp-c-text-2); }
.sb-prices { margin: 0 0 14px; padding: 0; list-style: none; max-width: 420px; }
.sb-prices li { display: flex; justify-content: space-between; padding: 10px 0; border-bottom: 1px solid var(--vp-c-divider); font-size: 13px; }
.sb-prices small { color: var(--vp-c-text-2); }
.sb-note { font-size: 11.5px; color: var(--vp-c-text-2); }
.sb-docs { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; background: var(--vp-c-bg); }
</style>
