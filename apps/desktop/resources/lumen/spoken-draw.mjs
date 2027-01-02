// A drawing on words that are being said. An agent's drawing names, per part, the spoken word it comes with ("at"); here those words are
// found in the lines of the talk, and the scenes around them become one drawn scene with the words under it. Pure: no page, no clock.
import {drawing} from './drawing.mjs';

/** How long a drawing stays after its last part, and how far apart parts come that are all late. In seconds. */
const STAY = 5, APART = .25, NEVER = 1e9;
/** How long ago the parts of a drawing that is shown again came: longer than any of them takes to appear. */
const BEFORE = 12;
const ROW = 6;
const bare = t => String(t).toLowerCase().normalize('NFKC').match(/[\p{L}\p{M}\p{N}]+/gu)?.join('') || '';

/** Where a cue is said: one word or a few in a row, "word#2" for the second time it is said. First after `from`, else anywhere. -1: not said (yet). */
export function find(words, cue, from = 0) {
  const [, text, nth] = /^(.*?)(?:#(\d+))?$/s.exec(String(cue ?? '').trim()), want = text.split(/\s+/).map(bare).filter(Boolean);
  if (!want.length) return -1;
  const hits = words.flatMap((w, i) => want.every((x, k) => words[i + k] === x) ? [i] : []);
  return (nth ? hits[nth - 1] : hits.find(i => i >= from) ?? hits[0]) ?? -1;
}

/** The place in the talk of each part. A part whose word is not said comes with the part before it; at the end of the list it waits (-1). */
function partsIn(items, words, from = 0) {
  const at = items.map(q => { const i = find(words, q?.at, from); if (i >= from) from = i; return i; });
  const last = at.findLastIndex(i => i >= 0);
  for (let i = 0; i < last; i++) if (at[i] < 0) at[i] = i ? at[i - 1] : at.find(n => n >= 0);
  return at;
}

/** The same for the links of a diagram. undefined: it has no word of its own and comes with the two it joins. */
function linksIn(links, words) {
  const own = links.flatMap((q, i) => q?.at == null ? [] : [i]), at = partsIn(own.map(i => links[i]), words);
  return links.map((q, i) => own.includes(i) ? at[own.indexOf(i)] : undefined);
}

/** The place in the talk of each mark of the agent, in the order they are said. -1: its word is not said (yet), then it is not shown. */
function marksIn(marks, words, from) {
  return marks.map(m => { const i = find(words, m?.at, from); if (i >= from) from = i; return i; });
}

/** The same for the changes of a diagram. undefined: it happened in an answer before this one. */
function turnsIn(change, words, from) {
  const own = change.flatMap((c, i) => c?.done ? [] : [i]), at = partsIn(own.map(i => change[i]), words, from);
  return change.map((c, i) => own.includes(i) ? at[own.indexOf(i)] : undefined);
}
const heard = L => L.filter(i => i >= 0);

const rows = place => {
  const w = place.lines.flat().map(x => ({...x, k: 0})), size = Math.ceil(w.length / Math.ceil(w.length / ROW)), r = [];
  for (let i = 0; i < w.length; i += size) r.push(w.slice(i, i + size));
  return r;
};

/** A drawing they touched, in the answer to it: there from the answer's first word, with no word of its own. */
function again(D, places, all, words) {
  const first = D.start ? all.findIndex(o => o.w === D.start) : all.findIndex(o => places[o.p].n >= D.from); if (first < 0) return null;
  const marks = marksIn(D.raw.marks, words, first), turns = turnsIn(D.raw.change, words, first);
  return {D, words, at: [], links: [], marks, turns, p: all[first].p, lastSaid: Math.max(first, ...marks, ...heard(turns))};
}

/** One drawing's span: the first scene it may take. null: it waits for a line that may still come. */
function open(D, places, all, after, over) {
  const words = all.map(o => places[o.p].n >= D.from ? bare(o.w.t) : '');
  if (D.kept) return again(D, places, all, words);
  const at = D.raw.still ? [] : partsIn(D.raw.items, words), links = D.raw.still ? [] : linksIn(D.raw.links, words), first = [...at, ...links].filter(i => i >= 0);
  const start = first.length ? Math.min(...first) : 0, marks = marksIn(D.raw.marks, words, start), turns = turnsIn(D.raw.change, words, start), said = D.raw.still ? heard([...marks, ...turns]) : first;
  if (!said.length) return null;
  let p = D.start ? all.find(o => o.w === D.start)?.p ?? places.length : all[Math.min(...said)].p;
  // a drawing that came after its words starts with the next scene after it came, it never changes the one being read
  if (!D.start && D.since > 0) { const next = places.findIndex(q => q.lines[0][0].at > D.since); p = Math.max(p, next < 0 ? places.length : next); }
  p = Math.max(p, after + 1);
  if (p >= places.length) { if (!over) return null; throw new Error('the drawing came after its words'); }
  return {D, words, at, links, marks, turns, p, lastSaid: Math.max(...said, ...marks, ...heard(turns))};
}

/** The seconds of the changes, each after the one before it: what was said is kept, what is not said yet waits, and comes at the end when nothing more will be said. */
function turnTimes(draw, turns, {a, end, late, shown}) {
  const all = [...draw.states ?? [], ...draw.picks ?? []].filter(s => s.n >= 0), time = new Map(all.map(s => [s.n, {at: s.at}])); let last = -Infinity;
  for (const [n, o] of [...time].sort((x, y) => x[0] - y[0])) {
    if (turns[n] < 0) o.at = end; else if (turns[n] < a) o.at += late();
    o.at = Math.max(o.at, last); shown(o, n); last = o.at;
  }
  for (const s of all) s.at = time.get(s.n).at;
}

function build({D, words, at, links, marks, turns, p, lastSaid}, end, places, all, now, over) {
  const waits = at.includes(-1) || links.includes(-1) || marks.includes(-1) || turns.includes(-1), still = D.raw.still, lastAt = all[lastSaid].w.at;
  let q = Math.max(p, all[lastSaid].p);
  // one that is played with, or has parts they chose, stays: the words after it pass under it
  while (q + 1 < places.length && (D.raw.kind === 'live' || D.raw.kind === 'video' || D.held || waits || places[q + 1].lines[0][0].at < lastAt + STAY)) q++;
  q = Math.min(q, end);
  const a = all.findIndex(o => o.p === p), b = all.findLastIndex(o => o.p === q), W = all.map(o => o.w);
  const cue = (v, or) => { const i = find(words, v); return i < 0 ? or : i; };
  const items = D.raw.items.map((o, i) => ({...o, at: at[i] < 0 ? b : at[i],
    ...o.go ? {go: {...o.go, at: cue(o.go.at, at[i] < 0 ? b : at[i])}} : {}, ...o.spin ? {spin: {...o.spin, at: cue(o.spin.at, at[i] < 0 ? b : at[i])}} : {}}));
  const joins = D.raw.links.map((o, i) => { const {at: cued, ...rest} = o; return still ? {...rest, at: a} : links[i] == null ? rest : {...rest, at: links[i] < 0 ? b : links[i]}; });
  if (still) for (const o of items) { o.at = a; for (const k of ['go', 'spin']) if (o[k]) o[k].at = a; }
  const draw = drawing({...D.raw, items, ...joins.length ? {links: joins} : {}, marks: D.raw.marks.map((m, i) => ({...m, at: Math.max(0, marks[i])})), change: D.raw.change.map((c, i) => turns[i] === undefined ? c : {...c, at: turns[i] < 0 ? b : turns[i]}), close: D.raw.close == null ? undefined : still ? a : cue(D.raw.close, b)}, W, a, b);
  if (still && !D.kept && !draw.marks && !draw.picks && !(draw.states?.length > 1)) throw new Error('no part of the drawing before it is named');
  let late = 0;
  const shown = (o, i) => { if (D.seen[i] != null) o.at = Math.min(o.at, D.seen[i]); if (o.at <= now) D.seen[i] = o.at; };
  // the same drawing once more is there at once, with all its parts
  if (still) { for (const o of [...draw.items, ...draw.links ?? []]) for (const q of [o, o.go, o.spin]) if (q) q.at -= BEFORE; if (draw.close != null) draw.close -= BEFORE; }
  else {
    const come = (o, said, n) => {
      if (said < 0) o.at = over ? W[b].to - .2 : NEVER;
      else if (said < a) o.at += APART * late++;
      // what is on the screen stays there
      shown(o, n);
    };
    draw.items.slice(0, at.length).forEach((o, i) => come(o, at[i], i));
    // a branch comes with what it hangs on, or after it
    const hang = o => { if (o?.in == null) return; const on = draw.items[o.in]; hang(on); o.at = Math.max(o.at, on.at + .2); };
    draw.items.forEach(hang);
    // a link comes with its own word, and never before the two it joins
    draw.links?.slice(0, links.length).forEach((o, i) => { o.at = Math.max(o.at, ...[o.from, o.to].map(k => draw.items[k].at + .3)); come(o, links[i] ?? a, draw.items.length + i); });
  }
  draw.marks = draw.marks?.filter(m => marks[m.n] >= 0);
  draw.marks?.forEach(m => { if (marks[m.n] < a) m.at += APART * late++; shown(m, D.raw.items.length + D.raw.links.length + m.n); });
  const before = D.raw.items.length + D.raw.links.length + D.raw.marks.length;
  turnTimes(draw, turns, {a, end: over ? W[b].to - .2 : NEVER, late: () => APART * late++, shown: (o, n) => shown(o, before + n)});
  D.start ??= W[a];
  return {p, q, place: {move: 'plain', set: places[p].set, draw, drawn: D.n, lines: places.slice(p, q + 1).flatMap(rows)}};
}

/** A drawing as it came, kept with the talk. from: the first line it belongs to. since: when it came, in the talk's seconds (0: with its line). */
export const keep = (raw, from = 0, since = 0) => (Array.isArray(raw) ? raw : [raw]).map(r => ({raw: {...r, items: Array.isArray(r?.items) ? r.items : [], links: Array.isArray(r?.links) ? r.links : [], marks: Array.isArray(r?.marks) ? r.marks : [], change: Array.isArray(r?.change) ? r.change : []}, from, since, seen: []}));

/** Drawings that came with a line, added to those of the talk. The agent's marks on the touched drawing that is still there go on that one. */
export function add(draws, raw, from, since) {
  for (const D of keep(raw, from, since)) {
    const was = draws.at(-1);
    if (D.raw.still && was?.kept && was.raw.no === D.raw.no) { was.raw.marks = D.raw.marks; was.raw.change = D.raw.change; was.seen.length = Math.min(was.seen.length, was.raw.items.length + was.raw.links.length); } else draws.push(D);
  }
}
/** The touched drawing, for an answer that starts after a pause: whole at once, and it stays until they let go or another drawing comes. */
export const carried = (raw, from = 0) => ({...keep({...raw, marks: [], change: raw.change?.map(c => ({...c, done: 1})), still: 1}, from)[0], kept: true, held: true});

/**
 * The scenes of a talk with its drawings in them. places: word scenes ({set, lines, n: line}), draws: from keep(), now: the talk's second,
 * over: no line can follow any more (the end of a line is not the end of the talk). A drawing that cannot be shown is marked `failed` with the reason, and its words stay as they were.
 */
export function withDrawings(places, draws, now = 0, over = false) {
  const all = places.flatMap((p, i) => p.lines.flat().map(w => ({w, p: i}))), spans = [], safe = (D, f) => { try { return f(); } catch (e) { D.failed = e.message; return null; } };
  draws.forEach((D, i) => { D.n = i; });
  for (const D of draws) if (!D.failed) { const s = safe(D, () => open(D, places, all, spans.findLast(s => !s.D.kept)?.p ?? -1, over)); if (!s) continue; if (spans.at(-1)?.D.kept && spans.at(-1).p >= s.p) spans.pop(); spans.push(s); }
  const drawn = spans.map((s, i) => safe(s.D, () => build(s, (spans[i + 1]?.p ?? places.length) - 1, places, all, now, over))).filter(Boolean);
  const out = [];
  for (let i = 0; i < places.length;) { const d = drawn.find(x => x.p === i); out.push(d ? d.place : places[i]); i = d ? d.q + 1 : i + 1; }
  return out;
}
