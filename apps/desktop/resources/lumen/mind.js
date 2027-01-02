// Mind maps (#3995): the centre in the middle, its branches right and left of it, what they hold behind them, and for a closed one how much is inside.
// A branch is one line: from what it hangs on, in a curve to its own name, then on under that name. Loaded after diagram.js.
const MIND = {big: 44, small: 9, across: 9, gap: 1.7, rest: .5, air: 8, under: 5};

/** One name at the letters of its depth, with the number of what is closed inside it. */
function mindBox(q, depth, s) {
  const size = s * [1.25, 1][depth] || s * .88, rows = diagramRows(q.t, size, s * MIND.across), name = Math.max(...rows.map(t => diagramWide(t, size))), more = q.more ? `+${q.more}` : '', wide = more ? diagramWide(more, size * .8) : 0;
  return {rows, s: size, name, more, w: name + (more ? wide + size * .4 : 0), wide, h: rows.length * size * 1.12 + (depth ? MIND.under : size * .7)};
}
/** Every name at letter size s: its middle, as if it is read from the left. `edge`: where the line of a branch turns into the line under its name. */
function mindTry(d, s) {
  const kids = d.items.map((_, i) => d.items.flatMap((q, k) => q.in === i ? [k] : [])), depth = []; d.items.forEach((q, i) => { depth[i] = q.in < 0 ? 0 : depth[q.in] + 1; });
  const B = d.items.map((q, i) => mindBox(q, depth[i], s)), gap = s * MIND.gap, P = B.map(() => ({x: 0, y: 0, side: 1}));
  const high = i => Math.max(B[i].h + s * MIND.rest, kids[i].reduce((sum, k) => sum + high(k), 0));
  const root = B[0].w / 2 + s * .7;
  for (const side of [0, 1]) {
    const on = kids[0].filter(k => d.items[k].side === side), all = i => [i, ...kids[i].flatMap(all)], L = on.flatMap(all), sg = side ? -1 : 1, from = [root];
    for (let n = 1; n <= Math.max(0, ...L.map(i => depth[i])); n++) from[n] = from[n - 1] + gap + (n > 1 ? Math.max(...L.filter(i => depth[i] === n - 1).map(i => B[i].w)) : 0);
    const put = (list, y) => { let top = y - list.reduce((sum, k) => sum + high(k), 0) / 2; for (const k of list) { const h = high(k); P[k] = {x: sg * (from[depth[k]] + B[k].w / 2), y: top + h / 2, side: sg, edge: sg * (from[depth[k]] - gap)}; put(kids[k], P[k].y); top += h; } };
    put(on, 0);
  }
  return {s, B, P, depth, root};
}
/** The largest letters with which it all fits. */
function mindLayout(d, rtl) {
  const edges = m => [Math.min(-m.root, ...m.P.map((p, i) => p.x - m.B[i].w / 2)), Math.min(...m.P.map((p, i) => p.y - m.B[i].h / 2)), Math.max(m.root, ...m.P.map((p, i) => p.x + m.B[i].w / 2)), Math.max(...m.P.map((p, i) => p.y + m.B[i].h / 2 + MIND.air))];
  for (let s = MIND.big; ; s--) {
    const m = mindTry(d, s), [l, t, r, b] = edges(m); if (s > MIND.small && (r - l > DIAGRAM.right - DIAGRAM.left || b - t > DIAGRAM.bottom - DIAGRAM.top)) continue;
    const dx = (DIAGRAM.left + DIAGRAM.right - l - r) / 2, dy = (DIAGRAM.top + DIAGRAM.bottom - t - b) / 2, sg = rtl ? -1 : 1;
    return {...m, P: m.P.map(p => ({x: (p.x + dx) * sg, y: p.y + dy, side: p.side * sg, edge: (p.edge + dx) * sg}))};
  }
}
/** The line of a branch. */
function mindBranch(m, q, i) {
  const {x, y, side, edge} = m.P[i], b = m.B[i], up = q.in, from = m.P[up], under = n => m.P[n].y + m.B[n].h / 2, [Y, a, e] = [under(i), x - side * b.w / 2, x + side * b.w / 2];
  const start = up ? [from.x + side * m.B[up].w / 2, under(up)] : [from.x + side * m.root, from.y], bend = [edge, start[1]], mid = (edge + a) / 2;
  const curve = Array.from({length: 17}, (_, k) => { const u = k / 16, v = 1 - u; return [v ** 3 * bend[0] + 3 * v * u * (v + u) * mid + u ** 3 * a, v * v * (v + 3 * u) * bend[1] + u * u * (u + 3 * v) * Y]; });
  return [...Math.abs(start[0] - edge) > 2 ? [start] : [], ...curve, [e, Y]];
}
function mindFigure(d, rtl, O, {line, mine}, m) {
  d.items.forEach((q, i) => mine(i, () => {
    const b = m.B[i], {x, y, side} = m.P[i], k = q.key ? {k: 1} : {}, from = O.length, at = i ? q.at + .25 : q.at + .15;
    if (i) line(mindBranch(m, q, i), q.at, {w: m.depth[i] > 1 ? .36 : .5, plain: 1, D: .6, ...k});
    else line(diagramPen([[x, y - b.h / 2], [x + m.root, y - b.h / 2], [x + m.root, y + b.h / 2], [x - m.root, y + b.h / 2], [x - m.root, y - b.h / 2], [x, y - b.h / 2]], 18), q.at, {w: .5, plain: 1, D: .7, ...k});
    // the number stands behind the name, in the way it is read
    const way = diagramRtl(q.t) ? -1 : 1, nx = x - way * (b.w - b.name) / 2, high = i ? y - MIND.under / 2 : y;
    b.rows.forEach((t, r) => diagramText(O, t, nx, high + (r - (b.rows.length - 1) / 2) * b.s * 1.12, b.s, at, k));
    if (b.more) diagramText(O, b.more, x + way * (b.w - b.wide) / 2, high, b.s * .8, at + .2, {k: 1});
    if (i) for (const o of O.slice(from)) o.link = 1;
  }));
}
