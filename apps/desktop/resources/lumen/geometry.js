// Plane geometry on a drawing (#3988). geometry-data.mjs has worked out every point; here they are put on the 1400 x 600 box, with the signs a schoolbook
// uses: a square in a right angle, an arc in any other, the same ticks on lines that are equal. Loaded after graph.js and touch.js, before figure.js.

const PLANE = {wide: 800, high: 370, mid: -32, room: [-695, -298, 695, 290], arc: 54, square: 32, tick: 15};
/** A short way around a corner, from one line to the other. */
function cornerOf([x, y], a, c, r, square) {
  const p = Math.atan2(a[1] - y, a[0] - x); let w = Math.atan2(c[1] - y, c[0] - x) - p; if (w > Math.PI) w -= 2 * Math.PI; if (w < -Math.PI) w += 2 * Math.PI;
  const at = (q, k = r) => [x + k * Math.cos(q), y + k * Math.sin(q)];
  return {P: square ? [at(p), at(p + w / 2, r * Math.SQRT2), at(p + w)] : Array.from({length: 25}, (_, i) => at(p + w * i / 24)), mid: k => at(p + w / 2, k), open: Math.abs(w)};
}
/** Ticks across the middle of a line. */
function ticksOn(a, b, n) {
  const far = Math.hypot(b[0] - a[0], b[1] - a[1]), [u, v] = [(b[0] - a[0]) / far, (b[1] - a[1]) / far], [x, y] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], h = PLANE.tick;
  return Array.from({length: n}, (_, i) => { const k = (i - (n - 1) / 2) * 13; return [[x + u * k - v * h, y + v * k + u * h], [x + u * k + v * h, y + v * k - u * h]]; });
}
/** How many of the drawn lines stand between a place and its name. The first few points from the place do not count: lines meet there. */
function between([x, y], [nx, ny], strokes) {
  const far = Math.hypot(nx - x, ny - y); if (far < 12) return 0;
  const a = [x + (nx - x) * 9 / far, y + (ny - y) * 9 / far], side = (p, q, o) => (q[0] - p[0]) * (o[1] - p[1]) - (q[1] - p[1]) * (o[0] - p[0]) > 0;
  return strokes.filter(P => P.some((p, i) => i && side(P[i - 1], p, a) !== side(P[i - 1], p, [nx, ny]) && side(a, [nx, ny], P[i - 1]) !== side(a, [nx, ny], p))).length;
}
/** Places for a name inside a shape, from the middle out. */
function roomIn(A) {
  const xs = A.map(p => p[0]), ys = A.map(p => p[1]), [l, r, t, b] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], m = [0, 1].map(j => A.reduce((n, p) => n + p[j], 0) / A.length);
  const all = Array.from({length: 99}, (_, i) => [l + (r - l) * (i % 9 + 1) / 10, t + (b - t) * (Math.floor(i / 9) + 1) / 12]).filter(p => inShape(A, p));
  return [m, ...all.sort((p, q) => Math.hypot(p[0] - m[0], p[1] - m[1]) - Math.hypot(q[0] - m[0], q[1] - m[1]))].slice(0, 48);
}
/** The letter of a point: on the side where nothing is drawn, away from the middle of the figure. */
function settleLetter(me, [x, y], [mx, my], points, others, strokes) {
  let best = Infinity; const out = Math.atan2(y - my, x - mx) || 0, W = me.hw + 7, H = me.s * .42;
  for (const r of [40, 50, 64, 80]) for (let i = 0; i < 24; i++) {
    const q = out + (i % 2 ? -1 : 1) * Math.ceil(i / 2) * Math.PI / 12, X = x + r * Math.cos(q), Y = y + r * Math.sin(q);
    const c = points.filter(p => Math.abs(p[0] - X) < W && Math.abs(p[1] - Y) < H).length * 40 + others.filter(o => Math.abs(o.x - X) < W + o.hw && Math.abs(o.y - Y) < 2 * H).length * 900 + between([x, y], [X, Y], strokes) * 90 + i * .5 + r * .15;
    if (c < best) { best = c; me.x = X; me.y = Y; }
  }
}

function geometryFigure(d, rtl, O, {line, label, mine}) {
  const g = d.geometry, I = d.items, t0 = Math.min(...I.map(q => q.at)) - .2, names = Object.keys(g.P), rings = Object.entries(g.rings);
  // the whole picture is known from the start, so nothing moves when a part comes in
  const X = names.map(c => g.P[c][0]).concat(rings.flatMap(([c, r]) => [g.P[c][0] - r, g.P[c][0] + r])), Y = names.map(c => g.P[c][1]).concat(rings.flatMap(([c, r]) => [g.P[c][1] - r, g.P[c][1] + r]));
  const box = [Math.min(...X), Math.min(...Y), Math.max(...X), Math.max(...Y)], k = Math.min(PLANE.wide / (box[2] - box[0] || 1e-9), PLANE.high / (box[3] - box[1] || 1e-9));
  const to = ([x, y]) => [(x - (box[0] + box[2]) / 2) * k, PLANE.mid - (y - (box[1] + box[3]) / 2) * k], P = Object.fromEntries(names.map(c => [c, to(g.P[c])]));
  const used = q => q.on.flat(), since = c => Math.min(...I.filter(q => used(q).includes(c)).map(q => q.at)), first = c => g.corners.includes(c) || !Number.isFinite(since(c)) ? t0 : since(c);
  const isSide = ([a, b]) => g.sides.some(s => s === a + b || s === b + a), turns = {}, anchors = [], round = (c, n = 72) => arc(...P[c], g.rings[c] * k, g.rings[c] * k, -90, 270, 0, n);
  const areas = I.flatMap((q, i) => q.what === 'area' ? [[q, i]] : []);
  for (const [q, i] of areas) { const A = q.on.length > 1 ? q.on.map(c => P[c]) : round(q.on[0]); O.push({area: A, tone: .2, at: q.at, D: .7, k: 1, i: String(i)}); anchors[i] = roomIn(A); }
  if (g.sides.length) line(dense([...g.corners, g.corners[0]].map(c => P[c])), t0, {plain: 1, w: .8, D: 1});
  if (g.shape === 'circle' && !I.some(q => q.what === 'circle' && q.on[0] === g.corners[0])) line(round(g.corners[0]), t0, {plain: 1, w: .8, D: 1});
  let same = 0, arcs = 0;
  I.forEach((q, i) => mine(i, () => {
    const o = {plain: 1, k: q.key, D: .6};
    if (q.what === 'line') {
      let [a, b] = q.on.map(c => P[c]); const far = Math.hypot(b[0] - a[0], b[1] - a[1]), by = [(b[0] - a[0]) / far * 75, (b[1] - a[1]) / far * 75];
      anchors[i] = [.5, .38, .62, .25, .75].map(u => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]);
      if (q.long) { a = [a[0] - by[0], a[1] - by[1]]; b = [b[0] + by[0], b[1] + by[1]]; }
      line(dense([a, b], 5), q.at, {...o, w: isSide(q.on) ? 1.25 : .9, ...q.dash ? {dash: 30} : {}});
    } else if (q.what === 'circle') {
      const C = round(q.on[0]); line(C, q.at, {...o, D: 1, w: .9}); anchors[i] = C.filter((_, n) => n % 9 === 0);
    } else if (q.what === 'angle' || q.what === 'equal' && q.angles) {
      // angles that are equal have the same number of arcs, others at one corner stand one behind the other
      const all = q.what === 'angle' ? [q.on] : q.on, n = q.what === 'angle' ? 1 : ++arcs, right = q.what === 'angle' ? q.right : 0; anchors[i] = [];
      for (const L of all) {
        const [a, b, c] = L.map(z => P[z]), least = Math.min(Math.hypot(a[0] - b[0], a[1] - b[1]), Math.hypot(c[0] - b[0], c[1] - b[1])), turn = turns[L[1]] ?? 0; if (!right) turns[L[1]] = turn + n;
        for (let j = 0; j < n; j++) { const r = Math.min(right ? PLANE.square : PLANE.arc + (turn + j) * 13, least * .45), C = cornerOf(b, a, c, r, right); line(C.P, q.at, {...o, k: 1, w: .8}); if (j === n - 1) anchors[i].push(C.mid(r + 4)); }
      }
    } else if (q.what === 'equal') {
      same++; anchors[i] = []; for (const L of q.on) { const [a, b] = L.map(c => P[c]); if (!isSide(L)) line(dense([a, b], 5), q.at, {...o, w: .8}); for (const T of ticksOn(a, b, same)) line(T, q.at + .15, {...o, k: 1, w: .8, D: .3}); anchors[i].push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]); }
    } else if (q.what === 'point') { O.push({dot: 1, x: P[q.on[0]][0], y: P[q.on[0]][1], r: 14, at: q.at, D: .3, k: 1}); anchors[i] = [P[q.on[0]]]; }
  }));
  const points = pointsOf(O), strokes = O.filter(o => o.P).map(o => o.P), middle = [0, 1].map(j => names.reduce((n, c) => n + P[c][j], 0) / names.length), placed = [];
  for (const c of names) {
    const by = I.findIndex(q => q.what === 'point' && q.on[0] === c), at = first(c); O.push({dot: 1, x: P[c][0], y: P[c][1], r: 8, at, D: .25});
    label(c, 0, 0, at, {s: 50, max: 90, k: by >= 0 ? 1 : 0, ...by >= 0 ? {i: String(by)} : {}}); const me = O.at(-1); settleLetter(me, P[c], g.corners.length === 1 && c === g.corners[0] ? [P[c][0], P[c][1] + 1] : middle, points, placed, strokes); placed.push(me);
  }
  // the names come last, when everything they must not cover is there. They look for a place one after the other, and then again, now that the others stand
  const N = I.flatMap((q, i) => {
    const text = [q.t, q.say?.replaceAll(' ', '\u00a0')].filter(Boolean).join(' '); if (!text || q.what === 'point' && text === q.on[0]) return [];
    mine(i, () => label(text, 0, 0, q.at + .2, {s: q.what === 'area' ? 44 : 50, max: 330, rows: 2, k: q.key, name: 1})); return [{q, i, me: O.at(-1)}];
  });
  const behind = ({me, by}) => { const e = edgeOf(me, by); return Math.hypot(e[0] - by[0], e[1] - by[1]) > LEAD_FROM ? dense([by, e]) : []; };
  // the size of an angle beside the arc of another one would be read as the size of that one
  const isAngle = q => q.what === 'angle' || q.angles, far = ([x, y], [u, v]) => Math.hypot(u - x, v - y);
  const wrong = (n, a, e, me) => N.some(o => o !== n && isAngle(o.q) && anchors[o.i].some(z => far(z, edgeOf(me, z)) < Math.min(far(a, e) + 20, 45)));
  const settle = first => {
    const order = [...N].sort((a, b) => first.indexOf(b.q.what) - first.indexOf(a.q.what)); for (const n of N) n.by = null;
    for (let round = 0; round < 3; round++) for (const n of order) {
      const rest = N.filter(o => o !== n && o.by), near = [...placed, ...rest.map(o => o.me)], A = n.q.what === 'area' && O.find(o => o.area && o.i === String(n.i)).area;
      const through = (a, e) => Math.hypot(e[0] - a[0], e[1] - a[1]) <= LEAD_FROM ? 0 : dense([a, e]).filter(([x, y]) => near.some(o => Math.abs(o.x - x) < o.hw + 4 && Math.abs(o.y - y) < halfOf(o))).length;
      const over = (a, e, me) => between(a, e, strokes) * 45 + through(a, e) * 80 + (A && e[0] !== a[0] ? 90 : 0) + (isAngle(n.q) && wrong(n, a, e, me) ? 220 : 0);
      n.by = settleBeside(n.me, anchors[n.i], O, near, [...points, ...rest.flatMap(behind)], !!A, {room: PLANE.room, on: 40, over});
    }
    return {cost: N.reduce((c, n) => c + n.me.cost, 0), at: N.map(n => [n.me.x, n.me.y, n.by])};
  };
  const best = [['line', 'circle', 'equal', 'area', 'angle', 'point'], ['line', 'circle', 'equal', 'point', 'angle', 'area']].map(settle).sort((a, b) => a.cost - b.cost)[0];
  N.forEach(({i, me}, n) => mine(i, () => { let by; [me.x, me.y, by] = best.at[n]; leader(me, by, line); }));
}
