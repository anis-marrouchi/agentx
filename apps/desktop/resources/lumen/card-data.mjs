// A card of an issue, of a test, of a pull or merge request, or of what is being worked on in a project (#3982): the facts AgentX read from GitHub or GitLab (src/voice/forge-card.ts), checked and put into the words that stand on it. One shape for
// both, so they look the same. Pure: no page, no canvas. card.js lays the result out.
const WORDS = {
  en: {issue: 'Issue', open: 'Open', closed: 'Closed', owner: 'Owner', nobody: 'No one yet', progress: 'Checklist', none: 'No checklist', of: (a, b) => `${a} of ${b} done`, last: 'Last move', by: n => `Comment by ${n}`, test: 'Test', none_: 'No result yet', passed_: 'Passed', failed_: 'Failed', steps: 'Steps', count: n => `${n} ${n === 1 ? 'step' : 'steps'}`, nosteps: 'None written', tester: 'Tested by', given: n => `No one yet · given to ${n}`, proves: 'Proves', noissue: 'No issue named', change: 'Changed', waits: 'Waiting', nowaits: 'Nothing', idle: 'Nothing is being worked on now', issues: n => `${n} ${n === 1 ? 'issue' : 'issues'} being worked on now`, requests: (n, hub) => `${n} open ${hub ? 'pull' : 'merge'} ${n === 1 ? 'request' : 'requests'}`, wait: {blocked: n => `${n} blocked`, hold: n => `${n} on hold`, review: n => `${n} in review`}, more: n => `and ${n} more`,
    github: 'Pull request', gitlab: 'Merge request', draft: 'Draft', merged: 'Merged', changes: 'Changes', files: (n, over) => `${over ? 'Over ' : ''}${n} ${n === 1 ? 'file' : 'files'}`, lines: (a, b) => `lines: ${a} added, ${b} removed`, checks: 'Checks', passed: (a, b) => `${a} of ${b} passed`, failed: (a, b) => `${a} of ${b} failed`, norun: 'None has run', unknown: 'Not known', blocks: 'Blocked by',
    why: {none: 'Nothing', draft: 'Still a draft', conflicts: 'Conflicts with newer work', behind: 'Newer work must come in first', changes: 'Changes asked for', failed: 'A check that failed', running: 'Checks still running', review: 'A review', threads: 'Open remarks', rules: 'A rule of the project', unknown: 'Not known yet'}},
  fr: {issue: 'Ticket', open: 'Ouvert', closed: 'Fermé', owner: 'Responsable', nobody: 'Personne', progress: 'Liste', none: 'Pas de liste', of: (a, b) => `${a} sur ${b} faits`, last: 'Dernière activité', by: n => `Commentaire de ${n}`, test: 'Test', none_: 'Pas encore de résultat', passed_: 'Réussi', failed_: 'Échoué', steps: 'Étapes', count: n => `${n} ${n < 2 ? 'étape' : 'étapes'}`, nosteps: 'Aucune écrite', tester: 'Testé par', given: n => `Personne · confié à ${n}`, proves: 'Prouve', noissue: 'Aucun ticket indiqué', change: 'Modifié', waits: 'En attente', nowaits: 'Rien', idle: 'Aucun travail en cours', issues: n => `${n} ${n === 1 ? 'ticket' : 'tickets'} en cours`, requests: (n, hub) => `${n} ${hub ? 'pull' : 'merge'} ${n === 1 ? 'request ouverte' : 'requests ouvertes'}`, wait: {blocked: n => `${n} ${n === 1 ? 'bloqué' : 'bloqués'}`, hold: n => `${n} en pause`, review: n => `${n} en relecture`}, more: n => `et ${n} de plus`,
    github: 'Pull request', gitlab: 'Merge request', draft: 'Brouillon', merged: 'Fusionné', changes: 'Contenu', files: (n, over) => `${over ? 'Plus de ' : ''}${n} ${n < 2 ? 'fichier' : 'fichiers'}`, lines: (a, b) => `lignes : ${a} ajoutées, ${b} retirées`, checks: 'Contrôles', passed: (a, b) => `${a} sur ${b} réussis`, failed: (a, b) => `${a} sur ${b} en échec`, norun: 'Aucun lancé', unknown: 'Inconnu', blocks: 'Bloqué par',
    why: {none: 'Rien', draft: 'Encore un brouillon', conflicts: 'Conflits avec un travail plus récent', behind: 'Un travail plus récent à intégrer', changes: 'Modifications demandées', failed: 'Un contrôle en échec', running: 'Contrôles en cours', review: 'Une relecture', threads: 'Remarques ouvertes', rules: 'Une règle du projet', unknown: 'Pas encore connu'}},
  ar: {issue: 'مهمة', open: 'مفتوحة', closed: 'مغلقة', owner: 'المسؤول', nobody: 'لا أحد بعد', progress: 'القائمة', none: 'لا توجد قائمة', of: (a, b) => `أُنجز ${a} من ${b}`, last: 'آخر حركة', by: n => `تعليق من ${n}`, test: 'اختبار', none_: 'لا نتيجة بعد', passed_: 'ناجح', failed_: 'فاشل', steps: 'الخطوات', count: n => `عدد الخطوات: ${n}`, nosteps: 'لم تُكتب', tester: 'المختبِر', given: n => `لا أحد بعد · أُسند إلى ${n}`, proves: 'يثبت', noissue: 'لم تُذكر مهمة', change: 'تعديل', waits: 'في الانتظار', nowaits: 'لا شيء', idle: 'لا عمل جار الآن', issues: n => `المهام الجارية الآن: ${n}`, requests: n => `طلبات الدمج المفتوحة: ${n}`, wait: {blocked: n => `متوقفة: ${n}`, hold: n => `مؤجلة: ${n}`, review: n => `قيد المراجعة: ${n}`}, more: n => `و ${n} آخرون`,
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
const STATES = {issue: ['open', 'closed'], test: ['passed', 'failed', 'none'], change: ['open', 'draft', 'merged', 'closed']};
/** The words and figures of one card: its rows from top to bottom, and the row with a bar. */
export function cardFacts(c, lang) {
  if (!c || typeof c !== 'object') throw new Error('a card AgentX did not fill in');
  if (c.what === 'list') return listFacts(c, lang);
  if (!Object.hasOwn(STATES, c.what) || !['github', 'gitlab'].includes(c.forge) || !STATES[c.what].includes(c.what === 'test' ? c.result : c.state)) throw new Error('not a card of an issue, a test or a request');
  if (!/^https?:\/\/[^\s"'<>]+$/.test(c.url)) throw new Error('a card without its link');
  const l = Object.hasOwn(WORDS, lang) ? lang : 'en', words = WORDS[l], w = c.what === 'change' ? {...words, ...words.request} : words, read = time(c.read), since = at => ago(Math.max(0, read - time(at)), l), change = c.what === 'change', test = c.what === 'test';
  return {
    url: c.url, mark: test ? {passed: 'tick', failed: 'cross', none: 'ring'}[c.result] : c.state === 'merged' || (c.state === 'closed' && !change) ? 'tick' : c.state === 'closed' ? 'cross' : 'ring', state: test ? w[c.result + '_'] : w[c.state], title: text(c.title, 120),
    place: `${c.forge === 'github' ? 'GitHub' : 'GitLab'} · ${text(c.project, 80)} · ${change ? w[c.forge] : test ? w.test : w.issue} ${count(c.number)}`,
    ...(change ? changeRows(c, w, since) : test ? testRows(c, w, since) : issueRows(c, w, since)),
  };
}
const people = (c, w) => { const who = (Array.isArray(c.owners) ? c.owners : []).map(n => text(n, 40)); return who.slice(0, 2).join(', ') + (who.length > 2 ? ' ' + w.more(who.length - 2) : ''); };
// one row holds about this much; a longer title ends in dots
const short = t => t.length > 44 ? t.slice(0, 43).trimEnd() + '…' : t;
/** What is being worked on in a project: how many, the three that moved last with whose they are, and apart from them what waits. */
function listFacts(c, lang) {
  if (!['github', 'gitlab'].includes(c.forge) || !['issues', 'requests'].includes(c.of) || !Array.isArray(c.items)) throw new Error('not a list of work');
  if (!/^https?:\/\/[^\s"'<>]+$/.test(c.url)) throw new Error('a card without its link');
  const l = Object.hasOwn(WORDS, lang) ? lang : 'en', w = WORDS[l], hub = c.forge === 'github', plus = (n, over) => over ? n + '+' : n, n = count(c.working);
  const wait = Object.keys(w.wait).map(k => [k, count(c.waits?.[k])]).filter(([, v]) => v), all = wait.reduce((s, [, v]) => s + v, 0);
  time(c.read);
  return {
    url: c.url, title: n ? w[c.of](plus(n, c.over), hub) : w.idle, place: `${hub ? 'GitHub' : 'GitLab'} · ${text(c.project, 80)}`,
    bar: '', share: null,
    work: c.items.slice(0, 3).map(i => [i.by ? text(i.by, 40) : w.nobody, short(text(i.ref, 60) + ' · ' + text(i.title, 120))]),
    rows: {work: [], waits: [w.waits, all ? plus(all, c.waitsOver) + ' · ' + wait.map(([k, v]) => w.wait[k](v)).join(l === 'ar' ? '، ' : ', ') : w.nowaits]},
  };
}
function testRows(c, w, since) {
  const done = count(c.done), all = count(c.steps), who = people(c, w), p = c.proves;
  if (done > all) throw new Error('a card with a wrong count');
  return {
    bar: 'steps', share: done ? done / all : null,
    rows: {
      // many testers tick no step, so without a tick the card says how many there are and not "0 done"
      steps: [w.steps, !all ? w.nosteps : done ? w.of(done, all) : w.count(all)],
      tester: [w.tester, c.result === 'none' ? (who ? w.given(who) : w.nobody) : c.tested ? (c.tested.by ? text(c.tested.by, 40) + ' · ' : '') + since(c.tested.at) : w.unknown],
      proves: [w.proves, p ? '#' + count(p.number) + (p.title ? ' · ' + short(text(p.title, 120)) : '') : w.noissue],
    },
  };
}
function issueRows(c, w, since) {
  const done = count(c.done), total = count(c.total), last = since(c.moved?.at);
  if (done > total) throw new Error('a card with a wrong count');
  const who = people(c, w);
  return {
    bar: 'progress', share: total ? done / total : null,
    rows: {
      owner: [w.owner, who || w.nobody],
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
