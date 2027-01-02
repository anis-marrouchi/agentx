// The card on the page (#4012), the same for every type: an arrow opens more detail in place, the round button turns it over, the speech bubble asks the agent about a row.
// Opening and turning never ask anybody. The agent opens and turns it too, with its marks, and the rows it speaks about light up. What stands on it: card-data.mjs.
import {between} from './living.mjs';
import {askAbout, on, chosenOn} from './pick.mjs';

const E = $('deck'), [front, back] = E.querySelectorAll('.face');
const ICON = {
  go: '<path d="m9 18 6-6-6-6"/>', ask: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>', turn: '<path d="M3 12a9 9 0 0 1 15-6.7L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.7L3 16M3 21v-5h5"/>',
  merged: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>', success: '<circle cx="12" cy="12" r="10"/><path d="m8 12 3 3 5-6"/>',
  failure: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/>', closed: '<circle cx="12" cy="12" r="10"/><path d="M8 12h8"/>', open: '<circle cx="12" cy="12" r="10"/>',
};
/** How long a row stays lit after its word, in s. */
const LIT = 3;
/** The card on the screen, and what is open on each one shown: {path: ids, over, spot: ids the agent points at, seen: up to when its marks are done}. */
let now = null, drawn = '';
const states = new Map();

// --- what is open ---
const find = (rows, id) => { for (const r of rows) { const on = r.id === id ? [r] : r.kids && find(r.kids, id); if (on) return on[0] === r ? on : [r, ...on]; } return null; };
/** The way down to a row, as rows. An id that is not there gives an empty way. */
const way = (c, id) => find(c.front, id) ?? [];
function fresh(d) {
  const s = {path: [], over: false, spot: [], seen: -Infinity, last: clock}; states.delete(d.key); states.set(d.key, s);
  if (states.size > 20) states.delete(states.keys().next().value); return s;
}
/** The agent's marks whose word has come since the last picture. What a hand opens after one stays until the next. */
function follow(d, s) {
  const wall = at => (run.live ? live.t0 : 0) + at, c = d.D.card;
  for (const m of [...d.D.marks ?? []].sort((a, b) => a.at - b.at)) {
    if (m.at > clock || wall(m.at) <= s.seen) continue;
    s.seen = wall(m.at); s.spot = [];
    if (m.how === 'turn') { s.over = m.side === 'back'; E.classList.remove('quick'); continue; }
    const id = m.ids[0], on = way(c, id); s.over = c.back.some(r => r.id === id);
    // open goes into the row; pointing shows the level it stands on
    if (!s.over) s.path = (m.how === 'open' && on.at(-1)?.kids ? on : on.slice(0, -1)).map(r => r.id);
    if (m.how !== 'open' || !on.at(-1)?.kids) s.spot = m.ids;
  }
}

// --- the page of it ---
const make = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids); return e; };
const icon = name => { const t = document.createElement('template'); t.innerHTML = `<svg class="i-${name}" viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`; return t.content.firstChild; };
const words = (cls, t) => { const e = make('bdi', cls, t); e.title = t; return e; };
const press = (cls, name, label, act, ...kids) => { const b = make('button', cls, ...kids.length ? kids : [icon(name)]); b.type = 'button'; if (label) b.ariaLabel = b.title = label; b.onclick = act; return b; };
/** Something a hand did. focus: what the keys stand on after it. */
const act = (change, focus) => e => { const s = states.get(now.key); s.spot = []; E.classList.toggle('quick', !e?.detail); change(s); show(); focus && E.querySelector(focus)?.focus({preventScroll: true}); dirty = true; seen = Date.now(); };
const turn = act(s => { s.over = !s.over; }, '.face:not([inert]) .turn');
/** Back up to a level; the keys stand on the row it was opened from. */
const upTo = n => act(s => { s.path.length = n; }, `.front .row[data-id="${states.get(now.key).path[n]}"] button`);
const head = c => make('div', 'top', ...c.mark ? [icon(c.mark)] : [], words('state', c.state), words('ref', c.ref), press('ib turn', 'turn', c.say.turn, turn));
function rowOf(c, r, asks) {
  const text = [...r.i ? [icon(r.i)] : [], words('k', r.k), words('v', r.v)], e = make('li', 'row'); e.dataset.id = r.id;
  e.append(r.kids ? press('main', '', '', act(s => { s.path = way(c, r.id).map(q => q.id); }, '.path button:last-of-type'), ...text, icon('go')) : make('div', 'main', ...text));
  if (asks) e.append(press('ib bubble', 'ask', `${c.say.ask} ${r.k}`, () => askAbout(r.id)));
  return e;
}
function show() {
  const c = now.D.card, s = states.get(now.key), on = s.path.length ? way(c, s.path.at(-1)) : [], key = JSON.stringify([now.key, s.path, c]);
  if (key !== drawn) {
    const held = front.contains(document.activeElement); drawn = key; E.dir = now.h.rtl ? 'rtl' : 'ltr'; E.ariaLabel = `${c.place}: ${c.title}`;
    const path = make('nav', 'path', ...[c.say.up, ...on.slice(0, -1).map(r => r.k)].flatMap((t, i) => [press('', '', '', upTo(i), t), icon('go')]), words('', on.at(-1)?.k ?? ''));
    const list = (rows, asks) => make('ul', 'rows', ...rows.map(r => rowOf(c, r, asks)));
    front.replaceChildren(head(c), on.length ? path : words('title', c.title), list(on.at(-1)?.kids ?? c.front, true)); back.replaceChildren(head(c), words('title', c.say.back), list(c.back));
    if (held) front.querySelector(on.length ? '.path button:last-of-type' : '.row button')?.focus({preventScroll: true});
  }
  E.classList.toggle('over', s.over); front.inert = s.over; back.inert = !s.over;
  const said = !s.path.length && !s.spot.length && now.D.items.findLast(q => q.at <= clock && clock < q.at + LIT)?.row, mine = chosenOn(now.key);
  for (const e of E.querySelectorAll('.row')) { const id = e.dataset.id; e.classList.toggle('lit', mine.includes(id) || s.spot.includes(id) || !!said && c.front.some(r => r.id === id && r.row === said)); }
}

// --- each picture ---
/** Lays the card over its place in the drawing, with the camera; it comes and goes with its scene. */
export function frame() {
  const d = on(), leaves = !d && now && run && look !== 'orb' && clock > now.h.end && clock < now.h.end + .7 && PH[now.place] === now.h;
  if (d?.D.card) now = d; else if (!leaves) now = null;
  E.hidden = !now || !$('ask').hidden; if (E.hidden) return;
  let s = states.get(now.key); if (!s || !run.live && clock < s.last - .05) s = fresh(now);
  s.last = clock; follow(now, s); show();
  const {out} = between(now.h), P = [[-690, -300], [690, -300], [690, 284], [-690, 284]].map(p => out(...p)), X = P.map(p => p[0]), Y = P.map(p => p[1]), [l, t] = [Math.min(...X), Math.min(...Y)], w = Math.max(...X) - l, h = Math.max(...Y) - t;
  // the letters stay big enough to read in a small window
  const size = Math.max(12, Math.min(20, h / 23)), wide = Math.min(w, size * 46);
  E.style.cssText = `width:${wide}px;height:${h}px;font-size:${size}px;transform:translate(${l + (w - wide) / 2}px,${t}px);opacity:${Math.max(0, Math.min(1, (clock - now.h.a) / .35, (now.h.end + .7 - clock) / .7))}`;
}

// --- the keys: up and down go through the rows, Enter opens, Esc goes back one step ---
/** True when the key was for the card. */
export function key(e) {
  if (!now || E.hidden || /INPUT|SELECT/.test(e.target.tagName) || e.metaKey || e.ctrlKey || e.altKey || !$('pop').hidden) return false;
  const s = states.get(now.key), step = {ArrowDown: 1, ArrowUp: -1}[e.key];
  if (e.key === 'Escape') { if (chosenOn(now.key).length) return false; if (s.over) turn(); else if (s.path.length) upTo(s.path.length - 1)(); else return false; return true; }
  if (!step) return false;
  const all = [...E.querySelectorAll('.face:not([inert]) .row')].map(r => r.querySelector('button')).filter(Boolean); if (!all.length) return false;
  const i = all.findIndex(b => b.closest('.row').contains(document.activeElement)); E.classList.add('quick');
  all[i < 0 ? step > 0 ? 0 : all.length - 1 : (i + step + all.length) % all.length].focus(); seen = Date.now(); return true;
}
