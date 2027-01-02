// A card of an issue (#3982): the facts AgentX read from GitHub or GitLab (src/voice/forge-card.ts), checked and put into the words that stand on it. One shape for
// both, so they look the same. Pure: no page, no canvas. card.js lays the result out.
export const CARD_ROWS = ['title', 'owner', 'progress', 'last'];
const WORDS = {
  en: {issue: 'Issue', open: 'Open', closed: 'Closed', owner: 'Owner', nobody: 'No one yet', progress: 'Checklist', none: 'No checklist', of: (a, b) => `${a} of ${b} done`, last: 'Last move', by: n => `Comment by ${n}`, change: 'Changed', more: n => `and ${n} more`},
  fr: {issue: 'Ticket', open: 'Ouvert', closed: 'Fermé', owner: 'Responsable', nobody: 'Personne', progress: 'Liste', none: 'Pas de liste', of: (a, b) => `${a} sur ${b} faits`, last: 'Dernière activité', by: n => `Commentaire de ${n}`, change: 'Modifié', more: n => `et ${n} de plus`},
  ar: {issue: 'مهمة', open: 'مفتوحة', closed: 'مغلقة', owner: 'المسؤول', nobody: 'لا أحد بعد', progress: 'القائمة', none: 'لا توجد قائمة', of: (a, b) => `أُنجز ${a} من ${b}`, last: 'آخر حركة', by: n => `تعليق من ${n}`, change: 'تعديل', more: n => `و ${n} آخرون`},
};
const LOCALE = {en: 'en-GB', fr: 'fr-FR', ar: 'ar-TN'};
const UNITS = [['year', 31536e6], ['month', 2592e6], ['week', 6048e5], ['day', 864e5], ['hour', 36e5], ['minute', 6e4]];
/** "2 hours ago", in the language of the answer. */
export function ago(ms, lang) {
  const say = new Intl.RelativeTimeFormat(LOCALE[lang], {numeric: 'always'}), [unit, size] = UNITS.find(([, s]) => ms >= s) || ['second', 0];
  return size ? say.format(-Math.floor(ms / size), unit) : new Intl.RelativeTimeFormat(LOCALE[lang], {numeric: 'auto'}).format(0, 'second');
}
const text = (v, max) => { if (typeof v !== 'string' || !v.trim()) throw new Error('a card without its text'); return v.replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, max); };
const count = v => { if (!Number.isInteger(v) || v < 0) throw new Error('a card with a wrong count'); return v; };
const time = v => { if (!Number.isFinite(v) || v <= 0) throw new Error('a card without its time'); return v; };
/** The words and figures of one card. */
export function cardFacts(c, lang) {
  if (!c || typeof c !== 'object') throw new Error('a card AgentX did not fill in');
  if (c.what !== 'issue' || !['github', 'gitlab'].includes(c.forge) || !['open', 'closed'].includes(c.state)) throw new Error('not a card of an issue');
  if (!/^https?:\/\/[^\s"'<>]+$/.test(c.url)) throw new Error('a card without its link');
  const l = Object.hasOwn(WORDS, lang) ? lang : 'en', w = WORDS[l], done = count(c.done), total = count(c.total), read = time(c.read), moved = time(c.moved?.at);
  if (done > total) throw new Error('a card with a wrong count');
  const who = (Array.isArray(c.owners) ? c.owners : []).map(n => text(n, 40));
  return {
    url: c.url, closed: c.state === 'closed' ? 1 : 0, state: w[c.state], title: text(c.title, 120),
    place: `${c.forge === 'github' ? 'GitHub' : 'GitLab'} · ${text(c.project, 80)} · ${w.issue} ${count(c.number)}`,
    share: total ? done / total : null,
    rows: {
      owner: [w.owner, who.length ? who.slice(0, 2).join(', ') + (who.length > 2 ? ' ' + w.more(who.length - 2) : '') : w.nobody],
      progress: [w.progress, total ? w.of(done, total) : w.none],
      last: [w.last, (c.moved.by ? w.by(text(c.moved.by, 40)) : w.change) + ' · ' + ago(Math.max(0, read - moved), l)],
    },
  };
}
