// A diagram that changes (#3995): one layout for each of its states (change.mjs). Between two of them what stays glides to its new place, what goes fades and what
// comes is drawn. O.turn(t) puts the objects of second t into O, always in the same array, so touching and lighting work as on any drawing. Loaded after mind.js.
const TURN = {glide: .7, fade: .4, come: .35, link: .65, each: .08, points: 40};
const turnCalm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion:reduce)');

// --- one state ---
/** A state as a diagram of its own. What is new in it comes after the glide has begun; what was there keeps its second. */
function turnPart(d, s, was) {
  const had = (L, k, v) => L?.some(q => q[k] === v); let fresh = 0;
  const items = s.items.map(q => { const at = d.items[q.i].at; return {...q, at: !was || had(was.items, 'i', q.i) ? at : Math.max(at, s.at + TURN.come + TURN.each * fresh++)}; });
  const links = s.links.map(l => { const at = d.links[l.k].at, both = Math.max(items[l.from].at, items[l.to].at) + .3; return {...l, at: !was || had(was.links, 'k', l.k) ? at : Math.max(at, both, s.at + TURN.link)}; });
  return {kind: 'diagram', type: d.type, items, links};
}
/** Lays a state out, with the ids of the whole diagram on its objects. */
function turnLay(part, rtl, O, pens) {
  const from = O.length, whole = i => String(part.items[+i].i);
  const id = i => { const t = String(i); if (t[0] === 'l') return `l${part.links[+t.slice(1)].k}`; const [a, n] = t.split('.'); return n == null ? whole(a) : `${whole(a)}.${part.items[+a].m[+n]}`; };
  diagramFigure(part, rtl, O, {...pens, mine: (i, f) => pens.mine(id(i), f)});
  const L = O.splice(from);
  for (const o of L) { if (o.in != null) o.in = whole(o.in); if (o.life != null) o.life = whole(o.life); }
  return L;
}
/** Finds each object of a state in the one before: the same part, the same kind of stroke, the same words. */
function turnPairs(L, was, at) {
  const names = (M, f) => { const n = new Map(); for (const o of M) { const k = [o.i, o.life, o.T ? `T ${o.T.join(' ')}` : o.area ? 'area' : `P ${o.dash ? 1 : 0}`].join('|'), c = n.get(k) ?? 0; n.set(k, c + 1); f(`${k}|${c}`, o); } };
  const old = new Map(); names(was, (k, o) => old.set(k, o));
  names(L, (k, o) => { const w = old.get(k); if (w) { o.was = w; o.at = w.at; o.D = w.D; old.delete(k); } else o.at = Math.max(o.at, at + TURN.come); });
  return [...old.values()].filter(o => o.at <= at);
}

// --- between two states ---
const turnEase = u => u * u * (3 - 2 * u), turnMix = (a, b, u) => a + (b - a) * u, turnSpot = (p, q, u) => [turnMix(p[0], q[0], u), turnMix(p[1], q[1], u)];
/** The same number of points on a line, evenly over its length. */
function turnPoints(P, n) {
  const far = [0]; for (let i = 1; i < P.length; i++) far.push(far[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  let i = 1; return Array.from({length: n}, (_, k) => { const v = far.at(-1) * k / (n - 1); while (i < P.length - 1 && far[i] < v) i++; const l = far[i] - far[i - 1]; return turnSpot(P[i - 1], P[i], l ? Math.min(1, (v - far[i - 1]) / l) : 0); });
}
/** A frame between two sizes: its corners, moved with the box around it. */
function turnBox(a, b, u) {
  const A = around(a.P), B = around(b.P), to = A.map((v, k) => turnMix(v, B[k], u)), put = (v, k) => B[k + 2] - B[k] < .01 ? to[k] : to[k] + (v - B[k]) * (to[k + 2] - to[k]) / (B[k + 2] - B[k]);
  return diagramCorners(b.P).map(([x, y]) => [put(x, 0), put(y, 1)]);
}
const turnSame = (a, b) => a.T ? ['x', 'y', 's', 'hw'].every(k => Math.abs(a[k] - b[k]) < .01) : (a.P ?? a.area).length === (b.P ?? b.area).length && (a.P ?? a.area).every((p, i) => Math.abs(p[0] - (b.P ?? b.area)[i][0]) + Math.abs(p[1] - (b.P ?? b.area)[i][1]) < .01);
function turnBetween(a, b, u) {
  if (turnSame(a, b)) return b;
  const o = {...b, full: undefined};
  if (b.T) for (const k of ['x', 'y', 's', 'lh', 'hw']) o[k] = turnMix(a[k], b[k], u);
  else if (b.area) o.area = b.area.map((p, i) => turnSpot(a.area[i], p, u));
  else {
    const n = b.dash ? Math.max(TURN.points, Math.ceil(b.len / 10)) : TURN.points;
    if (b.link) { const [A, B] = [turnPoints(a.P, n), turnPoints(b.P, n)]; o.P = A.map((p, i) => turnSpot(p, B[i], u)); } else { o.P = turnBox(a, b, u); if (b.dash) o.P = turnPoints(o.P, n); }
    o.len = o.P.reduce((sum, p, i) => i ? sum + Math.hypot(p[0] - o.P[i - 1][0], p[1] - o.P[i - 1][1]) : 0, 0);
  }
  return o;
}

/** Lays out every state of d. O holds what does not change (where its figures come from) and gets the first state. */
function turnFigure(d, rtl, O, {arrow, loop, ...pens}) {
  const S = d.states, always = O.splice(0), glide = turnCalm?.matches ? 0 : TURN.glide;
  const state = t => { let k = 0; while (k < S.length - 1 && S[k + 1].at <= t) k++; return k; };
  const parts = [], lists = [], gone = [];
  S.forEach((s, k) => { parts[k] = turnPart(d, s, S[k - 1]); lists[k] = turnLay(parts[k], rtl, O, pens); gone[k] = k ? turnPairs(lists[k], lists[k - 1], s.at) : []; });
  // the marks of a state stand on its own places, and go with it
  S.forEach((s, k) => {
    const marks = (d.marks ?? []).filter(m => state(m.at) === k).map(m => k ? {...m, at: Math.max(m.at, s.at + TURN.glide)} : m); if (!marks.length) return;
    O.push(...lists[k]); layMarks({...parts[k], marks}, O, {arrow, loop}); const made = O.splice(0).slice(lists[k].length), end = S[k + 1]?.at;
    always.push(...made.filter(o => end == null || o.at < end).map(o => end == null ? o : {...o, off: Math.min(o.off ?? Infinity, end)}));
  });
  /** An object of state k at second t; a change that comes during another one starts from where things are. */
  const place = (o, k, t) => { const u = glide ? (t - S[k].at) / glide : 1; return !o.was || u >= 1 ? o : turnBetween(place(o.was, k - 1, S[k].at), o, turnEase(Math.max(0, u))); };
  // words that go from a part that stays (the number of a closed one) go sooner: its name may glide over their place
  const stays = (o, k) => o.T && o.i != null && lists[k].some(q => q.i === o.i);
  const going = gone.map((L, k) => L.map(o => ({...place(o, k - 1, S[k].at), full: undefined, was: undefined, off: S[k].at - (stays(o, k) ? TURN.fade * .6 : 0)})));
  let now = null;
  Object.defineProperty(O, 'turn', {value: t => {
    const k = state(t), quiet = t >= S[k].at + Math.max(glide, TURN.fade); if (quiet && now === k) return;
    now = quiet ? k : null; O.length = 0;
    for (let j = 1; j <= k; j++) if (t < S[j].at + TURN.fade) O.push(...going[j]);
    for (const o of lists[k]) O.push(place(o, k, t));
    O.push(...always);
  }});
  O.turn(S[0].at);
}
