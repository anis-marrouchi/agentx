// A card of an issue, or of a pull or merge request (#3982): the facts AgentX read from GitHub or GitLab (src/voice/forge-card.ts), checked and put into the words that stand on it. One shape for
// both, so they look the same. Pure: no page, no canvas. card.js lays the result out.
const WORDS = {
  en: {issue: 'Issue', open: 'Open', closed: 'Closed', owner: 'Owner', nobody: 'No one yet', progress: 'Checklist', none: 'No checklist', of: (a, b) => `${a} of ${b} done`, last: 'Last move', by: n => `Comment by ${n}`, change: 'Changed', more: n => `and ${n} more`,
    github: 'Pull request', gitlab: 'Merge request', draft: 'Draft', merged: 'Merged', changes: 'Changes', files: (n, over) => `${over ? 'Over ' : ''}${n} ${n === 1 ? 'file' : 'files'}`, lines: (a, b) => `lines: ${a} added, ${b} removed`, checks: 'Checks', passed: (a, b) => `${a} of ${b} passed`, failed: (a, b) => `${a} of ${b} failed`, norun: 'None has run', unknown: 'Not known', blocks: 'Blocked by',
    why: {none: 'Nothing', draft: 'Still a draft', conflicts: 'Conflicts with newer work', behind: 'Newer work must come in first', changes: 'Changes asked for', failed: 'A check that failed', running: 'Checks still running', review: 'A review', threads: 'Open remarks', rules: 'A rule of the project', unknown: 'Not known yet'}},
  fr: {issue: 'Ticket', open: 'Ouvert', closed: 'Fermé', owner: 'Responsable', nobody: 'Personne', progress: 'Liste', none: 'Pas de liste', of: (a, b) => `${a} sur ${b} faits`, last: 'Dernière activité', by: n => `Commentaire de ${n}`, change: 'Modifié', more: n => `et ${n} de plus`,
    github: 'Pull request', gitlab: 'Merge request', draft: 'Brouillon', merged: 'Fusionné', changes: 'Contenu', files: (n, over) => `${over ? 'Plus de ' : ''}${n} ${n < 2 ? 'fichier' : 'fichiers'}`, lines: (a, b) => `lignes : ${a} ajoutées, ${b} retirées`, checks: 'Contrôles', passed: (a, b) => `${a} sur ${b} réussis`, failed: (a, b) => `${a} sur ${b} en échec`, norun: 'Aucun lancé', unknown: 'Inconnu', blocks: 'Bloqué par',
    why: {none: 'Rien', draft: 'Encore un brouillon', conflicts: 'Conflits avec un travail plus récent', behind: 'Un travail plus récent à intégrer', changes: 'Modifications demandées', failed: 'Un contrôle en échec', running: 'Contrôles en cours', review: 'Une relecture', threads: 'Remarques ouvertes', rules: 'Une règle du projet', unknown: 'Pas encore connu'}},
  ar: {issue: 'مهمة', open: 'مفتوحة', closed: 'مغلقة', owner: 'المسؤول', nobody: 'لا أحد بعد', progress: 'القائمة', none: 'لا توجد قائمة', of: (a, b) => `أُنجز ${a} من ${b}`, last: 'آخر حركة', by: n => `تعليق من ${n}`, change: 'تعديل', more: n => `و ${n} آخرون`,
    request: {open: 'مفتوح', closed: 'مغلق'}, github: 'طلب دمج', gitlab: 'طلب دمج', draft: 'مسودة', merged: 'مدموج', changes: 'التغييرات', files: (n, over) => `الملفات: ${over ? 'أكثر من ' : ''}${n}`, lines: (a, b) => `أسطر مضافة: ${a}، محذوفة: ${b}`, checks: 'الفحوص', passed: (a, b) => `نجح ${a} من ${b}`, failed: (a, b) => `فشل ${a} من ${b}`, norun: 'لم يبدأ أي فحص', unknown: 'غير معروف', blocks: 'ما يمنع الدمج',
    why: {none: 'لا شيء', draft: 'ما زال مسودة', conflicts: 'تعارض مع عمل أحدث', behind: 'يجب إدخال عمل أحدث أولا', changes: 'تعديلات مطلوبة', failed: 'فحص فاشل', running: 'فحوص جارية', review: 'مراجعة', threads: 'ملاحظات مفتوحة', rules: 'قاعدة في المشروع', unknown: 'غير معروف بعد'}},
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
const STATES = {issue: ['open', 'closed'], change: ['open', 'draft', 'merged', 'closed']};
/** The words and figures of one card: its rows from top to bottom, and the row with a bar. */
export function cardFacts(c, lang) {
  if (!c || typeof c !== 'object') throw new Error('a card AgentX did not fill in');
  if (!Object.hasOwn(STATES, c.what) || !['github', 'gitlab'].includes(c.forge) || !STATES[c.what].includes(c.state)) throw new Error('not a card of an issue or a request');
  if (!/^https?:\/\/[^\s"'<>]+$/.test(c.url)) throw new Error('a card without its link');
  const l = Object.hasOwn(WORDS, lang) ? lang : 'en', words = WORDS[l], w = c.what === 'change' ? {...words, ...words.request} : words, read = time(c.read), since = at => ago(Math.max(0, read - time(at)), l), change = c.what === 'change';
  return {
    url: c.url, mark: c.state === 'merged' || (c.state === 'closed' && !change) ? 'tick' : c.state === 'closed' ? 'cross' : 'ring', state: w[c.state], title: text(c.title, 120),
    place: `${c.forge === 'github' ? 'GitHub' : 'GitLab'} · ${text(c.project, 80)} · ${change ? w[c.forge] : w.issue} ${count(c.number)}`,
    ...(change ? changeRows(c, w, since) : issueRows(c, w, since)),
  };
}
function issueRows(c, w, since) {
  const done = count(c.done), total = count(c.total), last = since(c.moved?.at);
  if (done > total) throw new Error('a card with a wrong count');
  const who = (Array.isArray(c.owners) ? c.owners : []).map(n => text(n, 40));
  return {
    bar: 'progress', share: total ? done / total : null,
    rows: {
      owner: [w.owner, who.length ? who.slice(0, 2).join(', ') + (who.length > 2 ? ' ' + w.more(who.length - 2) : '') : w.nobody],
      progress: [w.progress, total ? w.of(done, total) : w.none],
      last: [w.last, (c.moved.by ? w.by(text(c.moved.by, 40)) : w.change) + ' · ' + last],
    },
  };
}
function changeRows(c, w, since) {
  const files = c.files == null ? w.unknown : w.files(count(c.files), c.over), lines = c.added == null ? '' : ' · ' + w.lines(count(c.added), count(c.removed));
  const k = c.checks && {passed: count(c.checks.passed), failed: count(c.checks.failed), running: count(c.checks.running)}, all = k ? k.passed + k.failed + k.running : 0;
  if (!Object.hasOwn(w.why, c.blocks?.why)) throw new Error('a card without what blocks it');
  const by = c.blocks.by ? ' · ' + text(c.blocks.by, 40) : '';
  return {
    bar: 'checks', share: all && !k.failed ? k.passed / all : null,
    rows: {
      changes: [w.changes, files + lines],
      checks: [w.checks, !k ? w.unknown : !all ? w.norun : k.failed ? w.failed(k.failed, all) : w.passed(k.passed, all)],
      // once it is merged or closed nothing blocks it: the row says when that was, and who did it
      blocks: c.ended ? [w[c.state], (c.ended.by ? text(c.ended.by, 40) + ' · ' : '') + since(c.ended.at)] : [w.blocks, w.why[c.blocks.why] + by],
    },
  };
}
