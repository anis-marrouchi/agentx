import {graphPart} from './graph-data.mjs';
import {varyTable} from './vary-data.mjs';
import {cardFacts} from './card-data.mjs';
import {marksOf} from './parts.mjs';
import {diagramOf} from './diagram-data.mjs';
import {changing} from './change.mjs';
import {solidOf, solidPart} from './solid-data.mjs';
import {geometryOf, geometryPart, ringsOf} from './geometry-data.mjs';
// what the director may draw, checked: known kinds, short labels, finite numbers, every part timed by a word of its own place
const num=(v,a=-1e9,b=1e9)=>{if(v===null||v===''||!Number.isFinite(+v))throw new Error('not a number: '+v);return Math.max(a,Math.min(b,+v))},pt=q=>{if(!Array.isArray(q))throw new Error('no point');return[num(q[0]),num(q[1])]};
/** Lines of code as they will be shown: text only, short enough to read. Refused whole when one does not fit: half a line would teach something wrong. */
const LINES = 10, LINE = 44;
const codeText = v => { const t = String(v).trimEnd(); if (t.length > LINE || /\p{Cc}/u.test(t)) throw new Error('a line of code that is too long or has a tab in it'); return t; };
function codeLines(v) {
  const L = typeof v === 'string' ? v.trimEnd().split('\n') : v;
  if (!Array.isArray(L) || !L.length || L.length > LINES || !L.every(t => typeof t === 'string') || !L.some(t => t.trim())) throw new Error('code');
  return L.map(codeText);
}
/** What one step of code adds to its second. now: the lines as the steps before left them, changed here when this step changes its line. */
function codeStep(q, now) {
  const line = +q.line, o = {line}, note = q.note ?? q.t;
  if (!Number.isInteger(line) || line < 1 || line > now.length) throw new Error('no such line');
  if (q.to != null) o.to = now[line - 1] = codeText(q.to);
  if (q.part != null && q.part !== '') { o.part = String(q.part); if (!now[line - 1].includes(o.part)) throw new Error('a part that is not in its line'); }
  if (note != null && String(note).trim()) o.note = String(note).trim().slice(0, 34);
  if (q.val != null && q.val !== '') o.val = codeText(q.val);
  if (q.out != null && q.out !== '') o.out = String(q.out).trimEnd().split('\n').map(codeText);
  return o;
}
/** Drawings that can be played with (#3980): what each one is made of, and what an agent may set, with its least, its most and what it is when not set. */
export const LIVE={hill:{parts:['hill','ball','edge','ground'],set:{height:[.4,2.2,1.2]}}};
/** One line of a calculation, already set by the server (math.mjs). */
function mathStep(q) {
  if (q.bad || !q.set) throw new Error(q.bad || 'math that was not set');
  const o = {row: q.row, set: q.set, ...q.tex ? {tex: String(q.tex)} : {}}, note = q.note ?? q.t;
  if (note != null && String(note).trim()) o.note = String(note).trim().slice(0, 34);
  return o;
}
/** Math that would be too small to read is not shown. */
function readable(items) {
  const rows = new Map(items.map(o => [o.row, o.set]));
  if (Math.max(...items.map(o => o.set.w)) > 24000 || [...rows.values()].reduce((n, s) => n + s.up + s.down + 620, 0) > 14500) throw new Error('math too large to read');
}
/** A shape of a sketch belongs to the label whose thin line ends on it, or that stands in it: touching the shape is touching that name. */
function nameShapes(items) {
  const labels = items.flatMap((q, i) => q.s === 'label' && q.t ? [{i, p: q.to ?? q.c, far: q.to ? 2 : 0}] : []);
  for (const q of items) {
    if (q.s === 'label') continue;
    const P = q.d ?? [], box = q.c ? [q.c[0] - q.r, q.c[1] - q.r, q.c[0] + q.r, q.c[1] + q.r] : [Math.min(...P.map(p => p[0])), Math.min(...P.map(p => p[1])), Math.max(...P.map(p => p[0])), Math.max(...P.map(p => p[1]))];
    const on = ({p: [x, y], far}) => q.c ? Math.hypot(x - q.c[0], y - q.c[1]) <= q.r + far : q.close || q.fill ? x >= box[0] - far && x <= box[2] + far && y >= box[1] - far && y <= box[3] + far
      : far > 0 && P.some((b, k) => { const a = P[k - 1] ?? b, l = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2, u = l ? Math.max(0, Math.min(1, ((x - a[0]) * (b[0] - a[0]) + (y - a[1]) * (b[1] - a[1])) / l)) : 0; return Math.hypot(a[0] + (b[0] - a[0]) * u - x, a[1] + (b[1] - a[1]) * u - y) <= far; });
    const found = labels.filter(on);
    // a shape that holds more than one name is the scene around them, not one of them
    if (found.length === 1) q.of = found[0].i;
  }
}
const VARY_ROWS=['x','slope','f'];
export function drawing(d,W,a,b){const KIND={steps:[2,5],ring:[3,6],tree:[3,6],versus:[2,8],time:[2,5],bars:[2,6],curve:[1,8],sketch:[2,16],flow:[2,5],number:[1,3],check:[2,6],code:[1,10],math:[1,8],picture:[1,4],clip:[1,1],gallery:[2,8],live:[1,4],vary:[1,3],card:[1,4],diagram:[1,24],solid:[1,6],geometry:[1,8]}[d.kind];if(!KIND||!Array.isArray(d.items)||d.items.length<KIND[0])throw new Error('kind or items');
 const sec=n=>W[Math.max(a,Math.min(b,Math.round(num(n))))].at,tx=t=>String(t??'').slice(0,34),r={kind:d.kind};if(d.example)r.example=1;else if(d.source)r.source=String(d.source).slice(0,60);if(d.close!=null&&d.kind=='ring')r.close=sec(d.close);if(d.kind=='curve'){r.x=pt(d.x);r.y=pt(d.y);if(r.x[1]<=r.x[0]||r.y[1]<=r.y[0])throw new Error('axes');r.xl=tx(d.xl);r.yl=tx(d.yl)}
 const M=d.kind=='live'&&Object.hasOwn(LIVE,d.model)?LIVE[d.model]:null;if(d.kind=='live'){if(!M)throw new Error('no such model: '+String(d.model).slice(0,20));r.model=d.model;r.set={};for(const [k,[lo,hi,or]] of Object.entries(M.set))r.set[k]=num(d.set?.[k]??or,lo,hi);if(d.ask)r.ask=String(d.ask).slice(0,60)}
 if(d.kind=='vary'){if(typeof d.f!='string')throw new Error('no formula');r.vary=varyTable(d.f,pt(d.x));r.xl=tx(d.xl)}
 if(d.kind=='solid')r.solid=solidOf(d);
 if(d.kind=='geometry'){r.geometry=geometryOf(d);ringsOf(d.items.slice(0,KIND[1]),r.geometry)}
 if(d.kind=='card')r.card=cardFacts(d.card,d.lang);
 if(d.kind=='diagram'){Object.assign(r,changing(diagramOf(d,sec,a),d.change,c=>sec(c.at??b)));const marks=marksOf(r,d.marks,m=>sec(m.at??b));if(marks.length)r.marks=marks;return r}
 const graphs=[],seen=new Set();let now;if(d.kind=='code'){r.code=codeLines(d.code);now=[...r.code];if(d.lang)r.lang=String(d.lang).toLowerCase().slice(0,20)}
 r.items=d.items.slice(0,KIND[1]).map(q=>{const o={at:sec(q.at??a)};if(now)return Object.assign(o,codeStep(q,now));if(d.kind=='math')return Object.assign(o,mathStep(q));if(d.kind=='vary'){if(!VARY_ROWS.includes(q.row)||seen.has(q.row))throw new Error('a row that is not x, slope or f, or a second time');seen.add(q.row);o.row=q.row;return o}if(d.kind=='card'){if((q.row!=='title'&&!Object.hasOwn(r.card.rows,q.row))||seen.has(q.row))throw new Error('not a row of a card, or a second time');seen.add(q.row);o.row=q.row;return o}if(q.t!=null)o.t=tx(q.t);if(q.key)o.key=1;if(d.kind=='versus')o.side=q.side?1:0;if(q.when)o.when=tx(q.when);
  if(d.kind=='number'){o.v=num(q.v);o.from=num(q.from??0);for(const k of['pre','post'])if(q[k])o[k]=String(q[k]).slice(0,6)}if(d.kind=='check'&&q.ok!=null)o.ok=q.ok?1:0;if(d.kind=='picture'&&q.box){if(!Array.isArray(q.box)||q.box.length!=4)throw new Error('box');o.box=q.box.map(v=>num(v,0,100))}
  if(d.kind=='gallery'){if(!/^\/media\/rpl[a-z0-9]{8}-\d+\.(?:png|jpg|webp)$/.test(q.url||''))throw new Error('no picture');o.url=q.url;o.ratio=num(q.ratio,.2,5);if(q.about)o.about=String(q.about).slice(0,600)}
  if(M){if(!M.parts.includes(q.part))throw new Error('no such part: '+String(q.part).slice(0,20));o.part=q.part}
  if(d.kind=='solid')Object.assign(o,solidPart(q,r.solid,seen));
  if(d.kind=='geometry')Object.assign(o,geometryPart(q,r.geometry,seen));
  if(d.kind=='bars'){o.v=num(q.v,0);if(q.say)o.say=tx(q.say)}
  if(d.kind=='curve'){Object.assign(o,graphPart(q,r,graphs));if(o.spots)o.mark=q.mark}
  if(d.kind=='sketch'){o.s=q.s;if(q.s=='path'||q.s=='arrow'){if(!Array.isArray(q.d)||q.d.length<2)throw new Error('path');o.d=q.d.slice(0,40).map(pt)}else if(q.s=='circle'){o.c=pt(q.c);o.r=num(q.r,.3,40)}else if(q.s=='label'){o.c=pt(q.c);o.c=[Math.max(9,Math.min(91,o.c[0])),Math.max(3,Math.min(41,o.c[1]))];if(q.to)o.to=pt(q.to)}else throw new Error('shape '+q.s);for(const k of['smooth','close','fill','dash'])if(q[k])o[k]=1;if(q.go)o.go={by:pt(q.go.by),at:sec(q.go.at??q.at),dur:num(q.go.dur??1.4,.2,20)};if(q.spin)o.spin={c:pt(q.spin.c),every:num(q.spin.every??6,1,60),at:sec(q.spin.at??q.at)}}
  return o});if(r.kind=='math')readable(r.items);if(r.kind=='picture'||r.kind=='clip'){if(!/^\/media\/rpl[a-z0-9]{8}-\d+\.(?:png|jpg|webp|mp4)$/.test(d.url||''))throw new Error('no picture');r.url=d.url;r.ratio=num(d.ratio,.2,5)}else if(r.kind!='sketch'&&r.kind!='curve'&&r.kind!='code'&&r.kind!='math'&&r.kind!='vary'&&r.kind!='card'&&r.items.some(o=>!o.t))throw new Error('a part without a label');if(r.kind=='versus'&&!(r.items.some(o=>o.side)&&r.items.some(o=>!o.side)))throw new Error('one side only');if(r.kind=='sketch')nameShapes(r.items);const marks=marksOf(r,d.marks,m=>sec(m.at??b));if(marks.length)r.marks=marks;return r}
