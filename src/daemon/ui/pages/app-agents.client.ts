// --- Phone app: the Agents tab (#2101 C1a) ---
//
// The Hub's left column on the phone: the same rows (hub-agents.ts
// hubAgentRows, sent by GET /api/app/hub/agents) drawn by the same
// haListHtml, with the Hub's styles (hub-nav.ts HUB_NAV_CSS). A tap on a
// working agent opens the run it is on (#2874, agTapOpens); on any other
// agent a new Chat with it: the agent is looked up in the Chat picker's
// list (GET /api/app/agents) for the node the Chat sends to.
//
// Needs haListHtml and its helpers and agTapOpens through injectFns, and
// the lucide icons as HA_IC (app.ts). Working lists every run of every
// machine with All / Phone / Desktop / Mesh chips (#3119, haLiveRunsHtml);
// the Hub's side menu has none. No runHref: the tap is handled here, so no
// row links a run.
// This string lives inside a TypeScript template literal: no backslashes,
// no dollar-brace and no backticks in it, or the inlined script breaks.

export const APP_AGENTS_SCRIPT = `
(function () {
  var panel = document.getElementById('panel-agents');
  if (!panel) return;
  var box = document.createElement('div');
  box.className = 'lt ha ag';
  // The server renders the shared loader (afLoaderHtml) as the placeholder.
  var wait = panel.querySelector('.ax-af-loader');
  if (wait) wait.replaceWith(box); else panel.appendChild(box);
  // New agent and the restart, for a phone that may manage agents (#2144 PR 2, app-agents-manage.client.ts).
  var head = document.createElement('div');
  head.id = 'agm-phone-head';
  panel.insertBefore(head, box);
  box.innerHTML = '<p class="ha__empty">Loading the agents…</p>';
  // open: the folds the reader opened (haListHtml's HaOpen); Working starts open, the rest folded.
  // from: the Working chip picked (#3119), All until the reader picks another.
  var S = { model: null, open: { needs: false, working: false, idle: false, work: true, done: false, needsAll: false }, loading: false, from: 'all' };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function age(ms) {
    var s = Math.max(0, ms / 1000);
    if (s < 60) return 'now';
    if (s < 3600) return Math.round(s / 60) + ' min';
    if (s < 86400) return Math.round(s / 3600) + ' h';
    return Math.round(s / 86400) + ' d';
  }
  function paint() {
    if (!S.model) return;
    var cur = window.AXChat && window.AXChat.target() ? window.AXChat.target().agent : '';
    var manage = window.AXAgm && window.AXAgm.on();
    // Needs you shows the desktop's number (#2651): the server's waiting count.
    var draw = manage ? { ic: HA_IC, acts: 'menu' } : { ic: HA_IC };
    if (typeof S.model.waiting === 'number') draw.needs = S.model.waiting;
    var m = S.model, runs = m.runs || [];
    if (!m.rows.length && !runs.length) { box.innerHTML = haListHtml(m, cur || '', S.open, esc, age, draw); return; }
    // Working lists runs, not agents (#3119): every run on every machine,
    // between Needs you and the rest, under the All / Phone / Desktop / Mesh chips.
    function part(states) {
      var rows = m.rows.filter(function (r) { return states.indexOf(r.state) >= 0; });
      return rows.length ? haListHtml({ rows: rows, counts: m.counts }, cur || '', S.open, esc, age, draw) : '';
    }
    box.innerHTML = part(['needs', 'failed']) + haLiveRunsHtml(runs, S.from, S.open, m.down || [], esc, age, HA_IC) + part(['done', 'idle']);
  }
  function refresh() {
    if (panel.hidden || S.loading || document.visibilityState !== 'visible') return;
    S.loading = true;
    var d = new Date(); d.setHours(0, 0, 0, 0);
    fetch('/api/app/hub/agents?dayStart=' + d.getTime(), { credentials: 'same-origin' }).then(function (r) {
      if (r.status === 401) { location.reload(); return null; }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (m) {
      S.loading = false;
      if (!m) return;
      S.model = m;
      paint();
      if (window.AXAgm) window.AXAgm.seen(m.rows);
    }).catch(function () {
      S.loading = false;
      if (!S.model) box.innerHTML = '<p class="ha__empty">Could not reach the machines just now; trying again.</p>';
    });
  }

  function showChat() {
    var tab = document.getElementById('tab-chat');
    if (tab) tab.click();
  }
  // A tap on a working agent opens the run it is on (#2874): its
  // conversation in Chat, with what was said and the live stream, when the
  // run is one of this phone's chats; else the run in the Live sheet.
  // Any other row opens a new Chat with the agent.
  function openTapped(row) {
    var go = agTapOpens(row);
    if (go.kind === 'conversation') return openConversation(row, go.id);
    if (go.kind === 'run') return openRun(row);
    openChat(row);
  }
  // Conversations are kept per phone: one started on another device is
  // not here, so a 404 follows the run in the Live sheet instead.
  function openConversation(row, id) {
    fetch('/api/app/conversations/' + encodeURIComponent(id) + '?peek=1', { credentials: 'same-origin' }).then(function (r) {
      if (!r.ok || !window.AXChat || !window.AXChat.open) return openRun(row);
      window.AXChat.open(id);
      showChat();
    }).catch(function () { openRun(row); });
  }
  function openRun(row) {
    if (!window.AXLive) return openChat(row);
    window.AXLive.open({ taskId: row.taskId, agentId: row.id, agentName: row.name, nodeName: row.node, channel: row.channel || 'Run', preview: row.line });
  }
  // A new Chat with the agent, on the computer it runs on.
  function openChat(row) {
    fetch('/api/app/agents', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : { nodes: [] }; }).then(function (data) {
      var nodes = (data.nodes || []).filter(function (n) {
        return n.target && (n.agents || []).some(function (a) { return a.id === row.id; });
      });
      var n = nodes.filter(function (x) { return x.name === row.node; })[0] || nodes[0];
      if (!n || !window.AXChat || !window.AXChat.with) { flash('Chat cannot reach ' + row.name + ' from this phone.'); return; }
      var a = n.agents.filter(function (x) { return x.id === row.id; })[0];
      window.AXChat.with({ node: n.target, nodeName: n.name, agent: a.id, agentName: a.name, color: a.color });
      showChat();
    }).catch(function () { flash('Could not open the chat. Check the connection and try again.'); });
  }
  function flash(text) {
    var p = panel.querySelector('.ag-note');
    if (!p) { p = document.createElement('p'); p.className = 'ag-note'; p.setAttribute('role', 'status'); panel.insertBefore(p, box); }
    p.textContent = text;
  }

  box.addEventListener('click', function (ev) {
    // The row's "…" (only drawn with app:agents): its menu, not the Chat.
    var dots = ev.target.closest('[data-ha-menu]');
    if (dots) { ev.preventDefault(); ev.stopPropagation(); if (window.AXAgm) window.AXAgm.menu(dots.getAttribute('data-ha-menu'), dots); return; }
    if (ev.target.closest('#agm-menu')) return;
    var chip = ev.target.closest('[data-ag-from]');
    if (chip) { S.from = chip.getAttribute('data-ag-from'); S.open.working = false; paint(); return; }
    var more = ev.target.closest('[data-ha-more]');
    if (more) { var mk = more.getAttribute('data-ha-more') === 'needs' ? 'needsAll' : 'working'; S.open[mk] = !S.open[mk]; paint(); return; }
    var a = ev.target.closest('[data-ha-agent]');
    if (!a || !S.model) return;
    ev.preventDefault();
    var id = a.getAttribute('data-ha-agent');
    // A run row (#3119) opens that run, on the machine it runs on.
    var run = (S.model.runs || []).filter(function (r) { return haRunKey(r) === id; })[0];
    if (run) return openTapped({ id: run.agentId, name: run.agentName, node: run.node, state: 'working', taskId: run.taskId, chatId: run.chatId, channel: run.channel, line: run.line });
    var row = S.model.rows.filter(function (r) { return r.id === id; })[0];
    if (row) openTapped(row);
  });
  box.addEventListener('toggle', function (ev) {
    var k = ev.target.getAttribute && ev.target.getAttribute('data-ha-open');
    if (k) S.open[k] = ev.target.open;
  }, true);

  document.addEventListener('ax-tab', function () { setTimeout(refresh, 0); });
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('online', refresh);
  setInterval(refresh, 15000);
  refresh();
  if (window.AXAgm) window.AXAgm.init({ refresh: function () { S.loading = false; refresh(); }, openChat: openChat }).then(function (on) { if (on) paint(); });
})();
`

export const APP_AGENTS_CSS = `
.ag { margin: 0; }
.ag .ha__row { min-height: 52px; }
.ag .ha__name { font-size: 15px; }
.ag .ha__line { font-size: 13.5px; }
/* One chevron per fold (#2101 C2): the list draws its own lucide chevron,
   so the Fleet tab's "›" on every summary (app-fleet.css.ts) stays off here. */
.ag .ha__h::before { content: none; display: none; }
.ag .ha__fold { margin-top: 0; }
.ag-chips { display: flex; gap: 6px; margin: 2px 0 6px; padding: 0 8px; overflow-x: auto; scrollbar-width: none; }
.ag-chip { display: inline-flex; align-items: center; gap: 4px; min-height: 32px; padding: 0 10px; border: 1px solid var(--ax-border); border-radius: var(--ax-radius-sm); background: var(--ax-surface); color: var(--ax-text-2); font: inherit; font-size: 13px; cursor: pointer; white-space: nowrap; }
.ag-chip[aria-pressed=true] { border-color: var(--ax-text); color: var(--ax-text); font-weight: 500; }
.ag-chip:focus-visible { outline: 2px solid var(--ax-ring); outline-offset: 1px; }
.ag-note { margin: 0 0 8px; font-size: var(--ax-fs-sm); color: var(--ax-text-2); }
`
