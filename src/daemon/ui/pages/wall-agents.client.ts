// --- The Agents manager in the Hub, browser side (#2144) ---
//
// Spliced into WALL_PAGE_SCRIPT's closure, so it uses that script's S, $,
// esc(), act(), getJson(), agmRender(), agentStats() and the Needs you list
// (decAll(), wall-decide.client.ts), Settings' ST_ENGINES, and the
// markup and call plans of wall-agents.ts (agm*).
//
// #page=agents. Anyone sees each agent's status; the owner (the page has
// window.AX_WALL_SETTINGS, wall.ts) also gets New agent, and per agent
// Edit and Pause or Resume, with Test drive and Remove in its "…" menu.
// The form opens in a right Sheet; Remove asks in an alert dialog, and a
// busy agent (the server's 409) is paused and removed once idle. After a
// create the page waits for the restart and for /api/live to report the
// agent, then opens its Test drive. Its saved settings come from GET
// /api/admin/state, read only for the owner; holds and roles come from the
// org view the Hub already reads (S.org).
//
// A field in use is not repainted over (agmTyping), and what is typed is
// kept in AGM.form, so the Hub's refresh does not lose it.

export const WALL_AGENTS_SCRIPT = String.raw`
  var AGM = { state: null, at: 0, loading: false, error: '', open: '', form: {}, note: '', errors: {}, folds: {}, enter: false, flash: '', menu: '', ask: null, removeIdle: {}, test: '', td: null, draft: '', restart: '', waitFor: '', saved: null, force: false, pick: false, pickAt: -1 };
  var AGM_HELLO = 'Say hello in one line.';
  function agmOwner() { return !!window.AX_WALL_SETTINGS; }
  /** Which agent this machine's Slack and Discord bots answer as now. */
  function agmBound() {
    var st = AGM.state || {};
    return { slack: (st.slack && st.slack.agentBinding) || '', discord: (st.discord && st.discord.agentBinding) || '' };
  }
  /** An agent saved on this machine, from GET /api/admin/state. */
  function agmSaved(id) { return ((AGM.state && AGM.state.agents) || []).find(function (a) { return a.id === id; }) || null; }
  /** Its node in the org view: status (paused, waiting), title. */
  function agmOrgNode(id) {
    var found = null;
    function walk(list) { (list || []).forEach(function (n) { if (n.id === id) found = n; walk(n.reports); }); }
    if (S.org && !S.org.error) { walk(S.org.roots); walk(S.org.outside); }
    return found || {};
  }
  function agmMember(id) {
    return ((S.org && S.org.setup && S.org.setup.members) || []).find(function (m) { return m.ref === 'agent:' + id; }) || null;
  }
  function agmRole(id) { var m = agmMember(id); return (m && (m.title || m.role)) || agmOrgNode(id).title || ''; }
  function agmHold(id) { var s = agmOrgNode(id).status; return s === 'paused' || s === 'waiting' ? s : ''; }
  /** What waits on the owner from this agent: its Needs you cards, or its posts waiting on the owner. */
  function agmNeeds(a) {
    var cards = (typeof decAll === 'function' ? decAll() : []).filter(function (o) { return o.agent === a.id && !o.snoozed; }).length;
    return Math.max(cards, (a.stats && a.stats.owner) || 0);
  }
  function agmStatusOf(a) {
    return agmStatus({ running: a.running || 0, needs: agmNeeds(a), hold: agmHold(a.id), started: (a.nodes || []).length > 0 });
  }
  /** The live agents, and for the owner each saved agent no machine reports yet. */
  function agmMerge(list) {
    if (!AGM.state) return list;
    var seen = {};
    list.forEach(function (a) { seen[a.id] = true; });
    var stats = {};
    agentStats().forEach(function (s) { stats[s.id] = s; });
    (AGM.state.agents || []).forEach(function (s) {
      if (!seen[s.id]) list.push({ id: s.id, name: s.name || s.id, nodes: [], running: 0, errors: 0, lastActive: 0, tier: s.tier, model: s.model, stats: stats[s.id] });
    });
    return list;
  }
  /** Its display name (W5): the saved one, else the one the machines report. */
  /** An agent's settings address (the row's "…" › Settings): its Hub
   *  Settings page when this machine runs it, else the classic page, as
   *  agentPageLink (wall-settings.client.ts) chooses. */
  function agentPageHref(id) {
    var here = false;
    function walk(list) { (list || []).forEach(function (n) { if (n.id === id) here = true; walk(n.reports); }); }
    if (ST && S.org) { walk(S.org.roots); walk(S.org.outside); }
    return here ? stHref('agents', id) : '/admin/agents/' + encodeURIComponent(id);
  }
  function agmName(id) { var s = agmSaved(id); return (s && s.name) || nameOf(id) || id; }
  /** A repaint this page asked for itself: it draws over the open Sheet or dialog. */
  function agmRender() { AGM.force = true; try { render(); } finally { AGM.force = false; } }
  function agmFolders() { return (AGM.state && AGM.state.folders) || { base: '', home: '' }; }
  /** The top: New agent and the restart line; the Sheet and the Remove dialog float over the page. */
  function agmTop() {
    var top = agmHeadHtml(agmOwner(), AGM.flash, AGM.restart, AGM.error, AGM.waitFor ? agmName(AGM.waitFor) : '');
    if (AGM.open) {
      top += agmFormHtml(AGM.form, AGM.open === 'new' ? 'new' : 'edit', ST_ENGINES,
        { note: AGM.note, bound: agmBound(), errors: AGM.errors, open: AGM.folds, base: agmFolders().base, home: agmFolders().home, enter: AGM.enter });
      AGM.enter = false; AGM.pick = false;
    }
    if (AGM.ask) top += agmRemoveHtml(AGM.ask);
    return top;
  }
  /** A field in use, or the Sheet or the Remove dialog open: the Hub's refresh does not repaint over it. */
  function agmTyping() {
    if (AGM.force) return false;
    var el = document.activeElement;
    return !!(el && el.id && /^agm-/.test(el.id)) || !!AGM.open || !!AGM.ask;
  }
  /** After a create: once /api/live reports the agent on a machine, its Test drive opens with a first message ready. */
  function agmWatchStart() {
    if (!AGM.waitFor) return false;
    var a = agmMerge(allAgents()).find(function (x) { return x.id === AGM.waitFor; });
    if (!a || !(a.nodes || []).length) return false;
    AGM.test = a.id; AGM.td = null; AGM.draft = AGM_HELLO;
    AGM.flash = agmName(a.id) + ' started. Send the message below to test it.';
    AGM.waitFor = ''; AGM.restart = '';
    return true;
  }
  /** After the restart is asked: reads /api/live at once, then every 5 s for
   *  up to 5 minutes, until the new agent runs (the live stream repaints only
   *  the side tree on this page). */
  function agmPollStart(left) {
    if (!AGM.waitFor || S.page !== 'agents') return;
    getJson('/api/live?quick=1').then(function (d) {
      S.live = d;
      if (agmWatchStart()) { agmRender(); return; }
      if (left > 0) { setTimeout(function () { agmPollStart(left - 1); }, 5000); return; }
      agmSay(agmName(AGM.waitFor) + ' has not started after 5 minutes. The daemon log says why: Settings › Diagnostics.');
    }).catch(function (e) {
      if (left > 0) setTimeout(function () { agmPollStart(left - 1); }, 5000);
      else agmSay('Could not read which agents run: ' + (e.message || e) + '.');
    });
  }
  /** Agents the owner chose to remove once idle: removed when none of their tasks runs. */
  function agmWatchIdle() {
    Object.keys(AGM.removeIdle).forEach(function (id) {
      var a = agmMerge(allAgents()).find(function (x) { return x.id === id; });
      if (a && (a.running || 0) > 0) return;
      delete AGM.removeIdle[id];
      agmRemove(id, false);
    });
  }
  async function agmLoad() {
    if (!agmOwner() || AGM.loading) return;
    AGM.loading = true;
    try { AGM.state = await getJson('/api/admin/state'); AGM.error = ''; }
    catch (e) { AGM.error = 'Could not read the agents\' settings: ' + (e.message || e) + '.'; }
    AGM.loading = false; AGM.at = Date.now();
    render();
  }
  /** Called from agmRender() on the Agents page: reads the settings at most every 30 s. */
  function agmEnsure() {
    if (!agmOwner()) return;
    agmWatchStart(); agmWatchIdle();
    if (!AGM.loading && Date.now() - AGM.at > 30000) agmLoad();
  }
  function agmSay(text) { AGM.flash = text; var el = $('agm-n'); if (el) el.textContent = text; }
  function agmFormNote(text) { AGM.note = text; var el = $('agm-n-form'); if (el) el.textContent = text; }
  /** The Sheet again with each field's error under it; focus on the first wrong field. */
  function agmShowErrors(errors, note) {
    AGM.errors = errors || {};
    var n = Object.keys(AGM.errors).length;
    // Each error shows under its field; the note under the buttons only counts them.
    AGM.note = n ? 'Not saved: fix ' + (n === 1 ? 'the field' : n + ' fields') + ' in red.' : (note || '');
    var first = Object.keys(AGM.errors)[0];
    if (AGM.errors.telegramEnv || AGM.errors.discordEnv || AGM.errors.slackBotEnv || AGM.errors.slackAppEnv || AGM.errors.moveSlack || AGM.errors.moveDiscord) AGM.folds.channels = true;
    if (AGM.errors.triggers) AGM.folds.advanced = true;
    agmRender();
    agmFormNote(AGM.note);
    var el = first && $('agm-f-' + first);
    if (el) el.focus();
  }
  function agmCloseSheet() { AGM.open = ''; AGM.form = {}; AGM.note = ''; AGM.errors = {}; AGM.folds = {}; agmRender(); }
  async function agmReload() {
    AGM.at = 0;
    await agmLoad();
    getJson('/api/admin/org').then(function (d) { S.org = d; render(); }).catch(function () {});
  }
  /** Sends the steps in order; stops at the first refusal and says what was saved before it. */
  async function agmRun(plan) {
    var done = [];
    for (var i = 0; i < plan.steps.length; i++) {
      var s = plan.steps[i];
      var r = await act(s.method, s.path, s.body);
      if (!r.ok) return { ok: false, done: done, what: s.what, reason: r.error, field: r.body && r.body.field, error: (done.length ? 'Saved ' + done.join(', ') + '; not ' : 'Not saved ') + s.what + ': ' + r.error };
      done.push(s.what);
    }
    return { ok: true, done: done };
  }
  /** Creates the agent. On a refused step the form stays open with what is
   *  typed; the steps saved before it (AGM.saved) are not sent again when the
   *  owner fixes the field and presses Create agent once more. */
  async function agmCreate() {
    var plan = agmCreateSteps(AGM.form, agmBound());
    if (plan.error) { agmShowErrors(plan.errors, plan.error); return; }
    AGM.errors = {};
    var before = AGM.saved && AGM.saved.id === plan.id ? AGM.saved.done : [];
    var todo = { id: plan.id, steps: plan.steps.filter(function (s) { return before.indexOf(s.what) < 0; }), error: '' };
    agmFormNote('Creating ' + (AGM.form.name || plan.id) + '…');
    var r = await agmRun(todo);
    var done = before.concat(r.done);
    if (!r.ok) {
      AGM.saved = done.length ? { id: plan.id, done: done } : null;
      if (done.length) { AGM.restart = 'needed'; agmReload(); }
      var said = (done.length ? 'Saved ' + done.join(', ') + '; not ' : 'Not saved ') + r.what + ': ' + r.reason +
        (done.length ? ' Fix it and press Create agent again: what is saved is not sent again.' : '');
      // A refused workspace (a file, a folder AgentX cannot write) shows under its field.
      if (r.field === 'workspace' && !done.length) agmShowErrors({ workspace: r.reason }, said);
      else if (r.field === 'workspace') { agmShowErrors({ workspace: r.reason }, said); agmFormNote(said); }
      else agmFormNote(said);
      return;
    }
    var made = AGM.form.name || plan.id;
    AGM.open = ''; AGM.form = {}; AGM.note = ''; AGM.errors = {}; AGM.folds = {}; AGM.saved = null;
    AGM.restart = 'needed'; AGM.waitFor = plan.id;
    AGM.test = ''; AGM.td = null;
    AGM.flash = 'Created ' + made + '. Restart when idle to start it: its Test drive opens here once it runs.';
    // Drawn now: with Enter pressed in a field, focus is still in the Sheet.
    agmRender();
    await agmReload();
  }
  async function agmSaveEdit(id) {
    var a = agmSaved(id);
    if (!a) return;
    var plan = agmEditSteps(a, agmRole(id), !!agmMember(id), AGM.form);
    if (plan.error) { if (plan.errors) agmShowErrors(plan.errors, plan.error); else agmFormNote(plan.error); return; }
    agmFormNote('Saving…');
    var r = await agmRun(plan);
    if (!r.ok) { agmFormNote(r.error); if (r.done.length) agmReload(); return; }
    AGM.open = ''; AGM.form = {}; AGM.note = ''; AGM.errors = {}; AGM.folds = {};
    AGM.flash = 'Saved ' + agmName(id) + ': ' + r.done.join(', ') + '.';
    agmRender();
    await agmReload();
  }
  async function agmHoldSet(id, paused) {
    agmSay((paused ? 'Pausing ' : 'Resuming ') + agmName(id) + '…');
    var r = await act('POST', '/api/admin/wall/settings/org/hold', { agent: id, paused: paused });
    agmSay(r.ok ? (r.body.summary || (paused ? 'Paused.' : 'Resumed.')) : 'Not changed: ' + r.error);
    if (r.ok) await agmReload();
  }
  /** The Remove dialog for an agent: what goes and what stays. */
  function agmAsk(id) {
    var a = agmSaved(id);
    if (!a) return;
    AGM.menu = '';
    AGM.ask = { id: id, name: a.name || id, workspace: a.workspace || '', running: 0 };
    agmRender();
    var go = $('agm-rm-go'); if (go) go.focus();
  }
  /** Removes it. Without force a busy agent comes back as 409 with its
   *  running count, and the dialog offers to pause it and remove it once idle. */
  async function agmRemove(id, force) {
    agmSay('Removing ' + agmName(id) + '…');
    var r = await act('DELETE', '/api/admin/wall/settings/agents', force ? { id: id, force: true } : { id: id });
    if (!r.ok && r.status === 409 && r.body && r.body.running) {
      var a = agmSaved(id) || { name: id, workspace: '' };
      AGM.ask = { id: id, name: a.name || id, workspace: a.workspace || '', running: r.body.running };
      agmSay(''); agmRender();
      var go = $('agm-rm-go'); if (go) go.focus();
      return;
    }
    AGM.ask = null;
    if (!r.ok) { agmSay('Not removed: ' + r.error); agmRender(); return; }
    if (AGM.test === id) { AGM.test = ''; AGM.td = null; }
    if (AGM.open === 'edit:' + id) AGM.open = '';
    delete AGM.removeIdle[id];
    AGM.restart = 'needed';
    agmSay('Removed ' + agmName(id) + '. Its workspace folder stays on disk.');
    await agmReload();
  }
  /** Remove once idle: pause it now (no new run starts), remove it when its tasks end. */
  async function agmRemoveWhenIdle(id) {
    AGM.ask = null;
    var r = await act('POST', '/api/admin/wall/settings/org/hold', { agent: id, paused: true });
    if (!r.ok) { agmSay('Not paused: ' + r.error); agmRender(); return; }
    AGM.removeIdle[id] = true;
    agmSay('Paused ' + agmName(id) + '. It is removed once its tasks end, while this page stays open.');
    await agmReload();
  }
  async function agmRestart() {
    var here = (S.live && S.live.nodes || [])[0];
    if (!here || !here.url) { agmSay('This machine is not in the live list yet; try again in a moment.'); return; }
    agmSay('Asking for a restart…');
    var r = await act('POST', '/api/admin/wall/live/restart?node=' + encodeURIComponent(here.url), {});
    if (!r.ok) { agmSay('Not restarted: ' + r.error); return; }
    AGM.restart = 'asked';
    agmSay('Restart asked.');
    agmRender();
    agmPollStart(60);
  }
  async function agmSend(id) {
    var t = AGM.td && AGM.td.agent === id ? AGM.td : (AGM.td = { agent: id, chatId: 'hub-agents-' + Date.now(), msgs: [], busy: false });
    var box = $('agm-td-text'), text = box ? String(box.value || '').trim() : '';
    if (!text || t.busy) return;
    box.value = ''; AGM.draft = '';
    t.msgs.push({ kind: 'you', text: text }, { kind: 'wait', text: 'Thinking…' });
    t.busy = true;
    agmPaintTest();
    var r = await act('POST', '/api/admin/wall/settings/agents/test', { agent: id, message: text, chatId: t.chatId });
    t.busy = false;
    t.msgs.pop();
    var res = r.ok && r.body.response, err = !r.ok || (res && res.error);
    t.msgs.push({ kind: err ? 'err' : 'agent', text: r.ok ? (res && (res.content || res.error)) || '(no answer)' : r.error });
    agmPaintTest();
  }
  // The model picker (a combobox, as Settings' ModelPicker): its list opens
  // on focus, filters as the owner types, and arrows, Enter and Esc work.
  function agmPickPaint(q) {
    var l = $('agm-model-list'), box = $('agm-f-model');
    if (!l) return;
    l.innerHTML = agmModelListHtml(q, AGM.form.model || '', AGM.form.tier || 'claude-code', ST_ENGINES);
    l.hidden = false; AGM.pick = true; AGM.pickAt = -1;
    if (box) { box.setAttribute('aria-expanded', 'true'); box.removeAttribute('aria-activedescendant'); }
  }
  function agmPickClose() {
    var l = $('agm-model-list'), box = $('agm-f-model');
    AGM.pick = false;
    if (l) l.hidden = true;
    if (box) { box.setAttribute('aria-expanded', 'false'); box.removeAttribute('aria-activedescendant'); }
  }
  /** A model picked: a model of another engine moves the engine too, so the pair runs. */
  function agmPick(model, tier) {
    AGM.form.model = model;
    agmPickClose();
    var moved = !!tier && tier !== (AGM.form.tier || 'claude-code');
    if (moved) AGM.form.tier = tier;
    var box = $('agm-f-model'), mh = $('agm-model-help');
    if (box) box.value = model;
    if (mh) mh.textContent = agmModelHelp(model);
    if (moved) { agmRender(); box = $('agm-f-model'); }
    if (box) box.focus();
  }
  function agmPickMove(d) {
    var opts = document.querySelectorAll('#agm-model-list [role=option]');
    if (!opts.length) return;
    AGM.pickAt = AGM.pickAt < 0 ? (d > 0 ? 0 : opts.length - 1) : (AGM.pickAt + d + opts.length) % opts.length;
    opts.forEach(function (o, i) { o.classList.toggle('is-active', i === AGM.pickAt); });
    opts[AGM.pickAt].scrollIntoView({ block: 'nearest' });
    $('agm-f-model').setAttribute('aria-activedescendant', opts[AGM.pickAt].id);
  }
  function agmPaintTest() { var log = $('agm-td-log'); if (log) log.innerHTML = agmTestLogHtml(AGM.td); }

  document.addEventListener('click', function (ev) {
    if (S.page !== 'agents') return;
    var t = ev.target.closest('[data-agm-act]');
    if (!t) return;
    var k = t.getAttribute('data-agm-act'), id = t.getAttribute('data-id');
    if (k !== 'menu') AGM.menu = '';
    var opened = function () { AGM.enter = true; AGM.menu = ''; AGM.errors = {}; AGM.folds = {}; AGM.note = ''; agmRender(); var f = $('agm-f-name'); if (f) f.focus(); };
    if (k === 'new') { AGM.open = 'new'; AGM.form = { tier: 'claude-code' }; AGM.saved = null; opened(); }
    else if (k === 'edit') { var a = agmSaved(id); if (!a) return; AGM.open = 'edit:' + id; AGM.form = agmFormOf(a, agmRole(id)); opened(); }
    else if (k === 'close') { if (AGM.open) agmCloseSheet(); else { AGM.test = ''; AGM.draft = ''; agmRender(); } }
    else if (k === 'menu') { AGM.menu = AGM.menu === id ? '' : id; agmRender(); var m = AGM.menu && document.querySelector('#agm-menu [role=menuitem]'); if (m) m.focus(); }
    else if (k === 'pause' || k === 'resume') agmHoldSet(id, k === 'pause');
    else if (k === 'test') { AGM.menu = ''; AGM.test = id; AGM.draft = ''; agmRender(); }
    else if (k === 'send') agmSend(id);
    else if (k === 'ask') agmAsk(id);
    else if (k === 'cancel') { AGM.ask = null; agmRender(); }
    else if (k === 'remove') agmRemove(id, false);
    else if (k === 'remove-now') agmRemove(id, true);
    else if (k === 'remove-idle') agmRemoveWhenIdle(id);
    else if (k === 'restart') agmRestart();
    else if (k === 'retry') agmReload();
    else if (k === 'models') { if (AGM.pick) agmPickClose(); else { agmPickPaint(''); var mb = $('agm-f-model'); if (mb) mb.focus(); } }
  });
  document.addEventListener('click', function (ev) {
    var o = S.page === 'agents' && ev.target.closest('[data-agm-model]');
    if (o) agmPick(o.getAttribute('data-agm-model'), o.getAttribute('data-agm-tier'));
  });
  // A click anywhere but on one of this page's buttons closes the open "…" menu
  // (its own buttons set the menu themselves).
  document.addEventListener('click', function (ev) {
    if (S.page !== 'agents') return;
    if (AGM.pick && !ev.target.closest('[data-agm-model]') && !ev.target.closest('.agm-combo')) agmPickClose();
    if (!AGM.menu || ev.target.closest('[data-agm-act]')) return;
    AGM.menu = ''; agmRender();
  }, true);
  // The folds keep their state across repaints.
  document.addEventListener('toggle', function (ev) {
    var d = ev.target, k = d && d.getAttribute && d.getAttribute('data-agm-fold');
    if (k) AGM.folds[k] = d.open;
  }, true);
  document.addEventListener('submit', function (ev) {
    var form = ev.target && ev.target.closest && ev.target.closest('[data-agm-form]');
    if (!form) return;
    ev.preventDefault();
    if (form.getAttribute('data-agm-form') === 'new') agmCreate(); else agmSaveEdit(form.getAttribute('data-id'));
  });
  document.addEventListener('input', function (ev) {
    var t = ev.target, k = t && t.getAttribute && t.getAttribute('data-agm-f');
    if (k) AGM.form[k] = t.type === 'checkbox' ? !!t.checked : t.value;
    // The id the name gives shows as it is typed (the form is not repainted then).
    var idBox = k === 'name' && $('agm-f-id');
    if (idBox) idBox.placeholder = agmSlug(t.value) || 'sales';
    // Where the workspace resolves, as it is typed.
    var ws = (k === 'workspace' || k === 'name' || k === 'id') && $('agm-ws');
    if (ws) ws.innerHTML = agmWorkspaceLine(AGM.form, agmFolders().base, agmFolders().home);
    var mh = k === 'model' && $('agm-model-help');
    if (mh) mh.textContent = agmModelHelp(t.value);
    if (k === 'model') agmPickPaint(t.value);
  });
  document.addEventListener('focusin', function (ev) {
    var id = ev.target && ev.target.id;
    if (id === 'agm-f-model' && !AGM.pick) agmPickPaint('');
    else if (AGM.pick && id && /^agm-f-/.test(id) && id !== 'agm-f-model') agmPickClose();
  });
  document.addEventListener('change', function (ev) {
    var t = ev.target, k = t && t.getAttribute && t.getAttribute('data-agm-f');
    if (k) AGM.form[k] = t.type === 'checkbox' ? !!t.checked : t.value;
    // A new engine offers its own models.
    if (k === 'tier' && AGM.open) agmRender();
  });
  /** The controls Tab reaches in a modal box, in order: none in a closed fold. */
  function agmFocusables(box) {
    return Array.prototype.slice.call(box.querySelectorAll('a[href],button,input,select,textarea,summary,[tabindex]')).filter(function (el) {
      if (el.disabled || el.hidden || el.getAttribute('tabindex') === '-1') return false;
      var d = el.closest('details');
      return !d || d.open || (el.tagName === 'SUMMARY' && el.parentNode === d);
    });
  }
  document.addEventListener('keydown', function (ev) {
    if (S.page !== 'agents' || !ev.target) return;
    // The Sheet and the Remove dialog are modal: Tab stays inside (N2).
    if (ev.key === 'Tab' && (AGM.ask || AGM.open)) {
      var box = document.querySelector(AGM.ask ? '.agm-rm .wsd__box' : '.agm-sheet__panel');
      var f = box ? agmFocusables(box) : [];
      var j = agmTrapTarget(f.length, f.indexOf(document.activeElement), ev.shiftKey);
      if (j !== null) { ev.preventDefault(); f[j].focus(); }
      return;
    }
    if (ev.target.id === 'agm-f-model' && (AGM.pick || ev.key === 'ArrowDown')) {
      var at = document.querySelectorAll('#agm-model-list [role=option]')[AGM.pickAt], done = true;
      if (ev.key === 'ArrowDown' && !AGM.pick) { agmPickPaint(ev.target.value); agmPickMove(1); }
      else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') agmPickMove(ev.key === 'ArrowDown' ? 1 : -1);
      else if (ev.key === 'Enter' && at) agmPick(at.getAttribute('data-agm-model'), at.getAttribute('data-agm-tier'));
      else if (ev.key === 'Escape') agmPickClose();
      else done = false;
      if (done) { ev.preventDefault(); return; }
    }
    if (ev.target.id === 'agm-td-text' && ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); agmSend(AGM.test); }
    else if (ev.key === 'Escape' && AGM.ask) { ev.preventDefault(); AGM.ask = null; agmRender(); }
    else if (ev.key === 'Escape' && AGM.menu) { ev.preventDefault(); var id = AGM.menu; AGM.menu = ''; agmRender(); var b = document.querySelector('[data-agm-act=menu][data-id="' + id + '"]'); if (b) b.focus(); }
    else if (ev.key === 'Escape' && AGM.open) { ev.preventDefault(); agmCloseSheet(); }
  });
`

// orca-design: the form is a right Sheet (C13), 300 ms in, no motion when
// reduced; one primary button; errors in red under the field; the "…" menu
// is the Hub's .ha-menu, placed under its button; Remove reuses Settings'
// dialog (.wsd) as an alert dialog.
export const WALL_AGENTS_CSS = `
/* The page: a centred reading column (C3), the head right-aligned. */
.agm-page { max-width: 784px; margin: 0 auto; padding: 16px 24px 48px; box-sizing: border-box; }
.agm-head { display: flex; align-items: center; justify-content: flex-end; gap: 8px; min-height: 32px; }
.agm-head .ax-btn { flex: none; white-space: nowrap; } /* a long note never wraps a button (#2144 N3) */
.agm-head .wdo__n { flex: 1 1 auto; min-width: 0; font-size: var(--ax-fs-sm); color: var(--ax-text-2); }
.agm-head .ax-btn svg, .agm-error .ax-btn svg { width: 16px; height: 16px; }
.agm-note { margin: 12px 0 0; font-size: 12.5px; color: var(--ax-muted); }
.agm-error { display: flex; align-items: center; gap: 10px; margin: 12px 0 0; font-size: var(--ax-fs-sm); color: var(--ax-red-ink); }
.agm-restart { margin: 12px 0 0; padding: 8px 12px; border-radius: var(--ax-radius); background: var(--ax-amber-t); color: var(--ax-amber-ink); font-size: var(--ax-fs-sm); display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.agm-page .wag__grp { margin-top: 20px; }
.agm-page .wag__grp > summary { margin: 0 0 4px; }
.agm-page .wag__grp > .axp-more { margin: 8px 0 0; }
/* An agent row (recipes §2): hairlines between rows, hover fill, one muted line. */
.agm-row { position: relative; display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; column-gap: 12px; align-items: center; padding: 10px 8px; margin: 0 -8px; border-radius: var(--ax-radius-md); }
.agm-row + .agm-row::before { content: ""; position: absolute; top: 0; left: 8px; right: 8px; border-top: 1px solid var(--ax-border); }
@media (hover: hover) { .agm-row:hover { background: var(--ax-surface-2); } .agm-row:hover::before, .agm-row:hover + .agm-row::before { border-color: transparent; } }
.agm-av { all: unset; box-sizing: border-box; display: grid; place-items: center; width: 28px; height: 28px; border-radius: var(--ax-radius-sm); background: var(--ax-surface-3); color: var(--ax-text-2); font-size: 11px; font-weight: 600; overflow: hidden; cursor: pointer; }
.agm-av img { width: 100%; height: 100%; object-fit: cover; }
.agm-row__b { min-width: 0; }
.agm-row__h { display: flex; align-items: center; gap: 10px; min-width: 0; }
.agm-row__name { all: unset; min-width: 0; font-size: 14px; font-weight: 500; color: var(--ax-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; border-radius: var(--ax-radius-sm); }
.agm-row__name:focus-visible, .agm-count:focus-visible { outline: 2px solid var(--ax-ring); outline-offset: 2px; }
.agm-st { display: inline-flex; align-items: center; gap: 4px; flex: none; font-size: 12px; color: var(--ax-muted); }
.agm-st.is-needs { color: var(--ax-amber-ink); }
.agm-st .ha__si svg { width: 12px; height: 12px; }
/* Every bit starts with its "·"; the line is moved 16px left and that strip
   is clipped, so the dot that opens each wrapped line never shows (#2890). */
.agm-row__meta { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 0; margin: 2px 0 0 -16px; clip-path: inset(-4px -4px -4px 16px); font-size: 12.5px; color: var(--ax-muted); }
.agm-row__meta > span::before { content: "·"; display: inline-block; width: 16px; text-align: center; color: var(--ax-border-2); }
/* An agent in "reports to" reads as a person does: plain text, a link on hover. */
.agm-row__meta button[data-agent] { all: unset; color: inherit; cursor: pointer; border-radius: var(--ax-radius-sm); }
@media (hover: hover) { .agm-row__meta button[data-agent]:hover { color: var(--ax-text); text-decoration: underline; text-underline-offset: 3px; } }
.agm-row__meta button[data-agent]:focus-visible { outline: 2px solid var(--ax-ring); outline-offset: 2px; }
.agm-row__meta code { font-family: var(--ax-mono); font-size: 12px; }
.agm-count { all: unset; color: var(--ax-text-2); cursor: pointer; text-decoration: underline; text-decoration-color: var(--ax-border-2); text-underline-offset: 3px; }
.agm-count.is-needs { color: var(--ax-amber-ink); }
.agm-count.is-err { color: var(--ax-red-ink); }
@media (hover: hover) { .agm-count:hover { text-decoration-color: currentColor; } }
/* Actions (C12): the one at rest, Edit/Pause/Call on hover or focus, always on touch. */
.agm-acts { display: flex; align-items: center; gap: 2px; }
.agm-acts > a.ax-btn { margin-right: 4px; text-decoration: none; }
.agm-acts__q { display: flex; align-items: center; gap: 2px; }
.agm-acts svg { width: 14px; height: 14px; }
/* On a computer they lie over the row's end, left of the action at rest, so
   at rest they hold no room (#2890); a fill the colour of the hovered row
   covers the line under them. */
@media (hover: hover) and (pointer: fine) {
  .agm-acts { position: relative; }
  .agm-acts__q { position: absolute; right: 100%; top: 50%; transform: translateY(-50%); padding-left: 8px; background: var(--ax-surface-2); opacity: 0; pointer-events: none; transition: opacity 120ms ease-out; }
  .agm-row:focus-within { background: var(--ax-surface-2); }
  .agm-row:hover .agm-acts__q, .agm-row:focus-within .agm-acts__q { opacity: 1; pointer-events: auto; }
}
@media (pointer: coarse) { .agm-acts .ax-btn--xs { height: 36px; } .agm-acts .ax-btn--icon-7 { width: 36px; height: 36px; } }
.agm-more { position: relative; display: inline-flex; }
.agm-more .agm-menu { position: absolute; top: calc(100% + 4px); right: 0; left: auto; min-width: 176px; transform-origin: top right; animation: agm-pop 150ms ease-out; }
.agm-menu a[role="menuitem"] { text-decoration: none; }
@keyframes agm-pop { from { opacity: 0; transform: scale(.98); } }
.agm-row__below { grid-column: 2 / -1; min-width: 0; }
.agm-td { margin: 10px 0 2px; padding: 12px 14px; border: 1px solid var(--ax-border); border-radius: var(--ax-radius); background: var(--ax-bg); }
.agm-td h3 { margin: 0 0 4px; font-size: 14px; font-weight: 600; }
/* Empty and loading (recipes §6). */
.agm-empty { display: flex; flex-direction: column; align-items: center; gap: 12px; margin-top: 20px; padding: 48px 16px; border: 1px dashed var(--ax-border-2); border-radius: var(--ax-radius-lg); text-align: center; font-size: var(--ax-fs-sm); color: var(--ax-muted); }
.agm-empty p { margin: 0; }
.agm-empty .ax-btn svg { width: 16px; height: 16px; }
.agm-skel { margin-top: 20px; }
.agm-skel__row { display: grid; grid-template-columns: 28px 1fr; gap: 12px; align-items: center; padding: 12px 0; border-top: 1px solid var(--ax-border); }
.agm-skel__row:first-child { border-top: 0; }
.agm-skel__row span { height: 28px; border-radius: var(--ax-radius-sm); background: var(--ax-surface-3); }
.agm-skel__row span + span { height: 12px; width: 55%; }
@media (max-width: 640px) {
  .agm-page { padding: 12px 16px 40px; }
  .agm-row { grid-template-columns: 28px minmax(0, 1fr); }
  .agm-acts { grid-column: 2; margin-top: 6px; flex-wrap: wrap; }
  /* Narrow: always shown, in the row's flow (a narrow computer window too). */
  .agm-acts__q { position: static; transform: none; padding-left: 0; background: none; opacity: 1; pointer-events: auto; }
}
.agm-sheet { position: fixed; inset: 0; z-index: 40; display: flex; justify-content: flex-end; }
.agm-sheet__scrim { position: absolute; inset: 0; border: 0; padding: 0; background: rgb(0 0 0 / 35%); cursor: default; }
.agm-sheet__panel { position: relative; display: flex; flex-direction: column; width: min(440px, 100%); height: 100%; margin: 0; background: var(--ax-bg); color: var(--ax-text); border-left: 1px solid var(--ax-border); box-shadow: var(--ax-shadow-lg); }
.agm-sheet.is-enter .agm-sheet__panel { animation: agm-in 300ms cubic-bezier(.32,.72,0,1); }
.agm-sheet.is-enter .agm-sheet__scrim { animation: agm-fade 300ms ease-out; }
@keyframes agm-in { from { transform: translateX(100%); } }
@keyframes agm-fade { from { opacity: 0; } }
.agm-sheet__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; height: 48px; padding: 0 12px 0 16px; border-bottom: 1px solid var(--ax-border); flex: none; }
.agm-sheet__head h2 { margin: 0; font-size: 15px; font-weight: 600; }
.agm-sheet__body { flex: 1 1 auto; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 14px; }
.agm-sheet__foot { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 12px 16px; border-top: 1px solid var(--ax-border); flex: none; }
.agm-sheet__foot .wdo__n { flex: 1 1 auto; min-width: 0; font-size: var(--ax-fs-xs); color: var(--ax-muted); }
.agm-sheet__foot .ax-btn { flex: none; white-space: nowrap; }
.agm-fld { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.agm-fld > label, .agm-lbl { font-size: var(--ax-fs-sm); font-weight: 500; }
.agm-fld input:not([type=checkbox]), .agm-fld select, .agm-fld textarea { width: 100%; box-sizing: border-box; font-size: 16px; }
@media (min-width: 768px) { .agm-fld input:not([type=checkbox]), .agm-fld select, .agm-fld textarea { font-size: var(--ax-fs-sm); } }
.agm-fld [aria-invalid="true"] { border-color: var(--ax-red-ink); }
.agm-mono, .agm-path, .agm-help code { font-family: var(--ax-mono); }
.agm-path { font-size: var(--ax-fs-xs); overflow-wrap: anywhere; }
.agm-help { margin: 0; font-size: var(--ax-fs-xs); color: var(--ax-muted); overflow-wrap: anywhere; }
.agm-err { margin: 0; font-size: var(--ax-fs-xs); color: var(--ax-red-ink); }
.agm-fold { border-top: 1px solid var(--ax-border); padding-top: 10px; }
.agm-fold[open] > .axp-fold__h { margin-bottom: 10px; }
.agm-fold > :not(summary) + :not(summary) { margin-top: 12px; }
.agm-rm .wsd__box p { margin: 0; font-size: var(--ax-fs-sm); }
.agm-rm .wsd__box h3 { font-size: 17px; font-weight: 600; }
.agm-rm .wsd__acts { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.agm-rm .ax-btn--danger { background: none; color: var(--ax-red-ink); border-color: var(--ax-red-ink); }
.agm-rm .ax-btn--danger:hover { background: var(--ax-red-t); }
/* The engine Select and the model combobox (C13), 36 px like the inputs. */
.agm-sel, .agm-combo { position: relative; display: block; }
.agm-sel select { appearance: none; -webkit-appearance: none; height: 36px; padding: 0 32px 0 10px; border: 1px solid var(--ax-border-2); border-radius: var(--ax-radius-md); background: var(--ax-bg); color: var(--ax-text); box-shadow: var(--ax-shadow-xs); cursor: pointer; }
.agm-sel > svg { position: absolute; right: 10px; top: 50%; width: 14px; height: 14px; transform: translateY(-50%); color: var(--ax-muted); pointer-events: none; }
.agm-combo input { padding-right: 34px; }
.agm-combo__btn { all: unset; position: absolute; right: 4px; top: 50%; transform: translateY(-50%); display: grid; place-items: center; width: 28px; height: 28px; border-radius: var(--ax-radius-sm); color: var(--ax-muted); cursor: pointer; }
.agm-combo__btn svg { width: 14px; height: 14px; }
.agm-combo__list { position: absolute; top: calc(100% + 4px); left: 0; right: 0; z-index: 2; max-height: 280px; overflow-y: auto; }
.agm-opt__g { padding: 8px 8px 4px; font-size: 12px; font-weight: 500; color: var(--ax-muted); }
.agm-opt { display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 0 8px; border-radius: var(--ax-radius-sm); font-size: 13px; cursor: pointer; }
.agm-opt.agm-mono { font-size: 12.5px; }
.agm-opt svg { width: 14px; height: 14px; color: var(--ax-muted); }
.agm-opt__ck { margin-left: auto; display: inline-flex; }
.agm-opt__ck.is-off { visibility: hidden; }
.agm-opt.is-active, .agm-opt:hover { background: var(--ax-surface-2); }
.agm-combo__list hr { margin: 4px -4px; border: 0; border-top: 1px solid var(--ax-border); }
@media (max-width: 640px) { .agm-sheet__panel { width: 100%; border-left: 0; } }
@media (prefers-reduced-motion: reduce) { .agm-sheet.is-enter .agm-sheet__panel, .agm-sheet.is-enter .agm-sheet__scrim, .agm-more .agm-menu { animation: none; } }
`
