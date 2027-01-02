// A graph: a quiet grid with numbers, thin axes, each curve in its own colour, and the parts an agent names on it (graph-data.mjs works out where they are).
// graphFigure lays it out once in the box of every drawing; figure.js paints it, with the three small painters below.
const GRAPH = {left: -560, right: 560, top: -240, bottom: 230};
/** The axes of every drawing with figures: thin, and with an even pen also in Arabic. */
const AXIS = {w: .45, plain: 1, head: 20};
// Told apart also by colour-blind eyes, on every setting. A fourth curve is drawn in the ink, never in a colour that is taken.
const GRAPH_COLOURS = {dark: ['#6cb6ff', '#ff9a5c', '#3fd6a8'], light: ['#257de0', '#d9541e', '#008f73']};
const isDark = hex => { const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)); return .3 * r + .59 * g + .11 * b < 128; };
/** The colour of a curve: dark ink means a light setting. */
const graphColour = (S, i) => GRAPH_COLOURS[isDark(S.ink) ? 'light' : 'dark'][i] || S.ink;

// --- grid ---
/** Round numbers between two ends, about six of them. */
function ticks([a, b]) {
  const raw = (b - a) / 6, unit = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].find(k => k * unit >= raw * .8) * unit, out = [];
  for (let k = Math.ceil(a / step - 1e-9); k * step <= b + step * 1e-9; k++) out.push(+(k * step).toPrecision(10));
  return out;
}
const tickText = v => (Math.abs(v) >= 1e5 ? v.toLocaleString('en-US', {notation: 'compact', maximumFractionDigits: 2}) : v && Math.abs(v) < 1e-4 ? v.toExponential() : v.toLocaleString('en-US', {maximumFractionDigits: 6})).replace('-', '−');
function paintGrid(c, {grid: {xs, ys}}, al) {
  const {left, right, top, bottom} = GRAPH;
  c.globalAlpha = al * .16;
  for (const {at} of xs) c.fillRect(at - 1, top, 2, bottom - top);
  for (const {at} of ys) c.fillRect(left, at - 1, right - left, 2);
  c.globalAlpha = al * .8;
  c.direction = 'ltr';
  c.textBaseline = 'alphabetic';
  const write = (t, x, y, wide) => { c.font = `32px "${FACE}"`; const w = c.measureText(t).width; if (w > wide) c.font = `${32 * wide / w}px "${FACE}"`; c.fillText(t, x, y); };
  c.textAlign = 'center';
  for (const {at, t} of xs) write(t, at, bottom + 36, (right - left) / xs.length - 14);
  c.textAlign = 'right';
  for (const {at, t} of ys) write(t, left - 14, at + 11, 122);
}

// --- names ---
const CHIP = .84; // the colour beside a name, in letters
/** Makes room for the colour of the curve beside its name. */
const withChip = (o, hue) => { o.chip = hue; o.hw += CHIP * o.s / 2; };
/** The colour beside a name, before its first letter. What follows is written beside it. */
function paintChip(c, o, S, arabic) {
  const way = arabic ? -1 : 1, wide = (CHIP - .24) * o.s, x = o.x - way * o.hw, high = o.s * .17;
  c.save();
  c.fillStyle = graphColour(S, o.chip);
  c.beginPath();
  c.roundRect(way > 0 ? x : x - wide, o.y - high / 2 + o.s * .04, wide, high, high / 2);
  c.fill();
  c.restore();
  c.translate(way * CHIP * o.s / 2, 0);
}
/** A name that ends in "=" gets the figure that was worked out; a mark without a name shows it alone. Kept in one direction inside Arabic words. */
function saying(t, say) {
  const name = String(t ?? '').trim(), asks = /[=≈]$/.test(name);
  if (!say || name && !asks) return asks ? name.slice(0, -1).trim() : name;
  const text = FN(name) === 'Lecture' ? `\u2066${say.text}\u2069` : say.text;
  return `${name.replace(/\s*[=≈]$/, '')} ${say.about ? '≈' : name ? '=' : ''} ${text}`.trim();
}
const halfOf = o => o.lh * o.T.length / 2;
/** A line as points close together, so a name can tell that it lies under it, and dashes fall evenly. */
const dense = (P, step = 12) => P.slice(1).flatMap((p, i) => { const q = P[i], k = Math.ceil(Math.hypot(p[0] - q[0], p[1] - q[1]) / step) || 1; return Array.from({length: k}, (_, j) => [q[0] + (p[0] - q[0]) * j / k, q[1] + (p[1] - q[1]) * j / k]); }).concat([P.at(-1)]);
const pointsOf = O => O.filter(o => o.P).flatMap(o => dense(o.P));

/** Names of curves: two may end in the same place. A name moves up or down to where it is free, and they stay in the order of their lines. */
function settleCurves(O, names, points, axis) {
  const settle = me => {
    const near = names.filter(o => o !== me && Math.abs(o.x - me.x) < o.hw + me.hw + 12), under = points.filter(p => Math.abs(p[0] - me.x) < me.hw + 6);
    const dots = O.filter(o => o.dot && Math.abs(o.x - me.x) < me.hw + o.r);
    const turned = (o, y) => me.end != null && o.end != null && (me.end - o.end) * (y - o.y) < 0;
    const cost = y => near.reduce((n, o) => n + (Math.abs(o.y - y) < halfOf(o) + halfOf(me) + 2 ? 60 : 0) + (turned(o, y) ? 60 : 0), 0) + under.filter(p => Math.abs(p[1] - y) < halfOf(me) + 4).length + dots.filter(o => Math.abs(o.y - y) < halfOf(me) + o.r).length * 8;
    let best = cost(me.y), to = me.y;
    for (let d = 16; d <= 240 && best > 0; d += 16) for (const y of [me.y - d, me.y + d]) {
      const c = cost(y) + d / 40;
      if (y > -300 && y < 200 && c < best - .5) { best = c; to = y; }
    }
    me.y = to;
    me.tight = best >= 1;
  };
  const curves = names.filter(o => o.end != null);
  curves.forEach(settle);
  // lines that end too close for that: their names stand in one column behind those ends, in the order of the lines, inside the drawing
  const groups = [];
  for (const o of [...curves].sort((a, b) => a.tip - b.tip)) if (o.tip - (groups.at(-1)?.at(-1).tip ?? -1e9) > 200) groups.push([o]); else groups.at(-1).push(o);
  const close = groups.filter(g => g.some(o => o.tight));
  close.forEach(g => stackNames(g, axis));
  if (close.length) for (const o of curves) if (!close.some(g => g.includes(o))) settle(o);
}
function stackNames(g, axis) {
  const row = o => Math.round(o.end / 30), tip = Math.max(...g.map(o => o.tip));
  g.sort((a, b) => row(a) - row(b) || a.tip - b.tip || a.end - b.end);
  const stack = left => {
    // over the axis when the curves end on it or above it
    let low = -300, high = left < 604 && g.every(o => o.end <= axis + 1) ? Math.min(232, axis - 8) : 232;
    for (const o of g) {
      const k = Math.min(1, Math.min(204, 790 - left) / (2 * o.hw));
      o.s *= k; o.lh *= k; o.hw *= k;
      o.x = left + o.hw;
      o.y = Math.max(o.end, low + halfOf(o));
      low = o.y + halfOf(o) + 10;
    }
    for (const o of [...g].reverse()) { o.y = Math.min(o.y, high - halfOf(o)); high = o.y - halfOf(o) - 10; }
  };
  stack(tip + 26);
  // the arrow of the axis reaches a little past the last ends
  if (tip > 540 && g.some(o => Math.abs(o.y - axis) < halfOf(o) + 12)) stack(624);
}

/** A name further from its place than this gets a thin line to it. */
const LEAD_FROM = 62;
const AROUND = [[1, -1], [-1, -1], [1, 1], [-1, 1], [0, -1], [0, 1], [1, 0], [-1, 0]];
/** The near end of a name, as its thin line to a place reaches it. */
const edgeOf = (me, [x, y]) => [Math.max(me.x - me.hw - 6, Math.min(me.x + me.hw + 6, x)), Math.max(me.y - halfOf(me), Math.min(me.y + halfOf(me), y))];
/** How many points of the drawn lines a thin line from a place would run over. */
function crossed([x, y], [nx, ny], points) {
  const far = Math.hypot(nx - x, ny - y), u = (nx - x) / far, v = (ny - y) / far;
  return far <= LEAD_FROM ? 0 : points.filter(([a, b]) => { const along = (a - x) * u + (b - y) * v; return along > 24 && along < far && Math.abs((b - y) * u - (a - x) * v) < 12; }).length;
}
/** The name of a place: beside one of its anchors, where it covers the least. Returns the anchor it stands by.
 * room: how far it may go; on: what it costs to lie on a point of a line; over: what it costs to stand behind one, seen from the place. */
function settleBeside(me, anchors, O, names, points, inside, {room = [-552, -298, 695, 228], on = 12, over = (a, edge) => crossed(a, edge, points) * 4} = {}) {
  const W = me.hw, H = halfOf(me), dots = O.filter(o => o.dot), others = names.filter(o => o !== me), row = [...points].sort((a, b) => a[0] - b[0]);
  // many places are tried and a picture has thousands of points: only those between its left and right edge are looked at
  const under = (x, y) => { let lo = 0, hi = row.length, n = 0; const l = x - W - 12, r = x + W + 12, t = y - H - 4, b = y + H + 4; while (lo < hi) { const m = (lo + hi) >> 1; if (row[m][0] > l) hi = m; else lo = m + 1; } for (; lo < row.length && row[lo][0] < r; lo++) if (row[lo][1] > t && row[lo][1] < b) n++; return n; };
  const cost = (x, y) => others.filter(o => Math.abs(o.x - x) < o.hw + W + 10 && Math.abs(o.y - y) < halfOf(o) + H + 4).length * 1000
    + under(x, y) * on + dots.filter(o => Math.abs(o.x - x) < W + o.r + 4 && Math.abs(o.y - y) < H + o.r).length * 40;
  let best = Infinity, by = anchors[0];
  const offer = (x, y, a, extra) => {
    if (x - W < room[0] || y - H < room[1] || x + W > room[2] || y + H > room[3]) return;
    let c = extra; if (c >= best || (c += cost(x, y)) >= best) return; const there = {...me, x, y}; c += over(a, edgeOf(there, a), there);
    if (c < best) { best = c; by = a; me.x = x; me.y = y; }
  };
  anchors.forEach((a, n) => {
    if (inside) { offer(...a, a, n); if (n > 8) return; }
    for (const gap of [20, 44, 80, 130, 200, 290]) for (const [i, [u, v]] of AROUND.entries()) offer(a[0] + u * (W + (v ? gap * .5 : gap)), a[1] + v * (H + gap * (u ? .7 : 1)), a, gap / 8 + i * .3 + n * 2);
    // in the narrow room between two lines that leave the same place
    for (const gap of [150, 200, 290]) for (const [u, v] of AROUND.slice(0, 4)) offer(a[0] + u * (W + gap), a[1] + v * (H + 24), a, gap / 8 + n * 2);
  });
  me.cost = best; return by;
}
/** A thin line from a name to its place, when the name had to stand away from it. */
function leader(me, [x, y], line) {
  const [nx, ny] = edgeOf(me, [x, y]), far = Math.hypot(nx - x, ny - y);
  if (far > LEAD_FROM) line([[x + (nx - x) * 20 / far, y + (ny - y) * 20 / far], [nx, ny]], me.at, {w: .25, plain: 1, D: .3});
}

// --- layout ---
/** The piece of a straight line around a point that fits in the graph. */
function touching([x, y], slope) {
  const {left, right, top, bottom} = GRAPH, l = Math.hypot(1, slope);
  const end = way => { let k = 320; const u = way / l, v = way * slope / l; if (u) k = Math.min(k, ((u > 0 ? right : left) - x) / u); if (v) k = Math.min(k, ((v > 0 ? bottom : top) - y) / v); return [x + u * k, y + v * k]; };
  return [end(-1), end(1)];
}
/** The widest place of a shape: its name stands there when it fits. */
function heart(shape) {
  const n = shape.length / 2, high = i => Math.abs(shape[i][1] - shape[2 * n - 1 - i][1]);
  let best = 0;
  for (let i = 1; i < n; i++) if (high(i) > high(best)) best = i;
  const level = Array.from({length: n}, (_, i) => i).filter(i => high(i) > high(best) * .98), i = level[level.length >> 1];
  return [shape[i][0], (shape[i][1] + shape[2 * n - 1 - i][1]) / 2];
}

function graphFigure(d, rtl, O, {line, arrow, label, mine}) {
  const {left, right, top, bottom} = GRAPH, [x0, x1] = d.x, [y0, y1] = d.y, start = d.items[0].at - .4;
  const X = v => left + (v - x0) / (x1 - x0) * (right - left), Y = v => bottom - (v - y0) / (y1 - y0) * (bottom - top), at = ([x, y]) => [X(x), Y(y)];
  const zero = (v, [a, b]) => Math.max(a, Math.min(b, v)), axisY = Y(zero(0, d.y)), axisX = X(zero(0, d.x)), free = [], shades = [];
  O.push({grid: {xs: ticks(d.x).map(v => ({at: X(v), t: tickText(v)})), ys: ticks(d.y).map(v => ({at: Y(v), t: tickText(v)}))}, at: start, D: .5});
  arrow([[left, axisY], [right + 44, axisY]], start, AXIS);
  arrow([[axisX, bottom], [axisX, top - 44]], start, AXIS);
  label(d.xl, 0, 299, start + .4, {max: 420, s: 40, rows: 1, axis: 1});
  if (d.yl) {
    label(d.yl, 0, top - 32, start + .4, {max: 400, s: 40, rows: 1, axis: 1});
    const o = O.at(-1), flip = axisX + 2 * o.hw > 640;
    o.x = axisX + (flip ? -1 : 1) * (o.hw + 26);
  }
  // a name that looks for its place once every line is there
  const name = (t, when, anchors, o = {}) => { if (t) { label(t, ...anchors[0], when, {max: 360, s: 44, rows: 1}); free.push({me: O.at(-1), anchors, ...o}); } };
  const dot = (x, y, when, r = 14) => O.push({dot: 1, x, y, r, at: when, D: .25});
  const DRAW = {
    runs(q) {
      const runs = (q.runs ?? [q.pts]).map(P => P.map(at)), long = Math.max(1, Math.min(5, q.dur || 2)), hue = q.hue ?? 0;
      runs.forEach((P, i) => line(P, q.at + long * i / runs.length, {D: long / runs.length, hue, w: q.key ? 1.5 : 1.1, plain: 1}));
      const [x, y] = runs.at(-1).at(-1);
      if (!q.t) return;
      label(q.t, 0, Math.max(-250, y - 52), q.at + Math.min(1.2, long * .6), {max: 300, s: 50, end: y, tip: x});
      const o = O.at(-1);
      withChip(o, hue);
      o.x = Math.max(left + 8 + o.hw, Math.min(520, x));
    },
    p(q) { const [x, y] = at(q.p); dot(x, y, q.at, 16); name(q.t, q.at + .15, [[x, y]]); },
    spots(q) {
      const each = !q.t || /[=≈]\s*$/.test(q.t);
      q.spots.forEach(([x, y, say], i) => { const p = at([x, y]), when = q.at + i * .25; mine(`${d.items.indexOf(q)}.${i}`, () => { dot(...p, when); if (each || !i) name(saying(q.t, say), when + .15, [p]); }); });
    },
    touch(q) {
      const [x, y, m] = q.touch, p = at([x, y]);
      line(touching(p, -m * (bottom - top) / (y1 - y0) * (x1 - x0) / (right - left)), q.at, {w: .7, plain: 1, D: .8});
      dot(...p, q.at);
      name(saying(q.t, q.say), q.at + .4, [p]);
    },
    shape(q) { const P = q.shape.map(at); shades.push({area: P, hue: q.hue, at: q.at, D: .8, i: String(d.items.indexOf(q))}); name(saying(q.t, q.say), q.at + .3, [heart(P)], {inside: 1}); },
    guide(q) {
      const P = dense(q.guide.map(at)), spot = k => P[Math.round((P.length - 1) * k)];
      line(P, q.at, {w: .6, plain: 1, dash: 1, D: .8});
      name(q.t, q.at + .4, [.94, .06, .75, .25, .5].map(spot));
    },
  };
  // an answer that was kept from before has one line of points
  for (const q of d.items) { const kind = q.pts ? 'runs' : Object.keys(DRAW).find(k => q[k]); if (kind) mine(d.items.indexOf(q), () => DRAW[kind](q)); }
  O.splice(1, 0, ...shades);
  const points = pointsOf(O), names = O.filter(o => o.T);
  settleCurves(O, names.filter(o => !free.some(f => f.me === o)), points, axisY);
  const placed = names.filter(o => !free.some(f => f.me === o));
  for (const {me, anchors, inside} of free) {
    const by = settleBeside(me, anchors, O, placed, points, inside);
    placed.push(me);
    if (!inside || Math.abs(me.x - by[0]) > 1) leader(me, by, line);
  }
}
