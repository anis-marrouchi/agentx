// --- Phone app: a live talk's socket and sound (window.AXLive, #3269) ---
//
// Loaded after APP_VOICE_AUDIO_SCRIPT and before APP_VOICE_SCRIPT. open()
// starts one live talk with the agent Chat is on: the microphone goes up as
// 16 kHz PCM16 and the voice comes down as 24 kHz PCM16 over
// /api/app/voice/live (app-voice-live.ts), the frames the desktop orb uses.
// Words said while the computer opens the voice are kept and sent once it
// says it is ready. A "flush" (the person cut in) stops the voice at once.
// Muted, the talk goes on and the computer gets silence, as on the Mac (#3929).
//
// However the talk ends, the microphone, the socket and both audio contexts
// are closed first, then onEnd is called, once. The rules are in
// app-live-talk-logic.ts.
//
// This string lives inside a TypeScript template literal: no backslashes,
// no dollar-brace and no backticks in it, or the inlined script breaks.

export const APP_LIVE_TALK_SCRIPT = `
window.AXLive = (function () {
  // The computer may take a while to open the voice: the Android call waits as long.
  var READY_MS = 15000, EARLY_MAX = 400;

  function canTalk() {
    return !!(window.WebSocket && (window.AudioContext || window.webkitAudioContext) && navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.isSecureContext !== false);
  }
  function rms(an, buf) {
    an.getFloatTimeDomainData(buf);
    var sum = 0;
    for (var i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    return Math.sqrt(sum / buf.length);
  }
  function analyser(ctx) {
    var an = ctx.createAnalyser(), buf = new Float32Array(1024);
    an.fftSize = 1024;
    return { node: an, read: function () { return rms(an, buf); } };
  }

  // h: agent, node, onChange(state, speaking, meter, muted), onEnd(state, end),
  // onMicError(error). Call it inside a tap, so sound may play.
  function open(h) {
    var AC = window.AudioContext || window.webkitAudioContext;
    var s = liveTalkStart(), over = false, muted = false, ws = null, timer = 0;
    var stream = null, inCtx = null, mic = null, tap = null, inMeter = null, left = [], early = [];
    var out = null, outMeter = null, playing = [], next = 0;

    function tell() {
      if (over) return;
      var speaking = playing.length > 0;
      h.onChange(s, speaking, speaking ? outMeter && outMeter.read : !muted && inMeter && inMeter.read, muted);
    }
    function flush() {
      var was = playing; playing = []; next = 0;
      was.forEach(function (src) { src.onended = null; try { src.stop(); } catch (e) { src.disconnect(); } });
    }
    function closeCtx(c) { if (c && c.state !== 'closed') c.close().catch(function () {}); }
    function releaseMic() {
      if (tap) tap.onaudioprocess = null;
      if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
      stream = null; early = [];
      closeCtx(inCtx);
    }
    function finish(end, micError) {
      if (over) return;
      over = true;
      clearTimeout(timer);
      flush(); releaseMic(); closeCtx(out);
      if (ws) {
        ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'stop' }));
        ws.close();
      }
      if (micError) h.onMicError(micError); else h.onEnd(s, end);
    }
    function play(data) {
      var samples = liveTalkSamples(data);
      if (!samples.length) return;
      var b = out.createBuffer(1, samples.length, 24000), src = out.createBufferSource();
      b.getChannelData(0).set(samples);
      src.buffer = b; src.connect(outMeter.node);
      // A little ahead, so a late message leaves no gap.
      var at = Math.max(next, out.currentTime + 0.05);
      src.start(at); next = at + b.duration;
      playing.push(src);
      src.onended = function () {
        playing = playing.filter(function (x) { return x !== src; });
        if (!playing.length) tell();
      };
      if (playing.length === 1) tell();
    }
    function sendMic(input, rate) {
      var r = liveTalkPcm(input, rate, left);
      left = r.left;
      if (!r.pcm.length) return;
      if (muted) r.pcm.fill(0);
      if (s.ready) { if (ws.readyState === 1) ws.send(r.pcm.buffer); }
      else { early.push(r.pcm.buffer); if (early.length > EARLY_MAX) early.shift(); }
    }
    function onText(text) {
      var ev = liveTalkFrame(text);
      if (!ev) return;
      if (ev.type === 'end') { finish({ why: 'end', reason: ev.reason, fallback: !!ev.fallback }); return; }
      if (ev.type === 'flush') flush();
      s = liveTalkStep(s, ev);
      if (ev.type === 'ready') {
        clearTimeout(timer);
        early.forEach(function (b) { ws.send(b); });
        early = [];
      }
      tell();
    }

    try {
      out = new AC({ sampleRate: 24000 });
      if (out.state === 'suspended') out.resume().catch(function () {});
      outMeter = analyser(out);
      outMeter.node.connect(out.destination);
      inCtx = new AC();
      if (inCtx.state === 'suspended') inCtx.resume().catch(function () {});
      ws = new WebSocket(liveTalkUrl(location.origin, h.agent, h.node));
    } catch (e) {
      // Not from inside open(): the caller has no talk in hand yet.
      setTimeout(function () { finish({ why: 'audio' }); }, 0);
      return { stop: function () { finish({ why: 'stopped' }); }, mute: function () {} };
    }
    ws.binaryType = 'arraybuffer';
    ws.onmessage = function (ev) { if (typeof ev.data === 'string') onText(ev.data); else play(ev.data); };
    ws.onclose = function () { finish({ why: 'lost' }); };
    timer = setTimeout(function () { finish({ why: 'timeout' }); }, READY_MS);

    navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(function (got) {
      if (over) { got.getTracks().forEach(function (t) { t.stop(); }); return; }
      stream = got;
      try {
        mic = inCtx.createMediaStreamSource(got);
        inMeter = analyser(inCtx);
        mic.connect(inMeter.node);
        tap = inCtx.createScriptProcessor(2048, 1, 1);
        tap.onaudioprocess = function (ev) { sendMic(ev.inputBuffer.getChannelData(0), inCtx.sampleRate); };
        mic.connect(tap);
        // It runs only when connected; its output stays silent.
        tap.connect(inCtx.destination);
      } catch (e) { finish({ why: 'audio' }); return; }
      // The microphone was taken away: a call came in, or it was unplugged.
      got.getTracks().forEach(function (t) { t.onended = function () { finish({ why: 'lost' }); }; });
      tell();
    }).catch(function (e) { finish(null, e || new Error('no microphone')); });

    return { stop: function () { finish({ why: 'stopped' }); }, mute: function (on) { muted = on; tell(); } };
  }

  return { canTalk: canTalk, open: open };
})();
`
