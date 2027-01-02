// Plane geometry (#3988): a figure is described as in a schoolbook, by its lengths and angles, and every point is worked out from them. An agent never places
// one by eye and never writes a length, an angle or an area itself. What does not fit together is an error, so the words are shown instead of a wrong picture.
// Pure: used by drawing.mjs and its tests. How it is drawn is in geometry.js. In here y goes up, and a point has one letter.
import {figure} from './graph-data.mjs';

/** The figures, their corners, and the sizes each can be given: a side by its two letters, an angle by its corner. */
export const FIGURES = {
  triangle: {corners: 'ABC', given: ['AB', 'BC', 'CA', 'A', 'B', 'C']},
  isosceles: {corners: 'ABC', given: ['AB', 'BC', 'CA', 'A', 'B', 'C']},
  equilateral: {corners: 'ABC', given: ['AB', 'BC', 'CA']},
  square: {corners: 'ABCD', given: ['AB', 'BC', 'CD', 'DA']},
  rectangle: {corners: 'ABCD', given: ['AB', 'BC', 'CD', 'DA']},
  parallelogram: {corners: 'ABCD', given: ['AB', 'BC', 'CD', 'DA', 'A', 'B', 'C', 'D']},
  circle: {corners: 'O', given: ['r']},
  points: {corners: '', given: []},
};
/** How a further point is found, and what a part of the picture can be. */
export const POINT_WAYS = ['mid', 'foot', 'bisect', 'share', 'cross', 'around', 'inside', 'round', 'xy'];
export const GEOMETRY_PARTS = ['line', 'angle', 'equal', 'circle', 'area', 'point'];
export const POINTS_MAX = 8;

const DEG = Math.PI / 180, no = why => { throw new Error('geometry: ' + why); };
const minus = (a, b) => [a[0] - b[0], a[1] - b[1]], far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]), on = (a, b, u) => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
const letters = v => typeof v === 'string' ? [...v.trim()] : [], same = (a, b, by = 1e-3) => Math.abs(a - b) <= by * Math.max(Math.abs(a), Math.abs(b), 1e-9);
/** The angle at b between a and c, in degrees. */
export const angleAt = (a, b, c) => { const [x, y] = minus(a, b), [u, v] = minus(c, b); return Math.abs(Math.atan2(x * v - y * u, x * u + y * v)) / DEG; };
const areaOf = P => Math.abs(P.reduce((n, [x, y], i) => { const [u, v] = P[(i + 1) % P.length]; return n + x * v - u * y; }, 0)) / 2;
/** Where two straight lines meet. */
function meet(a, b, c, d) {
  const [x, y] = minus(b, a), [u, v] = minus(d, c), k = x * v - y * u;
  if (Math.abs(k) < 1e-9 * Math.hypot(x, y) * Math.hypot(u, v) || !k) no('lines that do not meet');
  const [p, q] = minus(c, a); return on(a, b, (p * v - q * u) / k);
}

/** A triangle from what is given of it: {sides: [BC, CA, AB], angles: [A, B, C]} in degrees, undefined where it is not given. Returns its three sides. */
export function solveTriangle({sides, angles}) {
  const S = [...sides], W = [...angles], known = L => L.filter(v => v != null).length;
  if (W.some(v => v != null && v >= 180)) no('an angle that is too large');
  if (known(W) === 2) { const i = W.findIndex(v => v == null); W[i] = 180 - W[(i + 1) % 3] - W[(i + 2) % 3]; }
  if (known(W) === 3 && (Math.abs(W[0] + W[1] + W[2] - 180) > .5 || W.some(v => v <= 0))) no('angles that do not make 180°');
  const open = [0, 1, 2].find(i => S[i] == null), sin = v => Math.sin(v * DEG);
  const third = i => Math.sqrt(S[(i + 1) % 3] ** 2 + S[(i + 2) % 3] ** 2 - 2 * S[(i + 1) % 3] * S[(i + 2) % 3] * Math.cos(W[i] * DEG));
  if (known(S) === 2 && W[open] != null) S[open] = third(open);
  else if (known(S) && known(W) === 3) { const i = S.findIndex(v => v != null), k = S[i] / sin(W[i]); for (const j of [0, 1, 2]) S[j] ??= k * sin(W[j]); }
  else if (known(S) === 2 && known(W) === 1) {
    // two sides and an angle that is not between them: one triangle, two or none
    const i = W.findIndex(v => v != null), j = 3 - i - open, ratio = S[j] * sin(W[i]) / S[i];
    if (ratio > 1 + 1e-9) no('no triangle has these sizes');
    const w = Math.asin(Math.min(1, ratio)) / DEG, can = [...new Set([w, 180 - w])].filter(v => v + W[i] < 180 - 1e-6);
    if (!can.length) no('no triangle has these sizes');
    if (can.length > 1 && Math.abs(can[0] - can[1]) > 1e-3) no('two triangles have these sizes: give the angle between the sides, or the third side');
    W[open] = 180 - W[i] - can[0]; S[open] = third(open);
  } else if (known(S) < 3) no('three sizes are needed, at least one of them a side');
  if ([0, 1, 2].some(i => !(S[i] < S[(i + 1) % 3] + S[(i + 2) % 3]))) no('these three sides make no triangle');
  const made = [0, 1, 2].map(i => Math.acos(Math.max(-1, Math.min(1, (S[(i + 1) % 3] ** 2 + S[(i + 2) % 3] ** 2 - S[i] ** 2) / (2 * S[(i + 1) % 3] * S[(i + 2) % 3])))) / DEG);
  if (angles.some((v, i) => v != null && Math.abs(v - made[i]) > .5) || sides.some((v, i) => v != null && !same(v, S[i], 5e-3))) no('sizes that do not fit together');
  return S;
}

/** Corners of a triangle with AB flat below. */
function threeCorners([a, b, c]) { const x = (b * b + c * c - a * a) / (2 * c); return [[0, 0], [c, 0], [x, Math.sqrt(Math.max(0, b * b - x * x))]]; }
/** What is given, by the letters of the figure as it is known here: {sides, angles, know}. know: which values may be shown, "all", "angles" or only what was given. */
function triangle(shape, g) {
  const side = [g.BC, g.CA, g.AB], angle = [g.A, g.B, g.C];
  if (shape === 'equilateral') { const s = side.filter(v => v != null); if (s.some(v => !same(v, s[0]))) no('sizes that do not fit together'); return {P: threeCorners(Array(3).fill(s[0] ?? 1)), know: s.length ? 'all' : 'angles'}; }
  // CA and CB are the equal ones
  if (shape === 'isosceles') { const twin = (L, i, j) => { if (L[i] != null && L[j] != null && !same(L[i], L[j])) no('sizes that do not fit together'); L[i] ??= L[j]; L[j] ??= L[i]; }; twin(side, 0, 1); twin(angle, 0, 1); if (angle[2] != null) { angle[0] ??= (180 - angle[2]) / 2; angle[1] ??= angle[0]; } }
  const n = angle.filter(v => v != null).length;
  if (side.some(v => v != null)) return {P: threeCorners(solveTriangle({sides: side, angles: angle})), know: 'all'};
  if (!n) return {P: threeCorners(shape === 'isosceles' ? [1.15, 1.15, 1] : [.95, .78, 1.12]), know: 'given'};
  // angles alone make the form; one alone leaves the other two open
  const all = [...angle]; if (n === 1) { const i = all.findIndex(v => v != null), rest = 180 - all[i]; all[(i + 1) % 3] = rest * .41; all[(i + 2) % 3] = rest * .59; }
  const i = all.findIndex(v => v == null); if (i >= 0) all[i] = 180 - all[(i + 1) % 3] - all[(i + 2) % 3];
  if (all.some(v => !(v > 0)) || Math.abs(all[0] + all[1] + all[2] - 180) > .5) no('angles that do not make 180°');
  return {P: threeCorners(solveTriangle({sides: [undefined, undefined, 1], angles: all})), know: n > 1 ? 'angles' : 'given'};
}
function fourCorners(shape, g) {
  const pair = (a, b) => { if (a != null && b != null && !same(a, b)) no('sizes that do not fit together'); return a ?? b; };
  let w = pair(g.AB, g.CD), h = pair(g.BC, g.DA), A = pair(g.A, g.C); const B = pair(g.B, g.D), turned = B == null ? undefined : 180 - B;
  A = pair(A, turned);
  if (shape === 'square') w = h = pair(w, h);
  if (shape !== 'square' && (w == null) !== (h == null)) no('both sides are needed, or none');
  const know = w == null ? (shape !== 'parallelogram' || A != null ? 'angles' : 'given') : shape !== 'parallelogram' || A != null ? 'all' : no('a parallelogram needs an angle beside its sides');
  A = (shape === 'parallelogram' ? A ?? 62 : 90) * DEG; if (!(A > 0 && A < Math.PI)) no('an angle that is too large');
  w ??= shape === 'square' ? 1 : 1.6; h ??= 1;
  const [x, y] = [h * Math.cos(A), h * Math.sin(A)]; return {P: [[0, 0], [w, 0], [w + x, y], [x, y]], know};
}

/** The figure of a drawing as an agent sent it: {shape, P: the place of each point, sides: the lines it starts with, rings: the radius of each circle, know, unit, given}. */
export function geometryOf(d) {
  if (!Object.hasOwn(FIGURES, d.shape)) no('no such figure: ' + String(d.shape).slice(0, 20));
  const {corners, given: can} = FIGURES[d.shape], own = letters(d.names), name = own.length ? own : [...corners], P = {}, rings = {}, given = {}, g = {};
  if (own.length && (own.length !== corners.length || new Set(own).size !== own.length || own.some(c => !/\p{L}/u.test(c)))) no('one letter for each corner');
  // the names an agent chose stand for A, B, C here
  const plain = key => key === 'r' && d.shape === 'circle' ? 'r' : letters(key).map(c => corners[name.indexOf(c)] ?? '?').join('');
  for (const [key, v] of Object.entries(d.given ?? {})) {
    const k = [plain(key), [...plain(key)].reverse().join('')].find(q => can.includes(q)), n = typeof v === 'boolean' || v === '' || v == null ? NaN : Number(v);
    if (!k || g[k] != null) no('not a size of this figure, or a second time: ' + String(key).slice(0, 8));
    if (!(n > 0 && n <= 1e6)) no('not a size: ' + String(key).slice(0, 8));
    g[k] = n; given[key] = n;
  }
  let know = 'all';
  if (d.shape === 'circle') { P[name[0]] = [0, 0]; rings[name[0]] = g.r ?? 1; know = g.r ? 'all' : 'angles'; }
  else if (corners) { const made = corners.length === 3 ? triangle(d.shape, g) : fourCorners(d.shape, g); know = made.know; made.P.forEach((p, i) => { P[name[i]] = p; }); }
  const C = name.slice(0, corners.length).map(c => P[c]), wide = C.map(p => Math.max(...C.map(q => far(p, q))));
  if (C.length > 2 && areaOf(C) < .05 * Math.max(...wide) ** 2) no('too flat or too thin to draw');
  const sides = corners.length > 2 ? name.map((c, i) => c + name[(i + 1) % name.length]) : [], o = {shape: d.shape, P, sides, rings, know, given, corners: name.slice(0, corners.length)};
  if (d.unit) o.unit = String(d.unit).slice(0, 6);
  const more = d.points ?? []; if (!Array.isArray(more) || more.length > POINTS_MAX) no('too many points');
  for (const q of more) { const [c, ...rest] = letters(q?.name); if (!c || rest.length || !/\p{L}/u.test(c) || P[c]) no('a point without a letter of its own'); P[c] = pointOf(q, o); }
  const all = Object.values(P); if (d.shape === 'points' && all.length < 2) no('two points at least');
  if (all.some(p => !p.every(Number.isFinite))) no('a point that is nowhere');
  return o;
}
const placeOf = (c, o) => Object.hasOwn(o.P, c) ? o.P[c] : no('no such point: ' + String(c).slice(0, 4));
function placesIn(v, n, o) { const L = letters(v); if (L.length !== n || new Set(L).size !== n) no(`${n} points are needed: ${String(v).slice(0, 12)}`); return L.map(c => placeOf(c, o)); }
/** The three points of an angle: "ABC", or "B" alone at a corner of the figure. */
function angleIn(v, o) {
  const L = letters(v), k = o.corners.indexOf(L[0]), n = o.corners.length;
  if (L.length === 1 && n > 2 && k >= 0) return [o.corners[(k + n - 1) % n], L[0], o.corners[(k + 1) % n]];
  placesIn(v, 3, o); return L;
}
/** A further point, by the way it is found. */
function pointOf(q, o) {
  const way = POINT_WAYS.filter(k => q[k] != null); if (way.length !== 1) no('a point needs one way to find it');
  switch (way[0]) {
    case 'mid': return on(...placesIn(q.mid, 2, o), .5);
    case 'share': { const u = Number(q.share); if (!(u >= 0 && u <= 1)) no('share goes from 0 to 1'); return on(...placesIn(q.on, 2, o), u); }
    case 'foot': { const [p] = placesIn(q.foot, 1, o), [a, b] = placesIn(q.on, 2, o), [x, y] = minus(b, a), [u, v] = minus(p, a); return on(a, b, (x * u + y * v) / (x * x + y * y)); }
    case 'bisect': { const [a, b, c] = angleIn(q.bisect, o).map(k => placeOf(k, o)); return meet(b, on(on(b, a, 1 / far(a, b)), on(b, c, 1 / far(c, b)), .5), ...placesIn(q.on, 2, o)); }
    case 'cross': { if (!Array.isArray(q.cross) || q.cross.length !== 2) no('two lines are needed'); return meet(...placesIn(q.cross[0], 2, o), ...placesIn(q.cross[1], 2, o)); }
    case 'around': { const [a, b, c] = placesIn(q.around, 3, o), right = (p, r) => { const m = on(p, r, .5), [x, y] = minus(r, p); return [m, [m[0] - y, m[1] + x]]; }; return meet(...right(a, b), ...right(b, c)); }
    case 'inside': { const [a, b, c] = placesIn(q.inside, 3, o), w = [far(b, c), far(c, a), far(a, b)], n = w[0] + w[1] + w[2]; return [0, 1].map(j => (w[0] * a[j] + w[1] * b[j] + w[2] * c[j]) / n); }
    case 'round': { const r = o.rings[o.corners[0]], at = Number(q.round); if (!r || !Number.isFinite(at)) no('round is a place on the circle, in degrees'); return [r * Math.cos(at * DEG), r * Math.sin(at * DEG)]; }
    default: if (o.shape !== 'points') no('xy only where every point has it'); if (!Array.isArray(q.xy) || q.xy.length !== 2 || !q.xy.every(v => typeof v === 'number' && Math.abs(v) <= 1e6)) no('xy is two numbers'); return [...q.xy];
  }
}

/** The circles that parts bring: around a point, through another one or touching a line. Before the parts are read, so that an area can name one. */
export function ringsOf(items, o) {
  for (const q of items) {
    const [c, ...rest] = letters(q.circle); if (!c || rest.length) continue;
    const p = placeOf(c, o), r = q.through != null ? far(p, placesIn(q.through, 1, o)[0]) : q.touch != null ? far(p, pointOf({foot: c, on: q.touch}, o)) : o.rings[c];
    if (!(r > 1e-9)) no('a circle needs a point it goes through, or a line it touches'); if (o.rings[c] && !same(o.rings[c], r)) no('two circles around one point'); o.rings[c] = r;
  }
}

/** A name without the number the agent wrote behind it: that is never trusted beside one that is worked out. */
const bareName = t => t.replace(/\s*[=≈]\s*[\d.,]+\s*(?:°|(?<=\s)[a-zµ]{1,6}[²³]?|[cdkm]?m[²³]?)?\s*$/i, '');
/** One named part: {what, on, t, say}. What was given is always shown; what follows from it only when it is asked for with "value". */
export function geometryPart(q, o, seen) {
  const what = GEOMETRY_PARTS.filter(k => q[k] != null); if (what.length !== 1) no('a part is one of ' + GEOMETRY_PARTS.join(', '));
  const r = {what: what[0]}, v = q[r.what], all = o.know === 'all', has = key => Object.keys(o.given).some(k => k === key || [...k].reverse().join('') === key); let size = null, unit = '', shown = q.value;
  if (r.what === 'line') {
    const [a, b] = placesIn(v, 2, o); if (far(a, b) < 1e-9) no('a line without a length'); r.on = letters(v); const key = r.on.join(''), ray = o.given.r && r.on.includes(o.corners[0]) && same(far(a, b), o.given.r);
    if (all && !q.long) size = far(a, b); if (has(key) || ray) shown = true; for (const k of ['long', 'dash']) if (q[k]) r[k] = 1;
  } else if (r.what === 'angle') {
    r.on = angleIn(v, o); const open = L => angleAt(...L.map(k => o.P[k])), w = open(r.on), corner = o.corners.length > 2 && o.corners.includes(r.on[1]) && same(w, open(angleIn(r.on[1], o)));
    if (w < 1e-6) no('an angle without an opening'); r.right = Math.abs(w - 90) < 1e-3 ? 1 : 0;
    const was = corner && has(r.on[1]); if (o.know !== 'given' || was) size = w; if (was && !r.right) shown = true; unit = '°';
  } else if (r.what === 'equal') {
    if (!Array.isArray(v) || v.length < 2 || v.length > 4) no('equal needs 2 to 4 lines or angles'); const lines = letters(v[0]).length === 2;
    r.on = v.map(k => { if ((letters(k).length === 2) !== lines) no('lines and angles are not equal'); if (!lines) return angleIn(k, o); placesIn(k, 2, o); return letters(k); });
    const S = r.on.map(L => lines ? far(...L.map(k => o.P[k])) : angleAt(...L.map(k => o.P[k]))); if (S.some(s => !(s > 1e-6) || !same(s, S[0]))) no('these are not equal: ' + v.join(', ').slice(0, 30)); r.angles = lines ? 0 : 1;
    if (lines ? all : o.know !== 'given') size = S[0]; if (!lines) unit = '°';
  } else if (r.what === 'area') {
    r.on = letters(v); if (r.on.length === 1) { const ring = o.rings[r.on[0]]; if (!ring) no('no circle around ' + r.on[0]); if (all) size = Math.PI * ring * ring; }
    else { if (r.on.length < 3) no('an area needs three points, or a circle'); const s = areaOf(placesIn(v, r.on.length, o)); if (s < 1e-12) no('an area without a size'); if (all) size = s; }
    unit = '²';
  } else { r.on = letters(v); placesIn(v, 1, o); if (r.what === 'circle' && all) size = 2 * Math.PI * o.rings[r.on[0]]; }
  const id = r.what + [r.on.flat().join(''), [...r.on].reverse().flat().join('')].sort()[0]; if (seen.has(id)) no('the same part a second time'); seen.add(id);
  const t = String(q.t ?? '').trim(), bare = size != null ? bareName(t) : t; if (bare) r.t = bare.slice(0, 34);
  if (size != null && shown) { const f = figure(size); r.say = `${f.about ? '≈' : '='} ${f.text}${unit === '°' ? '°' : o.unit ? ` ${o.unit}${unit}` : ''}`; }
  return r;
}
