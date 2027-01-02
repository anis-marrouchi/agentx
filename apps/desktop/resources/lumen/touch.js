// Where the parts of a drawing are (#3993): which one is under a finger, which ones a drawn circle holds, how the chosen ones light up, and how the agent's
// own circle or arrow is laid around one. Loaded before figure.js. The names and values are in parts.mjs; here are only places, in the 1400 x 600 box of a drawing.
// Every laid out object that belongs to a part carries its id in `i`. Code and math are one object with many lines, so their lines are looked up in it.

/** The lines of code or math in an object: [{i, box}], box = [left, top, right, bottom]. */
function linesIn(o) {
  if (o.code) { const k = o.code; return Array.from({length: k.shown.length}, (_, i) => ({i: `L${i + 1}`, box: [k.x + 10, k.mid(i) - k.lh / 2, k.x + k.w - 10, k.mid(i) + k.lh / 2]})); }
  if (o.math) { const {rows, s} = o.math; return rows.flatMap((r, i) => r ? [{i: `R${i}`, at: r.all[0].at, box: [r.x - 14, r.mid - (r.up + r.down) * s / 2 - 10, r.x + r.w * s + 14, r.mid + (r.up + r.down) * s / 2 + 10]}] : []); }
  return [];
}
const around = P => [Math.min(...P.map(p => p[0])), Math.min(...P.map(p => p[1])), Math.max(...P.map(p => p[0])), Math.max(...P.map(p => p[1]))];
/** The box of one object, or null for one that has none. */
function boxOf(o) {
  if (o.T) { const h = o.lh * o.T.length / 2; return [o.x - o.hw, o.y - h, o.x + o.hw, o.y + h]; }
  if (o.dot) return [o.x - o.r, o.y - o.r, o.x + o.r, o.y + o.r];
  if (o.bar) return [o.x, o.y - o.h, o.x + o.w, o.y];
  if (o.num != null) { const w = Math.min(o.max, `${o.pre}${o.num}${o.post}`.length * o.s * .55) / 2; return [o.x - w, o.y - o.s * .45, o.x + w, o.y + o.s * .4]; }
  if (o.tag) return [o.x, o.y, o.x + o.tag.length * o.s * .5 + 36, o.y + 56];
  return o.P || o.area ? around(o.P ?? o.area) : null;
}
const inBox = ([l, t, r, b], [x, y], by = 0) => x >= l - by && x <= r + by && y >= t - by && y <= b + by;
const inShape = (P, [x, y]) => { let hit = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const [a, b] = P[i], [c, d] = P[j]; if (b > y !== d > y && x < (c - a) * (y - b) / (d - b) + a) hit = !hit; } return hit; };
const isClosed = o => o.P.length > 3 && Math.hypot(o.P[0][0] - o.P.at(-1)[0], o.P[0][1] - o.P.at(-1)[1]) < o.len * .12;
const sizeOf = b => (b[2] - b[0]) * (b[3] - b[1]);
/** The nearest place on a line: [distance, x]. */
function nearOn(P, [x, y]) {
  let best = [Infinity, 0];
  for (let i = 1; i < P.length; i++) {
    const [a, b] = P[i - 1], [c, d] = P[i], l = (c - a) ** 2 + (d - b) ** 2, u = l ? Math.max(0, Math.min(1, ((x - a) * (c - a) + (y - b) * (d - b)) / l)) : 0, far = Math.hypot(a + (c - a) * u - x, b + (d - b) * u - y);
    if (far < best[0]) best = [far, a + (c - a) * u];
  }
  return best;
}
/** How far an object has moved by now: some parts of a sketch glide or turn. Gives a place on the screen back as a place in the layout. */
function still(o, [x, y], t) {
  if (o.go && t > o.go.at) { const v = Math.min(1, (t - o.go.at) / (o.go.dur || 1.4)), q = v * v * (3 - 2 * v); x -= o.go.by[0] * q; y -= o.go.by[1] * q; }
  if (o.spin && t > o.spin.at) {
    const [a, b] = o.spin.c, w = (t - o.spin.at) * 2 * Math.PI / (o.spin.every || 6), turn = (X, Y, k) => [a + (X - a) * Math.cos(k) - (Y - b) * Math.sin(k), b + (X - a) * Math.sin(k) + (Y - b) * Math.cos(k)];
    if (o.T) { const [X, Y] = turn(o.x, o.y, w); x -= X - o.x; y -= Y - o.y; } else [x, y] = turn(x, y, -w);
  }
  return [x, y];
}
const isThere = (o, t) => o.at <= t && !(o.off && o.off + .4 <= t);
const isCurve = (d, o) => d.kind === 'curve' && o.P && o.hue != null;
const toX = (d, px) => d.x[0] + Math.max(0, Math.min(1, (px - GRAPH.left) / (GRAPH.right - GRAPH.left))) * (d.x[1] - d.x[0]);
const fromX = (d, x) => GRAPH.left + (x - d.x[0]) / (d.x[1] - d.x[0]) * (GRAPH.right - GRAPH.left);

/** The part at a place: {id, x} with x only on a curve, or null. slack: how far beside it still counts, more for a finger. */
function hitPart(O, d, p, t, slack = 0) {
  let best = null;
  const offer = (rank, far, id, x) => { if (!best || rank < best.rank || rank === best.rank && far < best.far) best = {rank, far, id, x}; };
  for (const o of O) {
    if (!isThere(o, t)) continue;
    for (const l of linesIn(o)) if ((l.at ?? o.at) <= t && inBox(l.box, p)) offer(3, 0, l.i);
    if (o.i == null) continue;
    const q = still(o, p, t), box = boxOf(o);
    if (o.dot) { const far = Math.hypot(q[0] - o.x, q[1] - o.y); if (far < o.r + 14 + slack) offer(0, far, o.i); }
    else if (o.T) { if (inBox(box, q, 8 + slack / 2)) offer(1, Math.abs(q[1] - o.y), o.i); }
    else if (o.P) {
      const [far, x] = nearOn(o.P, q), line = isCurve(d, o);
      if (far < 24 + slack) offer(4, far, o.i, line ? toX(d, x) : undefined);
      else if (!line && isClosed(o) && inShape(o.P, q)) offer(5, sizeOf(box), o.i);
    } else if (o.area) { if (inShape(o.area, q)) offer(6, sizeOf(box), o.i); }
    else if (box && inBox(box, q, 10 + slack / 2)) offer(2, 0, o.i);
  }
  return best && {id: best.id, ...best.x != null ? {x: best.x} : {}};
}

/** The parts a drawn circle holds: [{id, x}], on a curve with the piece that is inside. */
function inLoop(O, d, loop, t) {
  const found = new Map(), put = (id, x) => { const was = found.get(id); found.set(id, x && was ? [Math.min(x[0], was[0]), Math.max(x[1], was[1])] : x ?? was); };
  for (const o of O) {
    if (!isThere(o, t)) continue;
    for (const {i, at, box: [l, a, r, b]} of linesIn(o)) { const y = (a + b) / 2, held = [.02, .1, .2, .3, .4, .5, .6, .7, .8].filter(k => inShape(loop, [l + (r - l) * k, y])); if ((at ?? o.at) <= t && held.length > 1) put(i); }
    if (o.i == null) continue;
    const box = boxOf(o), has = p => inShape(loop, o.go || o.spin ? moved(o, p, t) : p);
    if (isCurve(d, o)) {
      const inside = []; for (let i = 1; i < o.P.length; i++) for (const k of [0, .25, .5, .75, 1]) { const x = o.P[i - 1][0] + (o.P[i][0] - o.P[i - 1][0]) * k, y = o.P[i - 1][1] + (o.P[i][1] - o.P[i - 1][1]) * k; if (has([x, y])) inside.push(x); }
      if (inside.length > 1 && Math.max(...inside) > Math.min(...inside)) put(o.i, [toX(d, Math.min(...inside)), toX(d, Math.max(...inside))]);
    } else if (o.bar) { if ([0, .25, .5, .75, 1].some(k => has([o.x + o.w / 2, o.y - o.h * k]))) put(o.i); }
    else if (o.P && !isClosed(o)) { if (o.P.filter(has).length >= o.P.length / 2) put(o.i); }
    else if (box && has([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2])) put(o.i);
  }
  return [...found].map(([id, x]) => ({id, ...x ? {x} : {}}));
}
/** Where a place of the layout is on the screen now: the other way round from still(). */
function moved(o, [x, y], t) { const [a, b] = still(o, [0, 0], t); if (!o.spin || o.T) return [x - a, y - b]; const [c, e] = still(o, [1, 0], t), [f, g] = still(o, [0, 1], t); return turnBack([x, y], [a, b], [c - a, e - b], [f - a, g - b]); }
// a turn has no scale: its inverse is its transpose
const turnBack = ([x, y], [a, b], u, v) => [(x - a) * u[0] + (y - b) * u[1], (x - a) * v[0] + (y - b) * v[1]];

/** Everything a part covers, as boxes. A curve without a place is its name. */
function placesOf(O, d, id, x) {
  const own = O.filter(o => o.i === id && !o.mark), rows = O.flatMap(linesIn).filter(l => l.i === id).map(l => l.box);
  if (rows.length) return rows;
  const line = own.find(o => isCurve(d, o));
  if (x != null && line) return spotsOn(O, d, id, [x]).map(([a, b]) => [a - 16, b - 16, a + 16, b + 16]);
  if (line) { const name = own.find(o => o.T), P = line.P, m = P[P.length >> 1]; return [name ? boxOf(name) : [m[0] - 16, m[1] - 16, m[0] + 16, m[1] + 16]]; }
  // a part of a solid moves while it turns and its name stands still; around a whole side of a triangle there is half the picture
  const named = own.find(o => o.name); if (named) return [boxOf(named)];
  // a link of a diagram is its words, or the middle of its line: around the whole line there is half the diagram
  const link = own.filter(o => o.link);
  if (link.length) { const words = link.find(o => o.T), P = link.reduce((a, b) => (b.len ?? 0) > (a.len ?? 0) ? b : a).P, m = P?.[P.length >> 1]; return [words ? boxOf(words) : [m[0] - 22, m[1] - 22, m[0] + 22, m[1] + 22]]; }
  return own.map(boxOf).filter(Boolean);
}
/** The places of x values on a curve, as it is drawn. */
function spotsOn(O, d, id, xs) {
  const runs = O.filter(o => o.i === id && isCurve(d, o));
  return xs.flatMap(x => { const px = fromX(d, x), P = runs.find(o => px >= o.P[0][0] - 1 && px <= o.P.at(-1)[0] + 1)?.P; if (!P) return []; const k = Math.max(1, P.findIndex(p => p[0] >= px)), [a, b] = [P[k - 1], P[k]], u = b[0] === a[0] ? 0 : Math.max(0, Math.min(1, (px - a[0]) / (b[0] - a[0]))); return [[px, a[1] + (b[1] - a[1]) * u]]; });
}
const together = B => [Math.min(...B.map(b => b[0])), Math.min(...B.map(b => b[1])), Math.max(...B.map(b => b[2])), Math.max(...B.map(b => b[3]))];
/** The box around the chosen parts, for the small tag beside them. */
const boxAround = (O, d, sel) => { const B = sel.flatMap(s => placesOf(O, d, s.id, Array.isArray(s.x) ? (s.x[0] + s.x[1]) / 2 : s.x)); return B.length ? together(B) : null; };

// --- light ---
/** What is lit now. O: the layout it belongs to, so a drawing that fades out beside it is left alone. u: 0 to 1 on its way in. */
const LIT = {O: null, ids: new Set(), rows: [], dots: [], u: 0};
function lightUp(O, d, sel) {
  LIT.O = sel.length ? O : null;
  LIT.ids = new Set(sel.map(s => s.id));
  LIT.rows = O.flatMap(linesIn).filter(l => LIT.ids.has(l.i)).map(l => l.box);
  LIT.dots = sel.flatMap(s => s.x == null ? [] : spotsOn(O, d, s.id, [s.x].flat()));
}
/** How strong an object is painted while parts are lit: those full, the others quiet, still easy to read. */
const lightOf = o => LIT.ids.has(o.i) || LIT.ids.has(o.in) || o.mark || o.code || o.math ? 1 : 1 - LIT.u * (o.i != null ? .62 : .35);
function paintLight(c, S, al) {
  c.save();
  c.fillStyle = c.strokeStyle = S.key;
  c.globalAlpha = al * .2 * LIT.u;
  for (const [l, t, r, b] of LIT.rows) { c.beginPath(); c.roundRect(l, t, r - l, b - t, 12); c.fill(); }
  c.lineWidth = 5;
  for (const [x, y] of LIT.dots) { c.globalAlpha = al * LIT.u; c.beginPath(); c.arc(x, y, 11, 0, 7); c.fill(); c.globalAlpha = al * .5 * LIT.u; c.beginPath(); c.arc(x, y, 22, 0, 7); c.stroke(); }
  c.restore();
}

// --- the agent's marks ---
const SIDES = [[0, -1], [.75, -.66], [-.75, -.66], [1, 0], [-1, 0], [.75, .66], [-.75, .66], [0, 1]];
const ROOM = [-725, -322, 725, 322];
/** Lays the agent's circles and arrows over a drawing with its own pen. Each goes when the next one comes, or when the drawing moves on to a new part. */
function layMarks(d, O, {arrow, loop}) {
  const names = O.filter(o => o.T && !o.axis).map(o => ({i: o.i, b: boxOf(o)})), later = at => Math.min(...d.marks.map(m => m.at).filter(v => v > at + .05), ...[...d.items, ...d.links ?? []].map(q => q.at).filter(v => v > at + 1.5));
  for (const mark of d.marks) {
    // never before what it is about
    const m = {...mark, at: Math.max(mark.at, ...O.filter(o => !o.mark && mark.ids.includes(o.i) && !isCurve(d, o)).map(o => o.at + .35))};
    const each = m.ids.map(id => placesOf(O, d, id, m.x)).filter(B => B.length).map(together), off = later(m.at), o = {k: 1, mark: 1, D: .5, ...Number.isFinite(off) ? {off} : {}};
    if (!each.length) continue;
    const all = together(each), mid = b => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
    const others = names.filter(n => n.i != null && !m.ids.includes(n.i)).some(n => inBox(all, mid(n.b)));
    const ring = (b, at) => { const [x, y] = mid(b), rx = Math.min((b[2] - b[0]) * .58 + 26, Math.max(40, ROOM[2] - Math.abs(x))), ry = Math.min((b[3] - b[1]) * .62 + 20, Math.max(36, ROOM[3] - Math.abs(y))); loop(x, y, rx, ry, at, o); };
    if (m.how === 'circle') (others ? each : [all]).forEach((b, k) => ring(b, m.at + k * .2));
    else each.forEach((b, k) => { const way = freeWay(b, m.ids, names); way ? arrow(way, m.at + k * .2, {...o, w: 1.2}) : ring(b, m.at + k * .2); });
  }
}
/** An arrow to a box from the side with the most room, a little bent. null: there is no free side. */
function freeWay(b, ids, names) {
  const [x, y] = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], W = (b[2] - b[0]) / 2 + 14, H = (b[3] - b[1]) / 2 + 12;
  let best = null;
  for (const [n, [u, v]] of SIDES.entries()) {
    const k = Math.min(W / Math.abs(u || 1e-9), H / Math.abs(v || 1e-9)), to = [x + u * k, y + v * k], from = [to[0] + u * 105, to[1] + v * 105];
    if (!inBox(ROOM, from)) continue;
    const P = [0, .2, .4, .6, .8, 1].map(q => [from[0] + (to[0] - from[0]) * q, from[1] + (to[1] - from[1]) * q]), cost = names.filter(o => !ids.includes(o.i)).reduce((s, o) => s + P.filter(p => inBox(o.b, p, 10)).length, 0) + n * .1;
    if (!best || cost < best.cost) best = {cost, P: curveThrough([from, [(from[0] + to[0]) / 2 - v * 12, (from[1] + to[1]) / 2 + u * 12], to])};
  }
  return best && best.cost < 2 ? best.P : null;
}
