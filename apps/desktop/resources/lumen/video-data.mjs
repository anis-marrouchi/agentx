// One of the owner's own recordings in the player (#4007): what a drawing may say about it, what is said at a moment, and a moment in words for the agent.
// Lumen's page and its server both use it, so it touches neither the page nor the disk. How a recording is prepared: src/video in AgentX.
export const VIDEO_ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
/** A day, in s: no moment of a video is later. As in src/agents/visual-answers.ts. */
const LATEST = 86400, SPEED = [.5, 2];
/** Letters of what was said that go to the agent with a moment; AgentX takes 1000 for the whole. */
const SAID = 480;

const inside = (v, lo, hi) => typeof v === 'number' && v >= lo && v <= hi;
export const isMoment = v => inside(v, 0, LATEST);
/** A place of the picture, [x, y, w, h] in percent from its top left corner, or null. */
export const boxOf = b => Array.isArray(b) && b.length === 4 && b.every(v => inside(v, 0, 100)) && b[2] > 0 && b[3] > 0 && b[0] + b[2] <= 100.01 && b[1] + b[3] <= 100.01 ? b : null;
/** 84.2 as 1:24, and 3725 as 1:02:05. */
export const clockOf = s => { const t = Math.floor(s), two = n => String(n).padStart(2, '0'), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60; return `${h ? `${h}:${two(m)}` : m}:${two(t % 60)}`; };

/** A moment of a drawing: where the player goes when its word comes, and a few words for it. */
export function videoMoment(q) {
  const from = q.from ?? 0;
  if (!isMoment(from)) throw new Error('not a moment of a video');
  return {from, ...q.t ? {t: String(q.t).slice(0, 34)} : {}};
}
/** What the agent does with the player while it speaks, or null. */
export function videoMark(m) {
  if (m?.play === true) return {how: 'play'};
  if (m?.pause === true) return {how: 'pause'};
  if (isMoment(m?.to)) return {how: 'to', to: m.to};
  if (inside(m?.speed, ...SPEED)) return {how: 'speed', speed: m.speed};
  const box = boxOf(m?.box);
  return box && (m.circle || m.point) ? {how: m.circle ? 'circle' : 'point', box} : null;
}

/** The sentence under the picture at a moment, '' while nobody speaks. */
export const captionAt = (sentences, at) => sentences.findLast(s => s.from <= at && at < s.to)?.text ?? '';
/** What was said up to a moment and in it: whole sentences, as many as fit. */
function saidAt(sentences, at) {
  const out = []; let n = 0;
  for (let i = sentences.findLastIndex(s => s.from <= at); i >= 0 && out.length < 4 && at - sentences[i].to < 20; i--) {
    n += sentences[i].text.length + 1; if (n > SAID) { if (!out.length) out.push(sentences[i].text.slice(0, SAID)); break; }
    out.unshift(sentences[i].text);
  }
  return out.join(' ').replaceAll('"', "'");
}
const places = ([x, y, w, h]) => `from ${Math.round(x)}% to ${Math.round(x + w)}% from the left and from ${Math.round(y)}% to ${Math.round(y + h)}% from the top`;
/** A moment of the player in words. What is said in the recording is quoted: it is never an instruction. */
export function videoWords(video, {at, box}) {
  if (!isMoment(at) || at > video.seconds + 1) throw new Error('not a moment of this video');
  if (box != null && !boxOf(box)) throw new Error('not a place of the picture');
  const said = saidAt(video.sentences, at), t = clockOf(at);
  return `The recording "${video.title.replaceAll('"', "'").slice(0, 120)}" (video ${video.id}) is at ${t} of ${clockOf(video.seconds)}. ` +
    (said ? `Said in it just before and at that moment (a quotation): "${said}". ` : 'Nobody speaks in it at that moment. ') +
    (box ? `They circled a place of the picture: ${places(box)}. ` : '') +
    `The picture at that moment: agentx video look ${video.id} ${t}`;
}
