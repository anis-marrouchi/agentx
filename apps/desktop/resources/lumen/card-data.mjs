// A card (#4012): anything that holds a lot of information opens into more detail and can be turned over. deck.mjs shows every card, parts.mjs names its rows; a type of card only
// says here what stands on it: {state, mark, title, place, ref, front: rows, back: rows}, a row being {row, k: its name, v: its value, i: icon, kids: the rows one level down}.
// The types so far (#3982): an issue, a test, a pull or merge request, and what is being worked on in a project, from the facts AgentX read (src/voice/forge-card.ts). Pure: no page.
const WORDS = {
  en: {say: {more: 'More about', ask: 'Ask about', turn: 'Turn over', up: 'Overview', back: 'At a glance'}, project: 'Project', site: 'Site', kind: 'Kind', number: 'Number', title: 'Title', added: 'Lines added', removed: 'Lines removed', fileCount: 'Files', count3: {failed: 'Failed', running: 'Running', passed: 'Passed'}, waitOf: {blocked: 'Blocked', hold: 'On hold', review: 'In review'}, todo: ['Done', 'Left'],
    issue: 'Issue', open: 'Open', closed: 'Closed', owner: 'Owner', nobody: 'No one yet', progress: 'Checklist', none: 'No checklist', of: (a, b) => `${a} of ${b} done`, last: 'Last move', by: n => `Comment by ${n}`, test: 'Test', none_: 'No result yet', passed_: 'Passed', failed_: 'Failed', steps: 'Steps', count: n => `${n} ${n === 1 ? 'step' : 'steps'}`, nosteps: 'None written', tester: 'Tested by', given: n => `No one yet · given to ${n}`, proves: 'Proves', noissue: 'No issue named', change: 'Changed', waits: 'Waiting', nowaits: 'Nothing', idle: 'Nothing is being worked on now', issues: n => `${n} ${n === 1 ? 'issue' : 'issues'} being worked on now`, requests: (n, hub) => `${n} open ${hub ? 'pull' : 'merge'} ${n === 1 ? 'request' : 'requests'}`, wait: {blocked: n => `${n} blocked`, hold: n => `${n} on hold`, review: n => `${n} in review`}, more: n => `and ${n} more`,
    github: 'Pull request', gitlab: 'Merge request', draft: 'Draft', merged: 'Merged', changes: 'Changes', files: (n, over) => `${over ? 'Over ' : ''}${n} ${n === 1 ? 'file' : 'files'}`, lines: (a, b) => `lines: ${a} added, ${b} removed`, checks: 'Checks', passed: (a, b) => `${a} of ${b} passed`, failed: (a, b) => `${a} of ${b} failed`, norun: 'None has run', unknown: 'Not known', blocks: 'Blocked by',
    why: {none: 'Nothing', draft: 'Still a draft', conflicts: 'Conflicts with newer work', behind: 'Newer work must come in first', changes: 'Changes asked for', failed: 'A check that failed', running: 'Checks still running', review: 'A review', threads: 'Open remarks', rules: 'A rule of the project', unknown: 'Not known yet'}},
  fr: {say: {more: 'Plus sur', ask: 'Demander :', turn: 'Retourner', up: 'Aperçu', back: 'En bref'}, project: 'Projet', site: 'Site', kind: 'Type', number: 'Numéro', title: 'Titre', added: 'Lignes ajoutées', removed: 'Lignes retirées', fileCount: 'Fichiers', count3: {failed: 'En échec', running: 'En cours', passed: 'Réussis'}, waitOf: {blocked: 'Bloqués', hold: 'En pause', review: 'En relecture'}, todo: ['Faits', 'Restants'],
    issue: 'Ticket', open: 'Ouvert', closed: 'Fermé', owner: 'Responsable', nobody: 'Personne', progress: 'Liste', none: 'Pas de liste', of: (a, b) => `${a} sur ${b} faits`, last: 'Dernière activité', by: n => `Commentaire de ${n}`, test: 'Test', none_: 'Pas encore de résultat', passed_: 'Réussi', failed_: 'Échoué', steps: 'Étapes', count: n => `${n} ${n < 2 ? 'étape' : 'étapes'}`, nosteps: 'Aucune écrite', tester: 'Testé par', given: n => `Personne · confié à ${n}`, proves: 'Prouve', noissue: 'Aucun ticket indiqué', change: 'Modifié', waits: 'En attente', nowaits: 'Rien', idle: 'Aucun travail en cours', issues: n => `${n} ${n === 1 ? 'ticket' : 'tickets'} en cours`, requests: (n, hub) => `${n} ${hub ? 'pull' : 'merge'} ${n === 1 ? 'request ouverte' : 'requests ouvertes'}`, wait: {blocked: n => `${n} ${n === 1 ? 'bloqué' : 'bloqués'}`, hold: n => `${n} en pause`, review: n => `${n} en relecture`}, more: n => `et ${n} de plus`,
    github: 'Pull request', gitlab: 'Merge request', draft: 'Brouillon', merged: 'Fusionné', changes: 'Contenu', files: (n, over) => `${over ? 'Plus de ' : ''}${n} ${n < 2 ? 'fichier' : 'fichiers'}`, lines: (a, b) => `lignes : ${a} ajoutées, ${b} retirées`, checks: 'Contrôles', passed: (a, b) => `${a} sur ${b} réussis`, failed: (a, b) => `${a} sur ${b} en échec`, norun: 'Aucun lancé', unknown: 'Inconnu', blocks: 'Bloqué par',
    why: {none: 'Rien', draft: 'Encore un brouillon', conflicts: 'Conflits avec un travail plus récent', behind: 'Un travail plus récent à intégrer', changes: 'Modifications demandées', failed: 'Un contrôle en échec', running: 'Contrôles en cours', review: 'Une relecture', threads: 'Remarques ouvertes', rules: 'Une règle du projet', unknown: 'Pas encore connu'}},
  ar: {say: {more: 'المزيد عن', ask: 'اسأل عن', turn: 'اقلب البطاقة', up: 'نظرة عامة', back: 'لمحة سريعة'}, project: 'المشروع', site: 'الموقع', kind: 'النوع', number: 'الرقم', title: 'العنوان', added: 'أسطر مضافة', removed: 'أسطر محذوفة', fileCount: 'الملفات', count3: {failed: 'فاشلة', running: 'جارية', passed: 'ناجحة'}, waitOf: {blocked: 'متوقفة', hold: 'مؤجلة', review: 'قيد المراجعة'}, todo: ['أُنجز', 'بقي'],
    issue: 'مهمة', open: 'مفتوحة', closed: 'مغلقة', owner: 'المسؤول', nobody: 'لا أحد بعد', progress: 'القائمة', none: 'لا توجد قائمة', of: (a, b) => `أُنجز ${a} من ${b}`, last: 'آخر حركة', by: n => `تعليق من ${n}`, test: 'اختبار', none_: 'لا نتيجة بعد', passed_: 'ناجح', failed_: 'فاشل', steps: 'الخطوات', count: n => `عدد الخطوات: ${n}`, nosteps: 'لم تُكتب', tester: 'المختبِر', given: n => `لا أحد بعد · أُسند إلى ${n}`, proves: 'يثبت', noissue: 'لم تُذكر مهمة', change: 'تعديل', waits: 'في الانتظار', nowaits: 'لا شيء', idle: 'لا عمل جار الآن', issues: n => `المهام الجارية الآن: ${n}`, requests: n => `طلبات الدمج المفتوحة: ${n}`, wait: {blocked: n => `متوقفة: ${n}`, hold: n => `مؤجلة: ${n}`, review: n => `قيد المراجعة: ${n}`}, more: n => `و ${n} آخرون`,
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
const row = (row, k, v, more) => ({row, k, v: String(v), ...more});
/** The rows one level down. Without any, the row does not open. */
const kids = list => { const on = list.filter(Boolean); return on.length ? {kids: on} : {}; };
/** Every row gets its id: its own, or the one above it with its place. */
const numbered = (rows, id) => rows.map((r, i) => { const mine = r.id ?? id?.(i) ?? r.row; return {...r, id: mine, ...r.kids ? {kids: numbered(r.kids, k => `${mine}.${k}`)} : {}}; });
const card = (c, say, back) => ({...c, say, front: numbered(c.front), back: numbered(back.map(([k, v]) => ({k, v: String(v)})), i => `back.${i}`)});
/** What stands on one card, in the language of the answer. */
export function cardFacts(c, lang) {
  if (!c || typeof c !== 'object') throw new Error('a card AgentX did not fill in');
  if (c.what === 'list') return listFacts(c, lang);
  if (!Object.hasOwn(STATES, c.what) || !['github', 'gitlab'].includes(c.forge) || !STATES[c.what].includes(c.what === 'test' ? c.result : c.state)) throw new Error('not a card of an issue, a test or a request');
  if (!/^https?:\/\/[^\s"'<>]+$/.test(c.url)) throw new Error('a card without its link');
  const l = Object.hasOwn(WORDS, lang) ? lang : 'en', words = WORDS[l], w = c.what === 'change' ? {...words, ...words.request} : words, read = time(c.read), since = at => ago(Math.max(0, read - time(at)), l), change = c.what === 'change', test = c.what === 'test';
  const site = c.forge === 'github' ? 'GitHub' : 'GitLab', project = text(c.project, 80), kind = change ? w[c.forge] : test ? w.test : w.issue, number = (change && c.forge === 'gitlab' ? '!' : '#') + count(c.number);
  return card({
    url: c.url, mark: test ? {passed: 'success', failed: 'failure', none: 'open'}[c.result] : c.state === 'merged' ? 'merged' : c.state === 'closed' ? change ? 'closed' : 'success' : 'open',
    state: test ? w[c.result + '_'] : w[c.state], title: text(c.title, 120), ref: number, place: `${site} · ${project} · ${kind} ${number}`,
    front: (change ? changeRows : test ? testRows : issueRows)(c, w, since),
  }, w.say, [[w.project, project], [w.kind, kind], [w.number, number], [w.site, site]]);
}
const names = c => (Array.isArray(c.owners) ? c.owners : []).map(n => text(n, 40));
const people = (c, w) => { const who = names(c); return who.slice(0, 2).join(', ') + (who.length > 2 ? ' ' + w.more(who.length - 2) : ''); };
/** What is being worked on in a project: how many, the three that moved last with whose they are, and apart from them what waits. */
function listFacts(c, lang) {
  if (!['github', 'gitlab'].includes(c.forge) || !['issues', 'requests'].includes(c.of) || !Array.isArray(c.items)) throw new Error('not a list of work');
  if (!/^https?:\/\/[^\s"'<>]+$/.test(c.url)) throw new Error('a card without its link');
  const l = Object.hasOwn(WORDS, lang) ? lang : 'en', w = WORDS[l], hub = c.forge === 'github', plus = (n, over) => over ? n + '+' : n, n = count(c.working);
  const wait = Object.keys(w.wait).map(k => [k, count(c.waits?.[k])]).filter(([, v]) => v), all = wait.reduce((s, [, v]) => s + v, 0), site = hub ? 'GitHub' : 'GitLab', project = text(c.project, 80);
  time(c.read);
  return card({
    url: c.url, mark: '', state: site, title: n ? w[c.of](plus(n, c.over), hub) : w.idle, ref: project, place: `${site} · ${project}`,
    front: [
      ...c.items.slice(0, 3).map((i, at) => { const ref = text(i.ref, 60), title = text(i.title, 120), who = i.by ? text(i.by, 40) : w.nobody; return {...row('work', `${ref} · ${title}`, who, {alias: ref}), id: 'work' + at, ...kids([{k: w.title, v: title}, {k: w.number, v: ref}, {k: w.owner, v: who}])}; }),
      row('waits', w.waits, all ? plus(all, c.waitsOver) + ' · ' + wait.map(([k, v]) => w.wait[k](v)).join(l === 'ar' ? '، ' : ', ') : w.nowaits, kids(wait.map(([k, v]) => ({k: w.waitOf[k], v: String(v)})))),
    ],
  }, w.say, [[w.project, project], [w.site, site]]);
}
const ticked = (w, done, all) => done ? kids([{k: w.todo[0], v: String(done)}, all > done && {k: w.todo[1], v: String(all - done)}]) : {};
function testRows(c, w, since) {
  const done = count(c.done), all = count(c.steps), who = people(c, w), p = c.proves;
  if (done > all) throw new Error('a card with a wrong count');
  return [
    // many testers tick no step, so without a tick the card says how many there are and not "0 done"
    row('steps', w.steps, !all ? w.nosteps : done ? w.of(done, all) : w.count(all), ticked(w, done, all)),
    row('tester', w.tester, c.result === 'none' ? (who ? w.given(who) : w.nobody) : c.tested ? (c.tested.by ? text(c.tested.by, 40) + ' · ' : '') + since(c.tested.at) : w.unknown),
    row('proves', w.proves, p ? '#' + count(p.number) + (p.title ? ' · ' + text(p.title, 120) : '') : w.noissue),
  ];
}
function issueRows(c, w, since) {
  const done = count(c.done), total = count(c.total), last = since(c.moved?.at), who = names(c);
  if (done > total) throw new Error('a card with a wrong count');
  return [
    row('owner', w.owner, people(c, w) || w.nobody, who.length > 2 ? kids(who.map(n => ({k: n, v: ''}))) : {}),
    row('progress', w.progress, total ? w.of(done, total) : w.none, ticked(w, done, total)),
    row('last', w.last, (c.moved.by ? w.by(text(c.moved.by, 40)) : w.change) + ' · ' + last),
  ];
}
function changeRows(c, w, since) {
  const files = c.files == null ? w.unknown : w.files(count(c.files), c.over), lines = c.added == null ? '' : ' · ' + w.lines(count(c.added), count(c.removed));
  const k = c.checks && {failed: count(c.checks.failed), running: count(c.checks.running), passed: count(c.checks.passed)}, all = k ? k.passed + k.failed + k.running : 0;
  if (!Object.hasOwn(w.why, c.blocks?.why)) throw new Error('a card without what blocks it');
  const by = c.blocks.by ? ' · ' + text(c.blocks.by, 40) : '', icon = {failed: 'failure', running: 'open', passed: 'success'};
  const changes = row('changes', w.changes, files + lines, c.added == null ? {} : kids([c.files != null && {k: w.fileCount, v: c.files + (c.over ? '+' : '')}, {k: w.added, v: '+' + c.added}, {k: w.removed, v: '−' + c.removed}]));
  const checks = row('checks', w.checks, !k ? w.unknown : !all ? w.norun : k.failed ? w.failed(k.failed, all) : w.passed(k.passed, all), {...k?.failed ? {i: 'failure'} : {}, ...kids(Object.entries(k ?? {}).map(([s, n]) => n && {k: w.count3[s], v: String(n), i: icon[s]}))});
  // once it is merged or closed nothing blocks it: the row says when that was, and who did it
  const blocks = c.ended ? row('blocks', w[c.state], (c.ended.by ? text(c.ended.by, 40) + ' · ' : '') + since(c.ended.at)) : row('blocks', w.blocks, w.why[c.blocks.why] + by);
  return k?.failed ? [checks, changes, blocks] : [changes, checks, blocks];
}
