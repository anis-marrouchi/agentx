// --- Phone app: Alerts tab ---
//
// Vanilla browser JS inlined into /app (app.ts). Turns notifications on or
// off for this phone (the browser's Push API, then /api/app/push/*) and
// lists recent pushes from /api/app/alerts. Reuses the fx-* styles from
// app-fleet.css.ts. With notifications on, a switch turns off the ones for
// a chat answer that finishes while the phone looks elsewhere (#265); the
// setting is kept on the computer, per phone (POST /api/app/push/prefs).
//
// This string lives inside a TypeScript template literal: no backslashes,
// no dollar-brace and no backticks in it, or the inlined script breaks.

export const APP_ALERTS_SCRIPT = `
(function () {
  var panel = document.getElementById('panel-alerts');
  if (!panel) return;
  // The per-phone switches (channels/push-prefs.ts), by their API field.
  var SWITCHES = [
    { id: 'al-finish', field: 'chatFinish', label: 'When a chat answer finishes', hint: 'Only for conversations you are not looking at' },
    { id: 'al-decision', field: 'decision', label: 'When a decision waits for you', hint: 'Desk cards and requests that need your answer' },
  ];
  panel.innerHTML = '<h2>Alerts</h2>' +
    '<div class="fx-card"><div class="fx-row"><h3>Notifications on this phone</h3><span id="al-pill" class="fx-pill"></span></div>' +
    '<p id="al-text" class="fx-muted">Checking…</p>' +
    // When notifications cannot be on, one link to the steps that fix it (#2651).
    '<p id="al-help" hidden><a href="https://agentx-docs.pages.dev/dashboard/mobile-alerts#if-something-is-wrong" target="_blank" rel="noopener">How to fix this</a></p>' +
    '<div class="fx-row fx-gap"><button type="button" id="al-btn" class="fx-btn fx-primary" hidden></button></div>' +
    SWITCHES.map(function (w) {
      return '<div id="' + w.id + '" class="fx-row al-finish" hidden><p id="' + w.id + '-l">' + w.label + '<small>' + w.hint + '</small></p>' +
        '<button type="button" id="' + w.id + '-sw" class="fx-switch" role="switch" aria-checked="true" aria-labelledby="' + w.id + '-l" data-field="' + w.field + '"><span></span></button></div>';
    }).join('') +
    '<p id="al-error" class="fx-error fx-bad" role="alert"></p></div>' +
    '<div id="al-recent-head" class="fx-row"><h3 class="fx-sub">Recent</h3><button type="button" id="al-read-all" class="fx-btn">Mark all read</button></div><ul id="al-list" class="fx-list"></ul>';
  var pill = document.getElementById('al-pill');
  var text = document.getElementById('al-text');
  var btn = document.getElementById('al-btn');
  var err = document.getElementById('al-error');
  var list = document.getElementById('al-list');
  var server = null;
  var busy = false;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function ago(ms) {
    var s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' d ago';
  }
  function api(method, path, body) {
    return fetch(path, {
      method: method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) {
      if (r.status === 401) { location.reload(); throw new Error('not paired'); }
      return r.json().catch(function () { return {}; }).then(function (b) {
        if (!r.ok) throw new Error(b.error || ('HTTP ' + r.status));
        return b;
      });
    });
  }
  // The VAPID key arrives base64url-encoded; the Push API wants bytes.
  function keyBytes(b64) {
    var s = b64.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var raw = atob(s);
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function supported() {
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }
  // The key this phone subscribed with. When the computer's keys are
  // replaced, the old subscription can never be delivered to, so it is
  // dropped and the card offers Turn on again.
  function savedKey() { try { return localStorage.getItem('ax-push-key'); } catch (e) { return null; } }
  function saveKey(k) { try { if (k) localStorage.setItem('ax-push-key', k); else localStorage.removeItem('ax-push-key'); } catch (e) {} }
  function register(sub) {
    var body = sub.toJSON();
    body.publicKey = server.publicKey;
    return api('POST', '/api/app/push/subscribe', body).then(function () { saveKey(server.publicKey); });
  }
  function currentSub() {
    return navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); });
  }
  function show(state, message, action) {
    pill.textContent = state === 'on' ? 'On' : state === 'off' ? 'Off' : 'Unavailable';
    pill.className = 'fx-pill ' + (state === 'on' ? 'fx-on' : state === 'off' ? 'fx-warn' : 'fx-off');
    text.textContent = message;
    document.getElementById('al-help').hidden = state !== 'na';
    btn.hidden = !action;
    // Settable before notifications are turned on, so it is ready then.
    SWITCHES.forEach(function (w) {
      document.getElementById(w.id).hidden = state === 'na';
      if (server) document.getElementById(w.id + '-sw').setAttribute('aria-checked', server[w.field] === false ? 'false' : 'true');
    });
    if (action) { btn.textContent = action; btn.className = 'fx-btn ' + (action === 'Turn off' ? 'fx-danger-o' : 'fx-primary'); }
  }

  function refresh() {
    err.textContent = '';
    if (!supported()) {
      show('na', 'This browser can’t receive notifications here. On an iPhone, add the app to the Home Screen first (Share, then Add to Home Screen), then open it from there.');
      return Promise.resolve();
    }
    return api('GET', '/api/app/push').then(function (s) {
      server = s;
      if (!s.available) { show('na', s.reason || 'Notifications are not set up on this computer.'); return; }
      if (Notification.permission === 'denied') {
        show('na', 'Notifications are blocked for this app. Allow them in the phone’s settings for this app, then come back.');
        return;
      }
      return currentSub().then(function (sub) {
        var offer = function () { show('off', 'Turn on to get a notification when an agent needs you.', 'Turn on'); };
        if (!sub) { offer(); return; }
        if (savedKey() !== s.publicKey) {
          // Made with keys this computer no longer has: it can't be used.
          saveKey(null);
          return sub.unsubscribe().then(offer, offer);
        }
        // The computer may have lost it (the phone was re-paired): send it again.
        var sync = s.subscriptions > 0 ? Promise.resolve() : register(sub);
        return sync.then(function () { show('on', 'This phone gets a notification when an agent needs you.', 'Turn off'); });
      });
    }).catch(function (e) { show('na', 'Could not check notifications: ' + e.message); });
  }

  function turnOn() {
    return Notification.requestPermission().then(function (p) {
      if (p !== 'granted') throw new Error('Notifications were not allowed.');
      return navigator.serviceWorker.ready;
    }).then(function (reg) {
      // A subscription made with older keys can't be reused; replace it.
      return reg.pushManager.getSubscription().then(function (old) {
        return old ? old.unsubscribe() : null;
      }).then(function () {
        return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(server.publicKey) });
      });
    }).then(register);
  }
  function turnOff() {
    return currentSub().then(function (sub) {
      if (!sub) return null;
      var endpoint = sub.endpoint;
      saveKey(null);
      return sub.unsubscribe().then(function () { return api('POST', '/api/app/push/unsubscribe', { endpoint: endpoint }); });
    });
  }
  btn.addEventListener('click', function () {
    if (busy) return;
    busy = true;
    btn.disabled = true;
    err.textContent = '';
    (btn.textContent === 'Turn off' ? turnOff() : turnOn())
      .catch(function (e) { err.textContent = e.message; })
      .then(refresh)
      .then(function () { busy = false; btn.disabled = false; });
  });

  SWITCHES.forEach(function (w) {
    var sw = document.getElementById(w.id + '-sw');
    sw.addEventListener('click', function () {
      var on = sw.getAttribute('aria-checked') !== 'true';
      var change = {};
      change[w.field] = on;
      sw.disabled = true;
      err.textContent = '';
      api('POST', '/api/app/push/prefs', change).then(function (b) {
        if (server) server[w.field] = b[w.field];
        sw.setAttribute('aria-checked', b[w.field] ? 'true' : 'false');
      }).catch(function (e) { err.textContent = e.message; }).then(function () { sw.disabled = false; });
    });
  });

  var read = [], recent = [];
  try { var saved = JSON.parse(localStorage.getItem('ax-alerts-read') || '[]'); if (Array.isArray(saved)) read = saved.slice(-200); } catch (e) {}
  function key(it) { return String(it.id) + ':' + String(it.at); }
  // The computer learns what was read, so it knows the owner saw it (#1138 step B).
  // A mark that does not get there costs nothing: the list still shows it read.
  function tellRead(ids) {
    if (ids.length) api('POST', '/api/app/alerts/read', { ids: ids }).catch(function () { return null; });
  }
  function saveRead() { read = read.slice(-200); try { localStorage.setItem('ax-alerts-read', JSON.stringify(read)); } catch (e) {} }
  function paintRecent() {
    var unread = recent.filter(function (it) { return read.indexOf(key(it)) < 0; }).length;
    var tab = document.getElementById('tab-alerts');
    tab.classList.toggle('has-unread', unread > 0);
    tab.setAttribute('aria-label', unread ? 'Alerts, ' + unread + ' unread' : 'Alerts');
    document.getElementById('al-read-all').disabled = !unread;
    if (!recent.length) { list.innerHTML = '<li class="fx-muted">No notifications yet.</li>'; return; }
    list.innerHTML = recent.map(function (it, i) {
      var unseen = read.indexOf(key(it)) < 0;
      var link = /^https?:/i.test(it.url || '')
        ? '<a href="' + esc(it.url) + '" target="_blank" rel="noopener noreferrer">Open</a>'
        : /^[/]app#chat=c[a-z0-9]+$/.test(it.url || '') ? '<a href="' + esc(it.url) + '">Open</a>' : '';
      return '<li data-alert="' + i + '" class="' + (unseen ? 'al-unread' : '') + '"><button type="button" class="al-item" aria-label="' + esc(it.title + (unseen ? ', unread. Mark as read' : ', read')) + '">' +
        '<span class="fx-row"><strong>' + esc(it.title) + '</strong><span class="fx-muted">' + esc(ago(it.at)) + '</span></span>' +
        '<span class="al-body">' + esc(it.body) + '</span></button>' + link + '</li>';
    }).join('');
  }
  list.addEventListener('click', function (ev) {
    var row = ev.target.closest('[data-alert]');
    if (!row) return;
    var it = recent[+row.getAttribute('data-alert')];
    if (!it || read.indexOf(key(it)) >= 0) return;
    read.push(key(it)); saveRead(); tellRead([it.id]);
    // Do not replace a focused button or interrupt a link's default action.
    row.classList.remove('al-unread');
    row.querySelector('button').setAttribute('aria-label', it.title + ', read');
    var unread = recent.filter(function (x) { return read.indexOf(key(x)) < 0; }).length;
    var tab = document.getElementById('tab-alerts');
    tab.classList.toggle('has-unread', unread > 0);
    tab.setAttribute('aria-label', unread ? 'Alerts, ' + unread + ' unread' : 'Alerts');
    document.getElementById('al-read-all').disabled = !unread;
  });
  document.getElementById('al-read-all').addEventListener('click', function () {
    var ids = [];
    recent.forEach(function (it) { if (read.indexOf(key(it)) < 0) { read.push(key(it)); ids.push(it.id); } });
    saveRead(); paintRecent(); tellRead(ids);
  });
  function loadRecent() {
    return api('GET', '/api/app/alerts').then(function (b) {
      recent = b.items || []; paintRecent();
    }).catch(function (e) { list.innerHTML = '<li class="fx-bad">Could not load notifications: ' + esc(e.message) + '</li>'; });
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', function (ev) {
      var d = ev.data || {};
      if (d.type === 'agentx-push') loadRecent();
      if (d.type === 'agentx-open' && d.url) location.href = d.url;
    });
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) loadRecent(); });
  refresh();
  loadRecent();
})();
`
