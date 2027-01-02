// Touching, circling and choosing the parts of a drawing (#3993), on the page: mouse, finger, pen and keys, in a kept answer and in a live talk.
// Names and values are in parts.mjs, places and light in touch.js. Only the ids of what was chosen leave the page: the server works out the words.
// This file reads the page's own run, live, clock, PH, $ … by name, as living.mjs does.
import {between} from './living.mjs';
import {partsOf, describe, roundX, valueAt, CHOSEN_MAX} from './parts.mjs';

/** These have their own way to be touched: the hill, and photos. */
const OTHER = new Set(['live', 'gallery', 'clip', 'picture', 'video']);
/** How far beside a part a finger still counts, how far a press moves before it is a circle, and how long the keys rest before the agent's side hears. */
const FINGER = 20, MOVE = 6, REST = 200;
/** How long after the last touch a drawing is taken along into the next answer. In ms. */
const HOLD = 180000;
const calm = matchMedia('(prefers-reduced-motion:reduce)');
const G = $('tag'), says = G.querySelector('p'), more = G.querySelector('button'), canvas = $('c');

/** What is chosen: {key: its drawing, no, place, how, parts: [{id, x}], at, quiet: the agent points now, asked}. */
let sel = null, fresh = false, told = false, resting = 0;

/** The drawing on the screen now: {key, no | place, h: its place, D, O: its layout}, can: its parts can be touched. */
export function on() {
  if (!run || look === 'orb') return null;
  const i = PH.findLastIndex((h, i) => h.fig && run.places[i]?.draw && clock >= h.a && clock <= h.end); if (i < 0) return null;
  PH[i].fig.turn?.(clock);
  const D = run.places[i].draw, no = run.live ? live.draws[run.places[i].drawn]?.raw.no : undefined;
  return {key: run.live ? `live ${no}` : `${run.id} ${i}`, no, place: i, h: PH[i], D, O: PH[i].fig, can: !OTHER.has(D.kind) && !run.sent && (!run.live || no != null) && partsOf(D).length > 0};
}
const touchable = () => { const d = on(); return d?.can ? d : null; };
/** When something is on the screen, counted over the lines of a talk. */
const wall = at => (run.live ? live.t0 : 0) + at;
/** The parts that are there already, in the order of the drawing. */
const shown = d => { const there = new Set(d.O.flatMap(o => o.at > clock ? [] : [...o.i == null ? [] : [o.i], ...linesIn(o).filter(l => (l.at ?? o.at) <= clock).map(l => l.i)])); return partsOf(d.D).filter(p => there.has(p.id)); };
/** The room of the drawing that takes a hand; beside it a press moves the window. */
function room(d) {
  const B = d.O.filter(o => o.at <= clock).flatMap(o => [...linesIn(o).map(l => l.box), ...o.i == null ? [] : [boxOf(o)]]).filter(Boolean);
  return B.length ? together(B) : null;
}

// --- choosing ---
function choose(d, parts, how) {
  sel = {key: d.key, no: d.no, place: d.place, how, parts: parts.slice(0, CHOSEN_MAX), at: wall(clock), since: Date.now(), quiet: false, asked: false};
  fresh = dirty = true; seen = Date.now(); note();
}
/** Nothing is chosen any more. quiet: what came instead tells the agent's side itself. */
export function clear(quiet) {
  clearTimeout(resting); if (!sel) return; sel = null; dirty = true;
  if (told && !quiet) post('/moment', {gone: true}).catch(e => ST.errs.push(e.message)); told = false;
}
/** In a talk the drawing with what is chosen stays for the answer, also for one that starts after a pause: its words pass under it. */
export const holds = no => no != null && sel?.no === no;
export const stay = () => { const d = on(); return sel && run.live && d?.key === sel.key && Date.now() - sel.since < HOLD ? live.draws[run.places[d.place].drawn].raw : null; };
const body = () => ({parts: sel.parts, how: sel.how});
/** In a talk the agent's side hears what was touched, so "why is this one so long?" can just be said. */
const tellTalk = guard(async why => { clearTimeout(resting); told = true; await post('/moment', {no: sel.no, ...body(), ...why ? {why: true} : {}}); });
/** The agent explains it. */
const ask = guard(async () => {
  if (!sel || sel.asked || run.sent) return; const s = sel; s.asked = dirty = true; note();
  try { await (run.live ? tellTalk(true) : tell({place: s.place, ...body()})); } finally { if (run && !run.sent) { s.asked = false; dirty = true; } }
});
more.onclick = ask;
/** On a card (deck.mjs): the speech bubble of a row asks about that row. What is chosen on it now, and letting go. */
export const askAbout = id => { const d = touchable(); if (d) { if (!run.live) $('a').pause(); choose(d, [{id}], 'touched'); ask(); } };
export const chosenOn = key => sel?.key === key && !sel.quiet ? sel.parts.map(p => p.id) : [];
/** A hand chose it. A kept answer explains it at once; in a talk they may want to say their own question. */
const taken = () => run.live ? tellTalk(false) : ask();

// --- each picture ---
/** The parts the agent lights itself, each once when its word comes (#3995); going back in an answer makes them come again. */
let picked = new Set();
function picks(d) {
  for (const p of d.can && d.D.picks || []) {
    const id = `${d.key} ${p.n}`, late = clock - p.at;
    if (late < 0) { if (picked.delete(id) && sel?.pick === id) clear(); continue; }
    if (picked.has(id)) continue;
    picked.add(id); if (late > 1.5) continue;
    choose(d, p.ids.map(i => ({id: i})), 'selected'); sel.pick = id; if (run.live) tellTalk(false);
  }
}
/** What is chosen can be seen: a diagram may have closed it, or gone near something else. */
const seenNow = d => !d.O.turn || sel.parts.some(p => d.O.some(o => o.i === p.id && !o.mark));
const marked = d => d.D.marks?.some(m => m.at <= clock && wall(m.at) > sel.at);
/** Before a picture: the light follows what is chosen. True while it changes. */
export function light(seconds) {
  const d = on(); if (sel && d && d.key !== sel.key) clear(d.D.kind === 'live'); if (d) picks(d);
  const here = sel && d?.key === sel.key; if (here && marked(d)) sel.quiet = true;
  const lit = here && !sel.quiet && seenNow(d), was = LIT.u;
  if (lit && (fresh || LIT.O !== d.O)) { lightUp(d.O, d.D, sel.parts); fresh = false; dirty = true; }
  else if (!lit && LIT.O && LIT.O !== d?.O) { LIT.O = null; LIT.u = 0; }
  LIT.u = calm.matches ? +!!lit : Math.max(0, Math.min(1, LIT.u + (lit ? 1 : -1) * seconds / .25));
  if (!lit && !LIT.u) LIT.O = null;
  return LIT.u !== was;
}
const words = d => {
  const all = sel.parts.map(s => describe(d.D, s)).filter(Boolean);
  if (all.length === 1) return [all[0].name, all[0].show ?? all[0].value];
  const names = all.slice(0, 3).map(p => [p.name, p.show ?? p.value].filter(Boolean).join(' ')).join(', ');
  return [`${all.length} parts`, names + (all.length > 3 ? ' …' : '')];
};
let written = '';
/** After a picture: the name and the exact value stand beside what is lit. */
export function frame() {
  const d = on(), up = !!sel && d?.key === sel.key && !sel.quiet; if (d?.can) canvas.style.touchAction = 'none';
  const box = up && boxAround(d.O, d.D, sel.parts); G.hidden = !box; if (!box) { written = ''; return; }
  const [name, value] = words(d), key = [name, value].join('\n');
  if (key !== written) { written = key; const b = document.createElement('b'), i = document.createElement('bdi'); b.dir = 'auto'; b.textContent = name; i.textContent = value; says.replaceChildren(b, ...value ? [' ', i] : []); }
  more.hidden = sel.asked || !!run.sent;
  const {out} = between(d.h), P = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]].map(p => out(...p)), [l, t, r, b] = [Math.min(...P.map(p => p[0])), Math.min(...P.map(p => p[1])), Math.max(...P.map(p => p[0])), Math.max(...P.map(p => p[1]))];
  const w = G.offsetWidth, h = G.offsetHeight, gap = 10, over = t - h - gap, x = (l + r) / 2 - w / 2, side = r + gap + w < innerWidth ? r + gap : l - gap - w;
  // above it, else below, else beside it: never on what is lit
  const at = over > 6 ? [x, over] : b + gap + h < innerHeight - 6 ? [x, b + gap] : [side, (t + b) / 2 - h / 2];
  G.style.left = Math.max(6, Math.min(innerWidth - w - 6, at[0])) + 'px'; G.style.top = Math.max(6, Math.min(innerHeight - h - 6, at[1])) + 'px';
}
/** How far beside the drawing a circle may begin: at least this many px on the window, also where the drawing is small. */
const beside = (d, px) => { const {out} = between(d.h), a = out(0, 0), b = out(100, 0); return Math.max(30, px * 100 / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 100)); };
/** The pointer over a drawing: a hand on a part, a cross where a circle can be drawn. */
export const over = e => { const d = touchable(), p = d && there(d, e); return !p || !inBox(room(d) ?? [0, 0, 0, 0], p, beside(d, 14)) ? '' : part(d, hitPart(d.O, d.D, p, clock)) ? 'pointer' : 'crosshair'; };

// --- the hand ---
const there = (d, e) => between(d.h).into(e.clientX, e.clientY);
/** A hit as a chosen part: one that has a name, on a curve at a place that can be said. */
function part(d, hit) {
  const p = hit && shown(d).find(q => q.id === hit.id); if (!p) return null;
  if (hit.x == null || !p.curve) return {id: p.id};
  const x = Array.isArray(hit.x) ? hit.x.map(v => roundX(d.D, v)) : roundX(d.D, hit.x);
  return Array.isArray(x) ? x[0] < x[1] ? {id: p.id, x} : {id: p.id, x: x[0]} : {id: p.id, x};
}
let press = null, mine = false;
canvas.addEventListener('pointerdown', e => {
  mine = false; const d = touchable(); if (e.button || press || !e.isPrimary || !d || !$('pop').hidden) return;
  const box = room(d), p = there(d, e), slack = e.pointerType === 'touch' ? FINGER : 0; if (!box || !inBox(box, p, beside(d, slack ? 28 : 14))) return;
  // no mouse events follow: a circle here does not move the window
  e.preventDefault(); canvas.setPointerCapture(e.pointerId); press = {id: e.pointerId, key: d.key, slack, P: [[e.clientX, e.clientY]], round: false};
});
canvas.addEventListener('pointermove', e => {
  if (press?.id !== e.pointerId) return; const [x, y] = press.P.at(-1), far = Math.hypot(e.clientX - x, e.clientY - y);
  if (far < (press.round ? 3 : MOVE)) return;
  if (!press.round) { press.round = true; if (!run?.live) $('a').pause(); }
  press.P.push([e.clientX, e.clientY]); lasso(press.P);
});
const letGo = e => {
  const q = press; if (q?.id !== e.pointerId) return; press = null; lasso(); const d = touchable(); if (e.type !== 'pointerup' || d?.key !== q.key) return;
  if (q.round) {
    mine = true; const {into} = between(d.h), order = shown(d).map(p => p.id);
    const parts = inLoop(d.O, d.D, q.P.map(p => into(...p)), clock).map(h => part(d, h)).filter(Boolean).sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    if (!parts.length) { clear(); note('Nothing is inside that circle.'); return; }
    choose(d, parts, 'circled'); taken(); return;
  }
  tap(e, q.slack);
};
/** A tap at a place: the part there is chosen, and beside every part nothing is. */
export function tap(e, finger) {
  const d = touchable(), hit = d && part(d, hitPart(d.O, d.D, there(d, e), clock, finger ? FINGER : 0));
  if (hit) { mine = true; choose(d, [hit], 'touched'); taken(); } else if (sel) { mine = true; clear(); }
}
canvas.addEventListener('pointerup', letGo); canvas.addEventListener('pointercancel', letGo);
// the click that ends it is not a click on the picture; a second one still opens the full screen
addEventListener('click', e => { if (mine && e.target === canvas && e.detail !== 2) { e.stopImmediatePropagation(); e.preventDefault(); } mine = false; }, true);

// --- the keys: up and down go through the parts, left and right along a curve, Enter asks, Esc lets go ---
/** True when the key was for a drawing. */
export function key(e) {
  const d = touchable(), name = e.key, went = {ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1}[name];
  if (!d || /INPUT|SELECT/.test(e.target.tagName) || e.metaKey || e.ctrlKey || e.altKey || !$('pop').hidden || !$('ask').hidden) return false;
  const here = sel?.key === d.key && !sel.quiet ? sel : null, side = name === 'ArrowLeft' || name === 'ArrowRight';
  if (name === 'Escape' && here) { clear(); return true; }
  if (name === 'Enter' && here && e.target.tagName !== 'BUTTON') { ask(); return true; }
  if (!went || side && !here) return false;
  const all = shown(d); if (!all.length) return false;
  const i = here ? all.findIndex(p => p.id === here.parts.at(went > 0 ? -1 : 0).id) : went > 0 ? -1 : all.length;
  if (!run.live) $('a').pause();
  if (side && here.parts.length === 1 && all[i]?.curve) { const x = along(d, here.parts[0], went); if (x != null) choose(d, [{id: all[i].id, x}], 'touched'); }
  else { const p = all[(i + (side && d.h.rtl ? -went : went) + all.length) % all.length]; choose(d, [{id: p.id}], 'touched'); }
  clearTimeout(resting); if (run.live) resting = setTimeout(() => { if (sel) tellTalk(false); }, REST);
  return true;
}
/** The next place on a curve that has a value, a fortieth of the axis further. */
function along(d, {id, x}, way) {
  const [from, to] = d.D.x, one = (to - from) / 40; let v = [x].flat()[0] ?? (from + to) / 2 - way * one;
  for (v += way * one; v >= from - one / 9 && v <= to + one / 9; v += way * one) { const r = roundX(d.D, Math.max(from, Math.min(to, v))); if (r !== x && valueAt(d.D, id, r)) return r; }
  return null;
}
