// Spliced into WALL_PAGE_SCRIPT's closure. Uses $, esc, headers, act, S,
// buildLast and haChatAgent from the existing Hub script, and the injected
// hubConnState, hubEngineName, hubCliText and hubCliHtml (hub-status.ts),
// and engineIcon (engine-icons.ts) for each engine's own logo (#2272).
// It is painted with the agent list; the plan usage is
// hub-status-usage.client.ts.
import { hubIconMap } from "./hub-lucide"

// The picker's and pop-up's icons (#2113 D1, D3): the script cannot import.
const HSA_ICONS = JSON.stringify(hubIconMap(["check", "plus", "external-link", "loader-circle"], 14))

export const HUB_STATUS_SCRIPT = String.raw`
  // Connection and machine (R25): from the last live read.
  function hsPaintConn() {
    var el = $('hs-conn');
    if (!el) return;
    var c = hubConnState({ live: !!S.live, error: !!S.liveError, online: navigator.onLine !== false });
    el.setAttribute('data-state', c.state);
    $('hs-conn-t').textContent = c.text;
    var nodes = (S.live && S.live.nodes) || [];
    var t = $('hs-node-t');
    if (!t || !nodes.length) return;
    var up = nodes.filter(function (n) { return n.reachable !== false; }).length;
    t.textContent = nodes[0].name + (nodes.length > 1 ? ' +' + (nodes.length - 1) : '');
    $('hs-node').hidden = false;
    $('hs-node').setAttribute('data-tip', nodes.map(function (n) { return n.name + (n.reachable === false ? ' (not reachable)' : ''); }).join(', ') + ' · ' + up + ' of ' + nodes.length + ' reachable');
  }
  window.addEventListener('online', hsPaintConn);
  window.addEventListener('offline', hsPaintConn);

  // The CLI drop-down (R25): the agent in view, or the one picked in it.
  // mark: the button's plain prompt icon, kept for when no agent is in view;
  // ico: the engine whose logo the button shows now ('' for the plain mark).
  var HSC = { open: false, agent: '', note: { kind: '', text: '' }, last: '', mark: null, ico: '' };
  function hsCliAgents() {
    var seen = {}, out = [];
    ((S.live && S.live.nodes) || []).forEach(function (n) {
      (n.agents || []).forEach(function (a) {
        if (!a || !a.id || seen[a.id]) return;
        seen[a.id] = true;
        out.push({ id: a.id, name: a.name || a.id, tier: a.tier || 'claude-code', node: n.name,
          pendingTier: a.pendingTier || '', running: Math.max(a.active || 0, (a.runningTasks || []).length) });
      });
    });
    return out.sort(function (x, y) { return String(x.name).localeCompare(String(y.name)); });
  }
  function hsCliCur() { return HSC.agent || (typeof haChatAgent === 'function' ? haChatAgent() : '') || ''; }
  function hsPaintCli() {
    var b = $('hs-cli');
    if (!b) return;
    // Owner only: Settings writes the engine (window.AX_WALL_SETTINGS is the owner's).
    var list = window.AX_WALL_SETTINGS ? hsCliAgents() : [];
    b.hidden = !list.length;
    if (!list.length) return;
    var cur = hsCliCur();
    var inView = list.find(function (x) { return x.id === cur; });
    $('hs-cli-t').textContent = hubCliText(inView);
    // The engine's own logo on the button (engine-icons.ts, #2272); the plain prompt mark while no agent is in view.
    var icoEl = $('hs-cli-i');
    var icoKey = inView ? inView.tier || 'claude-code' : '';
    if (icoEl && HSC.ico !== icoKey) {
      if (HSC.mark === null) HSC.mark = icoEl.innerHTML;
      HSC.ico = icoKey;
      icoEl.innerHTML = icoKey ? engineIcon(icoKey, 'ax-eng') : HSC.mark;
    }
    if (!HSC.open) return;
    var html = hubCliHtml(list, cur, HSC.note, esc, function (k) { return engineIcon(k, 'ax-eng'); });
    if (html === HSC.last) return;
    // Keep the engine the owner just picked across a repaint.
    var picked = document.querySelector('#hs-cli-pop input[name="hsc-eng"]:checked');
    $('hs-cli-pop').innerHTML = HSC.last = html;
    if (picked) { var again = document.querySelector('#hs-cli-pop input[name="hsc-eng"][value="' + picked.value + '"]'); if (again) again.checked = true; }
  }
  function hsCliOpen(on) {
    HSC.open = on;
    HSC.last = '';
    if (!on) { HSC.agent = ''; HSC.note = { kind: '', text: '' }; }
    $('hs-cli').setAttribute('aria-expanded', String(on));
    $('hs-cli-pop').hidden = !on;
    hsPaintCli();
  }
  async function hsCliSave() {
    var id = hsCliCur(), pick = document.querySelector('#hs-cli-pop input[name="hsc-eng"]:checked');
    var a = hsCliAgents().find(function (x) { return x.id === id; });
    if (!a || !pick) return;
    if (pick.value === (a.pendingTier || a.tier)) { HSC.note = { kind: '', text: a.name + (a.pendingTier ? ' already switches to ' : ' already runs on ') + hubEngineName(pick.value) + '.' }; HSC.last = ''; hsPaintCli(); return; }
    HSC.note = { kind: '', text: 'Switching…' }; HSC.last = ''; hsPaintCli();
    var r = await act('PATCH', '/api/admin/wall/settings/agents', { id: a.id, patch: { tier: pick.value } });
    HSC.note = r.ok ? { kind: 'ok', text: hubCliSavedText(a, pick.value) }
      : { kind: 'err', text: 'Not switched: ' + String(r.error).replace(/\.$/, '') + '.' };
    HSC.last = '';
    hsPaintCli();
  }
  document.addEventListener('click', function (ev) {
    var t = ev.target && ev.target.closest ? ev.target : null;
    if (!t) return;
    if (t.closest('#hs-cli')) { hsCliOpen(!HSC.open); return; }
    if (t.closest('[data-hsc-save]')) { hsCliSave(); return; }
    if (HSC.open && !t.closest('#hs-cli-pop')) hsCliOpen(false);
  });
  document.addEventListener('change', function (ev) {
    var t = ev.target;
    if (t && t.matches && t.matches('[data-hsc-agent]')) { HSC.agent = t.value; HSC.note = { kind: '', text: '' }; HSC.last = ''; hsPaintCli(); }
  });
  // Esc closes either bar popover and gives focus back to its button (C16).
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    if (HSC.open) { hsCliOpen(false); $('hs-cli').focus(); return; }
    var pop = $('hs-acct-pop');
    // Esc in the sign-in pop-up closes the pop-up only (its own cancel event).
    if (HSD.dlg && HSD.dlg.open) return;
    if (pop && !pop.hidden) { pop.hidden = true; $('hs-acct').setAttribute('aria-expanded', 'false'); $('hs-acct').focus(); }
  });

  function hsPaintRunning() {
    hsPaintConn();
    hsPaintCli();
    var el = $('hs-running');
    if (!el) return;
    // No reading yet: the item stays hidden, as Version does (no "—").
    if (!S.live) { el.parentNode.hidden = true; return; }
    el.parentNode.hidden = false;
    // The Hub's Working count (liveWorkCount, #2258); "3 running" when narrow.
    var count = liveWorkCount(S.live.nodes || []).agents;
    el.innerHTML = count + '<span class="hs__long">' + (count === 1 ? ' agent' : ' agents') + '</span> running';
    // The engines in use and the drop-downs (hub-status-usage.client.ts, #2101 R28).
    if (typeof hsuPaint === 'function') hsuPaint();
  }
  function hsPaintVersion() {
    var el = $('hs-version');
    if (!el || !buildLast || !buildLast.version) return;
    // The one place the version shows on a computer (R27); hover tells the rest.
    el.textContent = 'v' + buildLast.version;
    el.parentNode.hidden = false;
    // An old answer (the dashboard or this page could not reach the daemon) says as of when (#2343 C1).
    var asOf = typeof buildAsOf !== 'undefined' && buildAsOf ? ' · as of ' + buildAsOf.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    el.parentNode.setAttribute('data-tip', 'v' + buildLast.version + (buildLast.commit ? ' · ' + buildLast.commit : '') + (buildLast.startedAt ? ' · since ' + buildWhen(new Date(buildLast.startedAt)) : '') + asOf + '. ' + buildTitle(buildLast));
  }
  // CLI accounts (#2101 P9b): owner only; a 403 leaves the button hidden.
  var hsAcct = null, hsAcctNote = '', hsMove = null;
  var HSA_IC = ${HSA_ICONS};
  // The sign-in pop-up for a new account (#2113 D1): the daemon UI's <dialog>, as axConfirm.
  var HSD = { dlg: null, provider: '' };
  function hsDlgAdding() {
    var p = (hsAcct || []).find(function (x) { return x.provider === HSD.provider; });
    return { p: p, l: p ? p.adding : null };
  }
  function hsDlgPaint(force) {
    var d = HSD.dlg;
    if (!d || !d.open) return;
    var a = hsDlgAdding();
    if (!a.p) return;
    if (a.l && a.l.state === 'done') {
      d.close();
      var n = $('hsa-note');
      // #2113 D8: a login already listed adds no row; that row is now in use.
      if (n) n.textContent = a.l.already
        ? (a.l.email || a.l.added || 'This account') + ' is already connected, so no new row was added. It is now in use for new runs.'
        : 'Added ' + (a.l.email || a.l.added || 'the account') + '. Click it to use it for new runs.';
      return;
    }
    // Do not repaint over a code the owner is typing.
    var code = d.querySelector('[data-hsa-code] input');
    if (!force && code && (code.value || document.activeElement === code)) return;
    d.innerHTML = hubAccountDialogHtml(a.p, a.l, esc, HSA_IC);
  }
  function hsDlgOpen(provider) {
    HSD.provider = provider;
    var d = HSD.dlg;
    if (!d) {
      d = HSD.dlg = document.createElement('dialog');
      d.className = 'ax-dialog hsa-dlg';
      d.setAttribute('data-slot', 'dialog');
      d.setAttribute('aria-labelledby', 'hsa-dlg-t');
      // Esc, Cancel or Close: a sign-in still running is stopped and leaves no account.
      d.addEventListener('close', function () {
        var a = hsDlgAdding();
        if (a.l && a.l.state === 'running') hsAccounts({ provider: HSD.provider, action: 'cancel', name: a.l.name });
      });
      document.body.appendChild(d);
    }
    var p = (hsAcct || []).find(function (x) { return x.provider === provider; }) || { provider: provider, label: provider };
    d.innerHTML = hubAccountDialogHtml(p, null, esc, HSA_IC);
    if (!d.open) d.showModal();
    hsAccounts({ provider: provider, action: 'add' }).then(function () { hsDlgPaint(true); var f = d.querySelector('.ax-dialog__f .ax-btn--primary, .ax-dialog__f button'); if (f) f.focus(); });
  }
  // force: the owner acted (a click, a submit). A poll leaves the picker alone
  // while the owner types in it (hubAccountsTyping, #2629 review B1).
  function hsPaintAccounts(force) {
    var b = $('hs-acct'), pop = $('hs-acct-pop');
    if (!b || !hsAcct) return;
    b.hidden = false;
    var said = hubAccountsText(hsAcct, hsMove);
    b.setAttribute('data-tip', 'Accounts · ' + hubAccountsText(hsAcct) + (hsMove ? ' · ' + hubLastMoveText(hsMove, true) : ''));
    b.innerHTML = 'Accounts<span class="hs__acct-s"> · ' + esc(said) + '</span>';
    if (!pop.hidden && (force || !hubAccountsTyping(pop, document.activeElement))) pop.innerHTML = hubAccountsHtml(hsAcct, esc, HSA_IC, hsMove);
    hsDlgPaint(false);
  }
  function hsAccounts(body) {
    return fetch('/api/admin/hub/accounts', body ? { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers()), body: JSON.stringify(body) } : { headers: headers() })
      .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status)); return d; }); })
      .then(function (d) {
        hsAcct = d.providers || []; hsMove = d.lastMove || null; hsAcctNote = d.note || ''; hsPaintAccounts(!!body); hsLoginPoll();
        // A read that merged duplicate accounts says so (#2113 D9); an action's note is shown by its click.
        var n = $('hsa-note'); if (!body && hsAcctNote && n) n.textContent = hsAcctNote;
        return true;
      })
      .catch(function (e) { var n = $('hsa-note'); if (n) n.textContent = 'Not changed: ' + e.message; return false; });
  }
  // While a CLI sign-in waits on the browser (#2113 A3), read again every 3 s
  // so the row turns to Signed in; only while the picker is open.
  var hsLoginT = 0;
  function hsLoginPoll() {
    clearTimeout(hsLoginT);
    var pop = $('hs-acct-pop'), open = (pop && !pop.hidden) || (HSD.dlg && HSD.dlg.open);
    if (open && hsAcct && hubAccountsLoginRunning(hsAcct)) hsLoginT = setTimeout(function () { hsAccounts(); }, 3000);
  }
  document.addEventListener('click', function (ev) {
    var nw = ev.target.closest('[data-hsa-new]');
    if (nw) { ev.preventDefault(); hsDlgOpen(nw.getAttribute('data-hsa-new')); return; }
    if (ev.target.closest('[data-hsa-dlg-cancel], [data-hsa-dlg-close]')) { ev.preventDefault(); if (HSD.dlg) HSD.dlg.close(); return; }
    var use = ev.target.closest('[data-hsa-use]');
    if (use) {
      ev.preventDefault();
      if (use.getAttribute('aria-pressed') === 'true') return;
      var nm0 = use.getAttribute('data-name'), shown = use.querySelector('.hsa__email');
      hsAccounts({ provider: use.getAttribute('data-hsa-use'), action: 'use', name: nm0 }).then(function (ok) { var n = $('hsa-note'); if (ok && n) n.textContent = 'New runs now use ' + (shown ? shown.textContent : nm0) + '.' + (hsAcctNote ? ' ' + hsAcctNote : ''); });
      return;
    }
    var li = ev.target.closest('[data-hsa-login]'), ca = ev.target.closest('[data-hsa-cancel]');
    if (li || ca) {
      ev.preventDefault();
      var t = li || ca, n0 = $('hsa-note');
      if (li && n0) n0.textContent = 'Opening the sign-in…';
      hsAccounts({ provider: t.getAttribute('data-hsa-p'), action: li ? 'login' : 'cancel', name: t.getAttribute('data-name') }).then(function (ok) { var n = $('hsa-note'); if (ok && n) n.textContent = ''; });
      return;
    }
    var b = ev.target.closest('#hs-acct');
    if (b) { var pop = $('hs-acct-pop'); pop.hidden = !pop.hidden; b.setAttribute('aria-expanded', pop.hidden ? 'false' : 'true'); hsPaintAccounts(true); if (!pop.hidden) hsAccounts(); return; }
    var rm = ev.target.closest('[data-hsa-rm]');
    if (rm) { ev.preventDefault(); hsAccounts({ provider: rm.getAttribute('data-hsa-rm'), action: 'remove', name: rm.getAttribute('data-name') }); }
  });
  document.addEventListener('change', function (ev) {
    var au = ev.target.closest && ev.target.closest('[data-hsa-auto]');
    // A refused change puts the box back as it was (#2634 review nit).
    if (au) { hsAccounts({ provider: au.getAttribute('data-hsa-auto'), action: 'auto', on: au.checked }).then(function (ok) { if (!ok) { au.checked = !au.checked; return; } var n = $('hsa-note'); if (n) n.textContent = au.checked ? 'Automatic switch is on.' : 'Automatic switch is off.'; }); return; }
  });
  document.addEventListener('submit', function (ev) {
    var c = ev.target.closest && ev.target.closest('[data-hsa-code]');
    if (c) {
      ev.preventDefault();
      var cv = c.elements.code.value; c.elements.code.value = '';
      hsAccounts({ provider: c.getAttribute('data-hsa-p'), action: 'code', name: c.getAttribute('data-name'), code: cv });
      return;
    }
  });
  // Only the owner's page asks (window.AX_WALL_SETTINGS is set for the owner alone).
  if (window.AX_WALL_SETTINGS) hsAccounts();
  // An automatic switch (#2351) moves the active account without a click:
  // read again with the usage poll so the bar names it (#2634 review S3).
  // Only while the picker is closed; opening it reads again anyway.
  setInterval(function () { var pop = $('hs-acct-pop'); if (window.AX_WALL_SETTINGS && hsAcct && pop && pop.hidden) hsAccounts(); }, 60e3);
  setInterval(hsPaintVersion, 60e3);
`
