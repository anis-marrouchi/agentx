// Drawings that can be played with (#3980), on the page: the hand, the keys and the few words around them. What a drawing does is worked out in its
// own model (hill.mjs). This file reads the page's own run, live, clock, PH, look, $ … by name: live.html and its scripts come first.
import {Hill, paint, nameAt, grip, heightAt, toBox, fromBox} from './hill.mjs';

const AGAIN = '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" />';
/** How long after the last touch a drawing stays for the next answer, and how often the agent's side hears where the ball is. In ms. */
const USED = 120000, TELL = 400;
const calm = matchMedia('(prefers-reduced-motion:reduce)');

/** Each drawing as it was sent, with what the person did to it: the scenes are made again with every line that is said. */
const known = new WeakMap();
const entry = draw => {
  const raw = live?.draws[run.places.find(p => p.draw === draw)?.drawn]?.raw ?? draw;
  if (!known.has(raw)) known.set(raw, {raw, ask: draw.ask || 'Draw where the ball will land', hill: new Hill(draw.set.height), came: false, used: 0});
  return known.get(raw);
};
/** The one that is on the screen now: {h: its place, e: its entry}. */
export function on() {
  if (!run?.live || look === 'orb') return null;
  const i = run.places.findLastIndex((p, i) => p.draw?.kind === 'live' && PH[i]?.fig && clock >= PH[i].a && clock <= PH[i].end);
  return i < 0 ? null : {h: PH[i], e: entry(run.places[i].draw)};
}

LIVING.paint = (c, o, t, S, al) => {
  const e = entry(o.living), part = k => e.came ? 1 : Math.max(0, Math.min(1, (t - (o.ats[k] ?? o.at)) / o.D)), parts = {hill: part('hill'), ball: part('ball'), ground: part('ground')};
  if (Object.values(parts).every(v => v === 1)) e.came = true;
  paint(c, e.hill, S, al, parts);
};
LIVING.name = o => { const d = on(); return d ? nameAt(d.e.hill, o.part) : [0, 0]; };

// --- between the window and the drawing ---
/** From the 1400 x 600 box of the drawing at a place to the window, and back. For any drawing that takes a hand. */
export function between(h) {
  const s = shot(clock), r = $('c').getBoundingClientRect(), cy = FH / 2 - h.H / 2;
  // the same camera as paint() in draw.js
  const q = theSet(AIR[Math.max(0, AIR.findLastIndex(a => clock >= a.at))]), z = s.z * (q.small || 1), e = (q.side || 0) / z; cam(s.X - e * Math.cos(s.r), s.Y - e * Math.sin(s.r), zoomZ(z), 0, 0, -s.r);
  const at = (x, y) => { const q = view([...put(h, x, cy + y), 0]), k = F / (F - q[2]); return [r.left + (q[0] * k / VW + .5) * r.width, r.top + (q[1] * k / VH + .5) * r.height]; };
  const [ox, oy] = at(0, 0), [ax, ay] = at(1000, 0), [bx, by] = at(0, 1000), a = (ax - ox) / 1000, b = (ay - oy) / 1000, c = (bx - ox) / 1000, d = (by - oy) / 1000, D = a * d - b * c;
  return {out: (x, y) => [ox + a * x + c * y, oy + b * x + d * y], into: (x, y) => [((x - ox) * d - (y - oy) * c) / D, ((y - oy) * a - (x - ox) * b) / D]};
}

// --- time ---
export function step(seconds) { const d = on(); return !!d && d.e.hill.step(seconds); }
const used = e => { e.used = seen = Date.now(); dirty = true; };
const roll = e => { if (calm.matches) e.hill.finish(); used(e); };

/** The next answer comes while the person still plays with it: it stays, and its words pass under it. */
export const stay = () => { const d = on(); return d?.e.came && (d.e.hill.moving || d.e.hill.held || Date.now() - d.e.used < USED) ? d.e : null; };
export function carry(e, line, keep) {
  const first = line.text.split(/\s+/).find(w => /[\p{L}\p{N}]/u.test(w)); if (!first) return;
  const [D] = keep({...e.raw, items: e.raw.items.map(q => ({...q, at: first}))}, line.line); known.set(D.raw, e); live.draws.push(D);
}

// --- what is around it ---
const G = $('grip'), C = $('play1'), high = G.querySelector('input'), far = C.querySelector('input'), says = C.querySelector('p'), why = $('why'), go = $('roll');
const words = ({hill, ask}) => {
  if (hill.phase === 'guess') return hill.short ? 'Draw on, down to the ground' : ask;
  if (hill.phase === 'ready') return 'Draw a new guess, or let it roll';
  if (hill.phase !== 'done') return hill.held ? 'Stopped' : 'Rolling';
  const d = Math.abs(hill.gap); return d < .05 ? 'Just where you guessed' : `${d.toFixed(2)} m ${hill.gap > 0 ? 'further' : 'less far'} than you guessed`;
};
let shown = '', told = '', toldAt = 0;
/** After each picture: the handle and the words go where the drawing is now. */
export function frame() {
  const d = on(), e = d?.e, up = !!e?.came; tellMoment(up ? e : null);
  G.hidden = C.hidden = !up; $('c').style.touchAction = up ? 'none' : ''; if (!up) { shown = ''; return; }
  const {hill} = e, {out} = between(d.h), [gx, gy] = out(...grip(hill));
  // in a small window the handle keeps clear of the ball
  G.style.left = Math.max(22, Math.min(gx, out(...toBox(...hill.top))[0] - 28)) + 'px'; G.style.top = Math.max(24, Math.min(innerHeight - 24, gy)) + 'px'; high.value = hill.height;
  const key = [hill.phase, hill.held, hill.short, hill.gap, e.ask].join();
  if (key !== shown) {
    shown = key; const had = C.contains(document.activeElement) && document.activeElement; says.textContent = words(e);
    far.disabled = hill.moving || hill.held; why.hidden = hill.phase === 'guess' || hill.phase === 'ready' || hill.held;
    const label = hill.held ? 'Go on' : hill.phase === 'ready' ? 'Roll' : hill.phase === 'done' ? 'Roll again' : '', icon = hill.phase === 'done';
    go.hidden = !label; if (label) { go.setAttribute('aria-label', label); if (icon) go.dataset.tip = label; else delete go.dataset.tip; go.innerHTML = icon ? `<svg viewBox="0 0 24 24" aria-hidden=true>${AGAIN}</svg>` : label; }
    // the keys stay where they were when what they were on goes away
    if (had && (had.hidden || had.disabled)) (why.hidden ? go : why).focus();
  }
  const [x, y] = out(330, -215), w = C.offsetWidth, h = C.offsetHeight;
  C.style.left = Math.max(6, Math.min(innerWidth - w - 6, x - w / 2)) + 'px'; C.style.top = Math.max(6, Math.min(innerHeight - h - 6, y - h / 2)) + 'px';
}

// --- "Why?" ---
/** Where the ball is goes to the agent's side: at each change, and now and then while it moves. */
function tellMoment(e) {
  const key = e ? [e.hill.phase, e.hill.held, e.hill.height].join() : ''; if (key === told && !(e?.hill.moving && Date.now() - toldAt > TELL)) return;
  told = key; toldAt = Date.now(); post('/moment', e ? e.hill.now() : {gone: true}).catch(x => ST.errs.push(x.message));
}
why.onclick = guard(async () => { const {e} = on(); if (e.hill.moving) e.hill.held = true; used(e); note(); await post('/moment', {...e.hill.now(), why: true}); });
go.onclick = () => { const {e} = on(); if (e.hill.held) e.hill.held = false; else { e.hill.roll(); roll(e); } used(e); };

// --- keys ---
high.oninput = () => { const {e} = on(); e.hill.setHeight(+high.value); used(e); };
far.oninput = () => { const {e} = on(); e.hill.aim(+far.value); used(e); };
far.onkeydown = ev => { if (ev.key !== 'Enter') return; const {e} = on(); if (e.hill.phase !== 'guess') return; if (!e.hill.guessed) e.hill.aim(+far.value); e.hill.endGuess(); roll(e); };

// --- the hand: mouse, finger or pen ---
let pull = null, line = null, drawn = false;
const there = (d, ev) => between(d.h).into(ev.clientX, ev.clientY);
G.onpointerdown = ev => { const d = on(); if (ev.button || !d) return; ev.preventDefault(); G.setPointerCapture(ev.pointerId); G.classList.add('held'); pull = {id: ev.pointerId, by: heightAt(there(d, ev)[1]) - d.e.hill.height}; };
G.onpointermove = ev => { const d = on(); if (pull?.id !== ev.pointerId || !d) return; d.e.hill.setHeight(heightAt(there(d, ev)[1]) - pull.by); used(d.e); };
G.onpointerup = G.onpointercancel = () => { pull = null; G.classList.remove('held'); };

const canvas = $('c');
canvas.addEventListener('pointerdown', ev => {
  drawn = false; const d = on(); if (ev.button || line || !d?.e.came || d.e.hill.moving || d.e.hill.held) return;
  const [x, y] = there(d, ev); if (Math.abs(x) > FW / 2 || Math.abs(y) > FH / 2 + 20) return;
  // no mouse events follow: a line here does not move the window
  ev.preventDefault(); canvas.setPointerCapture(ev.pointerId); line = {id: ev.pointerId, e: d.e, from: [ev.clientX, ev.clientY], first: fromBox(x, y)};
});
canvas.addEventListener('pointermove', ev => {
  const d = on(); if (line?.id !== ev.pointerId || d?.e !== line.e) return;
  const {hill} = d.e; if (!drawn) { if (Math.hypot(ev.clientX - line.from[0], ev.clientY - line.from[1]) < 6) return; drawn = true; hill.startGuess(); hill.draw(...line.first); }
  const {into} = between(d.h); for (const q of ev.getCoalescedEvents?.().length ? ev.getCoalescedEvents() : [ev]) hill.draw(...fromBox(...into(q.clientX, q.clientY))); used(d.e);
});
const letGo = ev => {
  const l = line; if (l?.id !== ev.pointerId) return; line = null; const {hill} = l.e;
  // a tap on the ground is a guess too
  if (!drawn && ev.type === 'pointerup' && l.first[0] > 0 && l.first[1] < .35) { drawn = true; hill.aim(l.first[0]); }
  if (drawn && hill.phase === 'guess') { hill.endGuess(); roll(l.e); }
};
canvas.addEventListener('pointerup', letGo); canvas.addEventListener('pointercancel', letGo);
// the click that ends a line is not a click on the picture
addEventListener('click', ev => { if (drawn && ev.target === canvas) { drawn = false; ev.stopImmediatePropagation(); ev.preventDefault(); } }, true);
