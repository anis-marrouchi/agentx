// Turning a solid by hand (#3988): mouse, finger or pen on the body turns it, and it then stays as it was left. A tap still chooses a part, and a circle
// drawn from beside the body still circles parts (pick.mjs). Reads the page's own run, live, clock, PH, $ … by name, as living.mjs does.
import {between} from './living.mjs';
import {tap} from './pick.mjs';

const canvas = $('c'), calm = matchMedia('(prefers-reduced-motion:reduce)');
/** How far a hand moves before it turns, in points of the window; how much a point of the drawing turns; how far it tips, from the side to nearly above. */
const MOVE = 6, TURN = .006, TILT = [0, 1.35];
/** The view of each drawing as it was sent: the scenes are made again with every line that is said. */
const views = new WeakMap();
const viewOf = draw => {
  const raw = live?.draws[run?.places.find(p => p.draw === draw)?.drawn]?.raw ?? draw;
  if (!views.has(raw)) views.set(raw, {...SOLID.plain, still: calm.matches});
  return views.get(raw);
};
SOLID.view = viewOf;

/** The solid on the screen now, when the pointer is on its body: {h, view, O}. */
function under(e) {
  if (!run || look === 'orb' || !$('pop').hidden) return null;
  const i = run.places.findLastIndex((p, i) => p.draw?.kind === 'solid' && PH[i]?.fig && clock >= PH[i].a && clock <= PH[i].end), h = PH[i], O = h?.fig; if (!O?.body) return null;
  return inShape(O.body, between(h).into(e.clientX, e.clientY)) ? {h, view: viewOf(run.places[i].draw), O} : null;
}
export const over = e => held ? 'grabbing' : under(e) ? 'grab' : '';

let held = null, turned = false;
const stop = e => { e.stopImmediatePropagation(); e.preventDefault(); };
// before pick.mjs, which would draw a circle here
canvas.addEventListener('pointerdown', e => {
  turned = false; const d = !e.button && !held && e.isPrimary && under(e); if (!d) return;
  stop(e); canvas.setPointerCapture(e.pointerId); held = {id: e.pointerId, view: d.view, h: d.h, from: [e.clientX, e.clientY], touch: e.pointerType === 'touch'};
}, true);
canvas.addEventListener('pointermove', e => {
  if (held?.id !== e.pointerId) return; stop(e);
  if (!turned) { if (Math.hypot(e.clientX - held.from[0], e.clientY - held.from[1]) < MOVE) return; turned = true; const {view} = held; if (!view.still) { view.turn += held.h.fig.swing ?? 0; view.still = true; } held.was = {...view}; }
  const {into} = between(held.h), [a, b] = into(...held.from), [x, y] = into(e.clientX, e.clientY);
  held.view.turn = held.was.turn - (x - a) * TURN; held.view.tilt = Math.max(TILT[0], Math.min(TILT[1], held.was.tilt + (y - b) * TURN)); seen = Date.now(); dirty = true;
}, true);
const letGo = e => { const q = held; if (q?.id !== e.pointerId) return; stop(e); held = null; if (!turned && e.type === 'pointerup') tap(e, q.touch); };
canvas.addEventListener('pointerup', letGo, true); canvas.addEventListener('pointercancel', letGo, true);
// the click that ends a turn is not a click on the picture
addEventListener('click', e => { if (turned && e.target === canvas) stop(e); turned = false; }, true);
