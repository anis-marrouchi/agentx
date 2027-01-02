// Math for the drawings: TeX becomes outlines here, in Lumen's server, and the page only paints them (equation.js). MathJax sets it, from the one file in
// mathjax/: nothing is fetched, it works offline, and it is loaded with the first expression. What it cannot set is not shown: the words stay as they are.
import {createRequire} from 'node:module';

let tex2svg;
const tree = tex => (tex2svg ??= createRequire(import.meta.url)('./mathjax/mathjax.cjs').texTree)(tex);

// --- marks ---
const MARK = /\\hl(?![a-zA-Z])\s*/;
/** The expression without its \hl{...}. */
export function unmark(tex) {
  for (let m; (m = MARK.exec(tex));) {
    const from = m.index + m[0].length, before = tex.slice(0, m.index);
    if (tex[from] !== '{') throw new Error('math: \\hl without braces');
    let to = from, deep = 0;
    do { if (tex[to] === '\\') to++; else if (tex[to] === '{') deep++; else if (tex[to] === '}') deep--; to++; } while (deep && to < tex.length);
    if (deep) throw new Error('math: \\hl that is not closed');
    // a power or an index needs its braces, and \cdot its distance from a letter
    const inside = /[\^_]\s*$/.test(before) ? tex.slice(from, to) : (/\\[a-zA-Z]+$/.test(before) ? ' ' : '') + tex.slice(from + 1, to - 1);
    tex = before + inside + (/\\[a-zA-Z]+$/.test(inside) ? ' ' : '') + tex.slice(to);
  }
  return tex;
}
/** The same for every way to write an expression with other spaces. */
const bare = tex => tex.replace(/(\\[a-zA-Z]+)\s+(?![a-zA-Z])/g, '$1').replace(/(?<!\\[a-zA-Z]*)\s+/g, '');

// --- outlines ---
const times = ([a, b, c, d, e, f], [A, B, C, D, E, F]) => [a * A + c * B, b * A + d * B, a * C + c * D, b * C + d * D, a * E + c * F + e, b * E + d * F + f];
/** "translate(1,2) scale(3)" as the six numbers of a canvas. */
function matrix(text = '') {
  let m = [1, 0, 0, 1, 0, 0];
  for (const [, name, list] of text.matchAll(/(\w+)\(([^)]*)\)/g)) {
    const [x, y] = list.split(/[\s,]+/).map(Number);
    if (name !== 'translate' && name !== 'scale') throw new Error('cannot place ' + name);
    m = times(m, name === 'translate' ? [1, 0, 0, 1, x, y || 0] : [x, 0, 0, y ?? x, 0, 0]);
  }
  return m;
}
/** The corners of an outline: the ends of its strokes and the points that bend them. */
function corners(d) {
  const P = []; let x = 0, y = 0;
  for (const [, c, list] of d.matchAll(/([A-Z])([^A-Z]*)/gi)) {
    const v = (list.match(/-?[\d.]+/g) ?? []).map(Number);
    if (!'MLHVQTCSZ'.includes(c)) throw new Error('outline ' + c);
    if (c === 'H') for (const q of v) P.push([x = q, y]);
    else if (c === 'V') for (const q of v) P.push([x, y = q]);
    else for (let i = 0; i < v.length; i += 2) P.push([x = v[i], y = v[i + 1]]);
  }
  return P;
}
const block = (x, y, w, h) => `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
const around = P => { const X = P.map(p => p[0]), Y = P.map(p => p[1]), x = Math.min(...X), y = Math.min(...Y); return [x, y, Math.max(...X) - x, Math.max(...Y) - y]; };

/** Every outline of an expression in the order it is written, with its corners and the number of the mark it is in. */
function read(tex) {
  const root = tree(tex), shapes = []; let marks = 0, eq = null;
  const walk = (node, m, mark, clip) => {
    const a = node.attributes ?? {}, kind = node.kind, num = k => Number(a[k] ?? 0);
    if (a['data-mml-node'] === 'merror') throw new Error('math: ' + a['data-mjx-error']);
    if (kind === '#text' || kind === '#comment') return;
    if (/\bhi\b/.test(a.class ?? '')) mark = ++marks;
    const put = d => shapes.push({d, m: m.map(v => +v.toFixed(3)), clip, mark, at: clip ? [[clip[0], clip[1]], [clip[0] + clip[2], clip[1] + clip[3]]] : corners(d).map(([x, y]) => times(m, [1, 0, 0, 1, x, y]).slice(4))});
    if (kind === 'svg' && node !== root) {
      // a tall bracket is one piece stretched between two others, seen through a window
      const [x, y] = a.viewBox.split(' ').map(Number), [X, Y] = times(m, [1, 0, 0, 1, num('x'), num('y')]).slice(4);
      clip = [X, Y, num('width') * m[0], num('height') * m[3]].map(v => +v.toFixed(3));
      m = times(m, [1, 0, 0, 1, num('x') - x, num('y') - y]);
    } else if (node !== root) m = times(m, matrix(a.transform));
    if (kind === 'path') {
      put(a.d);
      if (a['data-c'] === '3D' && eq === null && m[0] === 1 && !m[5]) eq = m[4];
    } else if (kind === 'rect') put(block(num('x'), num('y'), num('width'), num('height')));
    else if (kind === 'line') { const t = 50; put(block(Math.min(num('x1'), num('x2')) - t / 2, Math.min(num('y1'), num('y2')) - t / 2, Math.abs(num('x2') - num('x1')) + t, Math.abs(num('y2') - num('y1')) + t)); }
    else if (kind !== 'svg' && kind !== 'g') throw new Error('math: a letter it has no shape for');
    for (const child of node.children ?? []) walk(child, m, mark, clip);
  };
  // the picture is turned over once for the screen: here y stays up
  for (const child of root.children) walk({...child, attributes: {...child.attributes, transform: ''}}, [1, 0, 0, 1, 0, 0]);
  if (!shapes.length) throw new Error('math: nothing to show');
  const [, top, w, h] = root.attributes.viewBox.split(' ').map(Number);
  return {w, up: -top, down: h + top, eq, shapes};
}

/**
 * One expression: {w, up, down, eq, shapes, hi}, 1000 to the height of a letter, y up from the line it stands on. shapes: outlines {d, m (canvas matrix),
 * clip, hi}; hi: a box around each marked part; eq: where its first = of the line stands, null when it has none.
 */
export function outlines(tex) {
  const plain = unmark(tex), marked = plain === tex ? null : read(tex.replace(new RegExp(MARK, 'g'), '\\class{hi}'));
  // a mark can move the spaces around it, so the expression is set without, and only told which of its outlines are marked
  const clean = read(plain), same = marked?.shapes.length === clean.shapes.length, set = marked && !same ? marked : clean, boxes = {};
  const shapes = set.shapes.map((g, i) => {
    const mark = marked?.shapes[i].mark;
    if (mark) (boxes[mark] ??= []).push(...g.at);
    return {d: g.d, m: g.m, ...g.clip && {clip: g.clip}, ...mark && {hi: 1}};
  });
  return {w: set.w, up: set.up, down: set.down, eq: set.eq, shapes, hi: Object.values(boxes).map(P => around(P).map(Math.round))};
}

/** The drawings of a line with every expression set. One that cannot be set says why (bad), and drawing.mjs then leaves that drawing out. */
export function setMath(draw) {
  if (Array.isArray(draw)) return draw.map(setMath);
  if (draw?.kind !== 'math' || !Array.isArray(draw.items)) return draw;
  const rows = [];
  return {...draw, items: draw.items.map(q => {
    try {
      const tex = q.tex;
      if (typeof tex !== 'string' || !tex.trim() || tex.length > 160) throw new Error('math: no expression, or one that is too long');
      const same = bare(unmark(tex)), at = rows.indexOf(same);
      return {...q, bad: undefined, row: at < 0 ? rows.push(same) - 1 : at, set: outlines(tex)};
    } catch (e) { return {...q, set: undefined, bad: e.message}; }
  })};
}
