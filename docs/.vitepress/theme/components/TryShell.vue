<script setup lang="ts">
// "Try AgentX" (#2546): boots Alpine Linux on unkernel in this tab and
// mounts a scripted `agentx` command. No network, no model, no key.
import { onBeforeUnmount, ref } from "vue"
import { withBase } from "vitepress"
import { AGENTX_DEMO_SH } from "./agentx-demo.sh"

const UNKERNEL = "https://cdn.jsdelivr.net/npm/unkernel@0.2.0-261128-df6d726/dist/web.mjs"
const XTERM = "https://cdn.jsdelivr.net/npm/@xterm/xterm@5.5.0/+esm"
const XTERM_CSS = "https://cdn.jsdelivr.net/npm/@xterm/xterm@5.5.0/css/xterm.css"

const screen = ref<HTMLElement | null>(null)
const status = ref("Not started. The first start downloads about 10 MB.")
const state = ref<"idle" | "booting" | "running" | "failed" | "ended">("idle")
let vm: any = null
let term: any = null

function addCss(href: string) {
  if (document.querySelector(`link[href="${href}"]`)) return
  const l = document.createElement("link")
  l.rel = "stylesheet"
  l.href = href
  document.head.appendChild(l)
}

// The image is 4 MB, so it is fetched whole and read from memory. Static
// hosts such as Cloudflare Pages do not answer the Range requests the
// SDK's URL disk needs. The guest's root overlay takes all writes.
async function memoryDisk(url: string) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`could not download the Linux image (HTTP ${res.status})`)
  const buf = new Uint8Array(await res.arrayBuffer())
  return {
    size: buf.length,
    readOnly: true,
    read(off: number, views: Uint8Array[]) {
      for (const v of views) { v.set(buf.subarray(off, off + v.length)); off += v.length }
    },
    write() { throw new Error("read-only image") },
  }
}

async function start() {
  if (state.value === "booting" || state.value === "running") return
  state.value = "booting"
  status.value = "Downloading the kernel and Alpine Linux…"
  try {
    addCss(XTERM_CSS)
    const [{ Terminal }, uk] = await Promise.all([
      import(/* @vite-ignore */ XTERM),
      import(/* @vite-ignore */ UNKERNEL),
    ])
    const support = uk.checkSupport?.()
    if (support && support.ok === false) throw new Error(support.message || "This browser lacks WebAssembly JSPI. Use Chrome or Edge 137+, Firefox 153+ or Safari 27+.")

    term?.dispose()
    term = new Terminal({ cursorBlink: true, fontSize: 13, fontFamily: "ui-monospace, Menlo, monospace", theme: { background: "#0b0b0c" } })
    term.open(screen.value!)
    status.value = "Booting Linux in this tab…"

    const bin = new uk.MemoryFs()
    bin.writeFile("/agentx", AGENTX_DEMO_SH, { mode: 0o755 })
    // Mounting straight over /usr/local/bin stops Alpine from booting, so the
    // command is mounted aside and linked onto PATH once the guest is up.
    vm = await uk.createKernel({ distro: await memoryDisk(withBase("/try/alpine.erofs")), mounts: { "/mnt/agentx": bin } })
    vm.onOutput((bytes: Uint8Array) => term.write(bytes))
    term.onData((d: string) => vm.write(d))
    vm.resize(term.cols, term.rows)
    const link = await vm.exec("ln", ["-sf", "/mnt/agentx/agentx", "/usr/local/bin/agentx"], { user: "root" })
    if (link.exitCode !== 0) throw new Error(`could not add the agentx command: ${link.stderr}`)
    state.value = "running"
    status.value = "Running in this tab. Type agentx demo and press Enter."
    term.focus()
    const { kind } = await vm.exited
    state.value = "ended"
    status.value = `Linux stopped (${kind}). Start it again to get a fresh system.`
  } catch (err: any) {
    state.value = "failed"
    status.value = `Could not start: ${err?.message ?? err}`
  }
}

onBeforeUnmount(() => { vm?.stop?.(); term?.dispose() })
</script>

<template>
  <div class="try-shell" :data-state="state">
    <div class="try-bar">
      <span class="try-status" role="status">{{ status }}</span>
      <button v-if="state !== 'running' && state !== 'booting'" class="try-start" @click="start">
        {{ state === "idle" ? "Start Linux" : "Start again" }}
      </button>
    </div>
    <div ref="screen" class="try-screen" />
  </div>
</template>

<style scoped>
.try-shell { border: 1px solid var(--vp-c-divider); border-radius: 8px; overflow: hidden; margin: 16px 0; }
.try-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 12px; border-bottom: 1px solid var(--vp-c-divider); background: var(--vp-c-bg-soft); }
.try-status { font-size: 13px; color: var(--vp-c-text-2); }
.try-shell[data-state="failed"] .try-status { color: var(--vp-c-danger-1); }
.try-start { font-size: 13px; font-weight: 500; padding: 4px 12px; border-radius: 6px; background: var(--vp-c-brand-1); color: var(--vp-c-white); }
.try-start:focus-visible { outline: 2px solid var(--vp-c-brand-2); outline-offset: 2px; }
.try-screen { height: 440px; background: #0b0b0c; padding: 6px; }
</style>
