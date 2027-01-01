// The drawings Lumen can grow out of the orb in the /try examples (#2664).
// Plain SVG strings drawn by this file only; docs/.scripts/build-sim-orb.mjs
// puts each in its own page for the orb's frame, where the parts marked
// data-part come one after another (orb/picture.js). Invented content only.

export type OrbPicture = "rain"

const rain = `<svg viewBox="0 0 320 200" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Rain: the sun warms the sea, water rises, clouds form, rain falls">
  <rect width="320" height="200" fill="#0f1a2e"/>
  <g data-part><circle cx="44" cy="40" r="18" fill="#ffc94d"/>
  <g stroke="#ffc94d" stroke-width="3" stroke-linecap="round"><path d="M44 10v-6M44 76v-6M14 40H8M80 40h-6M23 19l-4-4M69 65l-4-4M65 19l4-4M19 65l4-4"/></g></g>
  <path d="M0 160c30-10 50 10 80 0s50 10 80 0 50 10 80 0 50 10 80 0v40H0z" fill="#2b6cb0"/>
  <g data-part fill="none" stroke="#9ecbff" stroke-width="2.5" stroke-linecap="round"><path d="M70 150v-30M100 152v-40M130 150v-28"/></g>
  <g data-part fill="#e8eef8"><ellipse cx="200" cy="56" rx="44" ry="20"/><ellipse cx="236" cy="66" rx="34" ry="16"/><ellipse cx="170" cy="68" rx="30" ry="14"/></g>
  <g data-part stroke="#7fb3ff" stroke-width="3" stroke-linecap="round"><path d="M196 92l-4 14M214 96l-4 14M232 92l-4 14M250 96l-4 14M206 116l-4 14M226 118l-4 14"/></g>
</svg>`

export const pictures: Record<OrbPicture, string> = { rain }
