// --- Phone app: Settings › Voice (#3269 PR 2) ---
//
// A page opened from More (#settings). It reads and saves the phone's part
// of the voice settings through /api/app/voice/settings (app-voice-settings.ts):
// how Chat talks (live conversation or hold to talk), the live talk engine
// and the talk model. An engine whose key is missing can't be picked: keys
// are added on the computer. Each control saves when it changes and the page
// shows the answer the computer gave: nothing is kept on the phone. Follows
// orca-design: grey chrome, one line of help per control, errors inline.
//
// This string lives inside a TypeScript template literal: no backslashes,
// no dollar-brace and no backticks in it.

export const APP_VOICE_SETTINGS_SCRIPT = `
(function () {
  var panel = document.getElementById('panel-settings');
  if (!panel) return;
  var API = '/api/app/voice/settings';
  var MODES = [['conversation', 'Live conversation'], ['hold', 'Hold to talk']];
  var ENGINES = [['classic', 'This computer'], ['claude', 'Agent voice'], ['gemini', 'Gemini Live'], ['qwen', 'Qwen Live'], ['caption', 'Captions only']];
  var S = { v: null, error: '', note: '', busy: false };
  var box = document.createElement('div');
  box.className = 'vst';
  var loader = panel.querySelector('.ax-af-loader');

  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function call(method, body) {
    return fetch(API, { method: method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (b) { return { ok: r.ok, status: r.status, body: b, error: (b && b.error) || ('HTTP ' + r.status) }; }); })
      .catch(function () { return { ok: false, status: 0, body: {}, error: 'No connection to the computer.' }; });
  }
  function options(list, cur, noKey) {
    return list.map(function (o) {
      var off = o[0] !== cur && noKey && noKey(o[0]);
      return '<option value="' + o[0] + '"' + (o[0] === cur ? ' selected' : '') + (off ? ' disabled' : '') + '>' + o[1] + (off ? ' (add its key on the computer)' : '') + '</option>';
    }).join('');
  }
  function noKey(id) { return (S.v.providers || []).some(function (p) { return p.id === id && p.keySet === false; }); }
  function engineHelp(g) {
    if (noKey(g.engine)) return 'Its key is missing. Add it on the computer, in Settings › Voice.';
    var live = g.jobs && g.jobs.live;
    return g.engine === 'caption' || g.engine === 'classic' || !live || !live.model ? 'What you talk to in a live conversation.' : 'What you talk to in a live conversation. Its model: ' + live.model + '.';
  }
  function paint() {
    var g = S.v && S.v.general;
    var body;
    if (!g) {
      body = '<p class="' + (S.error ? 'vst-err' : 'vst-help') + '">' + esc(S.error || 'Loading your voice settings…') + '</p>'
        + (S.error ? '<button type="button" class="vst-btn" data-vst-retry>Try again</button>' : '');
    } else {
      body = '<section aria-label="Voice"><h3>Voice</h3><div class="vst-list">'
        + '<label class="vst-row"><span><b>Chat talks</b><small>How the microphone works in Chat.</small></span><select data-vst="phoneMode"' + (S.busy ? ' disabled' : '') + '>' + options(MODES, g.phoneMode) + '</select></label>'
        + '<label class="vst-row"><span><b>Live talk engine</b><small>' + esc(engineHelp(g)) + '</small></span><select data-vst="engine"' + (S.busy ? ' disabled' : '') + '>' + options(ENGINES, g.engine, noKey) + '</select></label>'
        + '<label class="vst-row"><span><b>Talk model</b><small>For Captions only, lessons and spoken lines, not the live engines.</small></span><input data-vst="talkModel" value="' + esc(g.talkModel) + '" maxlength="80" placeholder="Default, or a name such as sonnet" autocomplete="off" autocapitalize="none" spellcheck="false"' + (S.busy ? ' disabled' : '') + '></label>'
        + '</div>'
        + (S.error ? '<p class="vst-err" role="alert">' + esc(S.error) + '</p>' : '')
        + '<p class="vst-help" role="status">' + esc(S.note || 'Changes save as you make them. The rest of the voice settings stay on the computer.') + '</p></section>';
    }
    box.innerHTML = body;
  }
  function load() {
    return call('GET').then(function (r) {
      if (!r.ok) { S.error = r.status === 403 ? 'This phone is not allowed to change voice settings. Pair it again from the computer.' : 'Could not read the voice settings: ' + r.error; S.v = null; paint(); return; }
      S.error = ''; S.v = r.body; paint();
    });
  }
  function save(field, value) {
    var patch = {}; patch[field] = value;
    S.busy = true; S.error = ''; S.note = ''; paint();
    call('POST', { general: patch }).then(function (r) {
      S.busy = false;
      if (r.ok) { S.v = r.body; S.note = 'Saved.'; }
      else { S.error = (r.body && r.body.errors && r.body.errors[0] && r.body.errors[0].message) || r.error; }
      paint();
    });
  }
  box.addEventListener('change', function (ev) {
    var t = ev.target, f = t && t.getAttribute && t.getAttribute('data-vst');
    if (f) save(f, t.value.trim());
  });
  box.addEventListener('click', function (ev) {
    var t = ev.target;
    if (t && t.closest && t.closest('[data-vst-retry]')) { S.error = ''; paint(); load(); }
  });
  if (loader) loader.replaceWith(box); else panel.appendChild(box);
  paint();
  var started = false;
  function start() { if (started || panel.hidden) return; started = true; load(); }
  document.addEventListener('ax-tab', start);
  window.addEventListener('hashchange', start);
  start();
})();
`

export const APP_VOICE_SETTINGS_CSS = `
.vst { display: grid; gap: 10px; min-width: 0; }
.vst *, .vst *::before, .vst *::after { box-sizing: border-box; }
.vst h3 { margin: 0 0 6px; font-size: var(--ax-fs-xs); font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: var(--ax-text-2); }
.vst-list { margin-bottom: 8px; border: var(--ax-border-w) solid var(--ax-border); border-radius: var(--ax-radius-sm); }
.vst-row { display: grid; gap: 8px; padding: 10px 12px; border-bottom: var(--ax-border-w) solid var(--ax-border); }
.vst-row:last-child { border-bottom: 0; }
.vst-row b { display: block; font-size: 15px; }
.vst-row small { display: block; color: var(--ax-text-2); font-size: var(--ax-fs-xs); line-height: 1.4; }
.vst select, .vst input { width: 100%; min-height: 44px; padding: 0 12px; font: inherit; font-size: 16px; border: var(--ax-border-w) solid var(--ax-border); border-radius: var(--ax-radius-sm); background: var(--ax-surface); color: var(--ax-text); }
.vst-help { margin: 0; color: var(--ax-text-2); font-size: var(--ax-fs-sm); line-height: 1.5; }
.vst-err { margin: 0; color: var(--ax-red-ink); font-size: var(--ax-fs-sm); }
.vst-btn { min-height: 44px; padding: 0 14px; font: inherit; font-size: var(--ax-fs-sm); font-weight: 600; cursor: pointer; border-radius: var(--ax-radius-sm); border: var(--ax-border-w) solid var(--ax-border); background: var(--ax-surface); color: var(--ax-text); }
`
