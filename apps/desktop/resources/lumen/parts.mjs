// The parts of a drawing by name (#3993): what each one is called, its exact value, and how a touched or circled one is put in words for the agent.
// Every kind of drawing gives its own list of parts; the page, the server and the agent's marks only know {id, name, value}, so a diagram or a
// document needs only its own list here and its own places in touch.js. Pure: used by the server, the page and the check of a drawing.
import {figure, formula} from './graph-data.mjs';

const given = v => v.toLocaleString('en-US', {maximumFractionDigits: 10}).replace('-', '−');
const worked = v => { const f = figure(v); return (f.about ? '≈ ' : '') + f.text; };
const bareName = t => String(t ?? '').replace(/\s*[=≈]\s*$/, '').trim();
const digits = t => String(t).replace(/[^\d.]/g, '');
const MARK = {root: 'where it is 0', highest: 'highest point', lowest: 'lowest point', meet: 'where they meet'};
const axes = d => [d.xl || 'x', d.yl || 'y'];
const place = (d, x, y, show) => { const [xl, yl] = axes(d); return `${xl} ${show(x)}, ${yl} ${show(y)}`; };

const plainItems = more => d => d.items.map((q, i) => ({id: String(i), item: i, name: q.t, value: '', ...more(q, i, d)}));
/** One part of a graph. Its places can be more than one: each is a part of its own. */
function graphParts(d, q, i) {
  const one = o => [{id: String(i), item: i, name: bareName(q.t), value: '', ...o}];
  if (q.runs || q.pts) return one({name: bareName(q.t) || (q.f ? `the curve ${q.f}` : 'the curve'), value: '', about: q.f ? `${axes(d)[1]} = ${q.f}` : '', curve: 1});
  if (q.p) return one({name: bareName(q.t) || 'the point', value: place(d, ...q.p, given)});
  if (q.spots) return q.spots.map(([x, y], k) => ({id: `${i}.${k}`, item: i, name: (bareName(q.t) || MARK[q.mark] || 'the point') + (q.spots.length > 1 ? ` ${k + 1}` : ''), value: place(d, x, y, worked), alias: [q.t, q.mark]}));
  if (q.touch) return one({name: bareName(q.t) || 'the slope', value: `${worked(q.touch[2])} at ${place(d, q.touch[0], q.touch[1], worked)}`, alias: ['tangent', 'slope']});
  if (q.shape) return one({name: bareName(q.t) || 'the area', value: q.say ? (q.say.about ? '≈ ' : '') + q.say.text : '', alias: ['area']});
  return one({name: bareName(q.t) || 'the dashed line', alias: ['asymptote']});
}
function varyParts(d) {
  const row = Object.fromEntries(d.items.map((q, i) => [q.row, i])), {places, runs} = d.vary, x = i => places[i].x.text, out = [];
  if (row.x != null) places.forEach((p, i) => out.push({id: `x${i}`, item: row.x, name: `x = ${p.x.text}`, value: (p.x.about ? '≈ ' : '') + p.x.text, ...p.x.about ? {} : {show: ''}}));
  if (row.slope != null || row.f != null) runs.forEach((s, i) => out.push({id: `s${i}`, item: row.slope ?? row.f, name: `f′(x) between ${x(i)} and ${x(i + 1)}`, value: s > 0 ? '+ (going up)' : '− (going down)'}));
  if (row.slope != null) for (let i = 1; i < places.length - 1; i++) out.push({id: `z${i}`, item: row.slope, name: `f′(${x(i)})`, value: '0 (it turns here)'});
  if (row.f != null) places.forEach((p, i) => out.push({id: `v${i}`, item: row.f, name: `f(${p.x.text})`, value: (p.v.about ? '≈ ' : '') + p.v.text}));
  return out;
}
function codeParts(d) {
  return d.code.map((text, i) => {
    const on = d.items.filter(q => q.line === i + 1), to = on.findLast(q => q.to != null)?.to, notes = on.flatMap(q => [q.note, q.val]).filter(Boolean);
    return {id: `L${i + 1}`, item: d.items.findIndex(q => q.line === i + 1), name: `line ${i + 1}`, value: text.trim(), about: [to != null && `it becomes: ${to.trim()}`, ...notes].filter(Boolean).join('; ')};
  }).filter(p => p.value);
}
function mathParts(d) {
  const rows = [...new Set(d.items.map(q => q.row))];
  return rows.map(r => {
    const on = d.items.filter(q => q.row === r), tex = on.at(-1).tex?.replace(/\\hl(?![a-z])/gi, '') ?? '', note = on.map(q => q.note).filter(Boolean).join('; ');
    // TeX is for the agent; a person sees the line itself
    return {id: `R${r}`, item: d.items.findIndex(q => q.row === r), name: `line ${r + 1}`, value: tex, show: note, about: note};
  });
}
/** The title and the rows of a card, as they stand on it. An agent may also use the plain name of the row. */
function cardParts({card, items}) {
  const one = (row, name, value, id = row, alias = row) => ({id, item: items.findIndex(q => q.row === row), name, value, alias: [alias]});
  // in a list each piece of work is a part of its own, found by its number too
  if (card.work) return [one('title', card.title, ''), ...card.work.map(([who, what], i) => one('work', what, who, 'work' + i, what.split(' · ')[0])), one('waits', ...card.rows.waits)];
  return [one('title', card.title, card.state), ...Object.entries(card.rows).map(([row, [name, value]]) => one(row, name, value))];
}
const step = (q, i, d) => ({about: `step ${i + 1} of ${d.items.length}`});
const ARABIC = /[\u0600-\u06ff]/;
const RELATION = {is: ['is a', 'نوع من'], implements: ['implements', 'ينفّذ'], owns: ['owns', 'يملك'], has: ['has', 'لديه'], uses: ['uses', 'يستخدم']};
/** The name of a member without its type or its brackets: "total: number" is also "total". */
const bareMember = t => t.replace(/\(.*$|\s*:.*$/, '').replace(/^[+#~-]\s*/, '').trim();
const listed = L => L.slice(0, 8).join(', ') + (L.length > 8 ? ` and ${L.length - 8} more` : '');
/** What can be said about a box beside its name. */
function boxAbout(d, q, i, lines) {
  if (d.type === 'sequence') return `taking part, ${d.items.slice(0, i + 1).filter(o => !o.gone).length} of ${d.items.filter(o => !o.gone).length}`;
  const on = d.type === 'mind' ? d.items.filter(o => !o.gone && o.in === i).map(o => o.t) : lines;
  return [d.type === 'mind' && (i ? `a branch of ${d.items[q.in].t}` : 'the centre of the map'), on.length > 0 && `${q.closed ? 'closed, ' : ''}it holds: ${listed(on)}`].filter(Boolean).join('; ');
}
/** The boxes of a diagram, the lines in them, and the links between them. One that was removed comes last, with `gone`; one that is not on the screen at the end has `hidden`. */
function diagramParts(d) {
  const end = d.states?.at(-1), seen = end && new Set(end.items.flatMap(q => [`${q.i}`, ...(q.m ?? []).map(k => `${q.i}.${k}`)]).concat(end.links.map(l => `l${l.k}`))), gone = (id, yes) => yes ? {gone: 1} : seen && !seen.has(id) ? {hidden: 1} : {};
  const boxes = d.items.flatMap((q, i) => {
    const all = q.all?.map(o => o.t) ?? [...(q.has ?? []), ...(q.does ?? [])], now = q.now ?? all.map((_, k) => k);
    return [{id: String(i), item: i, name: q.t, value: '', alias: [q.id, ...q.was ?? []], about: boxAbout(d, q, i, now.map(k => all[k])), ...gone(`${i}`, q.gone)},
      ...all.map((t, k) => ({id: `${i}.${k}`, item: i, name: t, value: '', alias: [bareMember(t), `${q.t}.${bareMember(t)}`, `${q.id}.${bareMember(t)}`], about: `in ${q.t}`, ...gone(`${i}.${k}`, q.gone || !now.includes(k))}))];
  });
  const links = d.links.map((l, k) => {
    const [a, b] = [d.items[l.from].t, d.items[l.to].t], id = `l${k}`, sides = [`${a} ${b}`, `${a} to ${b}`, `${a} → ${b}`, ...l.was ?? []];
    if (d.type === 'sequence') return {id, name: l.t, value: '', alias: sides, about: `${l.how === 'reply' ? 'reply' : 'message'} ${k + 1} of ${d.links.length}, from ${a} to ${b}`, ...gone(id, l.gone)};
    return {id, name: `${a} ${RELATION[l.how][ARABIC.test(a + b) ? 1 : 0]} ${b}`, value: l.t ?? '', alias: [...sides, `${a} ${RELATION[l.how][0]} ${b}`], ...gone(id, l.gone)};
  });
  const all = [...boxes, ...links];
  return [...all.filter(p => !p.gone), ...all.filter(p => p.gone)];
}
/** What a part of a geometry figure is, in its letters: the person may say "AB" as well as its name. */
function geometryAbout({what, on, right, angles}) {
  const all = on.map(k => [k].flat().join('')), id = on.flat().join(''), back = [...on].reverse().join('');
  if (what === 'equal') return {about: `equal ${angles ? 'angles' : 'lines'}: ${listed(all)}`, alias: all};
  if (what === 'angle') return {about: `${right ? 'the right angle' : 'the angle'} ${id}`, alias: [id, back, `angle ${on[1]}`]};
  if (what === 'line') return {about: `the line ${id}`, alias: [id, back]};
  return {about: what === 'circle' ? `the circle around ${id}` : what === 'point' ? `the point ${id}` : on.length > 1 ? `the area of ${id}` : `the area of the circle around ${id}`, alias: what === 'area' || what === 'point' ? [id] : []};
}
const PARTS = {
  steps: plainItems(step), flow: plainItems(step), ring: plainItems(step),
  tree: plainItems((q, i, d) => ({about: i ? `a part of ${d.items[0].t}` : 'the whole'})),
  versus: plainItems((q, i, d) => { const head = d.items.find(o => !o.side === !q.side); return {about: head === q ? 'the name of its side' : `on the side of ${head.t}`}; }),
  time: plainItems(q => ({value: q.when || ''})),
  bars: plainItems(q => ({value: q.say || given(q.v), about: q.say && digits(q.say) !== digits(given(q.v)) ? `drawn as ${given(q.v)}` : ''})),
  number: plainItems(q => ({value: `${q.pre || ''}${given(q.v)}${q.post || ''}`})),
  check: plainItems(q => ({value: q.ok == null ? 'open' : q.ok ? 'yes' : 'no'})),
  picture: d => plainItems(() => ({}))(d).filter((p, i) => d.items[i].box && p.name), clip: () => [],
  sketch: d => plainItems(() => ({}))(d).filter((p, i) => d.items[i].s === 'label' && p.name),
  curve: d => d.items.flatMap((q, i) => graphParts(d, q, i)),
  solid: plainItems((q, i, d) => ({value: q.say?.replace(/^= /, '') ?? '', about: q.part === 'shape' ? '' : q.part === 'around' ? 'the cylinder around it' : `${q.part} of the ${d.solid.around && ['height', 'side'].includes(q.part) ? 'cylinder around it' : d.solid.shape}`, alias: [q.part]})),
  geometry: plainItems(q => ({value: q.say?.replace(/^= /, '') ?? '', ...geometryAbout(q)})),
  diagram: diagramParts, vary: varyParts, code: codeParts, math: mathParts, card: cardParts,
};
const kept = new WeakMap();
/** The parts of a checked drawing: [{id, item, name, value, about}]. One that is played with, and photos, have their own way to be touched. */
export function partsOf(draw) {
  if (!draw) return [];
  if (!kept.has(draw)) kept.set(draw, (PARTS[draw.kind]?.(draw) ?? []).map(p => ({about: '', ...p})));
  return kept.get(draw);
}

// --- a place on a curve ---
/** An x a person can say: a two hundredth of the axis, rounded to 1, 2 or 5. */
export function roundX(draw, x) {
  const raw = (draw.x[1] - draw.x[0]) / 200, unit = 10 ** Math.floor(Math.log10(raw)), size = [1, 2, 5, 10].find(k => k * unit >= raw * .999) * unit;
  return Math.max(draw.x[0], Math.min(draw.x[1], +(Math.round(x / size) * size).toPrecision(10)));
}
/** What a curve is at x: {v, about}. null where it has nothing. */
export function valueAt(draw, id, x) {
  const q = draw.items[+id], runs = q?.runs ?? (q?.pts ? [q.pts] : []);
  const run = runs.find(P => x >= P[0][0] - 1e-9 && x <= P.at(-1)[0] + 1e-9), k = run ? Math.max(1, run.findIndex(p => p[0] >= x - 1e-9)) : 0;
  if (!run?.[k]) return null;
  if (q.f) { const v = formula(q.f)(x); if (Number.isFinite(v)) return {v, about: false}; }
  const [a, b] = [run[k - 1], run[k]], u = b[0] === a[0] ? 0 : (x - a[0]) / (b[0] - a[0]);
  return {v: a[1] + (b[1] - a[1]) * u, about: true};
}
const at = (draw, id, x) => { const r = valueAt(draw, id, x); return r ? (r.about ? '≈ ' : '') + worked(r.v).slice(r.about && worked(r.v).startsWith('≈ ') ? 2 : 0) : 'nothing'; };
/** One chosen part with its exact value; on a curve the place or the piece that was chosen. */
export function describe(draw, {id, x}) {
  const p = partsOf(draw).find(q => q.id === id);
  if (!p || x == null || !p.curve) return p;
  const [xl, yl] = axes(draw);
  if (!Array.isArray(x)) return {...p, name: `${p.name} at ${xl} ${given(x)}`, value: `${yl} ${at(draw, id, x)}`};
  const seen = Array.from({length: 201}, (_, i) => valueAt(draw, id, x[0] + (x[1] - x[0]) * i / 200)?.v).filter(Number.isFinite);
  return {...p, name: `${p.name} from ${xl} ${given(x[0])} to ${given(x[1])}`, value: seen.length ? `${yl} ${at(draw, id, x[0])} at the start, ${at(draw, id, x[1])} at the end, between ${worked(Math.min(...seen))} and ${worked(Math.max(...seen))}` : ''};
}

// --- chosen parts ---
export const CHOSEN_MAX = 16;
/** What a page says was chosen, checked against the drawing itself: [{id, x}]. Names and values never come from the page. */
export function chosen(draw, raw) {
  if (!Array.isArray(raw) || !raw.length || raw.length > CHOSEN_MAX) throw new Error('not a list of parts');
  const parts = partsOf(draw), number = v => typeof v === 'number' && Number.isFinite(v) && v >= draw.x[0] && v <= draw.x[1];
  return raw.map(q => {
    const p = parts.find(o => o.id === q?.id);
    if (!p) throw new Error('no such part');
    if (q.x == null) return {id: p.id};
    if (!p.curve || !(Array.isArray(q.x) ? q.x.length === 2 && q.x.every(number) && q.x[0] < q.x[1] : number(q.x))) throw new Error('no such place on it');
    return {id: p.id, x: q.x};
  });
}
const quoted = p => `"${p.name}"${p.value ? `: ${p.value}` : ''}${p.about ? ` (${p.about})` : ''}`;
const WORDS = 950;
/** The chosen parts in words for the agent, as data: names, exact values, where the figures come from, and the other parts to compare with. */
export function partWords(draw, sel, how = 'touched') {
  const mine = sel.map(s => describe(draw, s)), ids = new Set(sel.map(s => s.id)), rest = partsOf(draw).filter(p => !ids.has(p.id) && !p.gone && !p.hidden);
  const from = draw.example ? ' The figures are an example, made up to explain.' : draw.source ? ` The figures come from: ${draw.source}.` : '';
  const end = ` "This", "that", "it", "here" and "this one" mean ${mine.length > 1 ? 'these parts' : 'this part'}.`, room = WORDS - from.length - end.length;
  const what = `${mine.length > 1 ? `these ${mine.length} parts` : 'this part'} of the drawing`;
  const head = how === 'selected' ? `You lit ${what} for them: ` : `They ${how === 'circled' ? 'circled' : 'touched'} ${what}: `;
  let text = head, left = mine.length;
  for (const p of mine) { const next = quoted(p); if (text.length + next.length > room - 30) break; text += `${next}${--left ? '; ' : '.'}`; }
  if (left) text += `and ${left} more.`;
  let also = '';
  for (const p of rest) { const next = (also ? '; ' : ' Also on it: ') + quoted({...p, about: ''}); if (text.length + also.length + next.length > room - 2) break; also += next; }
  return (text + also + (also ? '.' : '') + from + end).replace(/\s+/g, ' ').trim();
}

// --- the agent's own marks ---
const same = t => String(t ?? '').normalize('NFKC').toLowerCase().replace(/[−–]/g, '-').replace(/[′’]/g, "'").replace(/\s*[=≈]\s*$/, '').replace(/[^\p{L}\p{M}\p{N}=+().'-]/gu, '');
/** The part an agent means: its name as it wrote it, its value, or for code and math the number of the line. */
export function partNamed(draw, name) {
  const parts = partsOf(draw), want = same(name);
  if (!want) return null;
  const line = draw.kind === 'code' || draw.kind === 'math' ? parts.find(p => p.name === `line ${String(name).trim()}`) : null;
  return line ?? parts.find(p => same(p.name) === want) ?? parts.find(p => p.alias?.some(a => same(a) === want)) ?? parts.find(p => same(p.value) === want) ?? null;
}
export const MARKS_MAX = 8;
/** Marks as an agent wrote them, {point | circle: a name or a list of names, x, at}, made ready to draw. One that names nothing on the drawing is left out: the drawing and the words stay. `when`: the second of a word. */
export function marksOf(draw, raw, when) {
  return (Array.isArray(raw) ? raw : []).slice(0, MARKS_MAX).flatMap((m, n) => {
    const how = m?.circle != null ? 'circle' : m?.point != null ? 'point' : null, names = how ? [m[how]].flat().slice(0, 6) : [];
    const found = names.map(t => partNamed(draw, t)).filter(Boolean);
    if (!found.length || found.length < names.length) return [];
    const x = found.length === 1 && found[0].curve && Number.isFinite(m.x) && valueAt(draw, found[0].id, m.x) ? m.x : undefined;
    return [{n, how, ids: [...new Set(found.map(p => p.id))], ...x != null ? {x} : {}, at: when(m)}];
  });
}
