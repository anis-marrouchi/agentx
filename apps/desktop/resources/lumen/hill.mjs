// A living drawing (#3980): a ball rolls down a hill, over an edge and to the ground. Everything it does is worked out here, in metres and seconds;
// the page only shows it and passes on the hand. Pure: no page, no clock. paint() needs only a canvas.

/** The hill: a curve that ends level, a short flat piece, then an edge DROP above the ground. Lengths in metres. */
const SLOPE = 3.2, FLAT = .5, EDGE = SLOPE + FLAT, DROP = 1.6, R = .17, REACH = 5.1, G = 9.81;
export const HEIGHT = [.4, 2.2];
/** Shown slower than it is, so the eye can follow and the hand can change it on the way. */
const SLOW = .6, STEP = 1 / 500;
/** From metres (from the foot of the edge, up) to the 1400 x 600 box of a drawing. */
const PX = 145, X0 = -63, Y0 = 262;
export const toBox = (x, y) => [X0 + x * PX, Y0 - y * PX], fromBox = (x, y) => [(x - X0) / PX, (Y0 - y) / PX];

const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), round = v => Math.round(v * 100) / 100;

export class Hill {
  /** guess: they draw. ready: the hill was changed, it waits at the top. roll, air: it moves. done: it has landed. */
  phase = 'guess'; held = false; short = false;
  x = 0; v = 0; down = 0; y = 0; turned = 0;
  /** Two paths from the edge, [metres from the edge, metres over the ground]. Both are where the ball would touch, so they end on the ground. */
  guess = [[0, DROP]]; real = [];
  /** The path before the hill was changed: faint, to compare. */
  before = [];
  constructor(height = 1.2) { this.height = clamp(height, ...HEIGHT); }

  get moving() { return !this.held && (this.phase === 'roll' || this.phase === 'air'); }
  get guessed() { return this.guess.at(-1)[1] === 0; }
  get land() { return this.phase === 'done' ? this.real.at(-1)[0] : null; }
  /** How much further than their guess it went. Less than 0: not as far. */
  get gap() { return this.land == null || !this.guessed ? null : this.land - this.guess.at(-1)[0]; }
  rise(x = this.x) { return x < SLOPE ? this.height * (1 - x / SLOPE) ** 2 : 0; }
  steep(x = this.x) { return x < SLOPE ? 2 * this.height / SLOPE * (1 - x / SLOPE) : 0; }
  /** The middle of the ball: metres from the edge, metres over the ground. */
  get ball() {
    if (this.phase === 'air' || this.phase === 'done') return [this.x - EDGE, this.y + R];
    const s = this.steep(), n = Math.hypot(1, s);
    return [this.x - EDGE + R * s / n, DROP + this.rise() + R / n];
  }

  get top() { return [-EDGE, DROP + this.height]; }

  /** The hill under the ball changes at once; a ball in the air does not feel it any more. */
  setHeight(h) {
    this.height = clamp(h, ...HEIGHT);
    if (this.phase === 'done') { const was = this.real; this.back(); this.before = was; this.phase = 'ready'; }
  }
  back() { this.x = this.v = this.down = this.turned = 0; this.real = []; this.held = false; }

  // --- the guess ---
  startGuess() { this.back(); this.phase = 'guess'; this.guess = [[0, DROP]]; this.before = []; this.short = false; }
  /** The line goes on to this place, and ends where it meets the ground. */
  draw(x, y) {
    if (this.phase !== 'guess' || this.guessed) return;
    const a = this.guess.at(-1), b = [clamp(x, 0, REACH), clamp(y, 0, DROP + HEIGHT[1])];
    // a hand often starts on the hill: the line begins where it passes the edge
    if (this.guess.length === 1 && x < .15) return;
    if (b[1] === 0 && a[1] > 0) b[0] = a[0] + (b[0] - a[0]) * a[1] / (a[1] - y);
    if (b[1] > 0 && Math.hypot(b[0] - a[0], b[1] - a[1]) < .03) return;
    this.guess.push(b);
  }
  /** A guess without drawing: the bow that lands there. */
  aim(x) { this.startGuess(); const to = clamp(x, .1, REACH); this.guess = Array.from({length: 25}, (_, i) => [to * i / 24, i === 24 ? 0 : DROP * (1 - (i / 24) ** 2)]); }
  /** The hand lets go. False: the line has not reached the ground. */
  endGuess() {
    const [x, y] = this.guess.at(-1);
    if (this.guess.length > 1 && y > 0 && y < .2) this.guess.push([x, 0]);
    this.short = !this.guessed; if (!this.short) this.roll(); return !this.short;
  }

  // --- the movement ---
  roll() { if (!this.guessed) return; this.back(); this.phase = 'roll'; }
  /** A moment later. A ball that rolls without slipping gains 5/7 of what it would gain sliding. */
  step(seconds) {
    if (!this.moving) return false;
    for (let left = Math.min(seconds, .1) * SLOW; left > 0 && this.moving; left -= STEP) {
      const d = Math.min(STEP, left);
      if (this.phase === 'roll') {
        const s = this.steep(), n = Math.hypot(1, s), was = this.v;
        this.v += 5 / 7 * G * s / n * d; const way = (was + this.v) / 2 * d; this.x += way / n; this.turned += way / R;
        if (this.x >= EDGE) { this.phase = 'air'; this.y = DROP; this.down = 0; this.real = [[0, DROP]]; }
      } else {
        const y = this.y, was = this.down; this.down += G * d; const fall = (was + this.down) / 2 * d, part = Math.min(1, y / fall);
        this.x += this.v * d * part; this.y = Math.max(0, y - fall); this.turned += this.v * d / R;
        const p = [this.x - EDGE, this.y], q = this.real.at(-1);
        if (this.y === 0) this.phase = 'done';
        if (this.y === 0 || Math.hypot(p[0] - q[0], p[1] - q[1]) > .03) this.real.push(p);
      }
    }
    return true;
  }
  /** Straight to the end, for a person who wants no movement. */
  finish() { while (this.moving) this.step(.1); }

  /** What is on the screen now, in numbers. */
  now() {
    const [x, y] = this.ball;
    return {model: 'hill', phase: this.phase, held: this.held, height: round(this.height), x: round(x), y: round(y - R), speed: round(Math.hypot(this.v, this.down)),
      slope: Math.round(Math.atan(this.phase === 'roll' ? this.steep() : 0) * 180 / Math.PI), guess: this.guessed ? round(this.guess.at(-1)[0]) : null, land: this.land == null ? null : round(this.land)};
  }
}

/** The numbers of now() as words for the agent. They come from a page, so each one is checked and nothing else is passed on. */
export function inWords(o) {
  const n = (k, a, b) => { const v = o[k]; if (typeof v !== 'number' || !(v >= a && v <= b)) throw new Error('not a moment: ' + k); return v; };
  if (o?.model !== 'hill' || !['guess', 'ready', 'roll', 'air', 'done'].includes(o.phase)) throw new Error('not a moment');
  const h = n('height', ...HEIGHT), guess = o.guess == null ? null : n('guess', 0, REACH), at = {
    guess: () => 'The ball waits at the top. They are asked to draw where they think it will land.',
    ready: () => 'They changed the hill. The ball waits at the top.',
    roll: () => `The ball is rolling down, ${n('y', 0, 9)} m over the ground, at ${n('speed', 0, 30)} m/s. The hill under it slopes ${n('slope', 0, 90)} degrees.`,
    air: () => `The ball has left the edge and is falling in a bow: ${n('x', 0, 9)} m past the edge, ${n('y', 0, 9)} m over the ground, at ${n('speed', 0, 30)} m/s.`,
    done: () => { const land = n('land', 0, 9), d = guess == null ? 0 : round(land - guess); return `The ball has landed ${land} m past the edge.${guess == null ? '' : ` That is ${Math.abs(d)} m ${d < 0 ? 'less far' : 'further'} than they guessed.`}`; },
  }[o.phase]();
  return `A drawing they can play with: a ball rolls down a hill ${h} m high, over an edge ${DROP} m above the ground. It is a worked example without air or slipping, not a measurement. ${at}` +
    (guess == null || o.phase === 'done' ? '' : ` They guessed it lands ${guess} m past the edge.`) + (o.held ? ' The picture is stopped at this moment.' : '') + ' It stays on the screen while you answer: do not send it again.';
}

// --- the picture ---

const path = (c, P) => { c.beginPath(); P.forEach((p, i) => c[i ? 'lineTo' : 'moveTo'](...toBox(...p))); };
/** parts: how far each part has come in, 0 to 1. */
export function paint(c, hill, S, al, parts) {
  const on = k => al * parts[k];
  c.lineCap = c.lineJoin = 'round'; c.strokeStyle = c.fillStyle = S.ink; c.lineWidth = 9;
  c.globalAlpha = on('ground'); path(c, [[0, 0], [5.25, 0]]); c.stroke();
  const top = Array.from({length: 41}, (_, i) => { const x = SLOPE * i / 40; return [x - EDGE, DROP + hill.rise(x)]; }), body = [...top, [0, DROP], [0, 0], [-EDGE, 0]];
  c.globalAlpha = on('hill') * .13; path(c, body); c.fill();
  c.globalAlpha = on('hill'); path(c, [[-EDGE, 0], ...top, [0, DROP], [0, 0]]); c.stroke();
  if (hill.guess.length > 1) { c.globalAlpha = al * .85; c.lineWidth = 8; c.setLineDash([20, 20]); path(c, hill.guess); c.stroke(); c.setLineDash([]); }
  c.strokeStyle = c.fillStyle = S.key; c.lineWidth = 9;
  if (hill.before.length) { c.globalAlpha = al * .35; path(c, hill.before); c.stroke(); }
  if (hill.real.length) { c.globalAlpha = al; path(c, [...hill.real, ...hill.phase === 'air' ? [[hill.x - EDGE, hill.y]] : []]); c.stroke(); }
  const [x, y] = toBox(...hill.ball), r = R * PX;
  c.globalAlpha = on('ball'); c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
  // a line across the ball: without it nobody sees it turn
  c.strokeStyle = '#0a0f1c'; c.lineWidth = 5; c.beginPath(); c.moveTo(x - Math.cos(hill.turned) * r * .6, y - Math.sin(hill.turned) * r * .6); c.lineTo(x + Math.cos(hill.turned) * r * .6, y + Math.sin(hill.turned) * r * .6); c.stroke();
  if (hill.gap != null) {
    const [a] = toBox(hill.guess.at(-1)[0], 0), [b, g] = toBox(hill.land, 0), l = Math.min(a, b), e = Math.max(a, b), m = g + 24;
    c.globalAlpha = al; c.strokeStyle = c.fillStyle = S.ink; c.lineWidth = 6; c.beginPath(); for (const q of [l, e]) { c.moveTo(q, m - 11); c.lineTo(q, m + 11); } c.moveTo(l, m); c.lineTo(e, m); c.stroke();
    c.font = '44px Geist, system-ui, sans-serif'; c.direction = 'ltr'; c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.fillText(`${Math.abs(hill.gap).toFixed(2)} m`, Math.min(620, (l + e) / 2), m + 56);
  }
}
/** Where a part's name goes now, moved from where it was laid out. null: it is not shown. */
export const nameAt = (hill, part) => part === 'ball' ? hill.phase === 'guess' || hill.phase === 'ready' ? toBox(hill.ball[0], hill.ball[1]).map((v, i) => i ? v - Y0 : 0) : null : part === 'ground' && hill.phase === 'done' ? null : [0, 0];
/** The hill's top, where the hand takes it. */
export const grip = hill => toBox(-EDGE - .42, DROP + hill.height);
export const heightAt = y => fromBox(0, y)[1] - DROP;
