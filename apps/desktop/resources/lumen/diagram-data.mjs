// What a diagram may hold (#3995), checked: known boxes, known relations, nothing that points nowhere. Refused whole when a part is wrong: a diagram with a
// line missing teaches something false. The same rules are in src/agents/visual-answers.ts, where the agent hears what was wrong; visual-answers.test.ts keeps both in step.

/** How many boxes and links each type holds. */
export const DIAGRAMS = {class: {items: [1, 8], links: 12}, sequence: {items: [2, 6], links: 12}, mind: {items: [2, 24], links: 0}};
export const MEMBERS = 6;
/** How many branches a mind map has one behind the other, from its centre. */
export const DEEP = 4;
const MEMBER = 40, TEXT = 34;
/** The words for a relation, as people write them, and the one each is drawn as. */
export const HOWS = {
  class: {is: 'is', 'is a': 'is', extends: 'is', inherits: 'is', implements: 'implements', owns: 'owns', composition: 'owns', has: 'has', aggregation: 'has', uses: 'uses', depends: 'uses', 'depends on': 'uses'},
  sequence: {call: 'call', calls: 'call', reply: 'reply', replies: 'reply', returns: 'reply', return: 'reply'},
  mind: {},
};
const USUAL = {class: 'uses', sequence: 'call'};
export const cut = (t, n = TEXT) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

/** Every line a box ever had, and the numbers of those it has now. */
export const linesOf = q => { const all = q.all ?? ['has', 'does'].flatMap(k => (q[k] ?? []).map(t => ({k, t}))); return {all, now: q.now ?? all.map((_, i) => i)}; };
/** The lines of a box, when they are not too many. */
export function membersOk(L) {
  const out = L.map(v => typeof v === 'number' ? v : cut(v, MEMBER)).filter(v => v !== '');
  if (out.length > MEMBERS) throw new Error('a box with too many lines');
  return out;
}
export function boxOfDiagram(q, i, type, sec, a) {
  const t = cut(q?.t, TEXT);
  if (!t) throw new Error('a box without a name');
  // the whole name is the id, also when what is drawn is cut: links and branches name it as it was written
  const o = {id: String(q.id ?? q.t).trim(), t, at: sec(q.at ?? a), ...q.key ? {key: 1} : {}};
  if (q.closed && type !== 'sequence') o.closed = 1;
  if (type !== 'class') return o;
  for (const k of ['has', 'does']) {
    const L = membersOk([q[k] ?? []].flat());
    if (L.length) o[k] = L;
  }
  membersOk([...o.has ?? [], ...o.does ?? []]);
  return o;
}
export function linkOf(q, type, items, sec, end = v => items.findIndex(o => o.id === String(v ?? '').trim())) {
  const from = end(q?.from), to = end(q?.to), t = cut(q?.t, TEXT);
  if (from < 0 || to < 0) throw new Error('a link to a box that is not there');
  const word = String(q.how ?? USUAL[type]).trim().toLowerCase(), how = Object.hasOwn(HOWS[type], word) ? HOWS[type][word] : null;
  if (!how) throw new Error('no such relation: ' + word.slice(0, 20));
  if (type === 'sequence' && !t) throw new Error('a message without words');
  // a line never comes before what it joins
  const both = Math.max(items[from].at, items[to].at) + .3;
  return {from, to, how, ...t ? {t} : {}, ...q.key ? {key: 1} : {}, at: q.at == null ? both : Math.max(both, sec(q.at))};
}
/** The branches of a mind map: each says what it is `in`, or hangs on the centre, the first one. */
function branchesOf(raw, items) {
  raw.forEach((q, i) => {
    if (!i) { if (q.in != null) throw new Error('the centre is in nothing'); return; }
    const k = q.in == null ? 0 : items.findIndex(o => o.id === String(q.in).trim());
    if (k < 0) throw new Error('a branch of a box that is not there');
    items[i].in = k;
  });
  const deep = (i, n = 0) => { if (!i) return n; if (n > DEEP) throw new Error('a branch too deep, or one that hangs on itself'); return deep(items[i].in, n + 1); };
  const order = items.map((_, i) => [deep(i), i]).sort((a, b) => a[0] - b[0]);
  if (order.at(-1)[0] > DEEP) throw new Error('a branch too deep, or one that hangs on itself');
  // a branch never comes before what it hangs on
  for (const [n, i] of order) if (n) items[i].at = Math.max(items[i].at, items[items[i].in].at + .2);
}
/** {type, items, links} of a checked diagram. sec: the second of a spoken word, a: the first word. */
export function diagramOf(d, sec, a) {
  const type = Object.hasOwn(DIAGRAMS, d.type) ? d.type : null;
  if (!type) throw new Error('no such diagram: ' + String(d.type).slice(0, 20));
  const {items: [least, most], links} = DIAGRAMS[type], L = d.links ?? [];
  if (d.items.length < least || d.items.length > most) throw new Error('too few or too many boxes');
  if (!Array.isArray(L) || L.length > links || (type === 'sequence' && !L.length)) throw new Error('links');
  const items = d.items.map((q, i) => boxOfDiagram(q, i, type, sec, a));
  if (new Set(items.map(o => o.id)).size < items.length) throw new Error('two boxes with the same id');
  if (type === 'mind') branchesOf(d.items, items);
  return {type, items, links: L.map(q => linkOf(q, type, items, sec))};
}
