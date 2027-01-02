// A diagram that changes while they talk about it (#3995): a branch opens or closes, a box is added, removed or changed, the view goes near one part, a part is lit.
// The diagram keeps every box, line and link it ever had, so the id of a part never changes; `states` say what stands on the screen from which second on.
// A change that is not possible is left out, with the reason in `missed`: the drawing and the words stay. Pure, as drawing.mjs.
import {DIAGRAMS, DEEP, boxOfDiagram, linkOf, linesOf, membersOk, cut} from './diagram-data.mjs';
import {partNamed} from './parts.mjs';

/** The changes one diagram takes in its life, and the parts one change may light. */
export const CHANGES_KEPT = 80;
const LIT_MAX = 6;
/** Before every word: what was there from the start, and when something was added that is there already. */
const START = -1e9, ADDED = -99;
export const WAYS = ['open', 'close', 'add', 'links', 'remove', 'set', 'zoom', 'select'];

// --- the tree of a mind map ---
const branches = (M, i) => M.items.flatMap((q, k) => !q.gone && q.in === i ? [k] : []);
const under = (M, i) => branches(M, i).flatMap(k => [k, ...under(M, k)]);
const above = (M, i) => M.items[i].in == null ? [] : [M.items[i].in, ...above(M, M.items[i].in)];
/** The side of each branch of the centre: always the lighter one, so both fill in the order they are told. */
function sides(M, root) {
  const load = [0, 0], out = new Map();
  for (const k of branches(M, root)) { const s = load[1] < load[0] ? 1 : 0; out.set(k, s); load[s] += 1 + under(M, k).length; }
  return out;
}
const sideOf = (M, i) => { const top = [i, ...above(M, i)].at(-2); return top == null ? 0 : M.items[top].side ?? 0; };

// --- what is on the screen ---
/** A box near which one looks, with the ones it is linked to. */
const nearTo = (M, i) => new Set([i, ...M.links.flatMap(l => l.gone ? [] : l.from === i ? [l.to] : l.to === i ? [l.from] : [])]);
function visible(M) {
  if (M.type === 'mind') { const open = i => [i, ...M.items[i].closed ? [] : branches(M, i).flatMap(open)]; return open(M.zoom ?? 0); }
  const near = M.zoom == null ? null : nearTo(M, M.zoom);
  return M.items.flatMap((q, i) => q.gone || near && !near.has(i) ? [] : [i]);
}
/** One state as a small diagram of its own: `i`, `m` and `k` are the numbers of its boxes, lines and links in the whole. */
function view(M) {
  const on = visible(M), at = new Map(on.map((i, n) => [i, n])), turned = M.type === 'mind' && M.zoom != null ? sides(M, M.zoom) : null;
  const items = on.map(i => {
    const q = M.items[i], o = {i, t: q.t, ...q.key ? {key: 1} : {}};
    if (M.type === 'mind') {
      const top = turned && [i, ...above(M, i)].find(k => turned.has(k)), inside = q.closed ? under(M, i).length : 0;
      return {...o, in: i === on[0] ? -1 : at.get(q.in), side: turned ? turned.get(top) ?? 0 : sideOf(M, i), ...inside ? {more: inside} : {}};
    }
    const {all, now} = linesOf(q); if (!now.length) return o;
    if (q.closed) return {...o, more: now.length};
    const m = [...now].sort((a, b) => (all[a].k === 'does') - (all[b].k === 'does')), of = k => m.filter(n => all[n].k === k).map(n => all[n].t);
    return {...o, m, ...of('has').length ? {has: of('has')} : {}, ...of('does').length ? {does: of('does')} : {}};
  });
  return {items, links: M.links.flatMap((l, k) => l.gone || !at.has(l.from) || !at.has(l.to) ? [] : [{k, from: at.get(l.from), to: at.get(l.to), how: l.how, ...l.t ? {t: l.t} : {}, ...l.key ? {key: 1} : {}}])};
}

// --- one change ---
const no = why => { throw new Error(why); };
function partOf(M, name) {
  const p = typeof name === 'object' && name ? between(M, name) : partNamed({kind: 'diagram', type: M.type, items: M.items, links: M.links}, name);
  return p && !p.gone ? p : no('no such part: ' + String(name?.from ?? name).slice(0, 30));
}
/** A link by its two ends. */
function between(M, {from, to}) { const [a, b] = [boxNamed(M, from), boxNamed(M, to)], k = M.links.findIndex(l => !l.gone && l.from === a && l.to === b); return k < 0 ? null : {id: `l${k}`}; }
const boxNamed = (M, name) => partOf(M, name).item ?? no('a link, not a box');
/** What a change is about must be seen: the branches above it open, and the view goes back when it stands outside of it. */
function show(M, i) {
  for (const k of above(M, i)) delete M.items[k].closed;
  if (M.zoom != null && !visible(M).includes(i)) M.zoom = null;
}
const inside = (M, i) => M.type === 'mind' ? branches(M, i).length : M.type === 'class' ? linesOf(M.items[i]).now.length : 0;
const living = L => L.filter(q => !q.gone).length;

function addBox(M, q) {
  const o = boxOfDiagram(q, M.items.length, M.type, () => ADDED, 0), {items: [, most]} = DIAGRAMS[M.type];
  if (living(M.items) >= most) no('too many boxes');
  if (M.items.some(b => !b.gone && b.id === o.id)) no('two boxes with the same id');
  if (M.type === 'mind') {
    o.in = q.in == null ? 0 : boxNamed(M, q.in);
    if (above(M, o.in).length + 1 > DEEP) no('a branch too deep');
    if (!o.in) { const load = [0, 1].map(s => branches(M, 0).filter(k => M.items[k].side === s).reduce((n, k) => n + 1 + under(M, k).length, 0)); o.side = load[1] < load[0] ? 1 : 0; }
    delete M.items[o.in].closed;
  }
  M.items.push(o); return M.items.length - 1;
}
function addTo(M, c) {
  const links = [c.links ?? []].flat(); if (M.type === 'mind' && links.length) no('a mind map has branches, not links');
  const made = c.add == null ? null : addBox(M, c.add);
  for (const q of links) {
    if (living(M.links) >= DIAGRAMS[M.type].links) no('too many links');
    M.links.push(linkOf(q, M.type, M.items, () => ADDED, v => boxNamed(M, v)));
  }
  if (made == null && !links.length) no('nothing to add');
  for (const i of [...made == null ? [] : [made], ...M.links.slice(links.length ? -links.length : M.links.length).flatMap(l => [l.from, l.to])]) show(M, i);
}
function removeFrom(M, name) {
  const p = partOf(M, name), [i, m] = p.id.split('.').map(Number);
  if (p.id[0] === 'l') M.links[+p.id.slice(1)].gone = 1;
  else if (m != null) { const {all, now} = linesOf(M.items[i]); Object.assign(M.items[i], {all, now: now.filter(k => k !== m)}); show(M, i); }
  else {
    if (M.type === 'mind' && !i) no('the centre of the map stays');
    for (const k of M.type === 'mind' ? [i, ...under(M, i)] : [i]) M.items[k].gone = 1;
    for (const l of M.links) if (M.items[l.from].gone || M.items[l.to].gone) l.gone = 1;
    if (M.zoom != null && M.items[M.zoom].gone) M.zoom = null;
  }
  if (living(M.items) < DIAGRAMS[M.type].items[0] && M.type !== 'mind' || M.type === 'sequence' && !living(M.links)) no('too little would be left');
}
/** New lines of a box: one that was there before keeps its number. */
function setLines(q, c) {
  const {all, now} = linesOf(q), list = k => c[k] === undefined ? now.filter(n => all[n].k === k).map(n => all[n].t) : [c[k] ?? []].flat(), L = [...all];
  const next = ['has', 'does'].flatMap(k => membersOk(list(k)).map(t => { const n = L.findIndex(o => o.k === k && o.t === t); return n < 0 ? L.push({k, t}) - 1 : n; }));
  membersOk(next); Object.assign(q, {all: L, now: [...new Set(next)]}); delete q.closed;
}
function setPart(M, c) {
  const p = partOf(M, c.set), link = p.id[0] === 'l', q = link ? M.links[+p.id.slice(1)] : M.items[p.item], t = cut(c.t);
  if (!link && p.id.includes('.')) no('a line changes with its box');
  if (t && t !== q.t) { q.was = [...q.was ?? [], ...q.t ? [q.t] : []]; q.t = t; }
  if (c.key != null) { if (c.key) q.key = 1; else delete q.key; }
  if (link && c.how != null) q.how = linkOf({...c, t: q.t ?? c.t}, M.type, M.items, () => ADDED, () => 0).how;
  if (!link && M.type === 'class' && (c.has !== undefined || c.does !== undefined)) setLines(q, c);
  for (const i of link ? [q.from, q.to] : [p.item]) show(M, i);
}
function zoomTo(M, name) {
  if (String(name).trim().toLowerCase() === 'all') { M.zoom = null; return; }
  let i = boxNamed(M, name);
  if (M.type === 'mind') { if (!branches(M, i).length) i = M.items[i].in ?? 0; delete M.items[i].closed; }
  M.zoom = M.type === 'mind' && !i ? null : i;
}
/** Makes one change. Gives the ids of the parts it lights, or null. */
function make(M, c) {
  if (c?.open != null || c?.close != null) {
    const i = boxNamed(M, c.open ?? c.close); if (!inside(M, i)) no('nothing inside it');
    if (c.close == null) { show(M, i); delete M.items[i].closed; } else M.items[i].closed = 1;
  } else if (c?.add != null || c?.links != null) addTo(M, c);
  else if (c?.remove != null) removeFrom(M, c.remove);
  else if (c?.set != null) setPart(M, c);
  else if (c?.zoom != null) zoomTo(M, c.zoom);
  else if (c?.select != null) {
    const found = [c.select].flat().slice(0, LIT_MAX).map(t => partOf(M, t));
    for (const p of found) { const l = p.item == null ? M.links[+p.id.slice(1)] : null; for (const i of l ? [l.from, l.to] : [p.item]) show(M, i); if (p.id.includes('.')) delete M.items[p.item].closed; }
    return [...new Set(found.map(p => p.id))];
  } else no('not a change');
  return null;
}

/** A checked diagram with what happens to it: {…, states: [{n, at, items, links}], picks: [{n, at, ids}]}, n: which change. One that only stands there stays as it was. `when`: the second of a change. */
export function changing(r, raw, when) {
  const list = (Array.isArray(raw) ? raw : []).slice(0, CHANGES_KEPT);
  if (!list.length && r.type !== 'mind' && !r.items.some(q => q.closed)) return r;
  let M = {type: r.type, items: r.items, links: r.links, zoom: null}, last = START;
  if (r.type === 'mind') { const side = sides(M, 0); M.items = M.items.map((q, i) => side.has(i) ? {...q, side: side.get(i)} : q); }
  const states = [{n: -1, at: START, ...view(M)}], picks = [], missed = [];
  for (const [n, c] of list.entries()) {
    const next = structuredClone(M); let ids;
    try { ids = make(next, c); } catch (e) { missed.push({n, why: e.message}); continue; }
    M = next; const now = view(M), was = states.at(-1); if (!c.done) last = Math.max(last, when(c));
    if (JSON.stringify([now.items, now.links]) !== JSON.stringify([was.items, was.links])) { if (c.done) Object.assign(was, now); else states.push({n, at: last, ...now}); }
    if (ids && !c.done) picks.push({n, at: last, ids});
  }
  if (raw?.length > CHANGES_KEPT) missed.push({n: CHANGES_KEPT, why: `more than ${CHANGES_KEPT} changes`});
  return {type: r.type, items: M.items, links: M.links, states, ...picks.length ? {picks} : {}, ...missed.length ? {missed} : {}};
}
