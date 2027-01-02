// Solids on a drawing (#3988): a sphere, cylinder, cone, cube or pyramid that turns, with its measures, and can be cut open. Each body is a few curves in
// space; where a curve lies on the far side it is dashed. All five are convex, so which side a curve is on follows from the surfaces that meet there.
// Everything becomes ordinary lines, areas and names, so touching, lighting and circling work as on any drawing. Loaded after touch.js, before figure.js.
// In space: z up, the base on z = 0, the axis in the middle. The cut is the plane y = 0; what lies before it (y < 0) goes away.

/** How a solid is looked at. The page gives each one its own view once a hand has turned it (turning.mjs). */
const SOLID = {view: () => SOLID.plain, plain: {turn: 0, tilt: .36}, base: .5, swing: .34, speed: .55, opens: .9};
const RING = 72, TAU = 2 * Math.PI;
/** From space to the drawing, and how much a surface looks at the person (above 0: it is seen). */
function solidEye(yaw, tilt, k, mid) {
  const c = Math.cos(yaw), s = Math.sin(yaw), ct = Math.cos(tilt), st = Math.sin(tilt);
  return {
    c, s, ct, st, to: ([x, y, z]) => [k * (x * c - y * s), -k * ((x * s + y * c) * st + (z - mid) * ct)], seen: ([x, y, z]) => z * st - (x * s + y * c) * ct,
    // these three directions, in space
    right: [c, -s, 0], up: [s * st, c * st, ct], near: [-s * ct, -c * ct, st],
  };
}
const inSpace = (...L) => [0, 1, 2].map(j => L.reduce((n, [k, v]) => n + k * v[j], 0));
const ringOf = (f, from = 0, to = TAU, n = RING) => Array.from({length: n + 1}, (_, i) => f(from + (to - from) * i / n));
const spanOf = (a, b, N) => ({P: [a, b], N: [N, N]});

/** A round or flat body: its curves as {P, N, thin}. N: the directions of the surfaces that meet at each point; none: it is always seen, as an outline is. */
function solidCurves(s, E) {
  const L = [], {r, h, a} = s, ring = (z, flat, side) => L.push({P: ringOf(q => [r * Math.cos(q), r * Math.sin(q), z]), N: ringOf(q => [flat, side(q)])});
  if (s.shape === 'sphere') {
    const at = n => [r * n[0], r * n[1], r + r * n[2]];
    L.push({P: ringOf(q => at(inSpace([Math.cos(q), E.right], [Math.sin(q), E.up])))});
    L.push({P: ringOf(q => at([Math.cos(q), Math.sin(q), 0])), N: ringOf(q => [[Math.cos(q), Math.sin(q), 0]])});
    for (let i = 0; i < 4; i++) { const n = q => [Math.sin(q) * Math.cos(i * Math.PI / 4 + .3), Math.sin(q) * Math.sin(i * Math.PI / 4 + .3), Math.cos(q)]; L.push({thin: 1, P: ringOf(q => at(n(q))), N: ringOf(q => [n(q)])}); }
  } else if (s.shape === 'cylinder') {
    const out = q => [Math.cos(q), Math.sin(q), 0]; ring(0, [0, 0, -1], out); ring(h, [0, 0, 1], out);
    for (const k of [-1, 1]) { const [x, y] = E.right; L.push({P: [[k * r * x, k * r * y, 0], [k * r * x, k * r * y, h]]}); }
    for (let i = 0; i < 12; i++) { const n = out(i * TAU / 12 + .2); L.push({thin: 1, ...spanOf([r * n[0], r * n[1], 0], [r * n[0], r * n[1], h], [n])}); }
  } else if (s.shape === 'cone') {
    const out = q => [h * Math.cos(q), h * Math.sin(q), r], top = [0, 0, h]; ring(0, [0, 0, -1], out);
    // where the side turns away from the person; seen from high above there is no such place
    const d = r * E.st / (h * E.ct); if (Math.abs(d) < 1) for (const k of [-1, 1]) { const w = k * Math.sqrt(1 - d * d); L.push({P: [[r * (E.s * d + w * E.c), r * (E.c * d - w * E.s), 0], top]}); }
    for (let i = 0; i < 12; i++) { const q = i * TAU / 12 + .2; L.push({thin: 1, ...spanOf([r * Math.cos(q), r * Math.sin(q), 0], top, [out(q)])}); }
  } else {
    const F = solidFaces(s), met = new Map();
    for (const f of F) f.P.forEach((p, i) => { const q = f.P[(i + 1) % f.P.length], id = [p, q].map(String).sort().join(); met.has(id) ? met.get(id).N.push(f.n) : met.set(id, {a: p, b: q, N: [f.n]}); });
    for (const e of met.values()) L.push(spanOf(e.a, e.b, e.N));
  }
  return L;
}
/** The flat faces of a cube or pyramid, and of a round body the ends: [{P, n}]. */
function solidFaces(s) {
  const {r, h, a} = s;
  if (s.shape === 'sphere') return [];
  if (r) { const end = z => ringOf(q => [r * Math.cos(q), r * Math.sin(q), z], 0, TAU, RING).slice(0, -1); return [{P: end(0), n: [0, 0, -1]}, ...s.shape === 'cylinder' ? [{P: end(h), n: [0, 0, 1]}] : []]; }
  const m = a / 2, B = [[-m, -m], [m, -m], [m, m], [-m, m]], low = B.map(([x, y]) => [x, y, 0]);
  if (s.shape === 'cube') { const high = B.map(([x, y]) => [x, y, a]); return [{P: low, n: [0, 0, -1]}, {P: high, n: [0, 0, 1]}, ...[[0, -1, 0], [1, 0, 0], [0, 1, 0], [-1, 0, 0]].map((n, i) => ({P: [low[i], low[(i + 1) % 4], high[(i + 1) % 4], high[i]], n}))]; }
  const top = [0, 0, h], l = Math.hypot(h, m); return [{P: low, n: [0, 0, -1]}, ...[[0, -1], [1, 0], [0, 1], [-1, 0]].map(([x, y], i) => ({P: [low[i], low[(i + 1) % 4], top], n: [x * h / l, y * h / l, m / l]}))];
}
/** The flat face a cut opens, all at y = 0. */
function solidCut({shape, r, h, a}) {
  if (shape === 'sphere') return ringOf(q => [r * Math.cos(q), 0, r + r * Math.sin(q)]).slice(0, -1);
  const m = r ?? a / 2, top = h ?? a; return shape === 'cone' || shape === 'pyramid' ? [[-m, 0, 0], [m, 0, 0], [0, 0, top]] : [[-m, 0, 0], [m, 0, 0], [m, 0, top], [-m, 0, top]];
}
/** What of a flat shape lies on one side of the cut. side 1: what stays. */
function halfFace(P, side) {
  const R = []; P.forEach((p, i) => { const q = P[(i + 1) % P.length], a = p[1] * side, b = q[1] * side; if (a >= -1e-9) R.push(p); if (a > 1e-9 && b < -1e-9 || a < -1e-9 && b > 1e-9) { const u = a / (a - b); R.push([p[0] + (q[0] - p[0]) * u, 0, p[2] + (q[2] - p[2]) * u]); } }); return R.length > 2 ? R : [];
}
/** A curve in runs that are all seen or all hidden: [{P, hidden, thin}], on the drawing. side: only what lies there. */
function solidRuns({P, N, thin}, E, side) {
  const R = []; let run = null;
  for (let i = 1; i < P.length; i++) {
    let p = P[i - 1], q = P[i];
    if (side) { const a = p[1] * side, b = q[1] * side; if (a < 1e-9 && b < 1e-9) { run = null; continue; } const u = a / (a - b), m = p.map((v, j) => v + (q[j] - v) * u); if (a < 0) { p = m; run = null; } else if (b < 0) q = m; }
    const hidden = !!N && !N[i].some((n, j) => E.seen(inSpace([.5, n], [.5, N[i - 1][j]])) > 1e-6);
    if (!run || run.hidden !== hidden) R.push(run = {P: [E.to(p)], hidden, thin});
    run.P.push(E.to(q)); if (side && P[i][1] * side < 0) run = null;
  }
  // a ring starts somewhere: its two ends are one line
  const z = R.at(-1); if (R.length > 1 && z.hidden === R[0].hidden && Math.hypot(z.P.at(-1)[0] - R[0].P[0][0], z.P.at(-1)[1] - R[0].P[0][1]) < .01) { R.pop(); R[0].P.unshift(...z.P.slice(0, -1)); }
  return R;
}
/** Pieces of a round side between two heights, those that are seen: for a surface in colour. */
function solidSide(s, E, [low, high], cut) {
  const R = [], across = s.shape === 'sphere' ? 14 : 1, n = 48, at = (q, u) => {
    const v = low + (high - low) * u; if (s.shape === 'sphere') { const z = 2 * v - 1, w = Math.sqrt(Math.max(0, 1 - z * z)); return {p: [s.r * w * Math.cos(q), s.r * w * Math.sin(q), s.r * (1 + z)], n: [w * Math.cos(q), w * Math.sin(q), z]}; }
    const w = s.shape === 'cone' ? s.r * (1 - v) : s.r; return {p: [w * Math.cos(q), w * Math.sin(q), s.h * v], n: [s.h * Math.cos(q), s.h * Math.sin(q), s.shape === 'cone' ? s.r : 0]};
  };
  for (let i = 0; i < (cut ? n / 2 : n); i++) for (let j = 0; j < across; j++) if (E.seen(at((i + .5) * TAU / n, (j + .5) / across).n) > 0) R.push([[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]].map(([a, b]) => E.to(at(a * TAU / n, b / across).p)));
  return R;
}
/** A straight line in short pieces: a dash ends only where a piece does. */
const inPieces = (a, b) => { const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 5)); return Array.from({length: n + 1}, (_, i) => [0, 1].map(j => a[j] + (b[j] - a[j]) * i / n)); };
const flatHull = P => hull(P.map(p => [...p]));

/** One body at one moment, without the names: lines and light. */
function solidBody(s, E, side, o) {
  const R = [], sizes = {...s, around: 0}, curves = solidCurves(sizes, E), cut = side ? solidCut(s) : null, way = [0, -side, 0];
  if (cut) cut.forEach((p, i) => { const q = cut[(i + 1) % cut.length], n = [q[2] - p[2], 0, p[0] - q[0]]; curves.push(spanOf(p, q, [way, n])); });
  const runs = curves.flatMap(c => solidRuns(c, E, cut && !(c.N?.[0]?.[0] === way) ? side : 0)), shape = flatHull(runs.filter(l => !l.thin).flatMap(l => l.P)), xs = shape.map(p => p[0]), ys = shape.map(p => p[1]);
  const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], faces = solidFaces(s);
  if (s.shape === 'sphere') R.push({area: shape, tone: o.tone ?? .34, glow: [...E.to([0, 0, s.r]), Math.hypot(box[2] - box[0], box[3] - box[1]) / 2.8]});
  else if (s.r) R.push({area: shape, tone: o.tone ?? .3, fade: [box[0], box[2]]});
  for (const f of faces) if (E.seen(f.n) > 1e-6) { const P = side ? halfFace(f.P, side) : f.P; if (P.length) R.push({area: P.map(E.to), tone: o.tone ?? (s.r ? .12 : .1 + .2 * Math.max(0, f.n[2] * .8 - f.n[0] * .5 - f.n[1] * .2))}); }
  if (cut && E.seen(way) > 0) R.push({area: cut.map(E.to), tone: .3, k: 1, i: side > 0 ? o.cut : undefined});
  for (const l of runs) if (!(l.thin && l.hidden)) R.push({P: l.P, w: (l.thin ? .16 : l.hidden ? .4 : .85) * (o.w ?? 1), dash: l.hidden ? 26 : 0, i: o.i});
  return {R, shape};
}
/** A named part: what is drawn for it, and the place its line points at. null: the nearest place on the outline of `of`. */
function solidMeasure(part, s, E, cut) {
  const {r, a} = s, h = s.h ?? a, ball = s.shape === 'sphere', m = r ?? a / 2, line = (p, q, hidden) => ({line: [p, q].map(E.to), hidden, at: E.to(inSpace([.5, p], [.5, q]))});
  const body = s.around && part !== 'surface' ? {shape: 'cylinder', r, h} : s;
  switch (part) {
    case 'radius': { const z = ball ? r : s.shape === 'cylinder' ? h : 0; return line([0, 0, z], [r, 0, z], s.shape !== 'cylinder' && !cut); }
    case 'height': return {...line([0, 0, 0], [0, 0, h], !cut), at: E.to([0, 0, h * .7])};
    case 'slant': return {...line([-m, 0, 0], [0, 0, h], false), at: E.to([-m * .55, 0, h * .45])};
    case 'edge': { const y = cut ? 0 : -m; return {...line([-m, y, 0], [m, y, 0], false), at: E.to([-m * .4, y, 0])}; }
    case 'surface': return {tiles: solidSide(s, E, [0, 1], cut), at: E.to(inSpace([1, [0, 0, r]], [-.5 * r, E.right], [.45 * r, E.up]))};
    case 'side': if (a) { const P = [[-m, m, 0], [-m, -m, 0], [0, 0, h]]; return {tiles: [(cut ? halfFace(P, 1) : P).map(E.to)], at: E.to([-m * .7, m * .3, h * .3])}; }
      return {tiles: solidSide(body, E, [0, 1], cut), at: E.to(cut ? [-r, 0, h * .3] : inSpace([-.9 * r * (body.shape === 'cone' ? .75 : 1), E.right], [1, [0, 0, h * .25]]))};
    case 'band': return {tiles: [...solidSide(body, E, s.band, cut), ...solidSide(s, E, s.band, cut)], at: E.to(inSpace([r, E.right], [1, [0, 0, h * (s.band[0] + s.band[1]) / 2]]))};
    case 'base': case 'face': { const f = solidFaces(s)[part === 'face' ? 1 : 0]; return {tiles: [(cut ? halfFace(f.P, 1) : f.P).map(E.to)], at: E.to([m * .3, m * .45, part === 'face' ? a : 0])}; }
    case 'cut': return {at: E.to([m * .3, 0, ball ? r * .6 : h * .25])};
    case 'volume': return {at: E.to([-m * .25, m * .1, h * .4]), whole: 1};
    default: return {at: null};
  }
}

function solidFigure(d, rtl, O, {label}) {
  const s = d.solid, I = d.items, h = s.h ?? s.a, wide = s.r ?? s.a / Math.SQRT2, t0 = Math.min(...I.map(q => q.at)) - .2, {plain} = SOLID;
  const k = Math.min(530 / (h * Math.cos(plain.tilt) + 2 * wide * Math.sin(plain.tilt)), 300 / wide), opens = I.find(q => q.part === 'cut')?.at ?? Infinity;
  const eye = (turn, tilt) => solidEye(SOLID.base + turn, tilt, k, h / 2);
  // the names stand still in a column at each side, in the order of the places they belong to, so their lines do not cross
  const from = eye(0, plain.tilt), spot = I.map((q, i) => ({q, i, p: solidMeasure(q.part, s, from, q.at >= opens).at ?? [q.part === 'around' ? 90 : -90, -260]})), n = I.length, most = Math.ceil(n / 2), near = k * wide;
  spot.sort((a, b) => a.p[0] - b.p[0]); const left = Math.max(n - most, Math.min(most, spot.filter(o => o.p[0] < 0).length)), max = Math.min(430, 690 - near - 70);
  const names = [];
  for (const [side, L] of [[-1, spot.slice(0, left)], [1, spot.slice(left)]]) {
    L.sort((a, b) => a.p[1] - b.p[1]); const gap = L.length > 2 ? 176 : 190, high = gap - 24; let y = -Infinity; const Y = L.map(o => y = Math.max(Math.max(-215, Math.min(215, o.p[1])), y + gap)), over = Math.max(0, Y.at(-1) - 215 || 0);
    for (let j = Y.length - 1, top = Infinity; j >= 0; j--) { Y[j] = Math.min(Y[j], j === Y.length - 1 ? Y[j] - over : top - gap); top = Y[j]; }
    L.forEach(({q, i}, j) => { label([q.t, q.say?.replaceAll(' ', '\u00a0')].filter(Boolean).join(' '), 0, Y[j], q.at + .2, {max, high, s: 58, k: q.key, rows: 2, i: String(i), name: 1}); const o = O.at(-1); o.x = side * (near + 70 + o.hw); names.push({q, i, o, side}); });
  }
  let rest = null;
  Object.defineProperty(O, 'turn', {value: t => {
    // the names, the source and the marks were laid out once; the rest is made again for each picture
    rest ??= [...O]; O.length = 0;
    const view = SOLID.view(d), swing = view.still ? 0 : SOLID.swing * Math.sin(SOLID.speed * Math.max(0, t - t0)), E = eye(view.turn + swing, view.tilt), cut = t >= opens; O.swing = swing; const put = (L, at, D, more) => { for (const o of L) { if (o.i === undefined) delete o.i; if (o.dash && o.P?.length === 2) o.P = inPieces(...o.P); if (o.P) { o.len = 0; for (let j = 1; j < o.P.length; j++) o.len += Math.hypot(o.P[j][0] - o.P[j - 1][0], o.P[j][1] - o.P[j - 1][1]); } O.push({at, D, plain: 1, ...o, ...more}); } };
    const at = name => { const i = I.findIndex(q => q.part === name); return i < 0 ? undefined : String(i); };
    const body = solidBody(s, E, cut ? 1 : 0, {cut: at('cut'), i: at('shape')}), outer = s.around ? solidBody({shape: 'cylinder', r: s.r, h}, E, cut ? 1 : 0, {tone: .07, w: .8, i: at('around')}) : null;
    for (const b of [body, outer]) if (b) put(b.R, b === outer && at('around') ? I[at('around')].at : t0, 1);
    const M = names.map(n => ({...n, id: String(n.i), m: solidMeasure(n.q.part, s, E, cut)}));
    for (const {q, id, m} of M) {
      if (m.tiles?.length) put([{area: flatHull(m.tiles.flat()), tiles: m.tiles, tone: q.part === 'band' ? .55 : .32, k: 1, i: id}], q.at, .6);
      if (m.whole) put([{area: body.shape, tone: .22, k: 1, i: id}], q.at, .6);
    }
    // the measures lie over every surface in colour
    for (const {q, id, m, o, side} of M) {
      const key = {i: id, k: q.key}; if (m.line) { put([{P: m.line, w: 1.1, dash: m.hidden ? 30 : 0, ...key, k: 1}], q.at, .6); put(m.line.map(([x, y]) => ({dot: 1, x, y, r: 9, ...key, k: 1})), q.at, .3); }
      const a = [o.x - side * (o.hw + 16), o.y], e = m.at ?? (q.part === 'around' && outer ? outer : body).shape.reduce((b, p) => Math.hypot(p[0] - a[0], p[1] - a[1]) < Math.hypot(b[0] - a[0], b[1] - a[1]) ? p : b);
      put([{P: [a, e], w: .3, i: id}, {dot: 1, x: e[0], y: e[1], r: 6, i: id}], q.at + .25, .4);
    }
    // what is cut off moves forward and goes
    if (cut && t < opens + SOLID.opens + .4) {
      const u = Math.min(1, (t - opens) / SOLID.opens), by = E.to([0, -u * u * (3 - 2 * u) * wide * 1.1, h / 2]), move = P => P.map(([x, y]) => [x + by[0], y + by[1]]);
      for (const b of [solidBody(s, E, -1, {}), s.around && solidBody({shape: 'cylinder', r: s.r, h}, E, -1, {tone: .07, w: .8})]) if (b) put(b.R.map(o => ({...o, ...o.P ? {P: move(o.P)} : {area: move(o.area)}, ...o.glow ? {glow: [o.glow[0] + by[0], o.glow[1] + by[1], o.glow[2]]} : {}, ...o.fade ? {fade: o.fade.map(x => x + by[0])} : {}})), t0, 1, {off: opens + SOLID.opens * .55});
    }
    O.push(...rest); O.body = (outer ?? body).shape;
  }});
}
/** Light on a round body: brightest where it looks at the lamp, up and to the left. */
function solidLight(c, o) {
  const a = c.globalAlpha, g = o.glow ? c.createRadialGradient(o.glow[0] - o.glow[2] * .35, o.glow[1] - o.glow[2] * .4, 0, ...o.glow) : c.createLinearGradient(o.fade[0], 0, o.fade[1], 0), ink = c.fillStyle;
  const mix = v => `color-mix(in srgb, ${ink} ${Math.round(v * 100)}%, transparent)`;
  for (const [u, v] of o.glow ? [[0, 1], [.45, .55], [1, .16]] : [[0, .35], [.3, 1], [1, .14]]) g.addColorStop(u, mix(v)); c.fillStyle = g; c.globalAlpha = a;
}
