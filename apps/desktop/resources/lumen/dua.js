// Noqta Dua: supplications in Thuluth, as real gold. The metal is not painted: every pixel reflects a room (soft lamps, a moving sun, the photograph behind the words) on the graphics chip.
// The letter shapes come from the Mac's own Diwan Thuluth; where it is missing, Amiri (open licence) stands in. Without WebGL the word falls back to the Reed letters.
const DUA_PX = 440, DUA_SIZE = 300, DUA_FONT = '"Diwan Thuluth","Noqta Dua Base"', duaCache = new Map();
let DUA_SHAPES = {}; // outlines made by shape.py, with the open-eyed meem; other words come from the Mac's font
const HARAKA = /[\u064b-\u0652\u0670]/, duaCanvas = (w, h) => Object.assign(document.createElement('canvas'), {width: w, height: h});

/** How deep each ink pixel lies from the edge (chamfer distance, in pixels). */
function duaDepth(ink, W, H, D) {
  const d = new Float32Array(W * H), s = Math.SQRT2;
  for (let i = 0; i < d.length; i++) { const a = D[i * 4 + 3]; d[i] = a < 250 ? a / 255 : 1e6; }
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; if (d[i]) d[i] = Math.min(d[i], d[i - 1] + 1, d[i - W] + 1, d[i - W - 1] + s, d[i - W + 1] + s); }
  for (let y = H - 2; y > 0; y--) for (let x = W - 2; x > 0; x--) { const i = y * W + x; if (d[i]) d[i] = Math.min(d[i], d[i + 1] + 1, d[i + W] + 1, d[i + W + 1] + s, d[i + W - 1] + s); }
  return d;
}
function duaBlur(a, W, H, r) {
  const n = 2 * r + 1, line = new Float32Array(Math.max(W, H));
  const run = (o, step, len) => {
    let sum = 0; for (let k = 0; k < len; k++) line[k] = a[o + k * step];
    for (let k = 0; k <= r; k++) sum += line[k]; sum += r * line[0];
    for (let k = 0; k < len; k++) { a[o + k * step] = sum / n; sum += line[k + r + 1 < len ? k + r + 1 : len - 1] - line[k > r ? k - r : 0]; }
  };
  for (let y = 0; y < H; y++) run(y * W, 1, W); for (let x = 0; x < W; x++) run(x, W, H);
  return a;
}
/** When each pixel is written, 0 to 1: strokes from right to left, each filled along its own length; dots and vowel marks just after the letter under them. */
function duaTimes(ink, W, H) {
  const N = W * H, own = new Int32Array(N).fill(-1), parts = [];
  for (let s = 0; s < N; s++) if (ink[s] && own[s] < 0) {
    const list = [s], id = parts.length; own[s] = id;
    for (let k = 0; k < list.length; k++) { const i = list[k], x = i % W; for (const j of [i - 1, i + 1, i - W, i + W, i - W - 1, i - W + 1, i + W - 1, i + W + 1]) if (j >= 0 && j < N && ink[j] && own[j] < 0 && Math.abs(j % W - x) < 2) { own[j] = id; list.push(j); } }
    let hi = -1, lo = W, from = s; for (const i of list) { const x = i % W; if (x < lo) lo = x; if (x > hi) hi = x; }
    let best = 1e9; for (const i of list) { const v = (hi - i % W) * 1.6 + (i / W | 0); if (v < best) { best = v; from = i; } }
    parts.push({list, hi, lo, from});
  }
  const big = Math.max(...parts.map(p => p.list.length)), dist = new Float32Array(N).fill(1e9);
  for (const p of parts) {
    // Dial's queue: steps of 5 straight and 7 across
    const Q = [[p.from]]; dist[p.from] = 0; p.len = 0;
    for (let d = 0; d < Q.length; d++) { for (const i of Q[d] || []) { if (dist[i] < d) continue; p.len = d; for (const [j, c] of [[i - 1, 5], [i + 1, 5], [i - W, 5], [i + W, 5], [i - W - 1, 7], [i - W + 1, 7], [i + W - 1, 7], [i + W + 1, 7]]) if (ink[j] && own[j] == own[i] && d + c < dist[j]) { dist[j] = d + c; (Q[d + c] ||= []).push(j); } } Q[d] = null; }
    p.body = p.list.length > big * .16;
  }
  const body = parts.filter(p => p.body).sort((a, b) => b.hi - a.hi), T = new Float32Array(N).fill(9), total = body.reduce((a, p) => a + p.len + 60, 0);
  let at = 0; for (const p of body) { p.t0 = at / total * .88; at += p.len + 60; p.t1 = (at - 60) / total * .88; }
  for (const p of parts) if (!p.body) {
    const m = (p.hi + p.lo) / 2, b = body.find(q => m <= q.hi + 4 && m >= q.lo) || body.reduce((a, q) => Math.abs((q.hi + q.lo) / 2 - m) < Math.abs((a.hi + a.lo) / 2 - m) ? q : a);
    p.t0 = Math.min(.92, b.t0 + (b.t1 - b.t0) * Math.max(0, Math.min(1, (b.hi - m) / (b.hi - b.lo + 1))) + .07); p.t1 = p.t0 + .07;
  }
  for (const p of parts) for (const i of p.list) T[i] = p.t0 + (p.t1 - p.t0) * dist[i] / (p.len || 1);
  return T;
}
/** The word's letters, their eyes opened, and each vowel mark set where it touches nothing. Returns a canvas of white ink. */
function duaInk(t) {
  t = t.normalize('NFC'); const m = duaCanvas(8, 8).getContext('2d'), font = `${DUA_PX}px ${DUA_FONT}`, E = DUA_PX; m.font = font; m.direction = 'rtl'; m.textAlign = 'right';
  let base = ''; const marks = []; if (!DUA_SHAPES[t]?.whole) for (const ch of t) if (HARAKA.test(ch)) { const l = marks.at(-1), low = ch == '\u064d' || ch == '\u0650'; l && l.at == base.length && !low && !l.low ? l.s += ch : marks.push({at: base.length, s: ch, low}); } else base += ch;
  const Z = DUA_SHAPES[t], u = E / (Z?.em || 2048), line = Z && new Path2D(Z.d), P = Math.round(E * .75); let W, H, X0, Y0, up;
  if (Z) { W = Math.ceil(Z.w * u) + 2 * P + E; H = Math.ceil(E * 1.5) + 2 * P; X0 = P + E / 2; Y0 = P + E; up = Y0; }
  else { const q = m.measureText(base), L = Math.ceil(q.actualBoundingBoxLeft), A = Math.ceil(q.actualBoundingBoxAscent); W = L + Math.ceil(q.actualBoundingBoxRight) + 2 * P; H = A + Math.ceil(q.actualBoundingBoxDescent) + 2 * P; X0 = L + P; Y0 = up = A + P; }
  const pen = (c, s, x, y) => { c.lineJoin = 'round'; c.fillStyle = c.strokeStyle = '#fff'; if (s instanceof Path2D) { c.save(); c.translate(x, y); c.scale(u, u); c.lineWidth = E * .010 / u; c.fill(s); if (!Z?.whole) c.stroke(s); c.restore(); return; } c.font = font; c.direction = 'rtl'; c.textAlign = 'right'; c.lineWidth = E * .010; c.fillText(s, x, y); c.strokeText(s, x, y); };
  const leaf = duaCanvas(W, H), c = leaf.getContext('2d', {willReadFrequently: true}), px = (g, w, h) => g.getImageData(0, 0, w, h).data; pen(c, line || base, X0, Y0);
  const D = px(c, W, H), box = (F, w, h, G) => { let x0 = w, x1 = -1, y0 = h, y1 = -1; for (let y = 0, i = 3; y < h; y++) for (let x = 0; x < w; x++, i += 4) if (F[i] > 140 && !(G && G[i] > 20)) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } return x1 < 0 ? null : {x: (x0 + x1) / 2, y: (y0 + y1) / 2}; };
  // small closed eyes (ayn, ghayn, meem, waw) are opened a little, so they stay open at the size of a window
  const seen = new Uint8Array(W * H), out = [0]; seen[0] = 1; const near = i => [i - 1, i + 1, i - W, i + W]; for (let k = 0; k < out.length; k++) for (const j of near(out[k])) if (j >= 0 && j < seen.length && !seen[j] && D[j * 4 + 3] < 128) { seen[j] = 1; out.push(j); }
  const eyes = []; for (let i = 0; i < seen.length; i++) if (!seen[i] && D[i * 4 + 3] < 128) { const l = [i]; seen[i] = 1; for (let k = 0; k < l.length; k++) for (const j of near(l[k])) if (!seen[j] && D[j * 4 + 3] < 128) { seen[j] = 1; l.push(j); } if (l.length > 6) eyes.push(l); }
const wall = new Uint8Array(W * H).fill(1), full = new Uint8ClampedArray(W * H * 4).fill(255); for (const i of out) wall[i] = full[i * 4 + 3] = 0; const deep = duaDepth(wall, W, H, full);
  c.globalCompositeOperation = 'destination-out';
  // the joined meem: its eye is a slit in the face, so it is cut anew in the heart of the head
  for (const [ex, ey] of Z?.eyes || []) { const X = Math.round(X0 + ex * u), Y = Math.round(Y0 + ey * u), n = Math.round(E * .035); let b = Y * W + X; for (let y = Y - n; y <= Y + n; y++) for (let x = X - n; x <= X + n; x++) if (deep[y * W + x] > deep[b]) b = y * W + x; const e = Math.max(E * .014, deep[b] - E * .027); c.beginPath(); c.ellipse(b % W, b / W | 0, e * 1.15, e * .88, -.6, 0, 7); c.fill(); }
  if (!Z?.whole) for (const l of eyes) { const small = l.length / (E * E), r = E * (small < .0009 ? .026 : .015 * Math.max(0, 1 - small / .0045)); if (r > .4) for (const i of l) { const q = Math.min(r, deep[i] - E * .017); if (q < .5) continue; c.beginPath(); c.arc(i % W + .5, (i / W | 0) + .5, q, 0, 7); c.fill(); } } c.globalCompositeOperation = 'source-over';
  const Q = 4, gw = Math.ceil(W / Q), gh = Math.ceil(H / Q), busy = new Uint8Array(gw * gh), margin = 2, claim = pts => { for (const [x, y] of pts) for (let b = -margin; b <= margin; b++) for (let a = -margin; a <= margin; a++) if (a * a + b * b <= 5) { const X = x + a, Y = y + b; if (X >= 0 && Y >= 0 && X < gw && Y < gh) busy[Y * gw + X] = 1; } };
  const cells = (F, w, h) => { const s = new Set(); for (let y = 0, i = 3; y < h; y++) for (let x = 0; x < w; x++, i += 4) if (F[i] > 90) s.add((y / Q | 0) * 4096 + (x / Q | 0)); return [...s].map(v => [v % 4096, v / 4096 | 0]); };
  claim(cells(D, W, H)); const one = duaCanvas(W, H).getContext('2d', {willReadFrequently: true}), S = Math.round(E * 1.5);
  for (const [n, k] of marks.entries()) {
    // the mark's own shape, and the place the face gives it on its letter
    let g, own, at, G, size = S; const cx = (w, h) => duaCanvas(w, h).getContext('2d', {willReadFrequently: true});
    if (Z) { g = cx(W, H); size = 0; pen(g, new Path2D(Z.marks[n].d), X0, Y0); G = g.getImageData(0, 0, W, H); own = at = {x: 0, y: 0}; }
    else {
      g = cx(S, S); const b = cx(S, S); pen(g, 'ـ' + k.s, S * .7, S * .6); pen(b, 'ـ', S * .7, S * .6); G = g.getImageData(0, 0, S, S); const Bd = px(b, S, S); for (let i = 3; i < Bd.length; i += 4) if (Bd[i] > 8) G.data[i] = 0; g.putImageData(G, 0, 0); own = box(G.data, S, S);
      one.clearRect(0, 0, W, H); pen(one, base.slice(0, k.at) + k.s + base.slice(k.at), X0, Y0); at = box(px(one, W, H), W, H, D); if (!own || !at) continue;
    }
    const dx = Math.round((at.x - own.x) / Q), dy = Math.round((at.y - own.y) / Q), shape = cells(G.data, size || W, size || H), side = k.low ? 1 : -1; let best = null;
    for (let v = 0; v < 90; v++) for (const h of [0, -3, 3, -6, 6, -10, 10]) { const cost = v + Math.abs(h) * 4; if (best && cost >= best.cost) continue; if (shape.every(([x, y]) => !busy[(y + dy + side * v) * gw + x + dx + h])) best = {cost, x: dx + h, y: dy + side * v}; }
    best ||= {x: dx, y: dy}; for (let n = 0; n < 16; n++) { const y = best.y - side; if (shape.some(([a, b]) => { for (let e = 0; e < 5; e++) if (busy[(b + y - side * e) * gw + a + best.x]) return true; })) break; best.y = y; } c.drawImage(g.canvas, best.x * Q, best.y * Q); claim(shape.map(([x, y]) => [x + best.x, y + best.y]));
  }
  const F = marks.length ? px(c, W, H) : D; let x0 = W, x1 = 0, y0 = H, y1 = 0; for (let y = 0, i = 3; y < H; y++) for (let x = 0; x < W; x++, i += 4) if (F[i] > 20) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const M = 90, w = (x1 - x0 + 2 * M + 1) & ~1, h = (y1 - y0 + 2 * M + 1) & ~1, cut = duaCanvas(w, h); cut.getContext('2d').drawImage(leaf, M - x0, M - y0); return {cut, w, h, M, up: up - y0};
}
let duaGL = null, duaTurn = 0;
const DUA_FS = `#version 300 es
precision highp float; uniform sampler2D word, room; uniform vec2 size, spot; uniform float u, t, wide; in vec2 p; out vec4 o;
float hash(vec2 a){ a = fract(a * vec2(123.34, 456.21)); a += dot(a, a + 45.32); return fract(a.x * a.y); }
float soft(vec2 a){ vec2 i = floor(a), f = fract(a); f = f * f * (3. - 2. * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y); }
float lamp(vec2 q, vec2 c, vec2 s, float b){ vec2 d = abs(q - c) - s; return smoothstep(b, -b, max(d.x, d.y)); }
vec3 around(vec2 q){
  vec3 c = mix(vec3(.02, .015, .012), vec3(.24, .22, .20), smoothstep(-.7, .9, q.y));
  vec3 b = pow(texture(room, clamp(q * .32 + .5, 0., 1.)).rgb, vec3(2.2)); c += mix(vec3(dot(b, vec3(.3, .6, .1))), b, .3) * vec3(.95, .85, .7);
  c += vec3(1., .95, .87) * 3.9 * lamp(q, vec2(.26, .52), vec2(.34, .15), .13);
  c += vec3(1., .9, .78) * 2.2 * lamp(q, vec2(-.62, .06), vec2(.05, .42), .09);
  c += vec3(.8, .88, 1.) * .9 * lamp(q, vec2(.72, -.42), vec2(.1, .2), .14);
  vec2 s = q - vec2(1.15 * sin(t * .33), .22 + .2 * cos(t * .21)); c += vec3(1., .93, .8) * 7. * exp(-dot(s, s) * 38.);
  return c * mix(1., .3, smoothstep(.12, .0, abs(q.y + .2)) * .8);
}
float inkAt(vec2 q){ vec4 w = texture(word, q); return w.a * smoothstep(0., .014, u - w.z); }
vec3 film(vec3 c){ c = clamp((c * (2.51 * c + .03)) / (c * (2.43 * c + .59) + .14), 0., 1.); return pow(c, vec3(1. / 2.2)); }
void main(){
  vec2 at = p * size, one = 1. / size; vec4 w = texture(word, p); float d = u - w.z, a = w.a * smoothstep(0., .014, d);
  vec4 under = vec4(0);
  if (a < .995) {
    // the letter is a solid piece: its side goes down and away from the light
    float side = 0., deep = 0.; for (float i = 1.; i <= 9.; i++) { float k = inkAt(p - vec2(.42, 1.) * i * 1.25 * one); if (k > side) { side = k; deep = i / 9.; } }
    vec3 s = film(mix(vec3(.26, .125, .032), vec3(.035, .013, .004), deep) * (.75 + .5 * soft(vec2(at.x / 26., t * .12))) + vec3(1., .55, .18) * .10 * smoothstep(.8, 1., deep));
    // and it throws a shadow, close and dark, then wide and faint; only the part already written
    float near = 0., wide2 = 0.; for (float i = 0.; i < 12.; i++) { float r = sqrt((i + .5) / 12.), g = i * 2.4 + hash(floor(at)) * .9; vec2 q = vec2(cos(g), sin(g)) * r; near += inkAt(p - (vec2(9., 20.) + q * 11.) * one); wide2 += inkAt(p - (vec2(17., 36.) + q * 32.) * one); }
    float dark = 1. - (1. - .62 * near / 12.) * (1. - .42 * wide2 / 12.); under = vec4(s * side, side + dark * (1. - side));
  }
  if (a <= .002) { o = under; return; }
  vec2 n = w.xy;
  // beaten leaf: slow waves in the face, and the finest grain
  n += .13 * vec2(soft(at / 54.) - .5, soft(at / 54. + 71.) - .5) + .035 * vec2(soft(at / 11. + 9.) - .5, soft(at / 11. + 33.) - .5) + .014 * vec2(hash(floor(at)) - .5, hash(floor(at) + 7.) - .5);
  vec3 N = normalize(vec3(n, 1.)), V = normalize(vec3(-(spot + (p - .5) * size * wide) * vec2(1, -1) * .00042, 1.)), R = reflect(-V, N); vec2 q = R.xy / (1. + max(R.z, -.6));
  vec3 c = .4 * around(q) + .15 * (around(q + vec2(.05, 0)) + around(q - vec2(.05, 0)) + around(q + vec2(0, .05)) + around(q - vec2(0, .05)));
  // 22 carat: the light takes its colour from the metal, and where gold sees gold it goes deep and red
  vec3 gold = vec3(1., .72, .31); float face = max(dot(N, V), 0.); c *= mix(gold, vec3(1., .93, .78), pow(1. - face, 5.));
  float l = dot(c, vec3(.3, .6, .1)); c *= mix(vec3(1., .68, .34), vec3(1), smoothstep(.02, .6, l)); c *= mix(.42, 1., smoothstep(.40, .97, N.z));
  // the polished rim catches a thin line of light on the side of the lamp
  float rim = smoothstep(.55, .9, length(n)) * smoothstep(.98, .5, N.z * N.z); c += vec3(1., .82, .48) * 1.5 * rim * pow(max(dot(normalize(n + 1e-4), vec2(-.45, .9)), 0.), 3.);
  // grains of gold that flash as the light moves
  vec2 g = floor(at / 2.5); float s = hash(g), flash = pow(.5 + .5 * sin(t * (.6 + s) + s * 700. + dot(R.xy, vec2(23., 17.))), 26.); c += vec3(1., .88, .6) * step(.97, hash(g + 5.)) * flash * (.15 + 1.1 * l);
  float hot = exp(-max(d, 0.) * 11.) * step(d, .6); c += vec3(1., .58, .18) * hot * 3.2;
  c = film(c * 1.45); o = vec4(c * a, a) + under * (1. - a);
}`;
// Gold leaf laid flat on a page. Colour and grain are the real gold of a 10th century folio; the light only moves over it, as when a page is tilted. No bevel, no glow, no sparks.
const LEAF_FS = `#version 300 es
precision highp float; uniform sampler2D word, room; uniform vec2 size, spot; uniform float u, t, wide, shine, beam; in vec2 p; out vec4 o;
float hash(vec2 a){ a = fract(a * vec2(123.34, 456.21)); a += dot(a, a + 45.32); return fract(a.x * a.y); }
float soft(vec2 a){ vec2 i = floor(a), f = fract(a); f = f * f * (3. - 2. * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y); }
float rough(vec2 a){ return .5 * soft(a) + .3 * soft(a * 2.3 + 7.) + .2 * soft(a * 5.1 + 19.); }
float inkAt(vec2 q){ vec4 w = texture(word, q); return w.a * smoothstep(0., .03, u - w.z); }
void main(){
  vec2 at = p * size, one = 1. / size, page = spot / wide + at;
  // a hand-cut edge: never a perfect line
  vec2 q = p + (vec2(rough(at / 9.), rough(at / 9. + 40.)) - .5) * 1.7 * one; float a = inkAt(q);
  vec4 under = vec4(0);
  if (a < .998) {
  // nothing near: leave the page as it is
  if (a <= 0. && textureLod(word, p, 0.).z > 8.5) { float near = 0.; for (float i = 0.; i < 6.; i++) near += texture(word, p + vec2(cos(i * 1.0472), sin(i * 1.0472)) * 7. * one).a; if (near <= 0.) { o = vec4(0); return; } }
  // the thin brown line of the glue and pen around the gold, uneven, and the faint shade of the leaf's thickness
  float line = 0., shade = 0., far = 1.3 + 1.9 * rough(at / 23.); for (float i = 0.; i < 12.; i++) { vec2 d = vec2(cos(i * .5236), sin(i * .5236)); line = max(line, inkAt(q + d * far * one)); shade += inkAt(q - vec2(1.5, 3.) * one + d * 4.5 * one); }
  under = vec4(vec3(.13, .062, .03) * line * .82, line * .82); float dk = .34 * shade / 12.; under = under + vec4(0, 0, 0, dk) * (1. - under.a);
  }
  if (a <= .002) { o = under; return; }
  vec3 g = pow(texture(room, page / 1500.).rgb, vec3(2.2));
  // the leaf was laid in pieces and rubbed by hand: tone changes slowly, a little wear in the middle of wide strokes
  float tone = rough(page / 170.), wear = smoothstep(.70, .80, rough(page / 15. + 90.)) * smoothstep(.46, .62, soft(page / 95. + 11.));
  // light from a window, up and to the left: broad, soft, and it passes over slowly
  vec2 s = (spot + (p - .5) * size * wide) / 960.; float bump = rough(page / 60.) - .5 + .35 * (soft(page / 7.) - .5);
  float sheen = exp(-pow((s.x * .8 + s.y * .55 + .75 * sin(t * .16) + bump * .55) / .42, 2.));
  g *= mix(vec3(.44, .36, .27), vec3(.88, .82, .72), smoothstep(.2, .8, tone)) * (.80 + .16 * (1. - s.y)); g += (g * vec3(1.25, 1.12, .88) + vec3(.10, .085, .05)) * sheen * 1.15;
  if (shine > .5) {
    vec2 n = texture(word, q).xy * vec2(1, -1); float slope = length(n);
    vec2 k = s + n * .30 + (vec2(rough(page / 80.), rough(page / 80. + 31.)) - .5) * .30;
    // the room in the metal: bright above, deep red brown below, so it reads as a mirror and not as paint
    float e = -k.y * .8 - k.x * .25 + n.y * .5, sky = .55 * smoothstep(-.55, .75, e) + .45 * smoothstep(.15, .95, .5 + .5 * sin(e * 7. + k.x * 3. - t * .55)); vec3 leaf = pow(texture(room, page / 1500.).rgb, vec3(2.2));
    g = mix(vec3(.17, .062, .010), vec3(1., .66, .19), sky) * (.62 + 1.1 * leaf.r) * mix(.8, 1.1, tone);
    // the light: a hot narrow core in a wide warm one, and a second, weaker, on its way behind it
    float x = k.x * .86 + k.y * .5, a1 = x - beam, a2 = x - beam + 1.55, a3 = x - beam - 1.55;
    float core = exp(-a1 * a1 / .0045), wide1 = exp(-a1 * a1 / .07), next = exp(-a2 * a2 / .03) + exp(-a3 * a3 / .03);
    g += (.35 + leaf.r) * (vec3(1., .66, .22) * (.62 * wide1 + .50 * next) + vec3(1., .88, .58) * 1.9 * core);
    // the edge turned to the lamp keeps a fine line of light
    g += vec3(1., .80, .42) * .8 * smoothstep(.25, .9, slope) * pow(max(dot(n / (slope + 1e-4), normalize(vec2(-.5, -.85))), 0.), 3.) * (.35 + wide1);
    // grains that flash only while the light is on them
    vec2 cell = floor(page / 3.); float id = hash(cell); g += vec3(1., .92, .7) * step(.965, id) * pow(.5 + .5 * sin(t * 5. + id * 900.), 8.) * (wide1 + .12) * 1.6;
    g = g / (1. + .28 * g);
  }
  else g = mix(g, g * vec3(.34, .24, .17), wear * .75);
  // fresh from the pen it is still darker, then it dries
  float d = u - texture(word, q).z; g *= mix(.62, 1., smoothstep(0., .5, d));
  g = pow(clamp(g, 0., 1.), vec3(1. / 2.2)); o = vec4(g * a, a) + under * (1. - a);
}`;
/** One full picture drawn by a fragment program; returns where its settings go. */
function duaProgram(gl, fs, name, wants) {
  const pr = gl.createProgram(); for (const [k, src] of [[gl.VERTEX_SHADER, '#version 300 es\nin vec2 a; out vec2 p; void main(){ p = vec2(a.x, ' + (name != 'silk' && name != 'hall' && (name == 'gold' || name == 'leaf') ? '1. - a.y' : 'a.y') + '); gl_Position = vec4(a * 2. - 1., 0, 1); }'], [gl.FRAGMENT_SHADER, fs]]) { const s = gl.createShader(k); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(name + ': ' + gl.getShaderInfoLog(s)); gl.attachShader(pr, s); }
  gl.bindAttribLocation(pr, 0, 'a'); gl.linkProgram(pr); gl.useProgram(pr); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  return Object.fromEntries(wants.map(n => [n, gl.getUniformLocation(pr, n)]));
}
function duaMetal() {
  if (duaGL && !duaGL.gl.isContextLost()) return duaGL; if (duaGL === 0) return null;
  const cv = duaCanvas(1024, 1024), gl = cv.getContext('webgl2', {premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true}); if (!gl) return duaGL = 0, null;
  const at = duaProgram(gl, DUA_FS, 'gold', ['word', 'room', 'size', 'spot', 'u', 't', 'wide']); gl.uniform1i(at.word, 0); gl.uniform1i(at.room, 1);
  return duaGL = {cv, gl, at, prog: gl.getParameter(gl.CURRENT_PROGRAM), tex: gl.createTexture(), seen: null, turn: ++duaTurn};
}
const leafIm = Object.assign(new Image(), {src: '/bg/leaf-0.jpg'});
/** Where the light is, from -1.55 to 1.55 across the screen; it is one beam every 4 seconds and the next is already on its way, so the gold never goes dull. */
const duaBeam = t => ((t / 4 + .35) % 1) * 3.1 - 1.55;
/** The program that lays flat leaf, made the first time a page asks for it; null while its gold is still loading. */
function duaLeaf(M) {
  if (M.leaf) return M.leaf; if (!leafIm.complete || !leafIm.naturalWidth) return null; const {gl} = M, at = duaProgram(gl, LEAF_FS, 'leaf', ['word', 'room', 'size', 'spot', 'u', 't', 'wide', 'shine', 'beam']); gl.uniform1i(at.word, 0); gl.uniform1i(at.room, 2);
  const tex = gl.createTexture(); gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, leafIm); gl.generateMipmap(gl.TEXTURE_2D); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT], [gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  return M.leaf = {at, prog: gl.getParameter(gl.CURRENT_PROGRAM)};
}
const duaTex = gl => { for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v); };
/** Gives the graphics chip the word: which way each point of the metal faces, when it is written, how much ink it holds. */
function duaLoad(X) {
  const {gl, turn} = duaMetal(), {cut, W, H} = X, D = cut.getContext('2d').getImageData(0, 0, W, H).data, ink = new Uint8Array(W * H); for (let i = 0; i < ink.length; i++) ink[i] = D[i * 4 + 3] > 127;
  // a rounded, cushion-like stroke: high along its middle, falling faster and faster to the edge
  const h = new Float32Array(W * H); for (let i = 0; i < h.length; i++) h[i] = D[i * 4 + 3] / 255; for (const r of [3, 4, 4]) duaBlur(h, W, H, r); for (let i = 0; i < h.length; i++) h[i] = 13 * Math.sqrt(Math.max(0, h[i] - .22)); duaBlur(h, W, H, 1);
  const w2 = W / 2, h2 = H / 2, half = new Uint8Array(w2 * h2); for (let y = 1; y < h2 - 1; y++) for (let x = 1; x < w2 - 1; x++) { const i = 2 * (y * W + x); half[y * w2 + x] = D[i * 4 + 3] > 20 || D[(i + W + 1) * 4 + 3] > 20 ? 1 : 0; }
  const T = duaTimes(half, w2, h2); for (let n = 0; n < 2; n++) { const S = T.slice(); for (let i = w2; i < S.length - w2; i++) if (S[i] > 2) T[i] = Math.min(S[i], S[i - 1], S[i + 1], S[i - w2], S[i + w2]); }
  const F = new Float32Array(W * H * 4); for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x, a = D[i * 4 + 3]; F[i * 4 + 2] = T[(y >> 1) * w2 + (x >> 1)]; if (!a) continue; F[i * 4] = (h[i - 1] - h[i + 1]) * .8; F[i * 4 + 1] = (h[i + W] - h[i - W]) * .8; F[i * 4 + 3] = a / 255; }
  X.tex = gl.createTexture(); X.turn = turn; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, X.tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, W, H, 0, gl.RGBA, gl.FLOAT, F); duaTex(gl);
  if (!X.sparks) { X.sparks = []; for (let k = 0, i = 7919; k < 9000 && X.sparks.length < 150; k++) { i = (i * 48271) % 2147483647; const j = i % T.length; if (T[j] < 2) X.sparks.push([j % w2 * 2, (j / w2 | 0) * 2, T[j], i % 997 / 997, i % 787 / 787]); } }
}
/** A word ready to be written; null when this computer cannot draw the metal. */
function duaWord(t) {
  if (duaCache.has(t)) return duaCache.get(t); if (!duaMetal()) return null;
  const {cut, w: W, h: H, M, up} = duaInk(t), k = DUA_SIZE / DUA_PX;
  const X = {dua: true, lane: duaCache.size % 4, W, H, k, w: (W - 2 * M) * k + (DUA_SHAPES[t.normalize('NFC')]?.whole ? 34 : 0), top: up * k, low: -(H - 2 * M - up) * k, x: -(W / 2) * k, y: -(up + M) * k, cut, glow: duaCanvas(Math.ceil(W / 8), Math.ceil(H / 8)), haze: duaCanvas(Math.ceil(W / 24), Math.ceil(H / 24))}; duaCache.set(t, X); setTimeout(() => { if (!X.sparks) duaLoad(X); }, 60 * duaCache.size); return X;
}
/** The picture behind the words, small and soft: the gold reflects it. */
let duaRoom = null; window.duaBehind = im => { if (duaRoom?.im === im) return; const c = duaCanvas(24, 14); c.getContext('2d').drawImage(im, 0, 0, 24, 14); duaRoom = {im, c}; };
/** Draws the word with its base line at 0, `u` of it written (it goes on past 1 while the last light cools); t is the clock. */
function duaDraw(g, X, u, v, t, flat) {
  const M = duaMetal(); if (!M) return; if (X.turn != M.turn) duaLoad(X); const how = flat ? duaLeaf(M) : M; if (!how) return; const {gl, cv} = M, {at} = how, {W, H, k} = X, al = g.globalAlpha, m = g.getTransform(), s = Math.hypot(m.a, m.b), f = Math.min(1, s * k * 1.25), vw = Math.ceil(W * f), vh = Math.ceil(H * f); // no more pixels than the screen shows
  // a cooled word keeps its picture for a few frames (its light moves slowly), and the words take turns, so a full screen stays smooth
  const old = X.out, late = !old || u < 1.45 || Math.abs(t - X.drawn) > (flat === 'shine' ? .012 : (flat ? .16 : .066) + .02 * X.lane) || t < X.drawn || Math.abs(old.width / vw - 1) > .06 || X.lit !== duaRoom || X.flat !== flat;
  if (late) {
  if (cv.width < W || cv.height < H) { cv.width = Math.max(cv.width, W); cv.height = Math.max(cv.height, H); }
  gl.useProgram(how.prog); X.flat = flat;
  if (!flat && M.seen !== duaRoom) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, M.tex); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, duaRoom.c); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); duaTex(gl); M.seen = duaRoom; }
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.viewport(0, cv.height - vh, vw, vh); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, X.tex); gl.uniform2f(at.size, W, H); gl.uniform2f(at.spot, m.e - g.canvas.width / 2, m.f - g.canvas.height / 2); gl.uniform1f(at.wide, s * k); gl.uniform1f(at.u, u); gl.uniform1f(at.t, t); if (flat) { gl.uniform1f(at.shine, flat === 'shine' ? 1 : 0); gl.uniform1f(at.beam, duaBeam(t)); } gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  const o = X.out ||= duaCanvas(vw, vh), q = o.getContext('2d'); if (o.width !== vw || o.height !== vh) { o.width = vw; o.height = vh; } q.globalCompositeOperation = 'copy'; q.drawImage(cv, 0, 0, vw, vh, 0, 0, vw, vh); X.drawn = t; X.lit = duaRoom;
  const b = X.glow, c = b.getContext('2d'); c.globalCompositeOperation = 'copy'; c.imageSmoothingQuality = 'high'; c.drawImage(cv, 0, 0, vw, vh, 0, 0, b.width, b.height); c.globalCompositeOperation = 'multiply'; for (const _ of [0, 1]) c.drawImage(b, 0, 0);
  const z = X.haze.getContext('2d'); z.globalCompositeOperation = 'copy'; z.imageSmoothingQuality = 'high'; z.drawImage(b, 0, 0, X.haze.width, X.haze.height);
  }
  g.save(); g.translate(X.x, X.y); g.scale(k, k); g.imageSmoothingQuality = 'high'; g.globalAlpha = al; g.drawImage(X.out, 0, 0, W, H);
  if (flat) { if (flat === 'shine') { g.globalCompositeOperation = 'lighter'; g.globalAlpha = al * .30; g.drawImage(X.glow, 0, 0, W, H); g.globalAlpha = al * .34; g.drawImage(X.haze, 0, 0, W, H); } return g.restore(); }
  // the brightest metal shines into the air: keep only the highlights, spread them, add them
  g.globalCompositeOperation = 'lighter'; const wet = Math.max(0, Math.min(1, 1.35 - u)); g.globalAlpha = al * (.22 + .5 * wet); g.drawImage(X.glow, 0, 0, W, H); g.globalAlpha = al * (.2 + .6 * wet); g.drawImage(X.haze, 0, 0, W, H);
  // gold dust that leaves the pen and rises
  for (const [x, y, w, r1, r2] of X.sparks) { const d = (u - w) * 1.15; if (d <= 0 || d >= 1) continue; const f = (1 - d) ** 1.6, r = 2 + 5 * r1; g.globalAlpha = al * f * (.6 + .4 * Math.sin(t * 9 + r2 * 40)); g.fillStyle = r2 > .5 ? '#ffe7a0' : '#fff7dc'; g.beginPath(); g.arc(x + (r1 - .5) * 190 * d + 14 * Math.sin(d * 5 + r2 * 9), y - (40 + 190 * r2) * d, r * f + .6, 0, 7); g.fill(); }
  // now and then a point of the metal catches the lamp
  if (u > 1) for (const [x, y, , r1, r2] of X.sparks.slice(0, 7)) { const f = Math.max(0, Math.sin(t * (.35 + .3 * r1) + r2 * 40)) ** 24; if (f < .03) continue; const r = (26 + 34 * r1) * f; g.globalAlpha = al * f * .9; g.fillStyle = '#fff3c9'; g.beginPath(); for (let i = 0; i < 8; i++) { const q = i * Math.PI / 4, e = i % 2 ? r * .07 : i % 4 ? r * .6 : r; g.lineTo(x + Math.sin(q) * e, y - Math.cos(q) * e); } g.fill(); }
  g.restore();
}
