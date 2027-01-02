// The player for one of the owner's own recordings (#4007). It stands over the drawing's place, like the card (deck.mjs). At the word of a part it goes to that
// moment and waits there; the agent plays, pauses, jumps and circles with its marks, and starts to play only when its own voice is done: never two voices at once.
// A hand plays, seeks and circles too, and asks about the moment. The agent's side hears where it stopped. What a moment says in words: video-data.mjs.
import {between} from './living.mjs';
import {on} from './pick.mjs';
import {captionAt, clockOf} from './video-data.mjs';

const E = $('player'), part = s => E.querySelector(s), v = part('video'), stage = part('.pic'), bar = part('input');
const [playing, faster, asks] = ['.go', '.fast', '.ask'].map(part);
const PACE = [1, 1.25, 1.5, 2, .75];
/** How long the voice must be silent before the video speaks, in s; between two sentences of an answer it is shorter. */
const SILENCE = 1.2;
/** How long after the last use the player is taken along into the next answer, and the least time between two moments told while it plays. In ms. */
const HOLD = 180000, TELL = 10000;
/** Farther than this a press is a circle, and a circle smaller than this part of the picture (in %) is none. */
const MOVE = 6, LEAST = 1.5;

/** The player on the screen, as on() gives a drawing; and each one shown: {at, want: to be played when the voice is done, box, label, pace, done: items passed, seen: up to when its marks are done, used, facts}. */
let now = null, told = false, toldAt = 0, resting = 0, press = null;
const states = new Map();
const mine = () => now && states.get(now.key);

// --- the recording ---
function fresh(d) {
  const s = {at: d.D.items[0]?.from ?? 0, want: false, box: null, label: '', pace: 1, done: new Set(), seen: -Infinity, last: clock, used: 0, started: 0, facts: states.get(d.key)?.facts ?? null};
  states.delete(d.key); states.set(d.key, s); if (states.size > 20) states.delete(states.keys().next().value);
  if (!s.facts) learn(d.D.id, s); return s;
}
async function learn(id, s) {
  try { const r = await fetch(`/video/${id}.json`), j = await r.json(); if (!r.ok) throw new Error(j.error); s.facts = {...j, lost: j.there ? '' : 'The recording is no longer at its place. The words are still here.'}; }
  catch (e) { ST.errs.push(`video: ${e.message}`); s.facts = {title: '', seconds: 0, sentences: [], lost: 'This recording is not prepared here.'}; }
  if (mine() === s) open(s); dirty = true;
}
/** The file of the player on the screen goes into the one video element. */
function open(s) {
  const src = s.facts && !s.facts.lost ? `/video/${now.D.id}` : '';
  if (src && v.getAttribute('src') !== src) v.src = src; else if (!src && v.hasAttribute('src')) { v.removeAttribute('src'); v.load(); }
  v.playbackRate = v.defaultPlaybackRate = s.pace; if (src) v.currentTime = s.at;
}
const there = s => !!s?.facts && !s.facts.lost;
function go(s, at) {
  s.at = Math.max(0, Math.min(at, s.facts?.seconds || at)); s.box = null; if (there(s)) v.currentTime = s.at; dirty = true;
}
const setPace = (s, pace) => { s.pace = pace; v.playbackRate = v.defaultPlaybackRate = pace; };
async function play(s) {
  s.want = false; if (!there(s)) return; if (!a.paused) a.pause();
  if (v.ended || s.at >= s.facts.seconds - .1) go(s, 0);
  s.box = null; v.muted = a.muted; s.started = s.used = Date.now();
  try { await v.play(); } catch (e) { if (e.name === 'NotAllowedError') note('Press Play to start the recording.'); else if (e.name !== 'AbortError') { ST.errs.push(`video: ${e.message}`); note('The recording could not be played.'); } }
}

// --- the moment, for the agent's side ---
const moment = s => ({id: now.D.id, at: +s.at.toFixed(1), ...s.box ? {box: s.box} : {}});
const send = guard(async (o, why) => { clearTimeout(resting); told = true; toldAt = Date.now(); await post('/moment', {video: o, ...why ? {why: true} : {}}); });
/** A hand stopped or moved it: told once the hand rests. */
function rest() { clearTimeout(resting); const s = mine(); if (s?.facts?.seconds) resting = setTimeout(() => { if (mine() === s && v.paused) send(moment(s)); }, 250); }
function leave() {
  clearTimeout(resting); v.pause(); const s = mine(); if (s) s.want = false; press = null; lasso(); now = null;
  if (told) post('/moment', {gone: true}).catch(e => ST.errs.push(e.message)); told = false;
}
const ask = () => { const s = mine(); v.pause(); s.used = Date.now(); return run.live ? send(moment(s), true) : tell({place: now.place, video: {at: moment(s).at, ...s.box ? {box: s.box} : {}}}); };

// --- the agent's side: the parts it speaks about, and its marks ---
const wall = at => (run.live ? live.t0 : 0) + at;
/** What has come since the last picture, in its order. What a hand does after one stays until the next. */
function follow(d, s) {
  const parts = d.D.items.map((q, i) => ({at: q.at, how: 'part', i, q})).filter(m => !s.done.has(m.i)), marks = (d.D.marks ?? []).filter(m => wall(m.at) > s.seen);
  for (const m of [...parts, ...marks].filter(m => m.at <= clock).sort((x, y) => x.at - y.at)) {
    if (m.how === 'part') { s.done.add(m.i); v.pause(); go(s, m.q.from); s.label = m.q.t ?? ''; continue; }
    s.seen = Math.max(s.seen, wall(m.at));
    if (m.how === 'play') s.want = true;
    else if (m.how === 'pause') { s.want = false; v.pause(); }
    else if (m.how === 'to') { go(s, m.to); s.label = ''; }
    else if (m.how === 'speed') setPace(s, m.speed);
    else { s.want = false; v.pause(); s.box = m.box; }
  }
}
const voice = () => run.live ? clock < (live.lines.at(-1)?.end ?? 0) + SILENCE : !a.ended;
/** The agent speaks again: the video is silent at once. One that had only just begun goes on after the words. */
export function hush(sameTalk) {
  const s = mine(); if (!s) return;
  if (!v.paused) { v.pause(); s.want = sameTalk && Date.now() - s.started < 2000; } else if (!sameTalk) s.want = false;
}
/** Everything is to be silent: the person spoke, or asked for it. */
export const stop = () => { const s = mine(); if (s) s.want = false; v.pause(); };
export const mute = () => { v.muted = a.muted; };
/** The place of the answer whose player is up, or -1. */
export const up = () => now && !E.hidden ? now.place : -1;
const kept = () => { const s = mine(); return !!s && !!run?.live && Date.now() - s.used < HOLD; };
/** In a talk a player that was used stays for the next words, like a drawing with something chosen. */
export const holds = no => no != null && now?.no === no && kept();
export const stay = () => kept() ? live.draws[run.places[now.place]?.drawn]?.raw ?? null : null;

// --- the page of it ---
const set = (e, k, t) => { if (e[k] !== t) e[k] = t; };
function show() {
  const s = mine(), f = s.facts, still = v.paused, L = f?.seconds || 0, t = f ? `${clockOf(s.at)} / ${clockOf(L)}` : '';
  E.classList.toggle('still', still); E.classList.toggle('lost', !!f?.lost);
  set(part('.name'), 'textContent', !f ? '' : [f.title, s.label].filter(Boolean).join(' · ')); set(part('.time'), 'textContent', t);
  set(part('.none'), 'textContent', f?.lost ?? ''); set(part('.cap'), 'textContent', f ? captionAt(f.sentences, s.at) : '');
  if (f?.width) stage.style.setProperty('--r', f.width / f.height);
  bar.max = L || 1; if (document.activeElement !== bar || !still) bar.value = s.at; bar.disabled = !L; bar.ariaValueText = t; bar.style.setProperty('--p', `${L ? s.at / L * 100 : 0}%`);
  playing.disabled = !there(s); const name = still ? 'Play the recording' : 'Pause the recording'; set(playing, 'ariaLabel', name); if (playing.dataset.tip !== name) playing.dataset.tip = name;
  set(faster, 'textContent', `${s.pace}×`); faster.disabled = !there(s);
  const about = s.box ? 'Explain this part' : 'Explain this moment'; set(asks, 'ariaLabel', about); if (asks.dataset.tip !== about) asks.dataset.tip = about; asks.classList.toggle('lit', !!s.box); asks.disabled = !L || !!run.sent;
  const ring = part('.ring'), b = s.box; ring.toggleAttribute('hidden', !b);
  if (b) for (const [k, n] of Object.entries({cx: b[0] + b[2] / 2, cy: b[1] + b[3] / 2, rx: b[2] / 2, ry: b[3] / 2})) ring.firstElementChild.setAttribute(k, n);
}
/** Lays the player over its place in the drawing, with the camera; it comes and goes with its scene. */
export function frame() {
  const d = on(), leaves = !d && now && run && look !== 'orb' && clock > now.h.end && clock < now.h.end + .7 && PH[now.place] === now.h, next = d?.D.kind === 'video' ? d : leaves ? now : null;
  if (now && next?.key !== now.key) leave();
  const came = next && !now; now = next; E.hidden = !now || !$('ask').hidden; if (!now) return; if (E.hidden) { v.pause(); return; }
  let s = mine(); if (!s || !run.live && !poster && clock < s.last - .05) { s = fresh(now); if (s.facts) open(s); } else if (came) open(s);
  s.last = clock; if (!poster) follow(now, s);
  if (s.want && !voice()) play(s);
  const {out} = between(now.h), P = [[-690, -300], [690, -300], [690, 284], [-690, 284]].map(p => out(...p)), X = P.map(p => p[0]), Y = P.map(p => p[1]), [l, t] = [Math.min(...X), Math.min(...Y)], w = Math.max(...X) - l, h = Math.max(...Y) - t;
  E.style.cssText = `width:${w}px;height:${h}px;font-size:${Math.max(12, Math.min(20, h / 23))}px;transform:translate(${l}px,${t}px);opacity:${Math.max(0, Math.min(1, (clock - now.h.a) / .35, (now.h.end + .7 - clock) / .7))}`;
  show();
}

// --- the hand ---
/** Something a hand did to it. */
const byHand = f => () => { const s = mine(); if (!s) return; s.used = seen = Date.now(); s.label = ''; f(s); show(); };
const toggle1 = byHand(s => { s.want = false; if (v.paused) play(s); else v.pause(); });
const jump = by => byHand(s => { go(s, s.at + by); rest(); })();
playing.onclick = toggle1; asks.onclick = ask;
faster.onclick = byHand(s => setPace(s, PACE[(PACE.indexOf(s.pace) + 1) % PACE.length]));
bar.oninput = byHand(s => { go(s, +bar.value); rest(); });
const where = e => { const r = stage.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * 100, (e.clientY - r.top) / r.height * 100].map(p => Math.max(0, Math.min(100, p))); };
stage.onpointerdown = e => { if (e.button || !there(mine())) return; press = {P: [[e.clientX, e.clientY]], B: [where(e)], drew: false}; stage.setPointerCapture(e.pointerId); };
stage.onpointermove = e => {
  if (!press) return; const l = press.P.at(-1); if (Math.hypot(e.clientX - l[0], e.clientY - l[1]) < (press.drew ? 3 : MOVE)) return;
  if (!press.drew) { press.drew = true; stop(); } press.P.push([e.clientX, e.clientY]); press.B.push(where(e)); lasso(press.P);
};
stage.onpointercancel = () => { press = null; lasso(); };
stage.onpointerup = () => {
  const p = press; press = null; if (!p) return; if (!p.drew) { toggle1(); return; } lasso();
  const xs = p.B.map(q => q[0]), ys = p.B.map(q => q[1]), box = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)].map(n => +n.toFixed(1));
  byHand(s => { s.box = box[2] < LEAST || box[3] < LEAST ? null : box; rest(); })();
};

// --- the video element ---
v.ontimeupdate = () => {
  const s = mine(); if (!s || v.paused || v.seeking) return;
  const was = captionAt(s.facts.sentences, s.at); s.at = v.currentTime; s.used = seen = Date.now(); show();
  const say = captionAt(s.facts.sentences, s.at); if (say && say !== was && Date.now() - toldAt > TELL) send(moment(s));
};
v.onplay = () => { dirty = true; };
v.onpause = () => { const s = mine(); if (s && there(s)) { if (!v.seeking) s.at = Math.min(v.currentTime, s.facts.seconds); if (s.used) rest(); } dirty = true; };
v.onerror = () => { const s = mine(); if (!there(s)) return; s.facts.lost = 'The recording could not be played. The words are still here.'; ST.errs.push(`video: ${v.error?.message || 'not played'}`); dirty = true; };
a.addEventListener('play', stop);

// --- the keys: Space plays and stops it, the arrows go five seconds, Esc lets go of the circle ---
/** True when the key was for the player. While the voice plays, and until the player is used, the keys are the answer's. */
export function key(e) {
  const s = mine(); if (!s || E.hidden || e.metaKey || e.ctrlKey || e.altKey || !$('pop').hidden || /INPUT|SELECT/.test(e.target.tagName) && e.target !== bar) return false;
  if (e.key === 'Escape') { if (!s.box) return false; byHand(q => { q.box = null; rest(); })(); return true; }
  if (!run.live && (!a.paused || !s.used && !a.ended)) return false;
  if (e.key === ' ' && e.target.tagName !== 'BUTTON') { toggle1(); return true; }
  const by = {ArrowLeft: -5, ArrowRight: 5}[e.key]; if (!by || !there(s) && !s.facts?.seconds) return false; jump(by); return true;
}
