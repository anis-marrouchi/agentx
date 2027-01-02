// A calculation, worked line by line: each line is written when it is spoken about and the ones before it stay, smaller in voice. The part that changes has
// the colour of the key words, and a soft light that glides to the next part. The outlines come from math.mjs. Math reads left to right also in Arabic.
const EQ_LETTER = .105, EQ_GAP = 620, EQ_SIDE = 390;

function equationFigure(d, O, label) {
  const steps = [], rows = [];
  // steps build on each other: one never comes before the step it follows
  for (const q of d.items) {
    const at = Math.max(q.at, steps.at(-1)?.at ?? -1e9);
    steps.push({...q, at});
    (rows[q.row] ??= {all: []}).all.push({at, set: q.set});
  }
  const side = steps.some(q => q.note) ? EQ_SIDE : 0, gap = side ? 44 : 0, most = f => Math.max(...rows.map(f));
  // the = signs stand under each other, or every line in the middle when one has none
  const even = rows.every(r => r.all[0].set.eq != null), left = r => even ? r.all[0].set.eq : r.all[0].set.w / 2;
  for (const r of rows) { r.left = left(r); r.w = Math.max(...r.all.map(v => v.set.w)); r.up = Math.max(750, ...r.all.map(v => v.set.up)); r.down = Math.max(250, ...r.all.map(v => v.set.down)); }
  const L = most(r => r.left), w = L + most(r => r.w - r.left), h = rows.reduce((n, r) => n + r.up + r.down, EQ_GAP * (rows.length - 1));
  const s = Math.min(EQ_LETTER, (FW - side - gap) / w, 560 / h), x = -(w * s + gap + side) / 2;
  let y = -h * s / 2;
  for (const r of rows) { r.x = x + (L - r.left) * s; r.y = y + r.up * s; r.mid = y + (r.up + r.down) * s / 2; y += (r.up + r.down + EQ_GAP) * s; }
  const marks = steps.map(q => { const r = rows[q.row]; return {at: q.at, row: q.row, boxes: q.set.hi.map(([X, Y, W, H]) => ({x: r.x + X * s - 9, y: r.y - (Y + H) * s - 9, w: W * s + 18, h: H * s + 18}))}; });
  O.push({math: {rows, marks, s}, at: steps[0].at, D: .5});
  // the note of a step stands beside its line until the next step
  steps.forEach((q, k) => {
    if (!q.note) return;
    const high = label(q.note, x + w * s + gap + side / 2, 0, q.at + .25, {max: side, high: 168, rows: 3, s: 54, off: steps[k + 1]?.at}).h;
    O.at(-1).i = `R${q.row}`;
    O.at(-1).y = Math.max(-286 + high / 2, Math.min(286 - high / 2, rows[q.row].mid));
  });
}

const eqEase = v => { const u = Math.max(0, Math.min(1, v)); return u * u * (3 - 2 * u); };
/** The light at a moment: a box for each marked part, on its way from the part before. */
function equationLight(marks, t) {
  const k = marks.findLastIndex(m => m.at <= t);
  if (k < 0) return [];
  const was = marks[k - 1]?.boxes ?? [], u = eqEase((t - marks[k].at) / .45);
  return marks[k].boxes.map((b, j) => {
    const a = was[Math.min(j, was.length - 1)];
    return a ? {...Object.fromEntries(['x', 'y', 'w', 'h'].map(n => [n, a[n] + (b[n] - a[n]) * u])), a: 1} : {...b, a: u};
  });
}

function paintEquation(c, o, t, S, al) {
  const {rows, marks, s} = o.math, k = marks.findLastIndex(m => m.at <= t), now = marks[k].row, before = marks[k - 1]?.row ?? now, u = eqEase((t - marks[k].at) / .4);
  for (const b of equationLight(marks, t)) { c.globalAlpha = al * .2 * b.a; c.fillStyle = S.key; c.beginPath(); c.roundRect(b.x, b.y, b.w, b.h, 12); c.fill(); }
  rows.forEach((r, i) => {
    const v = r.all.findLast(q => q.at <= t);
    if (!v) return;
    const near = i === now ? i === before ? 1 : u : i === before ? 1 - u : 0, lit = i === now ? eqEase((t - v.at) / .4) : i === before ? 1 - u : 0;
    // a line that was there fades back a little; a new one is full from its first letter
    const come = eqEase((t - r.all[0].at) / .7), top = al * (1 - .38 * (1 - near) * come);
    c.save();
    if (come < 1) { c.beginPath(); c.rect(r.x - 20, r.y - r.up * s - 30, (r.w * s + 40) * come, (r.up + r.down) * s + 60); c.clip(); }
    c.translate(r.x, r.y); c.scale(s, -s);
    for (const g of v.set.shapes) {
      c.save();
      if (g.clip) { c.beginPath(); c.rect(...g.clip); c.clip(); }
      c.transform(...g.m);
      const p = g.path ??= new Path2D(g.d);
      if (!g.hi || lit < 1) { c.globalAlpha = top; c.fillStyle = S.ink; c.fill(p); }
      if (g.hi && lit) { c.globalAlpha = top * lit; c.fillStyle = S.key; c.fill(p); }
      c.restore();
    }
    c.restore();
  });
}
