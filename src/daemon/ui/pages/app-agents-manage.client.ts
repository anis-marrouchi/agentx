// --- Phone app: manage agents from the Agents tab (#2144 PR 2) ---
//
// For a phone with the scope `app:agents` (GET /api/app/me says
// `agents: true`): "New agent" at the top of the tab, and a "…" on each
// row (44 px, always shown on touch) with Edit, Pause or Resume, and
// Remove last in red. A tap on the row still opens Chat. The form is the
// Hub's own (wall-agents.ts agmFormHtml with `phone`), in a full-height
// Sheet; its calls are the Hub's plans (agent-form.ts agmCreateSteps /
// agmEditSteps), sent to /api/app/agents/manage<rest> instead of
// /api/admin/wall/settings<rest> (app-agents-manage.ts). After a create:
// Restart when idle, wait until the agent shows in the list, then open
// Chat with it. Without the scope nothing here shows.
//
// Needs, through injectFns (app.ts): the agent-form spec and agmFormHtml,
// agmRemoveHtml, agmTrapTarget, agmEsc, agmIcon. The Agents tab script
// (app-agents.client.ts) calls window.AXAgm. This string lives inside a
// TypeScript template literal: no backslashes, no dollar-brace and no
// backticks in it.

import { AX_COMPONENTS_CSS } from "../components.css"
import { HUB_FOLDS_CSS } from "./hub-folds"
import { WALL_AGENTS_CSS } from "./wall-agents.client"
import { WALL_SETTINGS_AGENT_CSS } from "./wall-settings-agent.client"
import { WALL_SETTINGS_CSS } from "./wall-settings.client"

export const APP_AGENTS_MANAGE_SCRIPT = `
window.AXAgm = (function () {
  var HUB = '/api/admin/wall/settings', APP = '/api/app/agents/manage';
  var ENGINES = [['claude-code', 'Claude Code'], ['codex-cli', 'Codex CLI'], ['antigravity-cli', 'Antigravity']];
  var M = { on: false, state: null, open: '', form: {}, errors: {}, folds: {}, note: '', saved: null, menu: '', ask: null, flash: '', restart: '', waitFor: '', waitAt: 0, hooks: null };
  var layer = null;

  function $(id) { return document.getElementById(id); }
  /** A Hub plan path, sent to the phone's route of the same rest. */
  function appPath(p) { return p.indexOf(HUB) === 0 ? APP + p.slice(HUB.length) : p; }
  function call(method, path, body) {
    return fetch(appPath(path), { method: method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (b) { return { ok: r.ok, status: r.status, body: b, error: (b && b.error) || ('HTTP ' + r.status) }; }); })
      .catch(function (e) { return { ok: false, status: 0, body: {}, error: 'No connection: ' + (e && e.message || e) }; });
  }
  function saved(id) { return ((M.state && M.state.agents) || []).filter(function (a) { return a.id === id; })[0] || null; }
  function role(id) { var m = ((M.state && M.state.members) || []).filter(function (x) { return x.ref === 'agent:' + id; })[0]; return (m && (m.title || m.role)) || ''; }
  function inChart(id) { return ((M.state && M.state.members) || []).some(function (x) { return x.ref === 'agent:' + id; }); }
  function hold(id) { return (M.state && M.state.holds && M.state.holds[id]) || ''; }
  function nameOf(id) { var a = saved(id); return (a && a.name) || id; }
  function folders() { return (M.state && M.state.folders) || { base: '', home: '' }; }
  function bound() { var s = M.state || {}; return { slack: (s.slack && s.slack.agentBinding) || '', discord: (s.discord && s.discord.agentBinding) || '' }; }
  function load() { return call('GET', APP + '/agents').then(function (r) { if (r.ok) M.state = r.body; return r; }); }

  // The layer above the tab: the Sheet or the Remove dialog.
  function paintLayer() {
    if (!layer) { layer = document.createElement('div'); layer.id = 'agm-phone'; document.body.appendChild(layer); }
    if (M.ask) layer.innerHTML = agmRemoveHtml(M.ask);
    else if (M.open) layer.innerHTML = agmFormHtml(M.form, M.open === 'new' ? 'new' : 'edit', ENGINES, { note: M.note, errors: M.errors, open: M.folds, bound: bound(), base: folders().base, home: folders().home, enter: M.enter, phone: true });
    else layer.innerHTML = '';
    M.enter = false;
    document.body.classList.toggle('agm-locked', !!(M.ask || M.open));
  }
  function focusFirst(sel) { var el = layer && layer.querySelector(sel); if (el) el.focus(); }
  // The top of the tab: New agent, what just happened, the restart.
  function paintHead() {
    var h = $('agm-phone-head');
    if (!h) return;
    if (!M.on) { h.innerHTML = ''; return; }
    var who = M.waitFor ? agmEsc(M.waitName || nameOf(M.waitFor)) : '';
    var rs = M.restart === 'asked'
      ? '<p class="agm-restart" role="status">' + (who ? 'Restart asked. Waiting for ' + who + ' to start; its Chat opens then.' : 'Restart asked: the daemon restarts once no task runs.') + '</p>'
      : M.restart ? '<p class="agm-restart">' + (who ? 'Restart when idle to start ' + who + '.' : 'A new or removed agent applies after a daemon restart.') + ' <button type="button" class="ax-btn ax-btn--sm" data-agm-p="restart">Restart when idle</button></p>' : '';
    h.innerHTML = '<div class="agm-head"><span class="wdo__n" id="agm-n" role="status">' + agmEsc(M.flash) + '</span>' +
      '<button type="button" class="ax-btn ax-btn--sm" data-agm-p="new">' + agmIcon('plus') + 'New agent</button></div>' + rs;
  }
  function say(t) { M.flash = t; paintHead(); }
  function note(t) { M.note = t; var el = $('agm-n-form'); if (el) el.textContent = t; }
  function showErrors(errors, n0) {
    M.errors = errors || {};
    var n = Object.keys(M.errors).length;
    M.note = n ? 'Not saved: fix ' + (n === 1 ? 'the field' : n + ' fields') + ' in red.' : (n0 || '');
    if (M.errors.triggers || M.errors.publicApi) M.folds.advanced = true;
    paintLayer();
    var first = Object.keys(M.errors)[0];
    if (first) focusFirst('#agm-f-' + first);
  }
  function close() { M.open = ''; M.ask = null; M.form = {}; M.errors = {}; M.folds = {}; M.note = ''; paintLayer(); }

  function run(plan) {
    var done = [], i = 0;
    function next() {
      if (i >= plan.steps.length) return Promise.resolve({ ok: true, done: done });
      var s = plan.steps[i++];
      return call(s.method, s.path, s.body).then(function (r) {
        if (!r.ok) return { ok: false, done: done, what: s.what, reason: r.error, field: r.body && r.body.field };
        done.push(s.what);
        return next();
      });
    }
    return next();
  }
  function create() {
    var plan = agmCreateSteps(M.form, bound());
    if (plan.error) { showErrors(plan.errors, plan.error); return; }
    M.errors = {};
    var before = M.saved && M.saved.id === plan.id ? M.saved.done : [];
    var todo = { id: plan.id, steps: plan.steps.filter(function (s) { return before.indexOf(s.what) < 0; }) };
    note('Creating ' + (M.form.name || plan.id) + '…');
    run(todo).then(function (r) {
      var done = before.concat(r.done);
      if (!r.ok) {
        M.saved = done.length ? { id: plan.id, done: done } : null;
        if (done.length) { M.restart = 'needed'; load(); }
        var said = (done.length ? 'Saved ' + done.join(', ') + '; not ' : 'Not saved ') + r.what + ': ' + r.reason + (done.length ? ' Fix it and press Create agent again: what is saved is not sent again.' : '');
        if (r.field === 'workspace') showErrors({ workspace: r.reason }, said);
        note(said);
        return;
      }
      var made = M.form.name || plan.id;
      M.saved = null; M.restart = 'needed'; M.waitFor = plan.id; M.waitName = made;
      close();
      say('Created ' + made + '. Restart when idle to start it: its Chat opens once it runs.');
      load();
    });
  }
  function edit(id) {
    var a = saved(id);
    if (!a) return;
    var plan = agmEditSteps(a, role(id), inChart(id), M.form);
    if (plan.error) { showErrors(plan.errors, plan.error); return; }
    note('Saving…');
    run(plan).then(function (r) {
      if (!r.ok) { note((r.done.length ? 'Saved ' + r.done.join(', ') + '; not ' : 'Not saved ') + r.what + ': ' + r.reason); return; }
      close(); say('Saved ' + nameOf(id) + ': ' + r.done.join(', ') + '.');
      load().then(refreshList);
    });
  }
  function setHold(id, paused) {
    say((paused ? 'Pausing ' : 'Resuming ') + nameOf(id) + '…');
    call('POST', APP + '/org/hold', { agent: id, paused: paused }).then(function (r) {
      say(r.ok ? (r.body.summary || (paused ? 'Paused.' : 'Resumed.')) : 'Not changed: ' + r.error);
      load().then(refreshList);
    });
  }
  function remove(id, force) {
    var a = saved(id) || { id: id, name: id, workspace: '' };
    say('Removing ' + nameOf(id) + '…');
    call('DELETE', APP + '/agents', force ? { id: id, force: true } : { id: id }).then(function (r) {
      if (r.status === 409) { M.ask = { id: id, name: a.name || id, workspace: a.workspace || '', running: r.body.running || 1 }; paintLayer(); focusFirst('#agm-rm-go'); return; }
      M.ask = null; paintLayer();
      if (!r.ok) { say('Not removed: ' + r.error); return; }
      M.restart = 'needed';
      say('Removed ' + nameOf(id) + '. Its workspace folder stays on disk.');
      load().then(refreshList);
    });
  }
  function restart() {
    call('POST', APP + '/restart', {}).then(function (r) {
      if (!r.ok) { say('Restart not asked: ' + r.error); return; }
      M.restart = 'asked'; M.waitAt = Date.now(); paintHead();
    });
  }
  function refreshList() { if (M.hooks && M.hooks.refresh) M.hooks.refresh(); }

  // The row's "…" menu, under its button.
  function menuHtml(id) {
    var h = hold(id);
    var item = function (act, icon, label, cls) { return '<button type="button" role="menuitem"' + (cls ? ' class="' + cls + '"' : '') + ' data-agm-p="' + act + '" data-id="' + agmEsc(id) + '">' + agmIcon(icon) + label + '</button>'; };
    return '<div class="ha-menu agm-menu agm-pmenu" id="agm-menu" role="menu" aria-label="' + agmEsc('More for ' + nameOf(id)) + '">' +
      (saved(id) ? item('edit', 'settings', 'Edit') : '') +
      (h === 'paused' ? item('resume', 'play', 'Resume') : h === 'waiting' ? '' : item('pause', 'pause', 'Pause')) +
      '<hr>' + item('ask', 'trash-2', 'Remove…', 'is-danger') + '</div>';
  }
  function openMenu(id, btn) {
    closeMenu();
    if (!saved(id)) { say(nameOf(id) + ' is set up on another computer: manage it there.'); return; }
    M.menu = id;
    btn.setAttribute('aria-expanded', 'true');
    btn.insertAdjacentHTML('afterend', menuHtml(id));
    var first = document.querySelector('#agm-menu [role=menuitem]');
    if (first) first.focus();
  }
  function closeMenu() {
    var m = $('agm-menu'); if (m) m.remove();
    var b = M.menu && document.querySelector('[data-ha-menu="' + M.menu + '"]');
    if (b) b.setAttribute('aria-expanded', 'false');
    M.menu = '';
  }

  document.addEventListener('click', function (ev) {
    if (!M.on) return;
    var t = ev.target.closest && ev.target.closest('[data-agm-p],[data-agm-act]');
    if (!t) { if (M.menu && !(ev.target.closest && ev.target.closest('#agm-menu'))) closeMenu(); return; }
    var k = t.getAttribute('data-agm-p') || t.getAttribute('data-agm-act'), id = t.getAttribute('data-id');
    if (k !== 'models') closeMenu();
    if (k === 'new') { M.open = 'new'; M.form = { tier: 'claude-code' }; M.saved = null; M.enter = true; M.errors = {}; M.folds = {}; M.note = ''; paintLayer(); focusFirst('#agm-f-name'); }
    else if (k === 'edit') { var a = saved(id); if (!a) return; M.open = 'edit:' + id; M.form = agmFormOf(a, role(id)); M.enter = true; M.errors = {}; M.folds = {}; M.note = ''; paintLayer(); focusFirst('#agm-f-name'); }
    else if (k === 'pause' || k === 'resume') setHold(id, k === 'pause');
    else if (k === 'ask') { var s = saved(id) || {}; M.ask = { id: id, name: s.name || id, workspace: s.workspace || '', running: 0 }; paintLayer(); focusFirst('#agm-rm-go'); }
    else if (k === 'remove') remove(id, false);
    else if (k === 'remove-now') remove(id, true);
    else if (k === 'remove-idle') { M.ask = null; paintLayer(); setHold(id, true); say('Paused ' + nameOf(id) + '. Remove it from here once its tasks end.'); }
    else if (k === 'cancel' || k === 'close') close();
    else if (k === 'restart') restart();
    else if (k === 'models') { var l = $('agm-model-list'); if (l) { var on = l.hidden; l.innerHTML = on ? agmModelListHtml('', M.form.model || '', M.form.tier || 'claude-code', ENGINES) : ''; l.hidden = !on; } }
  });
  document.addEventListener('click', function (ev) {
    var o = M.on && ev.target.closest && ev.target.closest('#agm-model-list [data-agm-model]');
    if (!o) return;
    M.form.model = o.getAttribute('data-agm-model');
    var tier = o.getAttribute('data-agm-tier'); if (tier) M.form.tier = tier;
    paintLayer();
  });
  document.addEventListener('input', function (ev) {
    var t = ev.target, k = M.on && t && t.getAttribute && t.getAttribute('data-agm-f');
    if (!k) return;
    M.form[k] = t.type === 'checkbox' ? !!t.checked : t.value;
    if (k === 'name' || k === 'workspace' || k === 'id') { var w = $('agm-ws'); if (w) w.innerHTML = agmWorkspaceLine(M.form, folders().base, folders().home); }
  });
  document.addEventListener('change', function (ev) {
    var t = ev.target, k = M.on && t && t.getAttribute && t.getAttribute('data-agm-f');
    if (!k) return;
    M.form[k] = t.type === 'checkbox' ? !!t.checked : t.value;
    if (k === 'tier') paintLayer();
  });
  document.addEventListener('submit', function (ev) {
    var f = M.on && ev.target.closest && ev.target.closest('[data-agm-form]');
    if (!f) return;
    ev.preventDefault();
    if (f.getAttribute('data-agm-form') === 'new') create(); else edit(f.getAttribute('data-id'));
  });
  document.addEventListener('toggle', function (ev) {
    var k = M.on && ev.target.getAttribute && ev.target.getAttribute('data-agm-fold');
    if (k) M.folds[k] = ev.target.open;
  }, true);
  document.addEventListener('keydown', function (ev) {
    if (!M.on) return;
    // The Sheet and the dialog are modal: Tab stays inside (#2144 N2).
    if (ev.key === 'Tab' && (M.ask || M.open)) {
      var box = layer && layer.querySelector(M.ask ? '.wsd__box' : '.agm-sheet__panel');
      var f = box ? Array.prototype.slice.call(box.querySelectorAll('a[href],button,input,select,textarea,summary')).filter(function (el) {
        if (el.disabled || el.hidden || el.getAttribute('tabindex') === '-1') return false;
        var d = el.closest('details'); return !d || d.open || (el.tagName === 'SUMMARY' && el.parentNode === d);
      }) : [];
      var j = agmTrapTarget(f.length, f.indexOf(document.activeElement), ev.shiftKey);
      if (j !== null) { ev.preventDefault(); f[j].focus(); }
    } else if (ev.key === 'Escape') {
      if (M.ask || M.open) { ev.preventDefault(); close(); }
      else if (M.menu) { ev.preventDefault(); var id = M.menu; closeMenu(); var b = document.querySelector('[data-ha-menu="' + id + '"]'); if (b) b.focus(); }
    }
  });

  return {
    /** Called once by the Agents tab with its hooks: refresh() and openChat(id). */
    init: function (hooks) {
      M.hooks = hooks;
      return fetch('/api/app/me', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : {}; }).then(function (me) {
        M.on = !!me.agents;
        if (!M.on) return false;
        return load().then(function () { paintHead(); return true; });
      }).catch(function () { return false; });
    },
    on: function () { return M.on; },
    menu: openMenu,
    /** Each list refresh: after a restart, opens Chat with the new agent once it shows. */
    seen: function (rows) {
      if (M.restart !== 'asked' || !M.waitFor) return;
      var row = (rows || []).filter(function (r) { return r.id === M.waitFor; })[0];
      if (row) {
        var id = M.waitFor, who = M.waitName || nameOf(id); M.restart = ''; M.waitFor = ''; M.waitName = '';
        say(who + ' started. Say hello in Chat to test it.');
        if (M.hooks && M.hooks.openChat) M.hooks.openChat(row);
      } else if (Date.now() - M.waitAt > 300000) {
        say(nameOf(M.waitFor) + ' has not started after 5 minutes. The daemon log on the computer says why.');
        M.restart = ''; M.waitFor = '';
      }
    },
  };
})();
`

/** Takes the top-level rules of `css` whose selector starts with one of
 *  `prefixes` (no @media blocks). The phone page borrows the Hub's button,
 *  dialog and fold rules with it, so they are not copied by hand. */
export function pickCssRules(css: string, prefixes: string[]): string {
  const out: string[] = []
  let depth = 0, start = 0
  for (let i = 0; i < css.length; i++) {
    const c = css[i]
    if (c === "{") depth++
    else if (c === "}") {
      depth--
      if (depth === 0) {
        const rule = css.slice(start, i + 1).replace(/\/\*[\s\S]*?\*\//g, "").trim()
        if (!rule.startsWith("@") && prefixes.some((p) => rule.startsWith(p))) out.push(rule)
        start = i + 1
      }
    } else if (depth === 0 && c === ";") start = i + 1
  }
  return out.join("\n")
}

// The Hub's Agents page CSS (its Sheet is full-width under 640 px), plus the
// button, dialog, tick-box and fold rules it leans on, borrowed from where
// the Hub defines them. Then the phone's own: the head, a 44 px "…" always
// shown, and no page scroll under the Sheet.
export const APP_AGENTS_MANAGE_CSS = pickCssRules(AX_COMPONENTS_CSS, [".ax-btn"]) + "\n" +
  pickCssRules(WALL_SETTINGS_CSS, [".wsf"]) + "\n" + pickCssRules(WALL_SETTINGS_AGENT_CSS, [".wsd", ".wsf__check"]) + "\n" +
  pickCssRules(HUB_FOLDS_CSS, [".axp-fold"]) + "\n" + WALL_AGENTS_CSS + `
#agm-phone-head .agm-head { margin: 0 0 8px; }
#agm-phone-head .agm-restart { margin: 0 0 8px; }
/* The "…" sits in the row's flow on the phone (no hover): it never covers the time. */
.ag .ha__acts { position: static; transform: none; display: flex; flex: none; padding: 0; background: none; }
.ag .ha__row:focus-within .ha__acts { background: none; }
.ag .ha__act[data-ha-menu] { width: 44px; height: 44px; }
.ag .ha__act[data-ha-menu] svg { width: 18px; height: 18px; }
.ag .ha__row { position: relative; }
.agm-pmenu { position: absolute; right: 8px; top: 44px; z-index: 20; min-width: 180px; }
body.agm-locked { overflow: hidden; }
/* 16 px in the phone's fields: iOS does not zoom in on focus. */
.agm-sheet .agm-fld input:not([type=checkbox]):not([type=file]), .agm-sheet .agm-fld select, .agm-sheet .agm-fld textarea { font-size: 16px; }
`
