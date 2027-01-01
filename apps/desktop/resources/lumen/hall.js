// The place behind the gold letters: rows of pointed arches standing in still water, lanterns between them, open sky at the end. It is a real space (every ray meets the arches, the water and the light), and the eye walks through it very slowly.
const HALL_W = 1024, HALL_H = 576, HALL_STEP = 7;
// sky above, sky low, the light in the sky, stone, lanterns, height of that light, stars
const HALLS = {
  night: [[.010, .020, .060], [.060, .110, .230], [.62, .74, 1.0], [.17, .20, .29], [1.0, .56, .20], .425, 1],
  dawn: [[.030, .032, .085], [.300, .135, .120], [1.0, .60, .38], [.21, .15, .15], [1.0, .55, .22], .40, .4],
  garden: [[.010, .050, .060], [.070, .200, .180], [.70, .95, .80], [.15, .22, .20], [1.0, .62, .24], .43, .6],
  water: [[.008, .035, .075], [.050, .190, .270], [.55, .86, 1.0], [.13, .21, .26], [1.0, .60, .26], .42, .8],
  lamp: [[.030, .016, .020], [.200, .090, .040], [1.0, .66, .34], [.27, .19, .13], [1.0, .52, .16], .42, .5]
};
const HALL_FS = `#version 300 es
precision highp float; uniform float t, go, sunY, stars; uniform vec2 eye; uniform vec3 top, low, sun, stone, lamp; in vec2 p; out vec4 o;
const float P = 5.4, D = ${HALL_STEP}., HW = 1.95, C = 1.15, UP = 2.25, THICK = .85, ROOF = 6.5;
float hash(vec2 a){ a = fract(a * vec2(123.34, 456.21)); a += dot(a, a + 45.32); return fract(a.x * a.y); }
float soft(vec2 a){ vec2 i = floor(a), f = fract(a); f = f * f * (3. - 2. * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y); }
float bay(float x){ return mod(x + P * .5, P) - P * .5; }
// below 0: inside the opening of an arch
float arch(vec2 q){ float x = abs(bay(q.x)); return q.y < UP ? x - HW : length(vec2(x + C, q.y - UP)) - (HW + C); }
vec3 sky(vec3 d){
  float h = max(d.y, 0.); vec3 c = mix(low, top, 1. - exp(-h * 4.2)); vec2 m = vec2(d.x, d.y - sunY) / d.z; float r = length(m);
  c += sun * (.85 * smoothstep(.062, .054, r) + .30 * exp(-r * 9.) + .10 * exp(-r * 2.6));
  vec2 g = d.xy / d.z * 90., i = floor(g); float s = hash(i); c += stars * step(.985, s) * smoothstep(.32, 0., length(fract(g) - .5)) * (.5 + .4 * sin(t * (.4 + s) + s * 900.)) * smoothstep(.02, .3, h);
  return c;
}
// what a ray sees from a on, up to the depth end; what is left of the light comes back in rest
vec3 hall(vec3 a, vec3 d, float far, float end, float blur, inout float rest){
  vec3 c = vec3(0); float k0 = floor(a.z / D) + 1.;
  for (int n = 0; n < 9; n++) {
    float z = (k0 + float(n)) * D;
    // the lantern hanging in this bay, half way to the arch
    float zl = z - D * .5; if (zl > a.z && zl < end) { vec3 q = a + d * (zl - a.z) / d.z; float dist = far + zl - a.z, id = floor(q.x / P + .5); vec2 l = vec2(bay(q.x), q.y - 3.75 - .05 * sin(t * .5 + zl)); float r = dot(l, l), fog = exp(-dist * .030), beat = .92 + .08 * sin(t * 1.7 + zl * 3. + id * 5.);
      float body = smoothstep(.02 + blur, -.02, max(abs(l.x) + abs(l.y) * .45 - .115, abs(l.y) - .19)), near = smoothstep(1., 5., dist);
      c += rest * near * fog * beat * lamp * (.016 / (r + .02) * exp(-r * 1.3) + .05 * exp(-r * .8) + body * vec3(1.5, 1.25, .95)); }
    if (z > end) break; if (z <= a.z) continue;
    float s = (z - a.z) / d.z, dist = far + s; vec3 q = a + d * s, b = a + d * (s + THICK / d.z); float e = .0014 * dist + .022 * smoothstep(9., 1., dist) + blur, f = arch(q.xy), g = arch(b.xy), wall = smoothstep(-e, e, f) * smoothstep(e, -e, q.y - ROOF), under = smoothstep(-e, e, g) * smoothstep(e, -e, b.y - ROOF);
    if (wall + under < .002) continue; // through the opening: nothing to light
    // the face: rounded piers, a ring of stones in two tones, a thin line of gold
    vec2 l = vec2(bay(q.x), q.y - 3.75); float pool = 1.25 / (1. + dot(l, l) * .62 + pow(dot(l, l) * .16, 2.)), side = (P * .5 - HW - f) / (P * .5 - HW), pier = q.y < UP ? sqrt(max(0., 1. - side * side * .92)) : 1.;
    float ring = smoothstep(.62 + e, .62 - e, f) * step(UP, q.y), turn = atan(q.y - UP, abs(bay(q.x)) + C); float two = smoothstep(-.12, .12, sin(turn * 44.));
    vec3 m = stone * (.80 + .22 * soft(q.xy * 3.1 + z) + .10 * soft(q.xy * 15.)); m = mix(m, m * mix(vec3(.78), vec3(1.16, 1.10, 1.02), two), ring * .7);
    float rim = q.y < UP ? pow(clamp(side, 0., 1.), 3.) : smoothstep(.16, 0., f); vec2 wv = vec2(q.x * 2.2 + z, q.y * 1.5 - t * .12); float net = pow(1. - abs(soft(wv * 2. + t * .15) - soft(wv * 2.3 + 40. - t * .11)), 9.) * exp(-q.y * 1.1);
    float line = smoothstep(.035 + e, .0, abs(f - .70)) * step(UP, q.y) + smoothstep(.04 + e, .0, abs(q.y - UP - .02)) * step(f, .7) + smoothstep(.05 + e, .0, abs(q.y - ROOF + .30));
    vec3 light = lamp * pool * pier + low * .16 + top * .5; light *= mix(.45, 1., smoothstep(0., 1.6, q.y)); light += sun * (.30 * rim + .11 * net) + lamp * .07 * net; vec3 face = m * light + vec3(1., .66, .25) * min(line, 1.) * (.015 + .30 * pool);
    // the thickness of the wall, lit from the bay behind it
    vec3 inside = stone * (lamp * (.10 + .75 * smoothstep(.2, 4.2, b.y)) + sun * .10 + low * .15) * (.85 + .2 * soft(vec2(b.y * 4., z)));
    float fog = exp(-dist * .026); vec3 mist = low * .42 + sun * .035; face = mix(mist, face, fog); inside = mix(mist, inside, fog);
    c += rest * (wall * face + (1. - wall) * under * inside); rest *= (1. - wall) * (1. - under);
    if (rest < .01) break;
  }
  return c;
}
void main(){
  vec2 v = (p - .5) * vec2(1.7778, 1.); vec3 a = vec3(eye.x, 1.72 + eye.y, go), d = normalize(vec3(v.x * .92, v.y * .92 + .075, 1.));
  float floorAt = d.y < -.0005 ? a.y / -d.y : 1e5, rest = 1.; vec3 c = hall(a, d, 0., a.z + min(floorAt, 1e4) * d.z, 0., rest);
  if (rest > .01) {
    if (floorAt < 90.) {
      vec3 w = a + d * floorAt; float calm = 1. / (1. + floorAt * .10); vec2 q = w.xz * vec2(1.1, .55); float e = .12;
      #define WAVE(x) (soft((x) * 1.4 + t * vec2(.10, .16)) + .5 * soft((x) * 3.3 - t * vec2(.17, .11)))
      float h = WAVE(q); vec2 n = vec2(WAVE(q + vec2(e, 0)) - h, WAVE(q + vec2(0, e)) - h) / e * .020 * (.4 + calm);
      vec3 r = normalize(vec3(d.x + n.x, -d.y + abs(n.y) * .6, d.z)); float left = 1.; vec3 m = hall(w, r, floorAt, 1e4, .012 + .05 * calm, left); m += left * sky(r);
      float f = .30 + .62 * pow(1. - abs(d.y), 4.); vec2 l = vec2(bay(w.x), mod(w.z, D) - D * .5); vec3 bed = (top + low * .22) * .7 + lamp * .035 / (1. + dot(l, l) * .8);
      c += rest * mix(low * .42 + sun * .035, mix(bed, m, f), exp(-floorAt * .012));
    } else c += rest * sky(d);
  }
  // quiet beams from the light in the sky, and fine dust in the air
  vec2 k = vec2(v.x * .92, v.y * .92 + .075 - sunY); float ang = atan(k.x, -k.y); c += sun * .034 * smoothstep(.0, .35, length(k)) * exp(-length(k) * 1.5) * smoothstep(.35, .95, soft(vec2(ang * 7., t * .05)) * .6 + soft(vec2(ang * 17., 9. - t * .04)) * .5);
  for (float i = 0.; i < 3.; i++) { vec2 g = (v + vec2(eye.x * .03 * (i + 1.) + t * .004, -t * .006 * (i + 1.))) * (5. + 3. * i), j = floor(g); float s = hash(j + i * 17.); vec2 at = vec2(hash(j + 3.1 + i), hash(j + 8.7 + i)) * .7 + .15; c += lamp * step(.8, s) * .11 * smoothstep(.055, 0., length(fract(g) - at)) * (.5 + .5 * sin(t * .7 + s * 60.)); }
  // darker and quieter where the words stand, so the gold is the brightest thing
  c *= mix(.72, 1., smoothstep(.15, .85, length(v * vec2(.75, 1.25)))) * mix(1., .55, smoothstep(.65, 1.15, length(v)));
  c *= 1.12; c = clamp((c * (2.51 * c + .03)) / (c * (2.43 * c + .59) + .14), 0., 1.); c = pow(c, vec3(1. / 2.2)); o = vec4(c + (hash(gl_FragCoord.xy + fract(t)) - .5) / 170., 1.);
}`;
let hallGL = null; const hallRooms = new Map();
function hallReady() {
  if (hallGL && !hallGL.gl.isContextLost()) return hallGL; if (hallGL === 0) return null;
  const cv = duaCanvas(HALL_W, HALL_H), gl = cv.getContext('webgl2', {alpha: false, antialias: false, preserveDrawingBuffer: true}); if (!gl) return hallGL = 0, null;
  const at = duaProgram(gl, HALL_FS, 'hall', ['t', 'go', 'sunY', 'stars', 'eye', 'top', 'low', 'sun', 'stone', 'lamp']); hallRooms.clear(); return hallGL = {cv, gl, at};
}
/** Seconds after which the scene starts again (0: it does not). The walk then ends on an arch, so the loop has no jump. */
let hallLoop = 0;
/** Paints the hall over the whole picture; false when this computer cannot, and the photograph is used. */
function hallDraw(c, t, cx, cy, set) {
  const S = HALLS[set], G = S && hallReady(); if (!G) return false; const {gl, at, cv} = G, pace = hallLoop > 5 ? HALL_STEP * Math.max(1, Math.round(hallLoop * .22 / HALL_STEP)) / hallLoop : .22;
  // the walk is slow, so every second frame is enough
  if (G.set !== set || t < G.t || t - G.t > .03) { G.set = set; G.t = t; gl.uniform1f(at.t, t); gl.uniform1f(at.go, 1.2 + t * pace); gl.uniform1f(at.sunY, S[5]); gl.uniform1f(at.stars, S[6]); gl.uniform2f(at.eye, cx * .006 + .22 * Math.sin(t * .11), cy * .002 + .05 * Math.sin(t * .17)); ['top', 'low', 'sun', 'stone', 'lamp'].forEach((n, i) => gl.uniform3fv(at[n], S[i])); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }
  c.imageSmoothingQuality = 'high'; c.drawImage(cv, 0, 0, 1920, 1080);
  // the gold reflects this hall
  let r = hallRooms.get(set); if (!r) { r = duaCanvas(96, 54); r.getContext('2d').drawImage(cv, 0, 0, 96, 54); hallRooms.set(set, r); } duaBehind(r); return true;
}
