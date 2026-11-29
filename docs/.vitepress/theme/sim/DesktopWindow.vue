<script setup lang="ts">
// One window on the simulated desktop (#2639): title bar, body slot. The
// parent places it (class) and orders it (z). Opens with a short scale+fade.
// `bare`: no title bar or frame, for the phone, where the app takes the screen.
// `closable`: the first dot is a Close button (Files, Browser; #2665).
defineProps<{ title: string; open: boolean; focused?: boolean; z?: number; dark?: boolean; bare?: boolean; closable?: boolean }>()
defineEmits<{ (e: "focus"): void; (e: "close"): void }>()
</script>

<template>
  <Transition name="sim-win">
    <section
      v-show="open"
      class="sim-win"
      :class="{ focused, dark, bare }"
      :style="{ zIndex: z ?? 1 }"
      :aria-label="title"
      data-slot="sim-window"
      @pointerdown="$emit('focus')"
    >
      <header v-if="!bare" class="sim-win-bar">
        <span class="sim-win-dots">
          <button v-if="closable" type="button" class="sim-win-close" :aria-label="`Close ${title}`" :title="`Close ${title}`" @click.stop="$emit('close')" />
          <i v-else aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" />
        </span>
        <span class="sim-win-title">{{ title }}</span>
      </header>
      <div class="sim-win-body"><slot /></div>
    </section>
  </Transition>
</template>

<style scoped>
.sim-win {
  position: absolute;
  display: flex;
  flex-direction: column;
  border-radius: 10px;
  overflow: hidden;
  background: var(--vp-c-bg);
  border: 1px solid color-mix(in srgb, var(--vp-c-text-1) 12%, transparent);
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.06), 0 12px 32px -8px rgb(0 0 0 / 0.22);
  transform-origin: 50% 60%;
}
.sim-win.focused { box-shadow: 0 1px 2px rgb(0 0 0 / 0.08), 0 18px 44px -10px rgb(0 0 0 / 0.32); }
.sim-win.bare, .sim-win.bare.focused { border: 0; border-radius: 0; box-shadow: none; }
.sim-win-bar {
  position: relative;
  flex: none;
  display: flex;
  align-items: center;
  height: 28px;
  padding: 0 10px;
  background: var(--vp-c-bg-soft);
  border-bottom: 1px solid var(--vp-c-divider);
}
.sim-win.dark .sim-win-bar { background: #1c1c1f; border-bottom-color: #2a2a2e; }
.sim-win.dark { background: #131315; border-color: #2a2a2e; }
.sim-win-dots { display: flex; gap: 6px; }
.sim-win-close { width: 9px; height: 9px; padding: 0; border: 0; border-radius: 50%; cursor: pointer; background: color-mix(in srgb, var(--vp-c-text-1) 30%, transparent); }
.sim-win-close:hover { background: var(--vp-c-text-1); }
.sim-win-close:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
.sim-win-dots i { width: 9px; height: 9px; border-radius: 50%; background: color-mix(in srgb, var(--vp-c-text-1) 18%, transparent); }
.sim-win.focused .sim-win-dots i { background: color-mix(in srgb, var(--vp-c-text-1) 30%, transparent); }
.sim-win.dark .sim-win-dots i { background: #3a3a3f; }
.sim-win-title {
  position: absolute;
  left: 64px;
  right: 64px;
  text-align: center;
  font-size: 12px;
  font-weight: 500;
  color: var(--vp-c-text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sim-win.dark .sim-win-title { color: #a1a1aa; }
.sim-win-body { position: relative; flex: 1; min-height: 0; }

.sim-win-enter-active { transition: opacity 180ms cubic-bezier(0.23, 1, 0.32, 1), transform 180ms cubic-bezier(0.23, 1, 0.32, 1); }
.sim-win-leave-active { transition: opacity 120ms ease-out, transform 120ms ease-out; }
.sim-win-enter-from, .sim-win-leave-to { opacity: 0; transform: scale(0.96); }
@media (prefers-reduced-motion: reduce) {
  .sim-win-enter-active, .sim-win-leave-active { transition: none; }
}
</style>
