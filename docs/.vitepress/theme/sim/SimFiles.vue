<script setup lang="ts">
// The Files window of the simulated desktop (#2665): the project folder of
// the computer the examples run on. A list on the left (folders open and
// close), the chosen file on the right, with who wrote it when an agent did.
import { computed, ref } from "vue"
import { FILES, PROJECT, type SimFile } from "./desktop-content"

const props = defineProps<{ select?: string }>()

const folders = computed(() => {
  const set = new Set<string>()
  for (const f of FILES) {
    const parts = f.path.split("/")
    for (let i = 1; i < parts.length; i++) set.add(parts.slice(0, i).join("/"))
  }
  return [...set]
})
const closed = ref(new Set<string>())
const chosen = ref<string>(props.select ?? "reports/sales-week-48.md")
const file = computed<SimFile | undefined>(() => FILES.find((f) => f.path === chosen.value))

interface Row { path: string; name: string; depth: number; folder: boolean; by?: string }
const rows = computed<Row[]>(() => {
  const all: Row[] = [
    ...folders.value.map((p) => ({ path: p, name: p.split("/").at(-1)!, depth: p.split("/").length - 1, folder: true })),
    ...FILES.map((f) => ({ path: f.path, name: f.path.split("/").at(-1)!, depth: f.path.split("/").length - 1, folder: false, by: f.by })),
  ]
  // Folders first at each level, then by name; hide what sits in a closed folder.
  const key = (r: Row) => r.path.split("/").map((seg, i, a) => (i === a.length - 1 && !r.folder ? "1" : "0") + seg).join("/")
  return all
    .sort((a, b) => key(a).localeCompare(key(b)))
    .filter((r) => ![...closed.value].some((c) => r.path.startsWith(c + "/")))
})

function open(r: Row) {
  if (!r.folder) { chosen.value = r.path; return }
  const next = new Set(closed.value)
  if (next.has(r.path)) next.delete(r.path)
  else next.add(r.path)
  closed.value = next
}
defineExpose({ choose: (path: string) => { chosen.value = path } })
</script>

<template>
  <div class="sf" data-slot="sim-files">
    <nav class="sf-list" aria-label="Files">
      <p class="sf-root">{{ PROJECT }}</p>
      <button
        v-for="r in rows"
        :key="r.path"
        type="button"
        class="sf-row"
        :class="{ on: r.path === chosen, folder: r.folder }"
        :style="{ paddingLeft: 10 + r.depth * 14 + 'px' }"
        :aria-expanded="r.folder ? !closed.has(r.path) : undefined"
        :data-file="r.path"
        @click="open(r)"
      >
        <svg v-if="r.folder" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" /></svg>
        <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3.5h8l4 4v13H6z" /><path d="M14 3.5v4h4" /></svg>
        <span class="sf-name">{{ r.name }}</span>
        <span v-if="r.by" class="sf-by">{{ r.by }}</span>
      </button>
    </nav>
    <article v-if="file" class="sf-file">
      <header class="sf-head">
        <span class="sf-path">{{ PROJECT }}/{{ file.path }}</span>
        <span class="sf-meta">{{ file.by ? `Written by ${file.by} · ${file.when}` : `Changed ${file.when}` }}</span>
      </header>
      <pre class="sf-text">{{ file.text }}</pre>
    </article>
  </div>
</template>

<style scoped>
.sf { position: absolute; inset: 0; display: grid; grid-template-columns: minmax(150px, 34%) minmax(0, 1fr); font-size: 12px; color: var(--vp-c-text-1); background: var(--vp-c-bg); }
.sf-list { overflow: auto; padding: 8px 6px; border-right: 1px solid var(--vp-c-divider); background: var(--vp-c-bg-soft); }
.sf-root { margin: 2px 8px 6px; font-size: 11px; font-weight: 600; color: var(--vp-c-text-2); }
.sf-row { display: flex; align-items: center; gap: 6px; width: 100%; height: 26px; padding-right: 8px; border: 0; border-radius: 6px; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.sf-row:hover { background: color-mix(in srgb, var(--vp-c-text-1) 6%, transparent); }
.sf-row.on { background: color-mix(in srgb, var(--vp-c-text-1) 10%, transparent); font-weight: 500; }
.sf-row svg { flex: none; width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linejoin: round; color: var(--vp-c-text-2); }
.sf-row.folder svg { color: var(--vp-c-text-1); }
.sf-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sf-by { flex: none; font-size: 10px; color: var(--vp-c-text-2); }
.sf-file { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.sf-head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; padding: 8px 12px; border-bottom: 1px solid var(--vp-c-divider); }
.sf-path { font-family: var(--vp-font-family-mono); font-size: 11px; }
.sf-meta { font-size: 11px; color: var(--vp-c-text-2); }
.sf-text { flex: 1; margin: 0; padding: 10px 12px; overflow: auto; font-family: var(--vp-font-family-mono); font-size: 11.5px; line-height: 1.55; white-space: pre-wrap; background: none; }
</style>
