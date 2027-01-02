// A variation table, worked out from a formula: where it turns, how it runs between and what it is at each place. An agent names the formula and the
// axes, it never writes the numbers. Pure: no page, no canvas. vary.js lays the result out.
import {formula, figure} from './graph-data.mjs';

const SAMPLES = 600, COLUMNS = 6;
const tidy = (x, wide) => { const unit = 10 ** Math.floor(Math.log10(wide) - 5), r = Math.round(x / unit) * unit; return Math.abs(r - x) < unit / 20 ? +r.toPrecision(10) : x; };

/** The slope of f at x, from both sides of x. */
const slopeOf = (f, h) => x => (f(x + h) - f(x - h)) / (2 * h);

/**
 * The table of f between x0 and x1: its places (both ends, and every turn between), the way it runs between two places (+1 up, -1 down) and its value at each place.
 * A formula with a gap, a turn too many to read or a run that is flat is refused whole: half a table would teach something wrong.
 */
export function varyTable(text, [x0, x1]) {
  if (!(x1 > x0)) throw new Error('axes');
  const f = formula(text), wide = x1 - x0, h = wide * 1e-6, d = slopeOf(f, h);
  const xs = Array.from({length: SAMPLES + 1}, (_, i) => x0 + wide * i / SAMPLES);
  if (!xs.every(x => Number.isFinite(f(x)))) throw new Error('a gap in the formula');
  const turns = [];
  // the places where the slope changes sign, each found by halving
  let before = null;
  for (let i = 1; i < xs.length - 1; i++) {
    const now = Math.sign(d(xs[i]));
    if (!now) continue;
    if (before && before.s !== now) {
      let a = before.x, b = xs[i];
      for (let k = 0; k < 60; k++) { const m = (a + b) / 2, sm = Math.sign(d(m)); if (!sm || sm === before.s) a = m; else b = m; }
      turns.push(tidy((a + b) / 2, wide));
    }
    before = {s: now, x: xs[i]};
  }
  const places = [x0, ...turns, x1];
  if (places.length > COLUMNS) throw new Error('too many turns to read');
  const runs = places.slice(1).map((b, i) => {
    const m = (places[i] + b) / 2, s = Math.sign(d(m));
    if (!s) throw new Error('a flat run');
    return s;
  });
  return {
    places: places.map(x => ({x: figure(x), v: figure(f(x))})),
    runs,
  };
}
