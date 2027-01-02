// A variation table: a row of places, a row for the way the function runs between them (+ up, − down), a row for its value at each place with an arrow up or down
// between. The columns always run left to right in x order, also in Arabic (`rtl` is taken but not used): x is a number line and reads the same both ways. vary-data.mjs works out every figure; this only lays them out. A row shows when the agent's word for it is spoken.
const VARY = {left: -660, head: 230, right: 660, rows: {x: -170, slope: 0, f: 170}, high: 170};
const VARY_HEAD = {x: 'x', slope: "f′(x)", f: 'f(x)'};
function varyFigure(d, rtl, O, {line, arrow, label, mine}) {
  const {places, runs} = d.vary, n = places.length, {left, head, right, rows, high} = VARY, start = d.items[0].at - .4;
  const ink = {w: .45, plain: 1};
  const colW = (right - left - head) / n, at = i => left + head + colW * (i + .5), mid = i => (at(i) + at(i + 1)) / 2;
  const at_ = Object.fromEntries(d.items.map(q => [q.row, q.at]));
  // the frame: a line above and under each row, and one between the names and the table
  const top = rows.x - high / 2, bottom = rows.f + high / 2;
  for (const y of [top, rows.x + high / 2, rows.slope + high / 2, bottom]) line([[left, y], [right, y]], start + .05, ink);
  line([[left + head, top], [left + head, bottom]], start + .2, ink);
  for (const row of Object.keys(at_)) label(VARY_HEAD[row], left + head / 2, rows[row], at_[row], {max: head - 50, s: 64, rows: 1, k: 1});
  const say = (id, t, x, y, when, max = colW - 30) => mine(id, () => label(t, x, y, when, {max, s: 64, rows: 1}));
  const shown = q => (q.about ? '≈ ' : '') + q.text;
  if (at_.x != null) places.forEach((p, i) => say(`x${i}`, shown(p.x), at(i), rows.x, at_.x + i * .12));
  if (at_.slope != null) {
    runs.forEach((s, i) => say(`s${i}`, s > 0 ? '+' : '−', mid(i), rows.slope, at_.slope + i * .2));
    for (let i = 1; i < n - 1; i++) say(`z${i}`, '0', at(i), rows.slope, at_.slope + (i - .5) * .2);
  }
  if (at_.f != null) {
    places.forEach((p, i) => say(`v${i}`, shown(p.v), at(i), rows.f, at_.f + i * .25));
    runs.forEach((s, i) => { const x = mid(i), up = s > 0; mine(`s${i}`, () => arrow([[x - 60, rows.f + (up ? 34 : -34)], [x + 60, rows.f + (up ? -34 : 34)]], at_.f + i * .25 + .12, {...ink, head: 24})); });
  }
  if (d.xl) label(d.xl, 0, 299, start + .4, {max: 420, s: 40, rows: 1, axis: 1});
}
