// Words as solid gold in real space. Each word keeps a map of distances to its own edge; every ray of the camera is followed until it meets the metal, so sides, edges and reflections are true from any side.
const SOLID_F = 2300, SOLID_T = 24, SOLID_RISE = .52, SOLID_FS = `#version 300 es
precision highp float; uniform sampler2D word; uniform vec2 size; uniform vec3 eye, ex, ey, ez; uniform float S, t, u, al, px, beam; in vec2 sp; out vec4 o;
const float T0 = ${SOLID_T}., TM = ${SOLID_T}. + 13.;
float flatAt(vec2 q){ vec2 c = clamp(q, vec2(2.), size - 2.); return texture(word, c / size).r + length(q - c); }
float map(vec3 q){ float d = flatAt(q.xy), T = T0 + ${SOLID_RISE} * clamp(-d, 0., 25.); vec2 w = vec2(d, abs(q.z) - T) + 3.5; return min(max(w.x, w.y), 0.) + length(max(w, 0.)) - 3.5; }
float box(vec3 r, vec3 c, float a, float b){ return smoothstep(b, a, acos(clamp(dot(r, normalize(c)), -1., 1.))); }
// what the metal sees: night above, a warm window high on the left, a cool one on the right, a low glow, and the light that passes
vec3 around(vec3 r, float x){
  float h = -r.y; vec3 c = mix(vec3(.050, .026, .012), vec3(.030, .042, .085), smoothstep(-.5, .7, h));
  c += vec3(1., .90, .72) * 3.1 * box(r, vec3(-.62, -.80, .62), .30, .62);
  c += vec3(1., .84, .60) * .95 * box(r, vec3(.25, -.25, 1.), .10, .85);
  c += vec3(.55, .72, 1.) * 1.25 * box(r, vec3(1., -.12, .10), .16, .55);
  c += vec3(1., .55, .22) * .60 * box(r, vec3(-.2, 1., .55), .15, .80);
  float a = r.x + .35 * r.y + x * .55 - beam; c += vec3(1., .93, .78) * (4.2 * exp(-a * a * 150.) + .55 * exp(-a * a * 12.)) * smoothstep(-.3, .3, r.z);
  return c;
}
float hash(vec2 q){ q = fract(q * vec2(123.34, 456.21)); q += dot(q, q + 45.32); return fract(q.x * q.y); }
float grain(vec2 q){ vec2 i = floor(q), f = fract(q); f = f * f * (3. - 2. * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1)), f.x), f.y); }
void main(){
  vec3 d = normalize(ex * sp.x + ey * sp.y - ez * ${SOLID_F}.), a = eye, lo = (vec3(0, 0, -TM) - a) / d, hi = (vec3(size, TM) - a) / d, n0 = min(lo, hi), f0 = max(lo, hi);
  float s = max(max(n0.x, n0.y), n0.z), end = min(min(f0.x, f0.y), f0.z); if (s > end) discard;
  float cone = px / ${SOLID_F}., best = 1e9, at = s; bool hit = false;
  for (int i = 0; i < 72; i++) { float m = map(a + d * s), w = cone * s; if (m / w < best) { best = m / w; at = s; } if (m < .12 * w) { hit = true; break; } s += max(m * .86, .25 * w); if (s > end) break; }
  float cover = hit ? 1. : smoothstep(1., 0., best); if (cover < .01) discard;
  vec3 q = a + d * at; vec2 e = vec2(1, -1) * max(2.4, cone * at * 1.7); vec3 n = normalize(e.xyy * map(q + e.xyy) + e.yyx * map(q + e.yyx) + e.yxy * map(q + e.yxy) + e.xxx * map(q + e.xxx)), r; vec2 g = q.xy + q.z * vec2(.7, .4); n = normalize(n + .055 * vec3(grain(g / 21.) - grain(g / 21. + 7.3), grain(g / 17. + 3.1) - grain(g / 17. + 11.7), 0) + .022 * vec3(grain(g / 5.) - .5, grain(g / 5. + 5.7) - .5, 0) * smoothstep(3., 1., cone * at)); r = reflect(d, n);
  float x = sp.x / 960., f = max(dot(-d, n), 0.);
  vec3 c = .52 * around(r, x) + .12 * (around(normalize(r + vec3(.09, 0, 0)), x) + around(normalize(r - vec3(.09, 0, 0)), x) + around(normalize(r + vec3(0, .09, 0)), x) + around(normalize(r - vec3(0, .09, 0)), x));
  // where metal faces metal the light is less, and deeper in colour
  float ao = clamp(map(q + n * 16.) / 16., 0., 1.) * .6 + clamp(map(q + r * 26.) / 26., 0., 1.) * .4; c *= mix(vec3(.20, .11, .06), vec3(1), ao);
  c *= mix(vec3(1., .70, .29), vec3(1., .95, .84), pow(1. - f, 5.)); c += vec3(.050, .026, .007) * ao;
  // each word is lit from right to left as it is said
  float k = q.x / size.x, on = smoothstep(0., .28, u * 1.28 - (1. - k)); c *= .15 + .85 * on; c += vec3(1., .72, .34) * .55 * on * (1. - on) * 4. * ao;
  c = mix(c, c * c * 1.25, .38); c *= 1.16; c = clamp((c * (2.51 * c + .03)) / (c * (2.43 * c + .59) + .14), 0., 1.); c = pow(c, vec3(1. / 2.2)); float A = cover * al * smoothstep(0., .5, on); o = vec4(c * A, A);
}`;
const SOLID_VS = `#version 300 es
in vec2 a; uniform vec4 rect; out vec2 sp; void main(){ sp = mix(rect.xy, rect.zw, a); gl_Position = vec4(sp.x / 960., -sp.y / 540., 0, 1); }`;
let solidGL = null; const solidWords = new Map();
function solidReady() {
  if (solidGL && !solidGL.gl.isContextLost()) return solidGL; if (solidGL === 0) return null; solidWords.clear();
  const cv = duaCanvas(1920, 1080), gl = cv.getContext('webgl2', {premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true}); if (!gl) return solidGL = 0, null;
  const make = (vs, fs, names) => { const p = gl.createProgram(); for (const [k, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const s = gl.createShader(k); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('solid: ' + gl.getShaderInfoLog(s)); gl.attachShader(p, s); } gl.bindAttribLocation(p, 0, 'a'); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('solid: ' + gl.getProgramInfoLog(p)); return {p, at: Object.fromEntries(names.map(n => [n, gl.getUniformLocation(p, n)]))}; };
  const put = a => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(a), gl.STATIC_DRAW); return b; };
  gl.enableVertexAttribArray(0); gl.enable(gl.BLEND);
  return solidGL = {cv, gl, metal: make(SOLID_VS, SOLID_FS, ['size', 'eye', 'ex', 'ey', 'ez', 'S', 't', 'u', 'al', 'px', 'beam', 'rect']), quad: put([0, 0, 1, 0, 0, 1, 1, 1])};
}
/** Exact squared distance along rows and columns (Felzenszwalb). */
function solidFar(f, W, H) {
  const n = Math.max(W, H), v = new Int32Array(n), z = new Float64Array(n + 1), l = new Float64Array(n);
  const run = (o, step, len) => { for (let i = 0; i < len; i++) l[i] = f[o + i * step]; let k = 0; v[0] = 0; z[0] = -1e20; z[1] = 1e20; for (let q = 1; q < len; q++) { let s; do { const r = v[k]; s = (l[q] - l[r] + q * q - r * r) / (2 * (q - r)); } while (s <= z[k] && --k > -1); k++; v[k] = q; z[k] = s; z[k + 1] = 1e20; } k = 0; for (let q = 0; q < len; q++) { while (z[k + 1] < q) k++; f[o + q * step] = l[v[k]] + (q - v[k]) ** 2; } };
  for (let x = 0; x < W; x++) run(x, W, H); for (let y = 0; y < H; y++) run(y * W, 1, W); return f;
}
/** The word's map of distances, at full size: above 0 outside the letters, below 0 in the metal. */
function solidWord(X) {
  const {gl} = solidGL; let w = solidWords.get(X); if (w) return w; const {cut, W, H} = X, D = cut.getContext('2d').getImageData(0, 0, W, H).data, out = new Float64Array(W * H), inn = new Float64Array(W * H);
  for (let i = 0; i < out.length; i++) { const a = D[i * 4 + 3] / 255; out[i] = a >= 1 ? 0 : a <= 0 ? 1e12 : Math.max(0, .5 - a) ** 2; inn[i] = a <= 0 ? 0 : a >= 1 ? 1e12 : Math.max(0, a - .5) ** 2; }
  solidFar(out, W, H); solidFar(inn, W, H); const w2 = W, h2 = H, F = new Float32Array(W * H); for (let i = 0; i < F.length; i++) F[i] = Math.sqrt(out[i]) - Math.sqrt(inn[i]);
  const E = F.slice(); for (const r of [4, 4, 2]) duaBlur(F, w2, h2, r);
  for (let i = 0; i < F.length; i++) { const m = Math.min(1, Math.max(0, (Math.abs(E[i]) - 1) / 5)); F[i] = E[i] + (F[i] - E[i]) * m; } // smooth inside the metal, but the edge stays the letter's own: close marks never melt together
 
  const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, w2, h2, 0, gl.RED, gl.FLOAT, F); duaTex(gl); w = {tex}; solidWords.set(X, w); return w;
}
/** Called with the verses, so the maps are made before the first word is due. */
function solidSoon(P) { if (!solidReady()) return; let n = 0; for (const h of P) if (h.solid) for (const w of h.W) { const X = w.L.pen; if (!X?.dua || solidWords.has(X)) continue; X.sparks ||= []; setTimeout(() => solidReady() && solidWord(X), 15 * n++); } }
/** Where the camera is: it looks at (X, Y, 0) from `yw` to the side and `pt` above, as far as the zoom asks. */
function solidEye(s, z) { const a = s.yw || 0, b = s.pt || 0, ez = [Math.sin(a) * Math.cos(b), -Math.sin(b), Math.cos(a) * Math.cos(b)], ex = [Math.cos(a), 0, -Math.sin(a)], ey = [ez[1] * ex[2] - ez[2] * ex[1], ez[2] * ex[0] - ez[0] * ex[2], ez[0] * ex[1] - ez[1] * ex[0]], D = SOLID_F / z; return {ex, ey, ez, eye: [s.X + ez[0] * D, s.Y + ez[1] * D, ez[2] * D], D}; }
/** All solid verses on the screen, over what is already painted. list: [{h, past, come}] */
function solidDraw(ctx, list, t, s, z) {
  const G = solidReady(); if (!G) return false; const {gl, cv, metal} = G, k = ctx.canvas.width / 1920, vw = Math.min(1920, ctx.canvas.width), vh = Math.round(vw * .5625), px = 1920 / vw, C = solidEye(s, z), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], see = p => { const q = [p[0] - C.eye[0], p[1] - C.eye[1], p[2] - C.eye[2]], d = -dot(q, C.ez); return [dot(q, C.ex) * SOLID_F / d, dot(q, C.ey) * SOLID_F / d, d]; };
  gl.viewport(0, cv.height - vh, vw, vh); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); const all = [];
  for (const {h, past, come} of list) for (const w of h.W) {
    const v = t - w.T; if (v <= 0 || past <= 0) continue; const X = w.L.pen, gr = w.grow ? 1 + w.grow * glide((v - .2) / w.growD) : 1, S = X.k * w.s * gr, cy = w.y - (w.L.up - w.L.dn) / 2 * w.s, O = [h.X + w.x + X.x * w.s * gr, h.Y + cy + (w.y - cy) * gr + X.y * w.s * gr, w.halo ? 90 * w.s * glide(v / 4) : 0];
    all.push({X, S, O, u: Math.min(1, v / Math.max(.45, w.D)), al: past, far: see([h.X + w.x, h.Y + cy, O[2]])[2]});
  }
  all.sort((a, b) => b.far - a.far); gl.useProgram(metal.p); gl.bindBuffer(gl.ARRAY_BUFFER, G.quad); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); const A = metal.at; for (const n of ['ex', 'ey', 'ez']) gl.uniform3fv(A[n], C[n]); gl.uniform1f(A.px, px); gl.uniform1f(A.t, t); gl.uniform1f(A.beam, duaBeam(t) * 1.25);
  for (const {X, S, O, u, al} of all) {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; const T = (SOLID_T + 14) * S; for (const a of [70, X.W - 70]) for (const b of [70, X.H - 70]) for (const c of [-T, T]) { const [x, y, d] = see([O[0] + a * S, O[1] + b * S, O[2] + c]); if (d < 40) { x0 = -960; x1 = 960; y0 = -540; y1 = 540; continue; } x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    x0 = Math.max(-960, x0); x1 = Math.min(960, x1); y0 = Math.max(-540, y0); y1 = Math.min(540, y1); if (x0 >= x1 || y0 >= y1) continue; const W = solidWord(X);
    gl.bindTexture(gl.TEXTURE_2D, W.tex); gl.uniform4f(A.rect, x0, y0, x1, y1); gl.uniform2f(A.size, X.W, X.H); gl.uniform3f(A.eye, (C.eye[0] - O[0]) / S, (C.eye[1] - O[1]) / S, (C.eye[2] - O[2]) / S); gl.uniform1f(A.u, u); gl.uniform1f(A.al, al); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(cv, 0, 0, vw, vh, 0, 0, ctx.canvas.width, ctx.canvas.height);
  solidGlints(ctx, G, vw, vh); ctx.restore(); return true;
}
/** Rays of light from the brightest points: a small copy with everything but the peaks taken away, then drawn along two lines, fainter with each step. */
function solidGlints(ctx, G, vw, vh) {
  const w = 480, h = 270, a = G.peak ||= duaCanvas(w, h), c = a.getContext('2d'), r = G.rays ||= duaCanvas(w, h), q = r.getContext('2d');
  c.globalCompositeOperation = 'copy'; c.imageSmoothingQuality = 'high'; c.drawImage(G.cv, 0, 0, vw, vh, 0, 0, w, h); c.globalCompositeOperation = 'multiply'; for (let i = 0; i < 4; i++) c.drawImage(a, 0, 0);
  q.globalCompositeOperation = 'copy'; q.globalAlpha = 1; q.drawImage(a, 0, 0); q.globalCompositeOperation = 'lighter';
  for (const [x, y, n] of [[.94, -.34, 11], [.34, .94, 8]]) for (let i = 1; i <= n; i++) { q.globalAlpha = .30 * (1 - i / (n + 1)) ** 2; for (const s of [-1.3, 1.3]) q.drawImage(a, x * i * s, y * i * s); }
  // cut to the letters at full size, so no light falls on the sky
  const m = G.onMetal ||= duaCanvas(1920, 1080), o = m.getContext('2d'); o.globalCompositeOperation = 'copy'; o.drawImage(r, 0, 0, 1920, 1080); o.globalCompositeOperation = 'destination-in'; o.drawImage(G.cv, 0, 0, vw, vh, 0, 0, 1920, 1080);
  ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = .34; ctx.drawImage(m, 0, 0, ctx.canvas.width, ctx.canvas.height);
}
