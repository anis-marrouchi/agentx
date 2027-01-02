// Diagrams (#3995): a class diagram is laid out with the Hub's own layered layout (layered.js), its lines run around the boxes at right angles; a sequence
// diagram has its people or parts at the top and one row per message. diagramFigure puts both in the 1400 x 600 box of a drawing as strokes and texts.
// The layout of a diagram is worked out once for its content: in a live talk the same one is laid out many times a second, only with other times.
const DIAGRAM = {left: -675, right: 675, top: -292, bottom: 276, lead: 34, big: 40, small: 22, label: 24};
const DIAGRAM_KEPT = new Map();

const diagramWide = (t, s) => { fc.font = `100px "${FN(t)}", "${FACE}"`; return fc.measureText(t).width * s / 100; };
const diagramRtl = t => FN(t) === 'Lecture';
/** A name in one row, or in the two rows that come out narrowest when one is too wide. */
function diagramRows(t, s, max) {
  const words = t.split(' ');
  if (words.length < 2 || diagramWide(t, s) <= max) return [t];
  const wide = R => Math.max(...R.map(r => diagramWide(r, s)));
  return words.slice(1).map((_, i) => [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')]).sort((a, b) => wide(a) - wide(b))[0];
}

// --- class: the boxes ---
/** One box at letter size s: how large it is, and where its texts and the lines between its parts are, from its top left corner. */
function classBox(q, s) {
  const lines = [...(q.has ?? []), ...(q.does ?? [])], pad = s * .6, head = s * 1.2, rows = diagramRows(q.t, head, Math.max(s * 11, ...lines.map(t => diagramWide(t, s)))), top = head * 1.12 * rows.length + s * .5;
  const w = Math.max(s * 4.5, ...rows.map(t => diagramWide(t, head)), ...lines.map(t => diagramWide(t, s))) + pad * 2, cuts = [], members = [];
  // closed: how many lines are inside
  if (q.more) return {w, h: top + s * 1.74, pad, head, rows, top, cuts: [top], members, more: {t: `+${q.more}`, y: top + s * .87, s}};
  let y = top;
  for (const k of ['has', 'does']) {
    if (!q[k]) continue;
    cuts.push(y); y += s * .25;
    for (const t of q[k]) { members.push({t, y: y + s * .62, s}); y += s * 1.24; }
    y += s * .25;
  }
  return {w, h: y, pad, head, rows, top, cuts, members};
}
/** The boxes in the order of the links, left to right or top to bottom. A parent stands before its children. */
function classLayered(d, B, s, down) {
  const nodes = B.map((b, i) => ({id: String(i), w: down ? b.h : b.w, h: down ? b.w : b.h, ports: 1}));
  const edges = d.links.filter(l => l.from !== l.to).map(l => { const up = l.how === 'is' || l.how === 'implements'; return {from: String(up ? l.to : l.from), to: String(up ? l.from : l.to), port: 0}; });
  const names = Math.max(0, ...d.links.map(l => l.t ? diagramWide(l.t, Math.max(DIAGRAM.label, s * .85)) : 0));
  const at = LAYERS.layered(nodes, edges, {gapX: Math.max(84, s * 2.6, down ? 0 : names + 50), gapY: Math.max(56, s * 1.6, down ? Math.min(names, 160) : 0), margin: 0});
  return B.map((b, i) => down ? {x: at[i].y, y: at[i].x, w: b.w, h: b.h} : {x: at[i].x, y: at[i].y, w: b.w, h: b.h});
}
/** The boxes in rows of n, for a diagram that is too long or too wide in the order of its links. */
function classRows(B, n) {
  const out = []; let y = 0;
  for (let i = 0; i < B.length; i += n) {
    const row = B.slice(i, i + n), h = Math.max(...row.map(b => b.h)), wide = row.reduce((sum, b) => sum + b.w, 0) + 84 * (row.length - 1);
    let x = -wide / 2;
    for (const b of row) { out.push({x, y, w: b.w, h: b.h}); x += b.w + 84; }
    y += h + 84;
  }
  return out;
}
const diagramEdge = P => [Math.min(...P.map(b => b.x)), Math.min(...P.map(b => b.y)), Math.max(...P.map(b => b.x + b.w)), Math.max(...P.map(b => b.y + b.h))];
/** How long the links would be, straight: of two orders that both fit, the shorter one reads better. */
const classLength = (d, P) => d.links.reduce((sum, {from, to}) => sum + Math.hypot(P[from].x + P[from].w / 2 - P[to].x - P[to].w / 2, P[from].y + P[from].h / 2 - P[to].y - P[to].h / 2), 0);
/** The largest letters that fit, first in the order of the links, then in rows; the last resort is smaller than one likes to read, but whole. */
function classPlaces(d) {
  const W = DIAGRAM.right - DIAGRAM.left, H = DIAGRAM.bottom - DIAGRAM.top, fits = P => { const [l, t, r, b] = diagramEdge(P); return r - l <= W && b - t <= H; };
  // a link from a box to itself runs outside of it
  const own = d.links.some(l => l.from === l.to) ? 1 : 0;
  for (const [from, to, ways] of [[DIAGRAM.big, 27, 'order'], [DIAGRAM.big, DIAGRAM.small, 'rows'], [26, 10, 'both']]) for (let s = from; s >= to; s -= 1) {
    const B = d.items.map(q => classBox(q, s)), tries = [];
    if (ways !== 'rows') tries.push(classLayered(d, B, s, false), classLayered(d, B, s, true));
    if (ways !== 'order') for (let n = 2; n <= Math.min(5, B.length); n++) tries.push(classRows(B, n));
    const good = tries.filter(P => fits(own ? [...P, ...P.map(b => ({...b, x: b.x - 50, y: b.y - 50, w: b.w + 100}))] : P)).sort((a, b) => classLength(d, a) - classLength(d, b))[0];
    if (!good) continue;
    const [l, t, r, b] = diagramEdge(good), dx = (DIAGRAM.left + DIAGRAM.right - l - r) / 2, dy = (DIAGRAM.top + DIAGRAM.bottom - t - b) / 2;
    return {s, B, P: good.map(q => ({...q, x: q.x + dx, y: q.y + dy}))};
  }
  throw new Error('a diagram too large to read');
}

// --- class: the lines ---
const WAYS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
/** Where a line may leave a box: three places on each side, the middle first, and where it would run straight; each with the point a short piece away from it. */
function diagramPorts(b, shared) {
  const L = DIAGRAM.lead;
  return WAYS.flatMap(([u, v], way) => [...[.5, .28, .72].map((k, n) => [u ? b.y + b.h * k : b.x + b.w * k, n ? 26 : 0]), ...shared.filter(q => q.axis === (u ? 0 : 1)).map(q => [q.v, 6])].map(([k, cost]) => {
    const at = u ? [u > 0 ? b.x + b.w : b.x, k] : [k, v > 0 ? b.y + b.h : b.y];
    return {at, out: [at[0] + u * L, at[1] + v * L], way, cost};
  }));
}
const sameLine = (a, b, c, d) => { const k = a[0] === b[0] ? 0 : 1, m = 1 - k; return (c[0] === d[0] ? 0 : 1) === k && Math.abs(a[k] - c[k]) < 12 && Math.min(Math.max(a[m], b[m]), Math.max(c[m], d[m])) - Math.max(Math.min(a[m], b[m]), Math.min(c[m], d[m])) > 2; };
const crossing = (a, b, c, d) => { const k = a[0] === b[0] ? 0 : 1, m = 1 - k; return (c[0] === d[0] ? 0 : 1) !== k && (c[k] - a[k]) * (d[k] - a[k]) < 0 && (a[m] - c[m]) * (b[m] - c[m]) < 0; };
/** What a piece costs beside its length: running on another line reads as one line, crossing one is only untidy. */
const usedCost = (a, b, used) => { let n = 0; for (const [c, d] of used) n += sameLine(a, b, c, d) ? 400 : crossing(a, b, c, d) ? 70 : 0; return n; };

/** A small heap: [cost, ...]. */
function heapPut(h, v) { let i = h.push(v) - 1; while (i) { const up = (i - 1) >> 1; if (h[up][0] <= v[0]) break; h[i] = h[up]; i = up; } h[i] = v; }
function heapTake(h) {
  const top = h[0], v = h.pop(), n = h.length;
  if (n) { let i = 0; for (;;) { let k = 2 * i + 1; if (k >= n) break; if (k + 1 < n && h[k + 1][0] < h[k][0]) k++; if (h[k][0] >= v[0]) break; h[i] = h[k]; i = k; } h[i] = v; }
  return top;
}
/** The places a line may turn: beside each box, at its ports, and halfway between two boxes. */
function diagramGrid(P) {
  const L = DIAGRAM.lead, one = (lo, size, min, max) => {
    const side = P.flatMap(b => [b[lo] - L, b[lo] - L / 2, b[lo] + b[size] + L / 2, b[lo] + b[size] + L, ...[.28, .5, .72].map(k => b[lo] + b[size] * k)]);
    const between = P.flatMap(a => P.filter(b => b[lo] > a[lo] + a[size]).map(b => (b[lo] + a[lo] + a[size]) / 2));
    return [...new Set([...side, ...between].filter(v => v >= min && v <= max))].sort((a, b) => a - b);
  };
  return {X: one('x', 'w', -712, 712), Y: one('y', 'h', -314, 300)};
}
/** Where a straight line joins two boxes that stand beside or over each other: the middle of what they share, as a place on a side. */
function diagramShared(a, b) {
  return [['x', 'w', 1], ['y', 'h', 0]].flatMap(([lo, size, axis]) => {
    const from = Math.max(a[lo], b[lo]), to = Math.min(a[lo] + a[size], b[lo] + b[size]);
    return a !== b && to - from > 30 ? [{axis, v: (from + to) / 2}] : [];
  });
}
/** The cheapest way from one box to another at right angles: short, few turns, not through a box and not on another line. null: there is none. */
function diagramRoute(from, to, P, grid, used, taken, sides = null) {
  const shared = diagramShared(P[from], P[to]), plus = (L, axis) => [...new Set([...L, ...shared.filter(q => q.axis === axis).map(q => q.v)])].sort((a, b) => a - b), X = plus(grid.X, 1), Y = plus(grid.Y, 0);
  const AIR = 9, W = X.length, blocked = (a, b) => P.some(q => Math.max(a[0], b[0]) > q.x - AIR && Math.min(a[0], b[0]) < q.x + q.w + AIR && Math.max(a[1], b[1]) > q.y - AIR && Math.min(a[1], b[1]) < q.y + q.h + AIR);
  const near = (L, v) => L.findIndex(q => Math.abs(q - v) < .01), busy = p => taken.some(q => Math.hypot(q[0] - p.at[0], q[1] - p.at[1]) < 24) ? 160 : 0;
  const ready = (b, side) => diagramPorts(b, shared).filter(p => side === undefined || p.way === side).map(p => ({...p, i: near(X, p.out[0]), j: near(Y, p.out[1]), cost: p.cost + busy(p)})).filter(p => p.i >= 0 && p.j >= 0 && !blocked(p.out, p.out));
  const starts = ready(P[from], sides?.[0]), ends = new Map();
  for (const p of ready(P[to], sides?.[1])) { const k = (p.j * W + p.i) * 4 + (p.way + 2) % 4; if (!ends.has(k) || ends.get(k).cost > p.cost) ends.set(k, p); }
  const best = new Map(), back = new Map(), heap = [], put = (cost, k, was, port) => { if (cost < (best.get(k) ?? Infinity)) { best.set(k, cost); back.set(k, {was, port}); heapPut(heap, [cost, k]); } };
  for (const p of starts) put(p.cost + usedCost(p.at, p.out, used), (p.j * W + p.i) * 4 + p.way, -1, p);
  const goals = [];
  while (heap.length) {
    const [cost, k] = heapTake(heap);
    if (cost > best.get(k)) continue;
    if (k < 0) return {cost, line: goals[-k - 1]()};
    const way = k % 4, cell = k >> 2, i = cell % W, j = (cell - i) / W, here = [X[i], Y[j]];
    for (let turn = -1; turn <= 1; turn++) {
      const w = (way + turn + 4) % 4, end = ends.get(cell * 4 + w);
      if (end) {
        const n = goals.length + 1;
        goals.push(() => { const R = [end.at]; let q = k; for (;;) { const c = q >> 2, x = c % W; R.push([X[x], Y[(c - x) / W]]); const b = back.get(q); if (b.was === -1) { R.push(b.port.at); return R.reverse(); } q = b.was; } });
        put(cost + end.cost + (turn ? 44 : 0) + usedCost(here, end.at, used), -n, k);
      }
      const [u, v] = WAYS[w], x = i + u, y = j + v;
      if (x < 0 || y < 0 || x >= W || y >= Y.length) continue;
      const next = [X[x], Y[y]];
      if (blocked(here, next)) continue;
      put(cost + Math.abs(next[0] - here[0]) + Math.abs(next[1] - here[1]) + (turn ? 44 : 0) + usedCost(here, next, used), (y * W + x) * 4 + w, k);
    }
  }
  return null;
}
/** A link from a box to itself: out of its top or bottom and around a corner into a side, the emptiest corner. */
const diagramOwn = (i, P, grid, used, taken) => [[3, 0], [3, 2], [1, 0], [1, 2]].map(w => diagramRoute(i, i, P, grid, used, taken, w)).filter(Boolean).sort((a, b) => a.cost - b.cost)[0] ?? null;
/** A straight line from edge to edge, when there is no way around. */
function diagramStraight(a, b) {
  const c = q => [q.x + q.w / 2, q.y + q.h / 2], [A, B] = [c(a), c(b)], [dx, dy] = [B[0] - A[0], B[1] - A[1]], k = q => Math.min(q.w / 2 / Math.abs(dx || 1e-9), q.h / 2 / Math.abs(dy || 1e-9));
  return [[A[0] + dx * k(a), A[1] + dy * k(a)], [B[0] - dx * k(b), B[1] - dy * k(b)]];
}
/** Only the corners of a line. */
const diagramCorners = P => P.filter((p, i) => !i || i === P.length - 1 || Math.abs((p[0] - P[i - 1][0]) * (P[i + 1][1] - p[1]) - (p[1] - P[i - 1][1]) * (P[i + 1][0] - p[0])) > .01);
/** A line with round corners and a point every few units, so it can be dashed and a circle drawn on it holds as much of it as it covers. */
function diagramPen(P, round = 12) {
  const far = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]), to = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k], R = [P[0]];
  for (let i = 1; i < P.length - 1; i++) {
    const [a, b, c] = [P[i - 1], P[i], P[i + 1]], r = Math.min(round, far(a, b) / 2, far(b, c) / 2), from = to(b, a, r / (far(a, b) || 1)), end = to(b, c, r / (far(b, c) || 1));
    R.push(from, ...[.25, .5, .75].map(u => to(to(from, b, u), to(b, end, u), u)), end);
  }
  R.push(P.at(-1));
  return R.flatMap((p, i) => { if (!i) return [p]; const n = Math.max(1, Math.ceil(far(R[i - 1], p) / 4)); return Array.from({length: n}, (_, k) => to(R[i - 1], p, (k + 1) / n)); });
}
/** The place for the words of a link: beside its line, on nothing else. A short one ("1..*") belongs near the end it counts. */
function diagramWords(t, s, line, P, lines, texts) {
  const w = diagramWide(t, s), h = s * 1.12, short = t.length < 6, L = [];
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]], flat = a[1] === b[1] || Math.abs(a[1] - b[1]) < Math.abs(a[0] - b[0]) * .2, n = Math.max(2, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 14));
    for (let k = 0; k <= n; k++) for (const side of [-1, 1]) {
      const p = [a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n];
      L.push({x: p[0] + (flat ? 0 : side * (w / 2 + 11)), y: p[1] + (flat ? side * (h / 2 + 5) : 0), u: (i - 1 + k / n) / (line.length - 1)});
    }
  }
  const box = q => [q.x - w / 2, q.y - h / 2, q.x + w / 2, q.y + h / 2], meets = (a, b, by) => a[0] < b[2] + by && a[2] > b[0] - by && a[1] < b[3] + by && a[3] > b[1] - by;
  const cost = q => {
    const b = box(q); let n = Math.abs(q.u - (short ? .85 : .5)) * 40;
    if (b[0] < -718 || b[2] > 718 || b[1] < -318 || b[3] > 300) n += 900;
    for (const o of P) if (meets(b, [o.x, o.y, o.x + o.w, o.y + o.h], 2)) n += 1000;
    for (const o of texts) if (meets(b, o, 4)) n += 1000;
    for (const M of lines) for (let i = 1; i < M.length; i++) if (meets(b, [Math.min(M[i - 1][0], M[i][0]), Math.min(M[i - 1][1], M[i][1]), Math.max(M[i - 1][0], M[i][0]), Math.max(M[i - 1][1], M[i][1])], M === line ? 0 : 3)) n += 240;
    return n;
  };
  const best = L.map(q => [cost(q), q]).sort((a, b) => a[0] - b[0])[0][1];
  texts.push(box(best));
  return {t, s, x: best.x, y: best.y, w};
}
function classLayout(d, rtl) {
  const {s, B, P: left} = classPlaces(d), P = rtl ? left.map(b => ({...b, x: -b.x - b.w})) : left, grid = diagramGrid(P), used = [], taken = [], size = Math.max(DIAGRAM.label, s * .85), lines = [];
  // the short ones first: the others go around them
  const order = d.links.map((l, k) => [k, classLength({links: [l]}, P)]).sort((a, b) => a[1] - b[1]);
  for (const [k] of order) {
    const {from, to} = d.links[k], way = (from === to ? diagramOwn(from, P, grid, used, taken) : diagramRoute(from, to, P, grid, used, taken))?.line, C = diagramCorners(way ?? diagramStraight(P[from], P[to]));
    for (let i = 1; i < C.length; i++) if (way) used.push([C[i - 1], C[i]]);
    taken.push(C[0], C.at(-1)); lines[k] = C;
  }
  const texts = [], words = d.links.map((l, k) => l.t ? diagramWords(l.t, size, lines[k], P, lines, texts) : null);
  return {s, B, P, lines, words};
}

// --- sequence ---
function sequenceLayout(d, rtl) {
  const n = d.items.length, m = d.links.length, room = DIAGRAM.right - DIAGRAM.left, ends = l => [Math.min(l.from, l.to), Math.max(l.from, l.to)];
  for (let s = 36; ; s--) {
    const size = Math.max(DIAGRAM.label, s), head = Math.max(DIAGRAM.label, s * 1.05), heads = d.items.map(q => { const R = diagramRows(q.t, head, room / n - 50); return {R, w: Math.max(80, ...R.map(t => diagramWide(t, head))) + 36}; });
    const high = head * 1.12 * Math.max(...heads.map(h => h.R.length)) + 18, row = Math.min(104, (DIAGRAM.bottom - DIAGRAM.top - high - 14) / m), words = d.links.map(l => diagramWide(l.t, size));
    const least = Array.from({length: n - 1}, (_, i) => (heads[i].w + heads[i + 1].w) / 2 + 22), gaps = [...least];
    // the words of a message should fit over its own arrow; over several columns they share what is missing
    d.links.forEach((l, k) => { const [a, b] = ends(l); if (a === b) { const g = a < n - 1 ? a : a - 1; gaps[g] = Math.max(gaps[g], words[k] + 96); return; } const miss = words[k] + 54 - gaps.slice(a, b).reduce((x, y) => x + y, 0); if (miss > 0) for (let i = a; i < b; i++) gaps[i] += miss / (b - a); });
    const sides = (heads[0].w + heads.at(-1).w) / 2, sum = L => L.reduce((x, y) => x + y, 0), last = s <= DIAGRAM.label;
    const fits = sum(gaps) + sides <= room && row >= size * 1.12 + 15;
    if (!fits && !last) continue;
    // at the smallest letters the columns give way: words may then stand over more than their own arrow
    const over = Math.max(0, sum(gaps) + sides - room), give = sum(gaps) - sum(least) || 1, G = gaps.map((g, i) => over ? Math.max(40, g - over * Math.max(0, g - least[i]) / give) : g + Math.min(150, (room - sides - sum(gaps)) / (n - 1)));
    const wide = sum(G) + sides, sg = rtl ? -1 : 1, k = Math.min(1, room / wide);
    let x = -wide / 2 + heads[0].w / 2;
    const X = G.reduce((L, g) => [...L, x += g], [x]).map(v => v * sg * k), all = high + 14 + row * m, top = DIAGRAM.top + (DIAGRAM.bottom - DIAGRAM.top - all) / 2, from = top + high;
    const rows = d.links.map((l, i) => {
      const y = from + 8 + row * (i + 1) - 8, self = l.from === l.to, out = self ? (l.from < n - 1 || n < 2 ? sg : -sg) : Math.sign(X[l.to] - X[l.from]), a = X[l.from], b = X[l.to], w = words[i];
      const line = self ? [[a + out * 4, y - row * .5], [a + out * 52, y - row * .5], [a + out * 52, y], [a + out * 7, y]] : [[a + out * 4, y], [b - out * 7, y]];
      // words nearly as long as their arrow move away from its head
      const mid = self ? a + out * (64 + w / 2) : (a + b) / 2 - out * Math.max(0, Math.min(24, w / 2 + 30 - Math.abs(b - a) / 2)), lx = Math.max(-716 + w / 2, Math.min(716 - w / 2, mid));
      return {line, t: l.t, s: size, x: lx, y: self ? y - row * .3 : y - size * .56 - 9, w};
    });
    return {head, high, top, heads, X, rows, sign: Math.min(1, Math.max(.6, row / 70)), bottom: from + 14 + row * m};
  }
}

// --- paint ---
/** One text, centred on x and y. */
function diagramText(O, t, x, y, s, at, more = {}) { const w = diagramWide(t, s); O.push({T: [t], f: FN(t), x, y, s, lh: s * 1.12, hw: w / 2, at, D: Math.max(.3, Math.min(.8, w / 700)), ...more}); }
const diagramFrame = ({x, y, w, h}) => diagramPen([[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]], 0);
/** The sign at an end of a line: p the end, q the corner before it. Gives how much of the line the sign covers. */
function diagramSign(how, O, p, q, at, more, {line}, size = 1) {
  const a = Math.atan2(p[1] - q[1], p[0] - q[0]), turn = (x, y) => [p[0] + x * Math.cos(a) - y * Math.sin(a), p[1] + x * Math.sin(a) + y * Math.cos(a)], o = {...more, D: .25};
  if (how === 'triangle') line([[0, 0], [-25, 14], [-25, -14], [0, 0]].map(v => turn(...v)), at, o);
  else if (how === 'open') line([[-22, 12], [0, 0], [-22, -12]].map(([x, y]) => turn(x * size, y * size)), at, o);
  else {
    const P = [[0, 0], [-16, 10], [-32, 0], [-16, -10], [0, 0]].map(v => turn(...v));
    line(P, at, o);
    if (how === 'full') O.push({area: P, solid: 1, at, D: .25, ...more.k ? {k: 1} : {}});
  }
}
const SIGNS = {is: {end: 'triangle', cover: 25}, implements: {end: 'triangle', cover: 25, dash: 1}, owns: {start: 'full', cover: 32}, has: {start: 'hollow', cover: 32}, uses: {end: 'open', cover: 0, dash: 1}};
function classFigure(d, rtl, O, {line, mine}, lay) {
  const pen = {w: .42, plain: 1};
  d.items.forEach((q, i) => {
    const b = lay.B[i], p = lay.P[i], k = q.key ? {k: 1} : {};
    mine(i, () => {
      line(diagramFrame(p), q.at, {...pen, ...k, D: .7});
      b.rows.forEach((t, r) => diagramText(O, t, p.x + p.w / 2, p.y + b.top / 2 + (r - (b.rows.length - 1) / 2) * b.head * 1.12, b.head, q.at + .15, k));
      for (const y of b.cuts) line([[p.x, p.y + y], [p.x + p.w, p.y + y]], q.at + .3, {w: .28, plain: 1});
      if (b.more) diagramText(O, b.more.t, p.x + p.w / 2, p.y + b.more.y, b.more.s, q.at + .4, {k: 1});
    });
    b.members.forEach((m, n) => { const w = diagramWide(m.t, m.s); mine(`${i}.${n}`, () => diagramText(O, m.t, diagramRtl(m.t) ? p.x + p.w - b.pad - w / 2 : p.x + b.pad + w / 2, p.y + m.y, m.s, q.at + .4 + n * .12, {in: String(i)})); });
  });
  d.links.forEach((l, n) => mine(`l${n}`, () => {
    const C = lay.lines[n], sign = SIGNS[l.how], k = l.key ? {k: 1} : {}, short = (a, b) => { const f = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [a[0] + (b[0] - a[0]) * Math.min(.9, sign.cover / f), a[1] + (b[1] - a[1]) * Math.min(.9, sign.cover / f)]; };
    const P = [...C]; if (sign.start) P[0] = short(C[0], C[1]); else if (sign.cover) P[P.length - 1] = short(C.at(-1), C.at(-2));
    const from = O.length;
    if (sign.start) diagramSign(sign.start, O, C[0], C[1], l.at, {...pen, ...k}, {line});
    line(diagramPen(P), l.at + (sign.start ? .15 : 0), {...pen, ...k, ...sign.dash ? {dash: 28} : {}});
    if (sign.end) diagramSign(sign.end, O, C.at(-1), C.at(-2), l.at + O.at(-1).D * .85, {...pen, ...k}, {line});
    const w = lay.words[n]; if (w) diagramText(O, w.t, w.x, w.y, w.s, l.at + .3, k);
    for (const o of O.slice(from)) o.link = 1;
  }));
}
function sequenceFigure(d, rtl, O, {line, mine}, lay) {
  const pen = {w: .42, plain: 1}, {X, top, high, head} = lay;
  d.items.forEach((q, i) => {
    const h = lay.heads[i], k = q.key ? {k: 1} : {};
    mine(i, () => {
      line(diagramFrame({x: X[i] - h.w / 2, y: top, w: h.w, h: high}), q.at, {...pen, ...k, D: .6});
      h.R.forEach((t, r) => diagramText(O, t, X[i], top + high / 2 + (r - (h.R.length - 1) / 2) * head * 1.12, head, q.at + .15, k));
    });
    // the line of its life, open where words stand on it
    const cuts = lay.rows.filter(r => Math.abs(r.x - X[i]) < r.w / 2 + 8).map(r => [r.y - r.s * .6, r.y + r.s * .6]);
    let y = top + high;
    for (const [a, b] of [...cuts, [lay.bottom, lay.bottom]]) { if (a - y > 6) line(diagramPen([[X[i], y], [X[i], a]]), q.at + .3, {w: .22, plain: 1, dash: 28, life: i}); y = b; }
  });
  d.links.forEach((l, n) => mine(`l${n}`, () => {
    const r = lay.rows[n], k = l.key ? {k: 1} : {}, from = O.length;
    line(diagramPen(r.line), l.at, {...pen, w: .5, ...k, ...l.how === 'reply' ? {dash: 28} : {}});
    diagramSign('open', O, r.line.at(-1), r.line.at(-2), l.at + O.at(-1).D * .85, {...pen, w: .5, ...k}, {line}, lay.sign);
    diagramText(O, r.t, r.x, r.y, r.s, l.at + .1, k);
    for (const o of O.slice(from)) o.link = 1;
  }));
}
/** Where everything goes, kept for the content of the diagram: its times are not part of it. */
function diagramLayout(d, rtl) {
  const id = JSON.stringify([d.type, !!rtl, FACE, d.items.map(q => [q.t, q.has, q.does, q.more, q.in, q.side]), d.links.map(l => [l.from, l.to, l.how, l.t])]);
  if (!DIAGRAM_KEPT.has(id)) { if (DIAGRAM_KEPT.size > 120) DIAGRAM_KEPT.clear(); DIAGRAM_KEPT.set(id, ({class: classLayout, sequence: sequenceLayout, mind: mindLayout})[d.type](d, rtl)); }
  return DIAGRAM_KEPT.get(id);
}
function diagramFigure(d, rtl, O, pens) { ({class: classFigure, sequence: sequenceFigure, mind: mindFigure})[d.type](d, rtl, O, pens, diagramLayout(d, rtl)); }
