// --- The Hub follows the live stream instead of a 60 s reload (#2101 R21b) ---
//
// Spliced into WALL_PAGE_SCRIPT's closure, so it uses that script's S, $(),
// load(), loadWall(), loadRest(), render() and fdPaintSync().
//
// Before: every 60 s the Hub read all of its data again (the feed and a
// dozen side reads) and render() drew whole sections again, changed or not.
// Now the one live connection (/api/live/stream, wall-task.client.ts
// followLive) says when work started or ended: the set of running tasks on
// every machine. When that set changes the feed is read again, once, after a
// short pause, and only the parts whose data changed are drawn again
// (syncKey in loadWall, setHtml). A safety read still runs every 5 min, for
// changes no run makes (a note on an issue, a close by hand). With no stream
// open (a narrow screen, which has no tree; or the stream is down) the feed
// alone is read every minute: no side reads, and no repaint when unchanged.
//
// syncSig, syncPlan, syncKey and setHtml are plain functions with no
// browser state, so test/wall-sync.test.ts runs them as they are.

export const SYNC_DEBOUNCE_MS = 2000
export const SYNC_MIN_GAP_MS = 15000
export const SYNC_SAFETY_MS = 300000
export const SYNC_NO_STREAM_MS = 60000

export const WALL_SYNC_SCRIPT = String.raw`
  var SYNC_DEBOUNCE_MS = ${SYNC_DEBOUNCE_MS}, SYNC_MIN_GAP_MS = ${SYNC_MIN_GAP_MS}, SYNC_SAFETY_MS = ${SYNC_SAFETY_MS}, SYNC_NO_STREAM_MS = ${SYNC_NO_STREAM_MS};
  // The page reads everything once as it opens (load() at the end of the script).
  var SYNC = { sig: null, timer: null, lastAt: Date.now(), restAt: Date.now() };
  /** What work is running on every machine, as one string: its runs' ids, sorted. */
  function syncSig(live) {
    var ids = [];
    ((live && live.nodes) || []).forEach(function (n) {
      if (!n) return;
      (n.agents || []).forEach(function (a) {
        if (!a) return;
        (a.runningTasks || []).forEach(function (t) { if (t && t.id) ids.push(String(n.name || '') + '/' + t.id); });
      });
    });
    return ids.sort().join(',');
  }
  /** When to read the feed again: -1 not now, else in how many ms.
   *  A first snapshot only notes what runs (the page just read the feed). */
  function syncPlan(prevSig, sig, lastAt, now) {
    if (prevSig === null || prevSig === sig) return -1;
    return Math.max(SYNC_DEBOUNCE_MS, lastAt + SYNC_MIN_GAP_MS - now);
  }
  /** Two feed reads say the same thing: the read times aside. */
  function syncKey(d) {
    return JSON.stringify(d, function (k, v) { return k === 'syncedAt' ? undefined : v; });
  }
  /** Writes the HTML only when it differs from what this element was last
   *  given: a section whose data did not change is left as it is. */
  function setHtml(el, html) {
    if (!el) return false;
    if (el._axHtml === html) return false;
    el._axHtml = html;
    el.innerHTML = html;
    return true;
  }
  /** Each live snapshot: work started or ended somewhere, so read the feed. */
  function syncOnSnapshot(live) {
    var sig = syncSig(live), prev = SYNC.sig;
    SYNC.sig = sig;
    if (SYNC.timer) return;
    var wait = syncPlan(prev, sig, SYNC.lastAt, Date.now());
    if (wait < 0) return;
    SYNC.timer = setTimeout(function () { SYNC.timer = null; syncFeed(); }, wait);
  }
  /** The stream is back after a drop (a daemon restart): read the feed at
   *  once. A read made while the daemon was down failed, and the running work
   *  may look the same as before, so no snapshot would ask for one: the sync
   *  line would say "Not synced since" until the 5 min safety read. */
  function syncOnReconnect(live) {
    SYNC.sig = syncSig(live);
    if (SYNC.timer) { clearTimeout(SYNC.timer); SYNC.timer = null; }
    syncFeed();
  }
  /** Read the feed again; the side reads too when they are 5 min old. */
  function syncFeed() {
    SYNC.lastAt = Date.now();
    // loadWall paints the sync line before this runs: paint it again when a
    // failed read is now cleared.
    loadWall().then(function () { var was = S.loadFailed; S.loadFailed = false; if (was) syncPaintLine(); }).catch(function () { S.loadFailed = true; if (S.data) render(); });
    if (Date.now() - SYNC.restAt >= SYNC_SAFETY_MS) { SYNC.restAt = Date.now(); loadRest(); }
  }
  /** The sync line while the live stream is down and being opened again. */
  function syncPaintLine() {
    if (S.data) fdPaintSync(S.data.syncedAt, !!S.loadFailed);
  }
  /** The stream was closed on purpose (no longer wanted), not dropped: stop
   *  saying "Reconnecting", so "Not synced since" can show when it is due. */
  function syncStreamOff() {
    if (!S.liveDown) return;
    S.liveDown = false;
    syncPaintLine();
  }
  // The safety read, for changes no run makes: every 5 min while the stream
  // is open. With no stream (a narrow screen has no tree, so no stream; or it
  // is down) the feed alone is read every minute, and drawn only if it changed.
  setInterval(function () {
    if (document.hidden) return;
    var since = Date.now() - SYNC.lastAt;
    if (since >= SYNC_SAFETY_MS) { SYNC.restAt = Date.now(); SYNC.lastAt = Date.now(); load(); }
    else if (!S.liveEs && since >= SYNC_NO_STREAM_MS) syncFeed();
  }, 30000);
  // Back on the tab after a while: read once, at once.
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && Date.now() - SYNC.lastAt >= SYNC_SAFETY_MS) syncFeed();
  });
`
