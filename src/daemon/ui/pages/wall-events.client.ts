// --- Hub Events view, browser side (#1648) ---
//
// Spliced into WALL_PAGE_SCRIPT's closure, so it uses that script's esc(),
// getJson(), nameOf(), taskHref() and render(), the Jobs page's jlSpan()
// and jlStamp(), and the shared hubFoldHtml() (hub-folds.ts). Reads only
// /api/admin/wall/events: the named events and announcements every machine
// holds, the wakes each one caused, and the events sent in reply, grouped
// under the event that caused them. Nothing here sends anything.
//
// One row per event that started something, split by hairlines like the
// Jobs page (#3095). Its wakes fold under the row (closed at first, the
// reader's choice kept by hub-folds.ts): one line per subscriber with the
// same state pill as Jobs (ran / waited N min / held / timed out / skipped).
// The replies sit under it, each with its own wakes.
//
// renderEvents(view) is the one call the Wall's render() makes. It loads
// the feed the first time the view opens; refreshEvents() runs with the
// Wall's own refresh.

export const WALL_EVENTS_SCRIPT = String.raw`
  var EV = { data: null, loading: false };
  var EV_LABEL = { waiting: 'waiting', held: 'held', running: 'running', ran: 'ran', failed: 'failed', 'timed-out': 'timed out', dropped: 'gave up', skipped: 'skipped', noticed: 'notice' };
  /** The Jobs page's state pill tones (wjl__st), so a state looks the same on both pages. */
  var EV_TONE = { ran: 'done', running: 'working', waiting: 'blocked', held: 'blocked', failed: 'stalled', 'timed-out': 'stalled', dropped: 'stalled', skipped: 'done', noticed: 'done' };
  var EV_BAD = { failed: 1, 'timed-out': 1, dropped: 1 };
  /** Waited this long before its turn began: shown when it is worth saying. */
  var EV_LATE_MS = 60000;
  function evNodeOf(name) {
    return ((S.live && S.live.nodes) || []).filter(function (n) { return n.name === name; })[0] || null;
  }
  function evAt(iso) {
    var ms = Date.parse(iso);
    if (!ms) return '';
    return '<time datetime="' + esc(new Date(ms).toISOString()) + '" title="' + esc(jlStamp(ms)) + '">' + esc(jlSpan(Date.now() - ms)) + ' ago</time>';
  }
  function evWake(w, multi) {
    var late = w.waitedMs != null && w.waitedMs >= EV_LATE_MS;
    var label = EV_LABEL[w.status] || w.status;
    if (late && (w.status === 'ran' || w.status === 'running' || w.status === 'failed')) label += ', waited ' + jlSpan(w.waitedMs);
    else if (w.status === 'waiting' || w.status === 'held' || w.status === 'timed-out') label += w.waitedMs != null ? ' ' + jlSpan(w.waitedMs) : '';
    if (w.attempts > 1) label += ' · try ' + w.attempts;
    var why = [w.reason, w.error].filter(Boolean).join(' — ');
    var who = esc(nameOf(w.agentId)) + (multi ? ' <span class="k">on ' + esc(w.node) + '</span>' : '');
    var pill = '<span class="wjl__st is-' + (EV_TONE[w.status] || 'done') + '">' + esc(label) + '</span>';
    var run = w.taskId ? '<a class="wev__run" href="' + esc(taskHref(w.taskId, w.agentId, evNodeOf(w.node), w.status !== 'running')) + '">Open run</a>' : '';
    return '<li class="wev__wake"><span class="wev__who">' + who + '</span>' + pill + run +
      (why ? '<p class="wev__why">' + esc(why) + '</p>' : '') + '</li>';
  }
  function evWakes(id, wakes, multi, reply) {
    // A reply that woke nobody says nothing: the list stays compact.
    if (!wakes.length) return reply ? '' : '<p class="wev__none">No subscriber was woken.</p>';
    var counts = {};
    wakes.forEach(function (w) { counts[w.status] = (counts[w.status] || 0) + 1; });
    var line = Object.keys(counts).map(function (k) { return counts[k] + ' ' + (EV_LABEL[k] || k); }).join(' · ');
    return hubFoldHtml('events.w.' + id, 'Wakes: ' + line, wakes.length,
      '<ul class="wev__wakes">' + wakes.map(function (w) { return evWake(w, multi); }).join('') + '</ul>',
      { start: 'closed', cls: 'wev__fold', esc: esc });
  }
  function evHead(e, multi) {
    var who = e.agentId ? esc(nameOf(e.agentId)) + (multi ? ' <span class="k">on ' + esc(e.node) + '</span>' : '') : esc(e.node);
    return '<div class="wev__head"><span class="wev__type" title="' + esc(e.id) + '">' + esc(e.type) + '</span>' +
      (e.summary && e.summary !== e.type ? '<p class="wev__sum">' + esc(e.summary) + '</p>' : '') +
      '<p class="wev__facts"><span>by ' + who + '</span><span>' + evAt(e.at) + '</span>' +
      (e.ref ? '<span class="wev__ref">ref ' + esc(e.ref) + '</span>' : '') + '</p></div>';
  }
  function evCard(t, multi) {
    var replies = t.replies || [];
    var bad = (t.wakes || []).some(function (w) { return EV_BAD[w.status]; }) ||
      replies.some(function (r) { return (r.wakes || []).some(function (w) { return EV_BAD[w.status]; }); });
    return '<article class="wev' + (bad ? ' is-stalled' : '') + '" id="event-' + esc(t.event.id) + '">' + evHead(t.event, multi) + evWakes(t.event.id, t.wakes || [], multi) +
      (replies.length ? '<ol class="wev__replies" aria-label="Replies to ' + esc(t.event.type) + '">' + replies.map(function (r) {
        return '<li class="wev__reply">' + evHead(r.event, multi) + evWakes(r.event.id, r.wakes || [], multi, true) + '</li>';
      }).join('') + '</ol>' : '') + '</article>';
  }
  function evList() {
    var v = EV.data;
    if (!v) return '<p class="ax-wall__empty">Loading…</p>';
    if (v.error) return '<p class="ax-wall__empty" role="alert">Could not load the events: ' + esc(v.error) + ' <button type="button" class="ax-btn ax-btn--ghost" data-evretry>Try again</button></p>';
    var nodes = v.nodes || [], down = nodes.filter(function (n) { return !n.ok; });
    var multi = nodes.length > 1;
    var c = v.counts || {};
    var bad = (c.timedOut || 0) + (c.failed || 0);
    var head = '<p class="wev__counts">' + (c.events || 0) + ' events · ' + (c.wakes || 0) + ' wakes: ' + (c.ran || 0) + ' ran, ' + (c.waiting || 0) + ' waiting, ' +
      '<span' + (bad ? ' class="is-bad"' : '') + '>' + (c.timedOut || 0) + ' timed out or gave up, ' + (c.failed || 0) + ' failed</span>, ' + (c.skipped || 0) + ' skipped' + (c.noticed ? ', ' + c.noticed + ' kept as notices' : '') +
      (v.total > (v.threads || []).length ? ' · newest ' + v.threads.length + ' of ' + v.total + ' shown' : '') + '</p>' +
      (down.length ? '<p class="wev__warn" role="status">' + down.map(function (n) { return esc(n.name) + ': ' + esc(n.error || 'did not answer'); }).join(' · ') +
        '. Its events and wakes are missing; the rest still shows.</p>' : '');
    var list = v.threads || [];
    if (!list.length) return head + '<p class="ax-wall__empty">No named event or announcement since the daemons last started. Send one with <code>agentx events emit &lt;name&gt;</code>.</p>';
    return head + '<div class="wev__list">' + list.map(function (t) { return evCard(t, multi); }).join('') + '</div>';
  }
  async function loadEvents() {
    EV.loading = true;
    try { EV.data = await getJson('/api/admin/wall/events'); } catch (e) { EV.data = { error: e.message }; }
    EV.loading = false;
    render();
  }
  function refreshEvents() { if (EV.data) loadEvents(); }
  /** Called from the Wall's render(), after its own views are painted. */
  function renderEvents(view) {
    var on = view === 'events';
    $('wall-events').hidden = !on;
    if (on) {
      $('wall-count').hidden = true;
      $('wall-profile').hidden = true;
      if (!EV.data && !EV.loading) loadEvents();
      setHtml($('wall-events'), evList());
    }
    var n = EV.data && EV.data.counts ? EV.data.counts.events : 0;
    $('wall-ev-n').textContent = n ? String(n) : '';
  }
  document.addEventListener('click', function (ev) {
    if (!ev.target.closest('[data-evretry]')) return;
    EV.data = null;
    loadEvents();
  });
`

// The row, its facts line and the reply rail follow the Jobs page
// (WALL_JOBLEDGER_CSS, approved in #2574); the state pills are its wjl__st.
export const WALL_EVENTS_CSS = `
.wev__counts { margin: 12px 16px 8px; font-size: var(--ax-fs-xs); color: var(--ax-muted); }
.wev__counts .is-bad { color: var(--ax-red-ink); }
.wev__warn { margin: 0 16px 8px; padding: 6px 10px; border-radius: var(--ax-radius-sm); background: color-mix(in oklch, var(--ax-amber) 14%, transparent); font-size: var(--ax-fs-sm); }
.wev__list { border-top: 1px solid var(--ax-border); }
.wev { border-bottom: 1px solid var(--ax-border); border-left: 3px solid transparent; padding: 10px 16px 10px 13px; }
.wev.is-stalled { border-left-color: var(--ax-red); }
.wev__head { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.wev__type { font-family: var(--ax-mono); font-size: var(--ax-fs-sm); font-weight: 600; overflow-wrap: anywhere; }
.wev__sum { margin: 0; overflow-wrap: anywhere; }
.wev__facts { display: flex; flex-wrap: wrap; gap: 2px 14px; margin: 0; font-size: var(--ax-fs-xs); color: var(--ax-muted); }
.wev__facts > span { overflow-wrap: anywhere; min-width: 0; }
.wev__ref { font-family: var(--ax-mono); }
.wev .k { color: var(--ax-muted); }
.wev__none { margin: 6px 0 0; font-size: var(--ax-fs-xs); color: var(--ax-muted); }
/* A fold inside a row, not a section title: sentence case, the count beside the title (as on Jobs' state fold). */
.wev .wev__fold > summary { margin: 4px 0 0; padding: 4px 6px 4px 0; font-size: var(--ax-fs-xs); font-weight: 500; letter-spacing: normal; text-transform: none; }
.wev__fold .axp-fold__t { flex: none; }
.wev__wakes { list-style: none; margin: 0 0 4px; padding: 0 0 0 12px; border-left: 2px solid var(--ax-border-2); display: grid; gap: 6px; }
.wev__wake { display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: center; font-size: var(--ax-fs-sm); }
.wev__wake .wjl__st { font-size: var(--ax-fs-xs); padding: 1px 8px; }
.wev__run { font-size: var(--ax-fs-xs); font-weight: 600; color: var(--ax-accent); text-decoration: none; }
.wev__run:hover { text-decoration: underline; }
.wev__why { flex-basis: 100%; margin: 0; font-size: var(--ax-fs-xs); color: var(--ax-muted); overflow-wrap: anywhere; }
.wev__replies { list-style: none; margin: 8px 0 0; padding: 0 0 0 12px; border-left: 2px solid var(--ax-border-2); display: grid; gap: 10px; }
#wall-events > .ax-wall__empty { padding: 32px 16px; text-align: center; }
`
