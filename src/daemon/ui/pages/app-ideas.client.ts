// --- Phone app: the Ideas inbox (#2156 PR 2) ---
//
// A page opened from More (#ideas), for a phone with the scope `app:ideas`
// (GET /api/app/me says `ideas: true`); without it the More entry stays
// hidden, and the page, opened by its address, says how to allow it. The
// same inbox as the Hub's Ideas pane, through /api/app/ideas
// (hub-ideas-routes.ts): one line at the top catches an idea (Enter
// saves), the open ideas follow, newest first, with Start on each row;
// Start opens in the row: the agent, an optional project and an optional
// "Done when" line. Mark done and Drop are under the row's "…"; started,
// done and dropped ideas fold under the list, with Open again.
//
// This string lives inside a TypeScript template literal: no backslashes,
// no dollar-brace and no backticks in it. The "…" icon is put in when the module loads.

import { icon } from "../icons"

export const APP_IDEAS_SCRIPT = `
(function () {
  var DOTS = ${JSON.stringify(icon("ellipsis", 18))};
  var panel = document.getElementById('panel-ideas');
  var entry = document.querySelector('[data-more-scope="ideas"]');
  if (!panel) return;
  var API = '/api/app/ideas';
  var S = { on: null, ideas: null, choices: null, error: '', note: '', start: '', menu: '', busy: false, fold: true };
  var box = document.createElement('div');
  box.className = 'idp';
  var loader = panel.querySelector('.ax-af-loader');

  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function call(method, path, body) {
    return fetch(path, { method: method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (b) { return { ok: r.ok, status: r.status, body: b, error: (b && b.error) || ('HTTP ' + r.status), hint: b && b.hint }; }); })
      .catch(function () { return { ok: false, status: 0, body: {}, error: 'No connection to the computer.' }; });
  }
  function ago(iso) {
    var s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
    return s < 60 ? 'now' : s < 3600 ? Math.floor(s / 60) + 'm' : s < 86400 ? Math.floor(s / 3600) + 'h' : Math.floor(s / 86400) + 'd';
  }
  function agentName(id) {
    var a = S.choices && S.choices.agents.filter(function (x) { return x.id === id; })[0];
    return a ? a.name : id;
  }
  function line(i) {
    if (i.state === 'open') return i.request ? 'Start did not finish. Press Start again: it opens the same task.' : '';
    if (i.request) return 'Started with ' + agentName(i.agent || '') + (i.project ? ' in ' + i.project : '');
    return i.state === 'done' ? 'Done' : 'Dropped';
  }

  function startForm(i) {
    var c = S.choices;
    if (!c) return '<p class="idp-help">Loading the agents…</p>';
    if (!c.agents.length) return '<p class="idp-help">No agent on this computer yet.</p>';
    var agents = c.agents.map(function (a) { return '<option value="' + esc(a.id) + '">' + esc(a.name) + '</option>'; }).join('');
    var projects = '<option value="">No project</option>' + c.projects.map(function (p) { return '<option value="' + esc(p) + '">' + esc(p) + '</option>'; }).join('');
    return '<form class="idp-start" data-idp-start="' + esc(i.id) + '">'
      + '<label>Agent<select name="agent">' + agents + '</select></label>'
      + '<label>Project<select name="project">' + projects + '</select></label>'
      + '<label>Done when<input name="doneWhen" maxlength="300" autocomplete="off" placeholder="Optional, added as the last line"></label>'
      + '<div class="idp-btns"><button type="button" class="idp-ghost" data-idp-cancel>Cancel</button><button type="submit" class="idp-primary"' + (S.busy ? ' disabled' : '') + '>Start</button></div>'
      + '</form>';
  }

  function row(i) {
    var open = i.state === 'open', pending = open && !!i.request, l = line(i);
    var acts = '';
    if (open) {
      acts = '<button type="button" class="idp-btn" data-idp-go="' + esc(i.id) + '">Start</button>';
      if (!pending) acts += '<button type="button" class="idp-more" aria-label="More actions" aria-expanded="' + (S.menu === i.id) + '" data-idp-menu="' + esc(i.id) + '">' + DOTS + '</button>';
    } else if (!i.request) {
      acts = '<button type="button" class="idp-ghost" data-idp-state="open" data-id="' + esc(i.id) + '">Open again</button>';
    }
    var menu = S.menu === i.id && open ? '<div class="idp-acts"><button type="button" class="idp-ghost" data-idp-state="done" data-id="' + esc(i.id) + '">Mark done</button><button type="button" class="idp-ghost" data-idp-state="dropped" data-id="' + esc(i.id) + '">Drop</button></div>' : '';
    return '<li class="idp-row' + (open ? '' : ' is-closed') + '" data-idea="' + esc(i.id) + '">'
      + '<div class="idp-main"><p class="idp-text">' + esc(i.text) + '</p>'
      + '<p class="idp-meta"><time datetime="' + esc(i.createdAt) + '" title="' + esc(new Date(i.createdAt).toLocaleString()) + '">' + ago(i.createdAt) + '</time>' + (l ? ' · ' + esc(l) : '') + '</p></div>'
      + '<div class="idp-row-acts">' + acts + '</div>' + menu
      + (S.start === i.id ? startForm(i) : '')
      + '</li>';
  }

  function paint() {
    if (S.on === false) {
      box.innerHTML = '<p class="idp-help" role="status">' + esc(S.error) + '</p>';
      return;
    }
    var form = '<form class="idp-cap" data-idp-add><input name="text" maxlength="2000" autocomplete="off" placeholder="Drop an idea, Enter saves" aria-label="New idea"' + (S.busy ? ' disabled' : '') + '></form>';
    var note = S.note ? '<p class="idp-note" role="status">' + esc(S.note) + '</p>' : '';
    var err = S.error ? '<p class="idp-err" role="alert">' + esc(S.error) + '</p>' : '';
    var list = '';
    if (S.ideas) {
      var open = S.ideas.filter(function (i) { return i.state === 'open'; });
      var closed = S.ideas.filter(function (i) { return i.state !== 'open'; });
      list = open.length ? '<ul class="idp-list">' + open.map(row).join('') + '</ul>'
        : '<p class="idp-help">' + (closed.length ? 'No open ideas. Drop one in the line above.' : 'No ideas yet. Catch an idea before it is work; start it when it is ready.') + '</p>';
      if (closed.length) {
        list += '<button type="button" class="idp-fold" aria-expanded="' + !S.fold + '" data-idp-fold>Started, done and dropped <span>' + closed.length + '</span></button>'
          + (S.fold ? '' : '<ul class="idp-list">' + closed.map(row).join('') + '</ul>');
      }
    }
    var had = box.querySelector('[data-idp-add] input');
    var keep = had ? had.value : '';
    var focused = had && document.activeElement === had;
    box.innerHTML = form + err + note + list;
    var input = box.querySelector('[data-idp-add] input');
    if (input) { input.value = keep; if (focused) input.focus(); }
  }

  function load() {
    return call('GET', API).then(function (r) {
      if (r.status === 403) { S.on = false; S.error = r.error + (r.hint ? ' ' + r.hint : ''); paint(); return; }
      if (!r.ok) { S.error = 'Could not read the ideas: ' + r.error; paint(); return; }
      S.error = ''; S.ideas = r.body.ideas || []; paint();
    });
  }
  function choices() {
    if (S.choices) return Promise.resolve();
    return call('GET', API + '/choices').then(function (r) { if (r.ok) S.choices = r.body; });
  }

  box.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var f = ev.target;
    if (S.busy) return;
    if (f.hasAttribute('data-idp-add')) {
      var text = f.elements.text.value.trim();
      if (!text) return;
      S.busy = true; S.error = ''; S.note = '';
      call('POST', API, { text: text }).then(function (r) {
        S.busy = false;
        if (!r.ok) { S.error = 'Not saved: ' + r.error; paint(); return; }
        f.elements.text.value = '';
        return load();
      });
      return;
    }
    var id = f.getAttribute('data-idp-start');
    if (!id) return;
    var body = { agent: f.elements.agent.value };
    if (f.elements.project.value) body.project = f.elements.project.value;
    var dw = f.elements.doneWhen.value.trim();
    if (dw) body.doneWhen = dw;
    S.busy = true; S.error = ''; paint();
    call('POST', API + '/' + encodeURIComponent(id) + '/start', body).then(function (r) {
      S.busy = false;
      if (!r.ok) { S.error = 'Not started: ' + r.error; paint(); return; }
      S.start = '';
      var who = agentName(r.body.idea && r.body.idea.agent || body.agent);
      S.note = r.body.existing ? 'Already started: it is the same task.' : 'Started. ' + who + ' picks it up within a minute; it shows on your Desk when it needs you.';
      return load();
    });
  });

  box.addEventListener('click', function (ev) {
    var t = ev.target.closest('button');
    if (!t || S.busy) return;
    if (t.hasAttribute('data-idp-fold')) { S.fold = !S.fold; paint(); return; }
    if (t.hasAttribute('data-idp-cancel')) { S.start = ''; paint(); return; }
    var go = t.getAttribute('data-idp-go');
    if (go) { S.start = S.start === go ? '' : go; S.menu = ''; S.note = ''; paint(); choices().then(paint); return; }
    var m = t.getAttribute('data-idp-menu');
    if (m) { S.menu = S.menu === m ? '' : m; paint(); return; }
    var st = t.getAttribute('data-idp-state');
    if (st) {
      S.busy = true; S.menu = '';
      call('POST', API + '/' + encodeURIComponent(t.getAttribute('data-id')), { state: st }).then(function (r) {
        S.busy = false;
        S.error = r.ok ? '' : 'Not saved: ' + r.error;
        return load();
      });
    }
  });

  function shown() { return !panel.hidden; }
  document.addEventListener('ax-tab', function () { if (shown() && S.on !== false) load(); });
  fetch('/api/app/me', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : {}; }).then(function (me) {
    if (loader) loader.replaceWith(box); else panel.appendChild(box);
    if (me.ideas) {
      S.on = true;
      if (entry) entry.hidden = false;
      if (shown()) load();
    } else {
      S.on = false;
      S.error = 'This phone may not use the Ideas inbox. On the computer, run: agentx app ideas ' + (me.id || '<device>') + ' on';
      paint();
    }
  }).catch(function () {});
})();
`

export const APP_IDEAS_CSS = `
.idp { display: grid; gap: 10px; min-width: 0; }
.idp *, .idp *::before, .idp *::after { box-sizing: border-box; }
.idp-main { min-width: 0; }
.idp-cap input, .idp-start select, .idp-start input {
  width: 100%; min-height: 44px; padding: 0 12px; font: inherit; font-size: 16px;
  border: var(--ax-border-w) solid var(--ax-border); border-radius: var(--ax-radius-sm); background: var(--ax-surface); color: var(--ax-text);
}
.idp-help, .idp-note { margin: 0; color: var(--ax-text-2); font-size: var(--ax-fs-sm); line-height: 1.5; }
.idp-note { color: var(--ax-text); }
.idp-err { margin: 0; color: var(--ax-red-ink); font-size: var(--ax-fs-sm); }
.idp-list { list-style: none; margin: 0; padding: 0; border: var(--ax-border-w) solid var(--ax-border); border-radius: var(--ax-radius-sm); }
.idp-row { display: grid; grid-template-columns: 1fr auto; gap: 4px 8px; align-items: start; padding: 10px 12px; border-bottom: var(--ax-border-w) solid var(--ax-border); }
.idp-row:last-child { border-bottom: 0; }
.idp-row.is-closed .idp-text { color: var(--ax-text-2); }
.idp-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 15px; line-height: 1.45; }
.idp-meta { margin: 2px 0 0; color: var(--ax-text-2); font-size: var(--ax-fs-xs); }
.idp-row-acts { display: flex; gap: 4px; }
.idp-acts, .idp-start { grid-column: 1 / -1; }
.idp-acts { display: flex; gap: 8px; }
.idp-start { display: grid; gap: 8px; margin-top: 6px; }
.idp-start label { display: grid; gap: 4px; font-size: var(--ax-fs-sm); color: var(--ax-text-2); }
.idp-btns { display: flex; justify-content: flex-end; gap: 8px; }
.idp-btn, .idp-ghost, .idp-primary, .idp-more {
  min-height: 44px; padding: 0 14px; font: inherit; font-size: var(--ax-fs-sm); font-weight: 600; cursor: pointer;
  border-radius: var(--ax-radius-sm); border: var(--ax-border-w) solid var(--ax-border); background: var(--ax-surface); color: var(--ax-text);
}
.idp-ghost, .idp-more { border-color: transparent; background: transparent; color: var(--ax-text-2); }
.idp-more { display: inline-flex; align-items: center; justify-content: center; min-width: 44px; padding: 0; }
.idp-primary { background: var(--ax-primary); color: var(--ax-primary-fg); border-color: var(--ax-primary); }
.idp-primary[disabled] { opacity: .6; }
.idp-fold { display: flex; align-items: center; gap: 6px; min-height: 44px; padding: 0 4px; border: 0; background: none; color: var(--ax-text-2); font: inherit; font-size: var(--ax-fs-xs); font-weight: 600; text-transform: uppercase; letter-spacing: .06em; cursor: pointer; text-align: left; }
.idp-fold span { font-weight: 400; letter-spacing: 0; }
`
