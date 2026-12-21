// --- Setup wizard page: install → model account → first agent → first answer (#2143) ---
//
// New-user feedback 2026-11-23: setup was not obvious, and the person used
// another coding agent to edit the config. This page is the one path to a
// first answer, with nothing to edit by hand:
//   1. connect the model account (found automatically; else the exact
//      command to run, or a key field),
//   2. create the first agent (a name and a folder; a second run finds it),
//   3. send it a first task and watch the answer arrive,
//   4. open the Hub's chat on that conversation.
// `agentx start` opens it on a first run, and "/" and the Hub send a person
// here while there is no agent. The steps' routes and their decisions live
// in ../../setup-flow-api.ts and ../../setup-flow.ts; this file is the HTML
// and the browser script.

import { renderShell, esc, stepCard, field, btn } from ".."
import type { WizardState } from "../../setup-wizard"
import { HUB_PATH } from "../hub-name"
import { injectFns } from "../inject"
import { markdownToHtml } from "@/utils/markdown-html"
import { newSettingsHref } from "../../../hub/settings/old-sections"

export const FIRST_TASK = "Say hello, then tell me in two sentences what you can help me with."

/** Step 2's Settings link: the new Settings' agents list. The old
 *  `#page=settings&section=agents` opened the Hub feed (#2143, live check
 *  2026-12-09). */
export const SETTINGS_AGENTS_HREF = HUB_PATH + newSettingsHref({ section: "agents" })

// The two helpers below ship to the browser alone (injectFns): no imports,
// no outside names.

/** Step 1 while its test request runs: the seconds so far, so the page is
 *  seen to be alive, and a stop after 150 s (a CLI test gives up at 90 s,
 *  naming the account at 15 s more) with what to do (#2143: the page sat
 *  on "Sending…" for minutes while the test had answered in 0.8 s). */
export function testWait(ms: number): { line: string; stop: boolean } {
  var s = Math.max(0, Math.floor(ms / 1000))
  if (ms >= 150000) {
    return { line: "The test request has not come back after " + s + " seconds. Press Check again. If it happens again, sign in again with the command for your account in Terminal.", stop: true }
  }
  return { line: "Found an account. Sending it a short test request… (" + s + " s, up to 90 seconds)", stop: false }
}

/** Step 3 while the answer has not come: why, from the daemon (its line on
 *  a run held in the queue, or the step a started run is on), with the
 *  time so far. After 2 minutes without a start the page points to the
 *  Hub's chat, where the answer also lands; after 15 minutes it stops
 *  waiting and says so (#2143: "Waiting for the answer…" for 6 minutes
 *  behind 5 hand-offs, with nothing said). */
export function firstTaskWait(d: { taskId?: string | null; notice?: string; doing?: string }, ms: number): { line: string; late: boolean; stop: boolean } {
  var s = Math.max(0, Math.floor(ms / 1000))
  var took = s < 60 ? s + " s" : Math.floor(s / 60) + " min " + (s % 60) + " s"
  if (d.taskId) return { line: (d.doing ? "Working: " + d.doing : "Your agent is working on it.") + " (" + took + ")", late: false, stop: false }
  if (ms >= 15 * 60000) {
    return { line: "Your agent has not started this task after " + took + ": it is still busy with earlier work. The task stays in its queue, and the answer will be in the Hub's chat.", late: true, stop: true }
  }
  if (d.notice) return { line: d.notice + " (" + took + " so far)", late: ms >= 120000, stop: false }
  if (ms < 20000) return { line: "Sent. Waiting for your agent to start… (" + took + ")", late: false, stop: false }
  return { line: "Not started yet: your agent is still on earlier work. It starts on its own when it is free. (" + took + " so far)", late: ms >= 120000, stop: false }
}

export function renderSetupPage(state: WizardState, localToken?: string): string {
  const customHeader = `<header class="ax-topbar">
  <div class="ax-topbar__left">
    <div class="ax-brand">
      <span class="ax-brand__mark">AX</span>
      <span class="ax-brand__name">AgentX</span>
      <span class="ax-brand__subtitle">Setup</span>
    </div>
  </div>
  <div class="ax-topbar__right">
    ${state.agentCount > 0 ? `<a href="${HUB_PATH}" class="ax-skip">Skip, open the Hub</a>` : ""}
    <div class="ax-theme-switch" role="tablist" aria-label="Theme">
      <button data-theme-opt="dark">Dark</button>
      <button data-theme-opt="light">Light</button>
    </div>
  </div>
</header>`

  const step1 = stepCard(1, "Connect your AI model account", `
    <p class="sw-status" id="m-status" role="status">Checking this computer…</p>
    <ul class="sw-accounts" id="m-accounts" aria-label="Accounts found on this computer" hidden></ul>
    <div class="sw-cmd" id="m-cmd" hidden>
      <p class="sw-hint">Open the Terminal app, paste this command and press Return:</p>
      <div class="sw-cmd__row"><code id="m-cmd-text"></code>${btn("Copy", { id: "m-copy" })}</div>
    </div>
    <form id="m-key" class="sw-key" hidden autocomplete="off">
      ${field({ name: "key", label: "Or paste an Anthropic API key", hint: `(from <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">console.anthropic.com</a>; saved in .env on this computer only)`, type: "password", placeholder: "sk-ant-…", extraAttrs: `autocomplete="off"` })}
    </form>
    <div class="sw-actions">
      <button type="button" class="ax-btn ax-btn--primary" id="m-switch" hidden>Use this account for my agent</button>
      ${btn("Save key", { type: "submit", id: "m-key-save", extraClass: "sw-key-save", extraAttrs: `form="m-key"` })}
      ${btn("Check again", { id: "m-check" })}
    </div>
    <p class="sw-err" id="m-err" role="alert" hidden></p>`)

  const step2 = stepCard(2, "Create your first agent", `
    <div id="a-done" class="sw-status" hidden></div>
    <p class="sw-hint" id="a-more" hidden>More agents, Telegram and the agent's instructions are in the Hub's <a href="${esc(SETTINGS_AGENTS_HREF)}">Settings</a>.</p>
    <form id="a-form" autocomplete="off">
      ${field({ name: "agentName", label: "Agent name", value: "Assistant", placeholder: "Assistant", required: true })}
      ${field({ name: "workspace", label: "Its folder", hint: "(optional; leave empty to use the agents folder here)", placeholder: "agents/assistant" })}
      ${btn("Create agent", { type: "submit", primary: true, id: "a-create" })}
    </form>
    <p class="sw-err" id="a-err" role="alert" hidden></p>`)

  const step3 = stepCard(3, "Give it a first task", `
    <form id="t-form" autocomplete="off">
      ${field({ name: "message", label: "Task", type: "textarea", value: FIRST_TASK })}
      ${btn("Send", { type: "submit", primary: true, id: "t-send" })}
    </form>
    <p class="sw-hint" id="t-wait" role="status" hidden></p>
    <p class="sw-hint" id="t-late" hidden>You can leave this page: the answer will also be in <a href="${HUB_PATH}#chat=open" id="t-late-chat">the Hub's chat</a>.</p>
    <div class="sw-answer" id="t-answer" aria-live="polite" hidden></div>
    <p class="sw-err" id="t-err" role="alert" hidden></p>`)

  const step4 = stepCard(4, "Done", `
    <p class="sw-status">Your agent answered. Keep talking to it in the Hub's chat; add Telegram or more agents later in the Hub's Settings.</p>
    <a class="ax-btn ax-btn--primary" id="d-open" href="${HUB_PATH}#chat=open">Open the chat in the Hub</a>`)

  const body = `<div class="ax-wizard">
  <h1 class="ax-wizard__h1">Get your first agent answering</h1>
  <p class="ax-wizard__lead">Three steps, all on this page. Nothing to edit by hand.</p>
  <div class="sw-step" id="s1">${step1}</div>
  <div class="sw-step is-locked" id="s2">${step2}</div>
  <div class="sw-step is-locked" id="s3">${step3}</div>
  <div class="sw-step is-locked" id="s4" hidden>${step4}</div>
</div>`

  return renderShell({
    title: "AgentX — Setup",
    activeTab: "custom",
    subtitle: "Setup",
    customHeader,
    noMain: true,
    // Before setup there is no agent to ask from the drawer.
    noAssistant: true,
    localToken,
    body,
    css: SETUP_PAGE_CSS,
    scripts: `<script>${injectFns({ markdownToHtml, testWait, firstTaskWait })}${SETUP_SCRIPT}</script>`,
  })
}

const SETUP_PAGE_CSS = `
.ax-topbar__right a.ax-skip {
  padding: 4px 10px; border: 1px solid var(--ax-border-2); border-radius: 4px;
  color: var(--ax-text-2); font-size: var(--ax-fs-xs); text-decoration: none;
}
.ax-topbar__right a.ax-skip:hover { color: var(--ax-accent); border-color: var(--ax-accent); }
.ax-wizard { max-width: 680px; margin: 0 auto; padding: 36px 22px 80px; }
.ax-wizard__h1 { font-size: 22px; font-weight: 600; margin: 0 0 4px; letter-spacing: -0.015em; }
.ax-wizard__lead { color: var(--ax-muted); margin: 0 0 24px; font-size: var(--ax-fs); line-height: 1.55; }
.ax-wizard [hidden] { display: none !important; }
.sw-step.is-locked { opacity: .45; pointer-events: none; }
.sw-step.is-locked form, .sw-step.is-locked .sw-actions { display: none; }
.sw-status { margin: 4px 0 10px; color: var(--ax-text); line-height: 1.55; }
.sw-status.is-ok::before { content: "✓ "; color: var(--ax-accent); font-weight: 600; }
.sw-hint { margin: 0 0 6px; color: var(--ax-muted); font-size: var(--ax-fs-sm); }
#t-wait { margin-top: 10px; }
.sw-cmd { margin: 8px 0 12px; }
.sw-cmd__row { display: flex; gap: 8px; align-items: center; }
.sw-cmd__row code { flex: 1; background: var(--ax-surface-2); padding: 8px 10px; border-radius: 4px; font-family: var(--ax-mono); font-size: var(--ax-fs-sm); overflow-x: auto; white-space: nowrap; }
.sw-accounts { list-style: none; margin: 0 0 10px; padding: 0; display: grid; gap: 4px; font-size: var(--ax-fs-sm); }
.sw-accounts li { display: flex; gap: 8px; align-items: baseline; }
.sw-accounts li::before { content: "·"; width: 1em; text-align: center; color: var(--ax-muted); }
.sw-accounts li[data-state="answered"]::before { content: "✓"; color: var(--ax-accent); }
.sw-accounts li[data-state="failed"]::before { content: "✕"; color: var(--ax-err); }
.sw-accounts li[data-state="not-signed-in"]::before { content: "–"; }
.sw-accounts b { font-weight: 600; color: var(--ax-text); }
.sw-accounts span { color: var(--ax-muted); }
.sw-accounts li[data-state="failed"] span { color: var(--ax-err); }
.sw-key { margin: 8px 0 0; }
/* Save key sits in the actions row (form="m-key") and leaves with its form. */
.sw-actions { display: flex; gap: 10px; margin-top: 12px; flex-wrap: wrap; }
.sw-key[hidden] + .sw-actions .sw-key-save { display: none; }
.sw-err { margin: 10px 0 0; padding: 10px 14px; border-radius: var(--ax-radius); line-height: 1.5;
  background: color-mix(in oklch, var(--ax-err) 12%, transparent); color: var(--ax-err);
  border: 1px solid color-mix(in oklch, var(--ax-err) 40%, transparent); }
.sw-answer { margin-top: 12px; padding: 12px 14px; border: 1px solid var(--ax-border-2); border-radius: var(--ax-radius);
  background: var(--ax-bg-elev); line-height: 1.55; min-height: 2.5em; }
.sw-answer.is-pending::after { content: "▍"; color: var(--ax-accent); animation: sw-blink 1s steps(2) infinite; }
@keyframes sw-blink { 50% { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .sw-answer.is-pending::after { animation: none; } }`

const SETUP_SCRIPT = `
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var agent = null, model = null, node = null, threadId = null, es = null, poll = null, live = '';
  function headers(h) {
    h = h || {}; h['X-Requested-With'] = 'agentx-board';
    if (window.AX_LOCAL_TOKEN) h.Authorization = 'Bearer ' + window.AX_LOCAL_TOKEN;
    return h;
  }
  function api(method, path, body) {
    return fetch(path, { method: method, headers: headers(body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok || d.error) throw new Error(d.error || ('AgentX did not answer (HTTP ' + r.status + '). Run agentx start in Terminal, then reload this page.'));
        return d;
      }); }, function () { throw new Error('This page lost contact with AgentX. Run agentx start in Terminal, then reload this page.'); });
  }
  function err(id, e) { var el = $(id); el.textContent = e ? (e.message || String(e)) : ''; el.hidden = !e; }
  function busy(id, on, label) { var b = $(id); b.disabled = on; if (label) b.textContent = label; }
  function unlock(n, on) { $('s' + n).classList.toggle('is-locked', !on); }
  function status(id, text, ok) { var el = $(id); el.textContent = text; el.classList.toggle('is-ok', !!ok); }

  // The ✓ and the next steps wait for a real test request (m.tested), not
  // for a CLI that is only installed (CX first-run test, #2640).
  function connected(m) { return !!(m && m.ready && m.tested); }
  // Every account found, by name, and what is known of it (#2743). Only an
  // account that answered a test is ever offered (the switch button).
  var ACCOUNT_STATE = { answered: 'answered a test request', failed: 'did not answer a test request', 'not-signed-in': 'not signed in', found: 'found, not tested yet' };
  function paintAccounts(list) {
    var ul = $('m-accounts'); ul.textContent = '';
    (list || []).forEach(function (a) {
      var li = document.createElement('li'); li.setAttribute('data-state', a.state);
      var b = document.createElement('b'); b.textContent = a.name + (a.account ? ' (' + a.account + ')' : '');
      var s = document.createElement('span'); s.textContent = ACCOUNT_STATE[a.state] || a.state;
      li.appendChild(b); li.appendChild(s); ul.appendChild(li);
    });
    ul.hidden = !(list && list.length);
  }
  function paintModel(m) {
    model = m;
    var ok = connected(m);
    status('m-status', m.message, ok);
    if (m.accounts) paintAccounts(m.accounts);
    $('m-cmd').hidden = ok || !m.command;
    $('m-cmd-text').textContent = m.command || '';
    $('m-key').hidden = ok || !m.keyVar;
    $('m-switch').hidden = ok || !m.switchTo;
    if (m.switchTo) $('m-switch').textContent = 'Use ' + ({ 'claude-code': 'Claude Code', 'codex-cli': 'Codex CLI', 'api-key': 'the saved API key' }[m.switchTo] || 'this account') + ' instead (it answered a test)';
    $('m-check').hidden = ok;
    unlock(2, ok);
    unlock(3, ok && !!agent);
  }
  // The test's answer, or the state saying it has passed, whichever comes
  // first: a page whose answer never arrives still shows the ✓ as soon as
  // the account has answered (#2143). Every second the line counts up; at
  // testWait's stop the page stops waiting and says what to do.
  var testing = 0;
  function test(fresh) {
    var mine = ++testing, at = Date.now(), ticks = 0;
    function done(paint) { if (mine !== testing) return; testing++; clearInterval(timer); paint(); }
    function failed(e) { done(function () { status('m-status', ''); $('m-check').hidden = false; err('m-err', e); }); }
    var timer = setInterval(function () {
      if (mine !== testing) return clearInterval(timer);
      var w = testWait(Date.now() - at);
      if (w.stop) return failed(new Error(w.line));
      status('m-status', w.line);
      if (++ticks % 4) return;
      api('GET', '/api/setup/state').then(function (d) {
        if (connected(d.model)) done(function () { paintModel(d.model); });
      }, function () { /* the test's own answer still decides */ });
    }, 1000);
    status('m-status', testWait(0).line);
    $('m-check').hidden = true; unlock(2, false); unlock(3, false);
    return api('POST', '/api/setup/test', fresh ? { fresh: true } : {}).then(function (d) { done(function () { paintModel(d.model); }); }, failed);
  }
  // A first task the account refused: step 1 opens again with sign-in and
  // the key field, instead of pointing back at a step with no way to reconnect.
  function reopenModel() {
    $('s1').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return test(true);
  }
  function paintAgent(a, created) {
    agent = a;
    $('a-more').hidden = !a;
    if (!a) { $('a-form').hidden = false; $('a-done').hidden = true; return; }
    $('a-form').hidden = true; $('a-done').hidden = false;
    status('a-done', (created ? 'Created ' : 'Your agent is ready: ') + a.name + (a.workspace ? ', in ' + a.workspace : '') + '.', true);
    unlock(3, !!(model && model.ready));
  }
  function load() {
    err('m-err');
    return api('GET', '/api/setup/state').then(function (d) {
      paintAgent(d.agent); paintModel(d.model);
      if (d.model.ready && !d.model.tested) return test(false);
    }).catch(function (e) { status('m-status', ''); err('m-err', e); });
  }
  $('m-check').addEventListener('click', function () { busy('m-check', true, 'Checking…'); load().then(function () { busy('m-check', false, 'Check again'); }); });
  $('m-copy').addEventListener('click', function () {
    try { navigator.clipboard.writeText($('m-cmd-text').textContent); $('m-copy').textContent = 'Copied'; } catch (e) { /* select it by hand */ }
  });
  $('m-key').addEventListener('submit', function (e) {
    e.preventDefault(); err('m-err'); busy('m-key-save', true, 'Saving…');
    api('POST', '/api/setup/model-key', { key: e.target.key.value }).then(function (d) { e.target.key.value = ''; paintModel(d.model); })
      .catch(function (x) { err('m-err', x); }).then(function () { busy('m-key-save', false, 'Save key'); });
  });
  $('m-switch').addEventListener('click', function () {
    err('m-err'); busy('m-switch', true);
    api('POST', '/api/setup/engine', { engine: model && model.switchTo }).then(function (d) { paintModel(d.model); })
      .catch(function (x) { err('m-err', x); }).then(function () { busy('m-switch', false); });
  });
  $('a-form').addEventListener('submit', function (e) {
    e.preventDefault(); err('a-err'); busy('a-create', true, 'Creating and starting… (up to 30 s)');
    api('POST', '/api/setup/agent', { name: e.target.agentName.value, workspace: e.target.workspace.value })
      .then(function (d) { paintAgent(d.agent, d.created); })
      .catch(function (x) { err('a-err', x); return load(); })
      .then(function () { busy('a-create', false, 'Create agent'); });
  });

  // --- Step 3: the answer, streamed while the run's id is known ---
  function paintAnswer(text, pending) {
    var box = $('t-answer'); box.hidden = false; box.classList.toggle('is-pending', !!pending);
    try { box.innerHTML = markdownToHtml(text || ''); } catch (e) { box.textContent = text || ''; }
  }
  // A provider retry streams one "[error] …" line per try (ten in the CX
  // test, #2744). The answer box leaves them out: the error is said once,
  // as a plain sentence, when the task ends.
  function withoutErrors(t) {
    return t.split('\\n').filter(function (l) { return l.indexOf('[error] ') !== 0; }).join('\\n');
  }
  function closeStream() { if (es) { try { es.close(); } catch (e) { /* closed */ } } es = null; }
  function stream(taskId) {
    if (es || !taskId || !window.EventSource || !node || !agent) return;
    try { es = new EventSource('/api/task/stream?node=' + encodeURIComponent(node) + '&agent=' + encodeURIComponent(agent.id) + '&task=' + encodeURIComponent(taskId)); } catch (e) { return; }
    es.addEventListener('chunk', function (ev) {
      try { var t = withoutErrors(JSON.parse(ev.data).text || ''); if (t && t.indexOf('[task finished]') < 0) { live += t; paintAnswer(live, true); } } catch (e) { /* skip */ }
    });
    es.addEventListener('end', function () { closeStream(); check(); });
    es.addEventListener('error', closeStream);
  }
  function finish(ok) { $('t-wait').hidden = true; busy('t-send', false, ok ? 'Send another' : 'Try again'); }
  // The Hub's chat opens on this conversation (it reads these two keys).
  function keepThread() {
    try { localStorage.setItem('ax-assistant-thread', threadId); localStorage.setItem('ax-hub-chat-node', node); } catch (e) { /* private mode */ }
  }
  function check() {
    clearTimeout(poll);
    api('GET', '/api/setup/first-task?thread=' + encodeURIComponent(threadId)).then(function (d) {
      if (d.status === 'pending') {
        // Why nothing has come yet: queued behind other work, or the step
        // it is on (#2143). A long wait points to the Hub's chat.
        var w = firstTaskWait(d, Date.now() - sentAt);
        var waitEl = $('t-wait'); waitEl.textContent = w.line; waitEl.hidden = !!live;
        if (w.late) { keepThread(); $('t-late').hidden = false; }
        if (w.stop) { closeStream(); $('t-answer').hidden = !live; waitEl.hidden = true; err('t-err', new Error(w.line)); finish(false); return; }
        stream(d.taskId); if (!live) paintAnswer('', true); poll = setTimeout(check, es ? 4000 : 1500); return;
      }
      closeStream(); $('t-late').hidden = true;
      if (d.status === 'error') { $('t-answer').hidden = !live; err('t-err', new Error(d.error)); finish(false); if (d.reconnect) reopenModel(); return; }
      paintAnswer(d.answer, false); finish(true);
      $('s4').hidden = false; unlock(4, true);
      keepThread();
    }).catch(function (x) { closeStream(); err('t-err', x); finish(false); });
  }
  var sentAt = 0;
  $('t-form').addEventListener('submit', function (e) {
    e.preventDefault(); err('t-err'); live = ''; closeStream(); busy('t-send', true, 'Waiting for the answer…');
    $('t-answer').hidden = true; $('t-late').hidden = true; sentAt = Date.now();
    api('POST', '/api/setup/first-task', { message: e.target.message.value }).then(function (d) {
      threadId = d.threadId; node = d.node; check();
    }).catch(function (x) { err('t-err', x); finish(false); });
  });
  load();
})();
`
