// A few lines of code to teach with: they stay on the screen, a highlight glides to the line (or the part of a line) that is being spoken about, and what
// belongs to that step stands beside it. The code is only shown, never run. codeFigure lays it out once, paintCode paints any moment of it.
// The panel has its own dark colours in every setting, and it reads left to right also in an Arabic answer.
const CODE_FACE = 'Menlo, ui-monospace, monospace', CODE_ROWS_OUT = 3, CODE_SIDE = 390;
const CODE_INK = {panel: '#0d1422', edge: '#ffffff26', text: '#e6edf7', dim: '#8b98ae', word: '#ff9f80', string: '#a8dc8c', number: '#f5c76e', call: '#7fc6ff', lit: '#ffd966'};

// --- colours ---
const wordSet = s => new Set(s.split(' '));
const CODE_WORDS = wordSet('if else for while return break continue in not and or is as class import from try except finally raise with lambda yield pass def elif del assert async await None True False true false null nil const let var function new this typeof undefined switch case default do throw catch extends export void int float double char bool boolean long public private static final struct enum interface fn mut impl match use pub func package go defer chan elsif unless self');
const SQL_WORDS = wordSet('select from where and or not in is null as join left right inner outer on group by order having limit insert into values update set delete create table distinct asc desc count sum avg min max case when then else end union like between');
const SHELL_WORDS = wordSet('if then else elif fi for while do done case esac in function return export local echo cd exit');
const SHELL = /^(?:sh|bash|zsh|shell|console)$/, HASH = /^(?:py\w*|rb|ruby|sh|bash|zsh|shell|console|ya?ml|toml|r|perl|elixir|make\w*|docker\w*)$/, DASH = /^(?:\w*sql|lua|haskell|hs)$/, MARKUP = /^(?:html|xml|svg|vue)$/;
const codeComment = lang => HASH.test(lang) ? '#.*' : DASH.test(lang) ? '--.*' : MARKUP.test(lang) ? '<!--.*?(?:-->|$)' : '//.*|/\\*.*?(?:\\*/|$)';

/** One line in coloured pieces: [{s, c}], c a name in CODE_INK. Together the pieces are the line. */
function codePieces(text, lang = '') {
  const words = /sql$/.test(lang) ? SQL_WORDS : SHELL.test(lang) ? SHELL_WORDS : CODE_WORDS, out = [];
  const rule = new RegExp(`(${codeComment(lang)})|("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(${MARKUP.test(lang) ? '</?[\\w-]+|/?>' : '$^'})|((?<![\\w.])\\d[\\w.]*)|([\\p{L}_$][\\p{L}\\p{N}_$]*)`, 'gu');
  const add = (s, c) => { if (!s) return; if (out.at(-1)?.c === c) out.at(-1).s += s; else out.push({s, c}); };
  let from = 0;
  for (const m of text.matchAll(rule)) {
    const [s, comment, string, tag, number] = m, known = words.has(words === SQL_WORDS ? s.toLowerCase() : s);
    add(text.slice(from, m.index), 'text');
    from = m.index + s.length;
    add(s, comment ? 'dim' : string ? 'string' : tag ? 'word' : number ? 'number' : known ? 'word' : text[from] === '(' ? 'call' : 'text');
  }
  add(text.slice(from), 'text');
  return out;
}

// --- layout ---
/** Where a part stands in its line: as a whole word when it is one somewhere, else its first place. */
function codePart(text, part) {
  const word = c => /[\p{L}\p{N}_]/u.test(c || '');
  for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + 1)) if (!(word(part[0]) && word(text[i - 1])) && !(word(part.at(-1)) && word(text[i + part.length]))) return i;
  return text.indexOf(part);
}
const codeWide = (text, s) => { fc.font = `${s}px ${CODE_FACE}`; return fc.measureText(text).width; };

/** The pieces of a line with their places, cut at the given letters too. */
function codeRuns(text, lang, s, cuts = []) {
  let n = 0;
  return codePieces(text, lang).flatMap(p => {
    const from = n, to = n += p.s.length, at = [from, ...cuts.filter(c => c > from && c < to), to];
    return at.slice(1).map((end, i) => ({s: text.slice(at[i], end), c: p.c, n: at[i], x: codeWide(text.slice(0, at[i]), s)}));
  });
}

/** A line that turns into another: what both share stays and moves over, only the middle changes. Letters that join (Arabic) are never cut. */
function codeChange(was, text, at, lang, s) {
  const plain = /^[\x20-\x7e]*$/.test(was + text), most = plain ? Math.min(was.length, text.length) : 0;
  let a = 0, b = 0;
  while (a < most && was[a] === text[a]) a++;
  while (b < most - a && was.at(-1 - b) === text.at(-1 - b)) b++;
  const end = text.length - b, left = was.length - b;
  return {at, a, end, runs: codeRuns(text, lang, s, [a, end]), gone: codeRuns(was, lang, s, [a, left]).filter(r => r.n >= a && r.n < left), dx: codeWide(was.slice(0, left), s) - codeWide(text.slice(0, end), s)};
}

/** Puts the code and its steps into O, the list of things to paint. label: figure's own, for the notes. */
function codeFigure(d, rtl, O, label) {
  const steps = [], lines = [...d.code];
  // steps of code build on each other: one never comes before the step it follows
  for (const q of d.items) { const i = q.line - 1; if (q.to != null) lines[i] = q.to; steps.push({...q, i, text: lines[i], at: Math.max(q.at, steps.at(-1)?.at ?? -1e9)}); }
  const outs = steps.flatMap(q => (q.out ?? []).map(t => ({t, at: q.at}))), rowsOut = Math.min(CODE_ROWS_OUT, outs.length), side = steps.some(q => q.note || q.val) ? CODE_SIDE : 0;
  const rows = d.code.length + (rowsOut ? rowsOut + .5 : 0), pad = 30, gap = side ? 34 : 0;
  const wide = Math.max(...[...d.code, ...steps.map(q => q.text), ...outs.map(q => q.t)].map(t => codeWide(t, 100))) / 100;
  const s = Math.min(54, (FW - side - gap - 2 * pad) / wide, (572 - 2 * pad) / rows / 1.45), lh = s * 1.45;
  const w = Math.max(480, wide * s + 2 * pad), h = rows * lh + 2 * pad, x = -(w + gap + side) / 2, y = -h / 2, tx = x + pad, mid = i => y + pad + (i + .5) * lh;
  const shown = d.code.map(t => [{at: -1e9, runs: codeRuns(t, d.lang, s)}]), now = [...d.code];
  for (const q of steps) if (q.to != null) { shown[q.i].push(codeChange(now[q.i], q.text, q.at, d.lang, s)); now[q.i] = q.text; }
  const marks = steps.map(q => {
    if (!q.part) return {at: q.at, x: x + 10, y: mid(q.i) - lh / 2, w: w - 20, h: lh};
    const n = codePart(q.text, q.part), l = codeWide(q.text.slice(0, n), s);
    return {at: q.at, x: tx + l - 7, y: mid(q.i) - lh / 2 + 2, w: codeWide(q.text.slice(0, n + q.part.length), s) - l + 14, h: lh - 4};
  });
  const code = {x, y, w, h, s, lh, tx, mid, shown, marks, outs, vals: [], rule: rowsOut ? mid(d.code.length) - lh * .25 : null, name: rtl ? 'الناتج' : 'Output'};
  O.push({code, at: steps[0].at, D: .5});
  // the note and the value of a step stand beside its line until the next step
  const cx = x + w + gap + side / 2;
  steps.forEach((q, k) => {
    const off = steps[k + 1]?.at, chip = q.val ? 66 : 0;
    let high = 0, note;
    if (q.note) { high = label(q.note, cx, 0, q.at + .25, {max: side, high: 168, rows: 3, s: 54, off}).h; note = O.at(-1); note.i = `L${q.i + 1}`; }
    const all = high + chip + (high && chip ? 14 : 0), top = Math.max(-286, Math.min(286 - all, mid(q.i) - all / 2));
    if (note) note.y = top + high / 2;
    if (chip) { const size = Math.min(40, 40 * (side - 40) / codeWide(q.val, 40)); code.vals.push({t: q.val, s: size, at: q.at + .25, off, x: cx, y: top + all - chip, w: codeWide(q.val, size) + 40, h: chip}); }
  });
}

// --- painting ---
const codeEase = v => { const u = Math.max(0, Math.min(1, v)); return u * u * (3 - 2 * u); };
/** The highlight at a moment: on its way from where it was to where it goes. */
function codeMark(marks, t) {
  const r = {...marks[0]};
  for (const m of marks.slice(1)) { const u = codeEase((t - m.at) / .45); for (const k of ['x', 'y', 'w', 'h']) r[k] += (m[k] - r[k]) * u; }
  return r;
}

function paintCode(c, o, t, al) {
  const K = o.code, top = al * codeEase((t - o.at) / o.D), box = (q, r) => { c.beginPath(); c.roundRect(q.x, q.y, q.w, q.h, r); };
  const write = (s, x, y, colour, a = 1) => { c.globalAlpha = top * a; c.fillStyle = CODE_INK[colour]; c.fillText(s, x, y); };
  c.textAlign = 'left'; c.textBaseline = 'alphabetic'; c.direction = 'ltr';
  c.globalAlpha = top * .96; c.fillStyle = CODE_INK.panel; box(K, 22); c.fill();
  c.globalAlpha = top; c.strokeStyle = CODE_INK.edge; c.lineWidth = 2; c.stroke();
  const m = codeMark(K.marks, t);
  box(m, 10); c.fillStyle = CODE_INK.lit; c.globalAlpha = top * .2; c.fill();
  c.strokeStyle = CODE_INK.lit; c.lineWidth = 3; c.globalAlpha = top * .85; c.stroke();
  c.font = `${K.s}px ${CODE_FACE}`;
  K.shown.forEach((all, i) => {
    const v = all.findLast(q => q.at <= t), y = K.mid(i) + K.s * .34, u = codeEase((t - v.at) / .5);
    for (const r of v.runs) write(r.s, K.tx + r.x + (v.dx && r.n >= v.end ? v.dx * (1 - u) : 0), y, r.c, v.gone && r.n >= v.a && r.n < v.end ? u : 1);
    if (u < 1) for (const r of v.gone ?? []) write(r.s, K.tx + r.x, y, r.c, 1 - u);
  });
  if (K.rule != null) {
    c.globalAlpha = top; c.fillStyle = CODE_INK.edge; c.fillRect(K.x + 2, K.rule, K.w - 4, 2);
    K.outs.filter(q => q.at <= t).slice(-CODE_ROWS_OUT).forEach((q, i) => write(q.t, K.tx, K.mid(K.shown.length + .5 + i) + K.s * .34, 'text', codeEase((t - q.at) / .3)));
    c.font = `${Math.max(24, K.s * .6)}px ${K.name === 'Output' ? CODE_FACE : '"Lecture"'}`; c.textAlign = 'right';
    write(K.name, K.x + K.w - 22, K.rule + Math.max(24, K.s * .6) + 10, 'dim');
  }
  c.textAlign = 'center';
  for (const q of K.vals) {
    const a = codeEase((t - q.at) / .3) * (1 - codeEase((t - (q.off ?? 1e9)) / .3));
    if (!a) continue;
    c.globalAlpha = top * a; c.fillStyle = CODE_INK.panel; box({...q, x: q.x - q.w / 2}, 14); c.fill(); c.strokeStyle = CODE_INK.lit; c.lineWidth = 3; c.stroke();
    c.font = `${q.s}px ${CODE_FACE}`; write(q.t, q.x, q.y + q.h / 2 + q.s * .34, 'lit', a);
  }
}
