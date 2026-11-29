<script setup lang="ts">
// The simulated pointer (#2639). It glides to (x, y) in scene px; a new
// `pulse` number shows one click ring. `instant` turns the glide off.
// `touch`: a finger's soft dot instead of the arrow, for the phone.
defineProps<{ x: number; y: number; pulse: number; instant?: boolean; hidden?: boolean; touch?: boolean }>()
</script>

<template>
  <div
    class="sim-cursor"
    :class="{ instant, hidden, touch }"
    :style="{ transform: `translate3d(${x}px, ${y}px, 0)` }"
    aria-hidden="true"
    data-slot="sim-cursor"
  >
    <span v-if="pulse" :key="pulse" class="sim-cursor-ring" />
    <span v-if="touch" class="sim-cursor-dot" />
    <svg v-else width="18" height="22" viewBox="0 0 18 22">
      <path d="M1.5 1.5 L1.5 17.5 L5.6 13.7 L8.4 20 L11.2 18.8 L8.5 12.6 L14.2 12.6 Z" fill="#111" stroke="#fff" stroke-width="1.4" stroke-linejoin="round" />
    </svg>
  </div>
</template>

<style scoped>
.sim-cursor {
  position: absolute;
  left: 0;
  top: 0;
  z-index: 50;
  pointer-events: none;
  transition: transform 450ms cubic-bezier(0.23, 1, 0.32, 1), opacity 150ms ease-out;
  will-change: transform;
}
.sim-cursor.instant { transition: opacity 150ms ease-out; }
.sim-cursor.hidden { opacity: 0; }
.sim-cursor-dot {
  position: absolute;
  left: -14px;
  top: -14px;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: rgb(17 17 17 / 0.22);
  border: 2px solid rgb(255 255 255 / 0.85);
  box-shadow: 0 1px 4px rgb(0 0 0 / 0.25);
}
.sim-cursor svg { display: block; filter: drop-shadow(0 1px 1.5px rgb(0 0 0 / 0.3)); }
.sim-cursor-ring {
  position: absolute;
  left: -11px;
  top: -11px;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 2px solid var(--vp-c-brand-1);
  opacity: 0;
  animation: sim-ring 320ms cubic-bezier(0.23, 1, 0.32, 1);
}
@keyframes sim-ring {
  from { opacity: 0.9; transform: scale(0.5); }
  to { opacity: 0; transform: scale(1.3); }
}
@media (prefers-reduced-motion: reduce) {
  .sim-cursor { transition: none; }
  .sim-cursor-ring { animation: sim-ring-fade 320ms linear; }
}
@keyframes sim-ring-fade { from { opacity: 0.9; } to { opacity: 0; } }
</style>
