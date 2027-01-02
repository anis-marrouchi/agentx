// Solids (#3988): which parts each one has, its sizes, and every value worked out from them, so an agent never writes one. Pure: used by drawing.mjs
// and its tests. How they are drawn is in solids.js.
import {figure} from './graph-data.mjs';

const COMMON = ['shape', 'volume', 'cut'];
/** The parts of each solid, and the sizes it is made of. */
export const SOLIDS = {
  sphere: {sizes: ['r'], parts: [...COMMON, 'radius', 'surface']},
  cylinder: {sizes: ['r', 'h'], parts: [...COMMON, 'radius', 'height', 'side', 'base']},
  cone: {sizes: ['r', 'h'], parts: [...COMMON, 'radius', 'height', 'slant', 'side', 'base']},
  cube: {sizes: ['a'], parts: [...COMMON, 'edge', 'face']},
  pyramid: {sizes: ['a', 'h'], parts: [...COMMON, 'edge', 'height', 'slant', 'side', 'base']},
};
/** What a cylinder around a sphere adds. band: the same slice on both. */
export const AROUND = ['around', 'height', 'side', 'band'];
/** The slice that band shows, as shares of the height. */
export const BAND = [.62, .76];
/** Sizes without numbers: only the look. */
const LOOK = {r: 1, h: 2, a: 1.7};
const SIZES = {radius: 'r', height: 'h', edge: 'a'};
const AREAS = ['surface', 'side', 'base', 'face', 'band', 'cut'];

/** Every value of a solid, by its part. side of a pyramid: one of its four triangles. cut: the flat face that opens. */
export function valuesOf({shape, r, h, a}) {
  const P = Math.PI;
  if (shape === 'sphere') return {radius: r, height: h, surface: 4 * P * r * r, volume: 4 / 3 * P * r ** 3, cut: P * r * r, side: 2 * P * r * h, band: 2 * P * r * h * (BAND[1] - BAND[0])};
  if (shape === 'cylinder') return {radius: r, height: h, side: 2 * P * r * h, base: P * r * r, volume: P * r * r * h, cut: 2 * r * h};
  if (shape === 'cone') { const s = Math.hypot(r, h); return {radius: r, height: h, slant: s, side: P * r * s, base: P * r * r, volume: P * r * r * h / 3, cut: r * h}; }
  if (shape === 'cube') return {edge: a, face: a * a, volume: a ** 3, cut: a * a};
  const s = Math.hypot(a / 2, h); return {edge: a, height: h, slant: s, side: a * s / 2, base: a * a, volume: a * a * h / 3, cut: a * h / 2};
}

/** The solid of a drawing as an agent sent it: {shape, r, h, a, sized, unit, around}. */
export function solidOf(d) {
  if (!Object.hasOwn(SOLIDS, d.shape)) throw new Error('no such solid: ' + String(d.shape).slice(0, 20));
  const {sizes} = SOLIDS[d.shape], given = sizes.filter(k => d[k] != null), o = {shape: d.shape};
  if (given.length && given.length < sizes.length) throw new Error(`a ${d.shape} needs ${sizes.join(' and ')}, or no size at all`);
  for (const k of sizes) { const v = given.length ? Number(d[k]) : LOOK[k]; if (!(v > 0 && v <= 1e6)) throw new Error('not a size: ' + k); o[k] = v; }
  const flat = o.h == null ? 1 : o.h / (o.a ?? 2 * o.r); if (flat < .15 || flat > 6) throw new Error('too flat or too thin to draw');
  if (o.shape === 'sphere') o.h = 2 * o.r;
  if (given.length) o.sized = 1;
  if (d.unit) o.unit = String(d.unit).slice(0, 6);
  if (d.around != null && d.around !== false) { if (d.around !== 'cylinder' || o.shape !== 'sphere') throw new Error('only a cylinder, around a sphere'); o.around = 1; o.band = BAND; }
  return o;
}

/** One named part. Given sizes are always shown; what follows from them only when it is asked for with "value". */
export function solidPart(q, solid, seen) {
  const parts = [...SOLIDS[solid.shape].parts, ...solid.around ? AROUND : []];
  if (!parts.includes(q.part) || seen.has(q.part)) throw new Error('no such part, or a second time: ' + String(q.part).slice(0, 20));
  seen.add(q.part);
  const o = {part: q.part}, v = solid.sized ? valuesOf(solid)[q.part] : null;
  // a number the agent wrote itself is never trusted beside one that is worked out
  const name = String(q.t ?? ''), bare = name.replace(/\s*[=≈]\s*[\d.,]+(?:\s+[a-zµ]{1,6}|[cdkm]?m)?[²³]?\s*$/i, '');
  if (v != null && bare) o.t = bare.slice(0, 34);
  if (v != null && (SIZES[q.part] || q.value)) {
    const f = figure(v), unit = solid.unit ? ' ' + solid.unit + (AREAS.includes(q.part) ? '²' : q.part === 'volume' ? '³' : '') : '';
    o.say = `${f.about ? '≈' : '='} ${f.text}${unit}`;
  }
  return o;
}
