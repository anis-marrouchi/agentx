// The drawings of a live talk, as they went to the window (#3993). Each gets a number, so the page says only which drawing and which parts were touched;
// names and values are worked out here from the drawing itself. "The same drawing again" from an agent is made whole here too.
import {drawing} from './drawing.mjs';
import {chosen, partWords} from './parts.mjs';
import {CHANGES_KEPT} from './change.mjs';

const KEEP = 30;
/** Played with or looked at, not pointed at: these have their own way to be touched. */
const OTHER = new Set(['live', 'gallery', 'clip', 'picture']);

export class Sent {
  #all = new Map(); #count = 0; #last = 0;

  /** A drawing, or a list of them, ready for the page: each with its number. {"kind": "same"} becomes the one shown or touched last, with its new marks and changes. null: nothing is left. */
  number(draw) {
    const list = [draw].flat().flatMap(d => {
      if (d?.kind === 'same') return this.#again(d);
      if (!d || typeof d !== 'object') return [d];
      const no = ++this.#count; this.#all.set(no, d); this.#all.delete(no - KEEP); if (!OTHER.has(d.kind)) this.#last = no;
      return [{...d, no}];
    });
    return Array.isArray(draw) && list.length ? list : list[0] ?? null;
  }

  /** The last drawing once more, with new marks, and for a diagram with what changes now. What changed before is part of how it stands. */
  #again(d) {
    const no = this.#last, was = this.#all.get(no), marks = Array.isArray(d.marks) ? d.marks : [], fresh = was?.kind === 'diagram' && Array.isArray(d.change) ? d.change : [];
    if (!was || !marks.length && !fresh.length) return [];
    const change = [...(was.change ?? []).map(c => ({...c, done: 1})), ...fresh].slice(0, CHANGES_KEPT), from = d.example ? {example: d.example} : d.source && !was.example ? {source: d.source} : {};
    const now = {...was, ...fresh.length ? from : {}, ...change.length ? {change} : {}}; this.#all.set(no, now);
    return [{...now, marks, still: 1, no}];
  }

  /** What was touched on drawing `no`, in words for the agent. Throws when it is not a part of a drawing that was shown. */
  words(no, parts, how) {
    const raw = this.#all.get(no); if (!raw) throw new Error('no such drawing');
    // only its parts matter here, not when they are said
    const at = o => ({...o, at: 0}), items = raw.items.map(q => ({...at(q), ...q.go ? {go: at(q.go)} : {}, ...q.spin ? {spin: at(q.spin)} : {}}));
    const links = raw.links?.map(at), change = raw.change?.map(c => ({...at(c), done: 1}));
    const D = drawing({...raw, items, ...links ? {links} : {}, ...change ? {change} : {}, marks: undefined, close: undefined}, [{at: 0, to: 1}], 0, 0), text = partWords(D, chosen(D, parts), how);
    this.#last = no;
    return text;
  }
}
