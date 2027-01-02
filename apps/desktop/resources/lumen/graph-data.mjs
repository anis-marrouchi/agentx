// What a graph is made of, worked out from its formulas: every branch of a curve, and the exact place of a root, a turning point, a tangent, an area or an
// asymptote. An agent names these parts, it never places them. Pure: no page, no canvas. graph.js lays the result out.
const TOKEN = /sin|cos|exp|log|sqrt|abs|pi|x|\d+(?:\.\d+)?|[-+*/^()]/g;
const ALLOWED = /^(?:sin|cos|exp|log|sqrt|abs|pi|x|\d+(?:\.\d+)?|[-+*/^()])+$/;
/** A formula of x as a function. Read here, never run as code. */
export function formula(f) {
  f = String(f).replace(/\s+/g, '');
  if (f.length > 80 || !ALLOWED.test(f)) throw new Error('formula not allowed: ' + f);
  const T = f.match(TOKEN);
  let i = 0;
  const sum = () => { let a = mul(); while (T[i] === '+' || T[i] === '-') { const o = T[i++], l = a, r = mul(); a = o === '+' ? x => l(x) + r(x) : x => l(x) - r(x); } return a; };
  const mul = () => { let a = neg(); while (T[i] && !'+-)^'.includes(T[i])) { const o = T[i] === '*' || T[i] === '/' ? T[i++] : '*', l = a, r = neg(); a = o === '*' ? x => l(x) * r(x) : x => l(x) / r(x); } return a; };
  const neg = () => { if (T[i] === '-') { i++; const r = neg(); return x => -r(x); } return pow(); };
  const pow = () => { const b = atom(); if (T[i] === '^') { i++; const e = neg(); return x => b(x) ** e(x); } return b; };
  const atom = () => {
    const t = T[i++];
    if (t === '(') { const r = sum(); if (T[i++] !== ')') throw new Error('bracket in ' + f); return r; }
    if (t === 'x') return x => x;
    if (t === 'pi') return () => Math.PI;
    if (/^\d/.test(t)) return () => +t;
    if (/^[a-z]/.test(t || '')) { const r = atom(); return x => Math[t](r(x)); }
    throw new Error('formula ' + f);
  };
  const r = sum();
  if (i < T.length) throw new Error('formula ' + f);
  return r;
}

const STEPS = 240, FINE = 600;
const short = v => +v.toPrecision(7);
/** The last x that still passes, between one that does (a) and one that does not (b). */
function edge(ok, a, b) { for (let i = 0; i < 40; i++) { const m = (a + b) / 2; if (ok(m)) a = m; else b = m; } return a; }
/** True when the curve jumps between a and b instead of running through: the height of the step stays however near one looks. */
function jumps(f, a, b, high) {
  for (let i = 0; i < 30; i++) { const m = (a + b) / 2; if (Math.abs(f(m) - f(a)) > Math.abs(f(b) - f(m))) b = m; else a = m; }
  return Math.abs(f(b) - f(a)) > high / 50;
}

/** Each branch of a curve inside its axes, as points: 1/x has two. */
export function branches(f, [x0, x1], [y0, y1]) {
  const ok = x => { const y = f(x); return Number.isFinite(y) && y >= y0 && y <= y1; }, runs = [];
  let run = null, was = null;
  const add = x => run.push([short(x), short(f(x))]), close = () => { if (run?.length > 1) runs.push(run); run = null; };
  for (let i = 0; i <= STEPS; i++) {
    const x = x0 + (x1 - x0) * i / STEPS;
    if (ok(x)) {
      if (run && Math.abs(f(x) - f(was)) > (y1 - y0) / 4 && jumps(f, was, x, y1 - y0)) close();
      if (!run) { run = []; if (was != null && !ok(was)) { const e = edge(ok, x, was); if (e !== x) add(e); } }
      add(x);
    } else if (run) { const e = edge(ok, was, x); if (e !== was) add(e); close(); }
    was = x;
  }
  close();
  return runs;
}

/** Where a function is lower than on both sides, inside [x0, x1]. */
function lows(g, [x0, x1]) {
  const f = x => { const y = g(x); return Number.isNaN(y) ? Infinity : y; }, h = (x1 - x0) / FINE, out = [], at = i => x0 + h * i;
  for (let i = 0; i <= FINE; i++) {
    let a = at(i - 1), b = at(i + 1);
    const y = f(at(i));
    if (!(f(a) > y && f(b) >= y) && !(i === 0 && f(a) >= y && f(b) > y)) continue;
    for (let k = 0; k < 80; k++) { const m = a + (b - a) / 3, n = b - (b - a) / 3; if (f(m) <= f(n)) b = n; else a = m; }
    const x = tidy((a + b) / 2, x1 - x0);
    if (x >= x0 && x <= x1) out.push(x);
  }
  return out;
}
/** 0.9999999 is 1: the search stops a hair beside the place. */
const tidy = (x, wide) => { const unit = 10 ** Math.floor(Math.log10(wide) - 5), r = Math.round(x / unit) * unit; return Math.abs(r - x) < unit / 20 ? +r.toPrecision(10) : x; };
/** Where a function is nothing. A curve that only touches the axis counts, a jump over it does not. */
const zeros = (f, X, high) => lows(x => Math.abs(f(x)), X).filter(x => Math.abs(f(x)) < high * 1e-6);

/** A figure as it is shown: at most two decimals, and "≈" when that is not the whole figure. */
export function figure(v) {
  const size = Math.abs(v), r = size < 1e-9 ? 0 : size < .1 || size >= 1e5 ? +v.toPrecision(3) : +v.toFixed(2);
  return {about: Math.abs(r - v) > 1e-6 * Math.max(size, 1e-6) && size >= 1e-9, text: (size >= 1e12 || r && Math.abs(r) < 1e-4 ? r.toExponential() : r.toLocaleString('en-US', {maximumFractionDigits: 6})).replace('-', '−')};
}
const pair = (x, y) => { const a = figure(x), b = figure(y); return {about: a.about || b.about, text: `(${a.text}, ${b.text})`}; };

/** The places of each mark: [x, y, what is said about it]. */
const MARKS = {
  root: (f, g, X, Y) => zeros(f, X, Y[1] - Y[0]).map(x => [x, 0, figure(x)]),
  highest: (f, g, X) => lows(x => -f(x), X).map(x => [x, f(x), pair(x, f(x))]),
  lowest: (f, g, X) => lows(f, X).map(x => [x, f(x), pair(x, f(x))]),
  meet: (f, g, X, Y) => zeros(x => f(x) - g(x), X, Y[1] - Y[0]).map(x => [x, f(x), pair(x, f(x))]),
};
const SPOTS = 6;

/** Simpson's rule. */
function integral(f, a, b) {
  const n = 1000, h = (b - a) / n;
  let s = f(a) + f(b);
  for (let i = 1; i < n; i++) s += f(a + h * i) * (i % 2 ? 4 : 2);
  return s * h / 3;
}
/** The shape between two curves (or a curve and the x axis), and its size when all of it is in the drawing and the first curve is never below the second. */
function area(f, g, [a, b], X, [y0, y1]) {
  a = Math.max(a, X[0]); b = Math.min(b, X[1]);
  if (!(b > a)) return {};
  const xs = Array.from({length: 121}, (_, i) => a + (b - a) * i / 120), top = xs.map(f), low = xs.map(g);
  if (![...top, ...low].every(Number.isFinite)) return {};
  const into = v => Math.max(y0, Math.min(y1, v)), whole = [...top, ...low].every(v => v >= y0 - 1e-9 && v <= y1 + 1e-9) && top.every((v, i) => v >= low[i] - 1e-9);
  const shape = [...xs.map((x, i) => [x, into(top[i])]), ...xs.map((x, i) => [x, into(low[i])]).reverse()].map(p => p.map(short));
  return {shape, ...whole ? {say: figure(integral(x => f(x) - g(x), a, b))} : {}};
}
/** The line that touches the curve at x, or nothing where the curve has a corner or a gap. */
function tangent(f, x, X, Y) {
  const h = (X[1] - X[0]) * 1e-5, y = f(x), left = (y - f(x - h)) / h, right = (f(x + h) - y) / h, m = tidy((left + right) / 2, (Y[1] - Y[0]) / (X[1] - X[0]));
  if (x < X[0] || x > X[1] || !(y >= Y[0] && y <= Y[1]) || !(Math.abs(left - right) < (Y[1] - Y[0]) / (X[1] - X[0]) * .05)) return {};
  return {touch: [x, y, m], say: figure(m)};
}

const finite = v => { if (v === null || v === '' || typeof v === 'boolean' || !Number.isFinite(+v)) throw new Error('not a number: ' + v); return +v; };
/**
 * One part of a graph. q: what the agent sent. r: the drawing so far (x and y: its axes). fs: the curves before this part.
 * A part whose place does not exist (a root of x^2+1) stays empty: its word is spoken and nothing wrong is drawn. One that is not understood is refused.
 */
export function graphPart(q, r, fs) {
  const kinds = ['f', 'p', 'mark', 'area', 'tangent', 'asymptote'].filter(k => q[k] != null && q[k] !== '');
  if (kinds.length !== 1) throw new Error('a part of a graph is one of f, p, mark, area, tangent, asymptote');
  const kind = kinds[0], f = fs.at(-1)?.f, g = fs.at(-2)?.f, two = q.mark === 'meet' || kind === 'area' && !!q.between;
  if (kind === 'f') {
    const own = formula(q.f), runs = branches(own, r.x, r.y);
    if (!runs.length) throw new Error('curve outside its axes');
    fs.push({f: own, runs});
    return {f: String(q.f), runs, hue: fs.length - 1};
  }
  if (kind === 'p') {
    if (!Array.isArray(q.p) || q.p.length < 2) throw new Error('no point');
    return {p: onCurve(q.p.slice(0, 2).map(finite), r, fs)};
  }
  if (kind === 'asymptote') return asymptote(q.asymptote, r);
  if (!f || two && !g) throw new Error(`${kind} without its curve`);
  const hue = fs.length - 1;
  if (kind === 'mark') {
    if (!Object.hasOwn(MARKS, q.mark)) throw new Error('no such mark: ' + String(q.mark).slice(0, 20));
    const all = MARKS[q.mark](f, g, r.x, r.y).filter(([, y]) => y >= r.y[0] && y <= r.y[1]);
    return all.length && all.length <= SPOTS ? {spots: all} : {};
  }
  if (kind === 'tangent') return tangent(f, finite(q.tangent), r.x, r.y);
  if (!Array.isArray(q.area) || q.area.length !== 2) throw new Error('area');
  const [a, b] = q.area.map(finite);
  if (b <= a) throw new Error('area');
  return two ? between(f, g, [a, b], r, hue) : {...area(f, () => 0, [a, b], r.x, r.y), hue};
}
/** Between two curves, whichever of them is above. */
function between(f, g, ab, r, hue) { const one = area(f, g, ab, r.x, r.y); return {...one.shape && !one.say ? area(g, f, ab, r.x, r.y) : one, hue}; }
/** "x = 2" stands up, any other is a formula: "y = x + 1". */
function asymptote(text, r) {
  const [, side, rest] = /^\s*([xy])\s*=(.+)$/.exec(String(text)) || [];
  if (!side) throw new Error('asymptote');
  const f = formula(rest);
  if (side === 'y') { const runs = branches(f, r.x, r.y); return runs.length ? {guide: runs[0]} : {}; }
  if (/x(?!p)/.test(rest)) throw new Error('asymptote');
  const x = f(0);
  return x >= r.x[0] && x <= r.x[1] ? {guide: [[x, r.y[0]], [x, r.y[1]]]} : {};
}
/** Onto the nearest curve, but only where that curve is drawn: elsewhere the point would leave the drawing. */
function onCurve([x, y], r, fs) {
  const step = (r.x[1] - r.x[0]) / 120, best = fs.map(c => ({...c, y: c.f(x)})).sort((m, n) => Math.abs(m.y - y) - Math.abs(n.y - y))[0];
  return best && best.y >= r.y[0] && best.y <= r.y[1] && best.runs.some(run => x >= run[0][0] - step && x <= run.at(-1)[0] + step) ? [x, best.y] : [x, y];
}
