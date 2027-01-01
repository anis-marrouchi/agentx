// The orb page (#2265): hold the orb (or the talk key) to talk, let go to
// send. It records here, shows the words as they come, and plays the answer;
// the app (orb-voice.ts) writes the words down, sends them and reads the
// answer, and tells this page what to show.
//
// Live words (Hakim C11): while recording, the whole take so far goes for a
// rolling pass every 2.5 s, one at a time (the next waits for the app's
// answer to the last, matched by pass id), and only for the first 30 s; past that the pill shows the level
// meter and the final pass writes it all down on release. The numbers are
// LIVE_WORDS_* in src/orb-flow.ts; keep both in step.
//
// Long text (#2597): the app sends the whole answer or note as timed
// phrases (orb-flow.ts readingOf, reading speed READ_WPM). The pill shows
// one phrase at a time, fades it out, then fades the next one in, until all
// of it was shown; the last phrase stays until the app says otherwise. A new
// state stops the reading at once. FADE_MS is PHRASE_FADE_MS in orb-flow.ts.
//
// Spoken answers (#2708): a "speaking" view marked voiced holds its first
// phrase until the voice starts, then shows the phrase being said: for the
// node's audio, each phrase's share of the text against currentTime /
// duration (a fade ahead, so the new phrase is up as it is said); for the
// system voice, the word it is saying (boundary events). The text stops when
// the voice pauses. Where neither is known (no duration, no word events) the
// phrases go at reading speed from the moment the voice starts.
//
// Rich text (#2722): the app sends the answer's Markdown as flat spans
// (orb-flow.ts mdSpans) with the text and each phrase. The page builds them
// from text nodes and fixed tags (strong, em, code, a link-styled span with
// the address in its tooltip) and never puts the answer in as HTML. Without
// spans the text goes in as plain text.
//
// The whole request (#2723): once a spoken request is sent, the pill shows
// its newest phrase; the view's `full` holds all of it. Pointing at the
// text, or Tab to it, opens the whole request in the pill (the window grows
// with it, kept on screen); leaving, Tab away or Escape puts the phrase back.
// A request that fits in one phrase has no `full` and opens nothing.
//
// What I asked (#2724): an answer comes with `asked`, the question's
// one-line recap (made once by the daemon) and its full words. The pill
// shows an icon button by the agent's name; a press shows the recap and the
// words in place of the answer, another press or Escape puts it back. While
// it is open, the rest that follows the voice waits until it is closed, so
// the voice ending does not take it away; any other view replaces it.
//
// For screenshots and checks the state can also come from the address:
// orb.html?state=thinking&title=…&text=…&level=0.6 (call=1: on an agent call; agent=1: the title is the answering agent, #2721;
// recap=…&asked=…: the answer's "What I asked", open=1 shows it open, #2724)
//
// Qwen Live (#2796): when Settings › Voice has the Qwen Live engine, a
// press (a tap is enough) starts a live talk that goes on hands-free: the microphone goes to
// the app as 16 kHz PCM16 and the voice comes back as 24 kHz PCM16, played
// in order; a cut-in drops what is queued. A press, the talk key or Escape
// ends it. When it cannot start, the orb records turn by turn as before.
// During the talk the bar says listening, speaking or microphone off, and a
// hint line how to cut in or end; muted (the button, or M) sends silence.
// The words being said (#2950): the app sends each line just before its
// audio (orb:live-said); the pill shows it when that audio starts to play,
// the hint under it. A cut-in drops the lines not yet said.
//
// Words on hover (#3576): the words open only while the pointer is on the
// orb and go away when it leaves; an agent call and its ring open them by
// themselves, so they are not missed. A live talk follows the setting too
// (#3605). The daemon's voice.orbTextAlways (Settings › Voice, "Always show
// the orb's text") pins the words open; the app sends it on every change.
// Without the app (screenshots, an older app) the words stay pinned.
//
// The glow (#3920): the ball is Lumen's, and the light around it says what is
// going on (glow() below and orb.css): idle, listening, thinking, speaking,
// callback (an agent calls) or error (it failed, or AgentX does not answer).
// A live talk shows what really happens in it: the voice plays, an agent run
// is under way, or it listens. Idle has no light and nothing moves. The icon
// in the ball says the same without colour.
//
// One element (#3941): the ball, its two buttons, the line beside them, the
// words and the picture are one shape of dark glass that grows out of the ball.
// orb-shape.js says how large it is and how it moves, and has the one control
// everyone uses to change it (window.agentxElement). Here it is drawn: fit()
// says "something changed", and frame() runs until the shape has arrived.
// There is no other window and no floating tooltip: the words on what is
// pointed at show in the bar.
//
// Sound cues (#2626, orb-cues.js): ready once the microphone is open, sent on
// release, waiting while "thinking" (not over a calm notice, #2731), error on
// a failure.
"use strict"
;(() => {
  const STATES = ["idle", "listening", "thinking", "speaking", "callback"]
  const CAP_MS = 30000
  const EVERY_MS = 2500
  const MAX_MS = 120000
  const FADE_MS = 220
  // Hands-free on a call (#2523): a take ends after this much quiet once
  // speech was heard, and is dropped when nothing was said for NO_SPEECH_MS.
  const SPEECH_LEVEL = 0.12
  const SILENCE_MS = 1500
  const NO_SPEECH_MS = 8000
  const bridge = window.agentxOrb || null
  const cues = window.agentxOrbCues || null
  const ringTone = window.agentxOrbRing || null
  const shape = window.agentxOrbShape
  const $ = (id) => document.getElementById(id)
  const stage = $("stage")
  const orb = $("orb")
  const tip = $("tip")
  // macOS: the window is the whole screen, and never changes size (orb-window.ts).
  const roomy = new URLSearchParams(location.search).get("room") === "1"
  if (roomy) stage.dataset.roomy = ""
  let shown = { state: "idle" }
  // Words on hover (#3576): pinned shows them always; pointed is the pointer on the orb.
  let pinned = !bridge?.textAlways
  let pointed = false
  let focused = false // the Tab key has come to it
  let hasWords = false // the pill has something to show
  let mustShow = false // a call or its ring: shown without the pointer
  let offered = false // there is a picture to show (#3941), see offer()
  let closed = false // the person closed it: not offered again until there is a new one

  // --- The one control (#3941) ---
  const control = shape.element({
    has: (kind) => (kind === "picture" ? offered && !closed : hasWords || !!live),
    put: (c) => {
      if (c.kind === "none") render({ state: shown.state })
      else if (c.title || c.text) render({ ...shown, phrases: undefined, spans: undefined, full: "", agent: false, title: c.title || "", text: c.text || "" })
    },
    go: (at) => Object.keys(at).length && bridge?.go?.(at),
    screens: () => place.screens || 1,
    now: () => Date.now(),
  })
  /** Every change of the element goes through here; see element() in orb-shape.js. */
  function ask(what, by) {
    const did = control.call(what, by)
    showPill()
    fit()
    return did
  }
  window.agentxElement = ask

  /** The size to show now: what was asked for, and what the pointer and the setting say. */
  let size = "orb"
  function sizeNow() {
    const { size: want } = control.want
    if (dragging) return "orb"
    if (offered && !mustShow && (want === "picture" || want === "full")) return want
    if (!(hasWords || live)) return "orb"
    return mustShow || pointed || want === "words" || (pinned && want !== "orb") ? "words" : "orb"
  }
  // Out of the way of the text cursor and of typing (#3941, rules 4 and 5). The
  // app only hears that keys go down, never which. `home` is the place the
  // person chose; stepping to the other side is not saved.
  let home = null
  let writing = { typing: false, caret: null }
  let shut = false // the ball alone, without what stands beside it
  const typing = () => writing.typing && !document.hasFocus() // typing into the orb itself is not in its way
  /** What to show of `want`, and sets the place for it. */
  function makeWay(want) {
    if (!roomy || !home || home.held || dragging || pull || landing) return want
    const way = shape.aside(want, home, sizes(want), {
      typing: typing(),
      caret: document.hasFocus() ? null : writing.caret,
      must: mustShow,
      stay: pointed ? place : null,
    })
    place = way.at
    shut = way.shut
    return way.size
  }
  /** Shows or hides the words and the picture. Call it before changing the words. */
  function showPill() {
    const was = size
    size = makeWay(sizeNow())
    if (pull && size !== "picture") pullEnd(true)
    const hide = size !== "words"
    if (!hide) stopLeaving()
    else if (!(hasWords || live) && !$("pill").hidden) leave()
    $("pill").hidden = hide
    $("pill").inert = hide
    if (size === was) return
    stage.dataset.size = size
    $("grow").dataset.tip = size === "full" ? "Leave full screen" : size === "picture" ? "Full screen" : "Show the picture"
    $("grow").setAttribute("aria-label", $("grow").dataset.tip)
    if ((size === "full") !== (was === "full")) bridge?.full?.(size === "full")
    if (offered) bridge?.pictureLook?.(size)
  }
  // When the words go too, a copy of them as they were stays until the shape
  // has closed over it.
  let leaving = []
  function leave() {
    stopLeaving()
    leaving = ["pill", "head"].map((id) => {
      const copy = $(id).cloneNode(true)
      for (const n of [copy, ...copy.querySelectorAll("[id]")]) n.removeAttribute("id")
      copy.classList.add("leaving")
      copy.inert = true
      $(id).after(copy)
      return copy
    })
  }
  function stopLeaving() {
    leaving.forEach((n) => n.remove())
    leaving = []
  }

  // --- The glow (#3920) ---
  let offline = false // AgentX does not answer (the app asks it every 5 s)
  let dragging = false // the ball is under way: no words beside it
  /** What a live talk is doing: heard, at work, deaf (at rest) or listening. */
  function liveNow() {
    if (live.playing.size) return "speaking"
    if (shown.working === true) return "thinking"
    return micOff ? "idle" : "listening"
  }
  // What moves in and around the ball (orb.css).
  const MOVING = [["#orb", "::before"], [".orb-wrap", "::before"], [".orb-wrap", "::after"], [".orb-flow span"], ...[1, 2, 3, 4, 5].map((n) => [`.orb-flow i:nth-child(${n})`])]
  let easing = []
  /** Changes the status softly: each part goes from where it is now to where
   *  the new status has it, so going idle settles to still. Each run ends. */
  function ease(change) {
    if (!orb.animate || calm()) return change()
    const from = MOVING.map(([sel, pseudo]) => {
      const el = document.querySelector(sel)
      const { transform, scale, opacity } = getComputedStyle(el, pseudo)
      return { el, pseudo, at: { transform, scale, opacity } }
    })
    easing.forEach((a) => a.cancel())
    change()
    easing = from.map(({ el, pseudo, at }) => el.animate([at, {}], { duration: 700, easing: "cubic-bezier(0.3, 0, 0.2, 1)", pseudoElement: pseudo }))
  }
  /** The light around the ball and the icon in it. */
  function glow() {
    const { state, tone } = stage.dataset
    const failed = tone === "error" || (offline && state === "idle")
    const is = state === "callback" ? "callback" : live ? liveNow() : failed ? "error" : state === "idle" && drawn ? "speaking" : state
    const set = () => (stage.dataset.glow = is)
    // A call and an error show at once.
    if (is === "callback" || is === "error") set()
    else if (is !== stage.dataset.glow) ease(set)
    doing = is
    icon()
    const label = live ? "End the live talk" : { callback: "Answer the call", speaking: "Stop", thinking: "Stop" }[is] || "Hold to talk"
    orb.setAttribute("aria-label", is === "error" && offline ? `AgentX is not answering. ${label}` : label)
    setTip(orb, label)
    const talk = live ? (shown.working === true || live.playing.size ? is : "listening") : state
    $("status").textContent = live || !(shown.title || state === "idle" || state === "callback") ? (micOff && is !== "speaking" ? "Microphone off" : { listening: "Listening", thinking: "Thinking", speaking: "Speaking" }[is] || "") : ""
    if (STATES.includes(talk) && talk !== control.want.state) control.call({ state: talk }, "voice")
  }
  let doing = "idle"
  /** What the ball says without colour; pointed at while it talks or works: that a press stops it. */
  function icon() {
    const stops = tipOf === orb && (live || doing === "speaking" || doing === "thinking")
    stage.dataset.icon = doing === "callback" ? "phone" : doing === "error" ? "alert" : stops ? "stop" : doing === "speaking" ? "lines" : "mic"
  }

  /** @param {{state?: string, title?: string, text?: string, unread?: number, level?: number, tone?: string, agent?: boolean}} s */
  function render(s) {
    // An open "What I asked" holds the pill: a bare rest waits for it (#2724).
    if (askedOpen && bareRest(s)) {
      heldRest = s
      return
    }
    heldRest = null
    const before = shown
    shown = s
    const state = STATES.includes(s.state) ? s.state : "idle"
    // A calm notice while thinking (AgentX restarting or upgrading, your
    // question kept, #2731) is a wait with no end in sight: no waiting sound.
    cues?.wait(state === "thinking" && s.tone !== "notice")
    if (s.tone === "error" && (before.tone !== "error" || before.title !== s.title)) cues?.play("error")
    const phrases = Array.isArray(s.phrases) ? s.phrases.filter((p) => p && p.text) : []
    hasWords = !!(s.title || s.text || phrases.length)
    mustShow = state === "callback" || s.call === true
    showPill()
    stage.dataset.state = state
    // A calm notice or a real error (#2598); empty for the agent's own words.
    stage.dataset.tone = s.tone === "error" || s.tone === "notice" ? s.tone : ""
    // #2721: an agent's turn names it on a button that switches the agent.
    const who = s.agent === true && !!s.title
    $("who").hidden = !who
    $("who-name").textContent = who ? s.title : ""
    $("title").textContent = who ? "" : s.title || ""
    read(phrases.length ? phrases : null, { text: s.text || "", spans: s.spans }, s.voiced === true && state === "speaking")
    whole(typeof s.full === "string" && s.full.trim() !== (s.text || "").trim() ? s.full.trim() : "")
    setAsked(s.asked)
    liveChrome()
    $("actions").hidden = state !== "callback"
    // An agent call in progress (#2523): Hang up stays on the pill.
    $("call-actions").hidden = !s.call || state === "callback"
    const unread = Math.max(0, Math.floor(Number(s.unread) || 0))
    $("unread").hidden = unread === 0
    $("unread").textContent = unread > 99 ? "99+" : String(unread)
    if (s.level !== undefined) level(s.level)
    fit()
  }
  // --- Rich text (#2722) ---
  /** One span as a node: text, wrapped in code, a link look, em and strong as the span says. */
  function spanNode(sp) {
    let n = document.createTextNode(String(sp.text || ""))
    const wrap = (tag, cls) => {
      const e = document.createElement(tag)
      if (cls) e.className = cls
      e.append(n)
      n = e
      return e
    }
    if (sp.code) wrap("code")
    if (typeof sp.link === "string" && /^https?:\/\//i.test(sp.link)) wrap("span", "md-link").dataset.tip = sp.link
    if (sp.i) wrap("em")
    if (sp.b) wrap("strong")
    return n
  }
  /** Puts a phrase ({ text, spans? }) on the pill: rich when it has spans. */
  let lastPut = { text: "" }
  function put(p) {
    lastPut = p
    open = false
    $("text").classList.remove("is-full")
    const el = $("text")
    if (Array.isArray(p.spans) && p.spans.length && typeof document.createElement === "function") el.replaceChildren(...p.spans.map(spanNode))
    else el.textContent = p.text
  }
  /** How much a phrase says, for following the voice: its words without marks. */
  const sayLen = (p) => (Array.isArray(p.spans) ? p.spans.reduce((n, sp) => n + String(sp.text || "").length, 0) : p.text.length)

  // --- The whole request on hover or focus (#2723) ---
  let full = "" // the whole request behind the phrase shown, "" when there is none
  let open = false
  function whole(text) {
    full = text
    const el = $("text")
    if (full) {
      el.setAttribute("tabindex", "0")
      el.setAttribute("aria-label", full)
      el.dataset.more = "1"
    } else {
      el.removeAttribute("tabindex")
      el.removeAttribute("aria-label")
      delete el.dataset.more
    }
  }
  function openWhole() {
    if (!full || open) return
    const keep = lastPut
    $("text").textContent = full
    $("text").classList.add("is-full")
    lastPut = keep
    open = true
    fit()
  }
  function closeWhole() {
    if (!open) return
    put(lastPut)
    fit()
  }
  $("text").addEventListener("mouseenter", openWhole)
  $("text").addEventListener("focus", openWhole)
  $("text").addEventListener("mouseleave", () => document.activeElement !== $("text") && closeWhole())
  $("text").addEventListener("blur", closeWhole)
  $("text").addEventListener("keydown", (e) => {
    if (e.key === "Escape" && open) {
      e.preventDefault()
      e.stopPropagation()
      closeWhole()
    }
  })

  // --- What I asked (#2724) ---
  let asked = null // { recap, words } of the answer on the pill, null when none
  let askedOpen = false
  let heldRest = null // the rest that came while it was open
  /** A view that only puts the pill away: the end of the answer's voice. */
  function bareRest(s) {
    const phrases = Array.isArray(s.phrases) && s.phrases.length
    return (s.state || "idle") === "idle" && !s.title && !s.text && !phrases && !s.tone && !s.call && !s.unread
  }
  function setAsked(a) {
    const next = a && typeof a.recap === "string" && a.recap.trim()
      ? { recap: a.recap.trim(), words: typeof a.words === "string" ? a.words.trim() : "" }
      : null
    // The same question again (the view sent anew) keeps it open.
    if (askedOpen && !(next && asked && next.recap === asked.recap && next.words === asked.words)) closeAsked(false)
    asked = next
    $("asked").hidden = !asked
  }
  function openAsked() {
    if (!asked || askedOpen) return
    askedOpen = true
    $("asked-recap").textContent = asked.recap
    $("asked-words").textContent = asked.words
    $("asked-words").hidden = !asked.words
    $("asked-panel").hidden = false
    $("text").hidden = true
    $("asked").setAttribute("aria-expanded", "true")
    fit()
  }
  /** Puts the answer back; a rest held meanwhile comes now. */
  function closeAsked(refit = true) {
    if (!askedOpen) return
    askedOpen = false
    $("asked-panel").hidden = true
    $("text").hidden = false
    $("asked").setAttribute("aria-expanded", "false")
    const rest = heldRest
    heldRest = null
    if (rest && refit) return render(rest)
    if (refit) fit()
  }
  $("asked").addEventListener("click", () => (askedOpen ? closeAsked() : openAsked()))
  $("asked").addEventListener("keydown", (e) => {
    if (e.key === "Escape" && askedOpen) {
      e.preventDefault()
      e.stopPropagation()
      closeAsked()
    }
  })

  // --- The phrase reader (#2597) ---
  let reading = 0 // the current reading; a newer render stops older timers
  let readTimers = []
  function stopReading() {
    reading++
    readTimers.forEach((t) => clearTimeout(t))
    readTimers = []
    if (voice) stopTimed(voice)
    voice = null
    $("text").classList.remove("fading")
  }
  /** Shows `whole` ({ text, spans? }) at once, reads `phrases` out one by
   *  one, or (`voiced`) holds the first phrase for the voice to move on (#2708). */
  function read(phrases, whole, voiced) {
    stopReading()
    if (!phrases) {
      put(whole)
      return
    }
    if (voiced) {
      put(phrases[0])
      voice = voicedOf(phrases)
      return
    }
    const mine = reading
    const at = (ms, fn) => readTimers.push(setTimeout(() => mine === reading && fn(), ms))
    const show = (i) => {
      put(phrases[i])
      $("text").classList.remove("fading")
      fit()
      if (i + 1 >= phrases.length) return // the last one stays
      at(Math.max(0, Number(phrases[i].ms) || 0), () => {
        $("text").classList.add("fading")
        at(FADE_MS, () => show(i + 1))
      })
    }
    show(0)
  }

  // --- Following the voice (#2708) ---
  let voice = null // { phrases, ends, at, mine, fading, timers, words }
  function voicedOf(phrases) {
    const total = phrases.reduce((n, p) => n + sayLen(p), 0) || 1
    let sum = 0
    return { phrases, ends: phrases.map((p) => (sum += sayLen(p)) / total), at: 0, mine: reading, fading: false, timers: [], words: false }
  }
  /** The phrase being said once `share` (0 to 1) of the voice is done. */
  function phraseAt(ends, share) {
    for (let i = 0; i < ends.length; i++) if (share < ends[i]) return i
    return ends.length - 1
  }
  // The words the voice says now go to the app, which marks what they name
  // (#3942): once per change, and "" as soon as the voice stops or is cut off.
  let phrase = ""
  function voiceSays(text) {
    const now = String(text || "").trim().slice(0, 400)
    if (now === phrase) return
    phrase = now
    bridge?.phrase?.(now)
  }
  /** Moves the pill on to phrase `i`, with the fade; never back. */
  function follow(v, i) {
    if (v !== voice || v.mine !== reading || i <= v.at) return
    v.at = i
    if (v.fading) return // the fade under way shows the newest phrase
    v.fading = true
    $("text").classList.add("fading")
    readTimers.push(
      setTimeout(() => {
        if (v !== voice) return
        v.fading = false
        put(v.phrases[v.at])
        if (phrase) voiceSays(v.phrases[v.at].text) // "": the voice is not heard now
        $("text").classList.remove("fading")
        fit()
      }, FADE_MS),
    )
  }
  /** No duration and no word events: from phrase `v.at` on at reading speed. */
  function startTimed(v) {
    stopTimed(v)
    let t = 0
    for (let i = v.at + 1; i < v.phrases.length; i++) {
      t += Math.max(0, Number(v.phrases[i - 1].ms) || 0) + (i > v.at + 1 ? FADE_MS : 0)
      const next = i
      v.timers.push(setTimeout(() => follow(v, next), t))
    }
  }
  function stopTimed(v) {
    v.timers.forEach((t) => clearTimeout(t))
    v.timers = []
  }
  /** Ties the node's audio to the phrases on the pill. */
  function followAudio(v, audio) {
    const known = () => Number.isFinite(audio.duration) && audio.duration > 0
    const sync = () => {
      if (!known()) return
      stopTimed(v)
      follow(v, phraseAt(v.ends, (audio.currentTime + FADE_MS / 1000) / audio.duration))
    }
    audio.onplaying = () => (known() ? sync() : startTimed(v))
    audio.ontimeupdate = sync
    audio.onpause = () => {
      stopTimed(v)
      voiceSays("")
    }
  }
  /** Ties the system voice to the phrases: the word it says, else reading speed. */
  function followSpeech(v, u, text, from) {
    const len = text.length || 1
    u.onstart = () => from || startTimed(v)
    u.onboundary = (e) => {
      v.words = true
      stopTimed(v)
      follow(v, phraseAt(v.ends, (from + (Number(e && e.charIndex) || 0)) / len))
    }
    u.onpause = () => {
      stopTimed(v)
      voiceSays("")
    }
    u.onresume = () => {
      if (!v.words) startTimed(v)
      voiceSays(v.phrases[v.at].text)
    }
  }

  function level(v) {
    document.documentElement.style.setProperty("--level", String(Math.min(1, Math.max(0, Number(v) || 0))))
  }

  /** The ball follows the voice playing through `an`, until stopped. */
  function voiceMeter(an) {
    const buf = new Uint8Array(an.fftSize)
    let raf = 0
    const tick = () => {
      an.getByteTimeDomainData(buf)
      let sum = 0
      for (let i = 0; i < buf.length; i++) sum += ((buf[i] - 128) / 128) ** 2
      level(Math.min(1, Math.sqrt(sum / buf.length) * 4))
      raf = requestAnimationFrame(tick)
    }
    tick()
    return { stop: () => cancelAnimationFrame(raf) }
  }

  // --- The one shape (#3941) ---
  const calm = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  const CELL = 35 // half the ball's cell (orb-place.ts): what the window keeps around its centre
  const SHADOW = 14
  const LOW = 24 // the words start this far below the ball's centre
  const TIP_LINE = 175 // the line beside the buttons, at most, while there is no picture

  // Where the ball belongs (orb-window.ts). Without the app: the corner of the page.
  const box = { x: 0, y: 0, width: window.innerWidth || 480, height: window.innerHeight || 480 }
  let place = { x: box.width - CELL, y: box.height - CELL, side: "right", up: true, area: box, screen: box, win: box, held: false }
  let placed = !roomy // macOS: nothing is drawn until the app has said where
  let dock = { side: place.side, up: place.up } // the corner it is drawn from now
  let now = null // the motion: each part's value and speed
  let raf = 0
  let last = 0
  let pull = null // the open picture under the hand: its shape, and the hand from the ball
  let landing = false // let go, and on its way to the side
  let sent = [0, 0] // the window size the app was last told

  /** Something to show changed: the shape goes there, from wherever it is. */
  function fit() {
    if (makeWay(sizeNow()) !== size) showPill()
    if (!raf) raf = requestAnimationFrame(frame)
    sizeWindow()
  }
  /** What is beside the ball without words: only while it is of use. */
  const beside = () => pointed || focused || micOff || speakerOff || !!live || stage.dataset.state !== "idle"
  const opened = () => !dragging && !(shut && (typing() || !(pointed || focused))) && beside()
  /** What it holds, for goal(); the words are measured also while they are hidden. */
  function sizes(as) {
    const pill = $("pill")
    const was = pill.hidden
    if (as === "words" && was) pill.hidden = false
    const words = pill.offsetHeight > 24 ? pill.offsetHeight : 0 // 20 is its empty edge
    if (as === "words" && was) pill.hidden = true
    return { open: beside(), line: tip.hidden ? 0 : Math.min(tip.offsetWidth, TIP_LINE), words }
  }
  function goalNow(as = size) {
    const pill = $("pill")
    const wide = shape.goal("words", place, { words: 1 })
    pill.style.width = `${wide.fx + shape.BAR}px`
    pill.style.maxHeight = `${shape.goal("words", place, { words: 1e4 }).fy - LOW}px`
    return shape.goal(as, place, { ...sizes(), open: opened() })
  }
  /** Where to go now. To another side or screen it closes, goes as a ball, and opens there. */
  function aim() {
    if (pull) return { ...pull.to, x: place.x, y: place.y }
    const to = goalNow()
    const b = { x: now.x.v, y: now.y.v }
    const shut = now.fx.v < 24 && now.fy.v < 24
    const here = landing || inside(b, place.screen, CELL)
    if (dock.side === place.side && dock.up === place.up && here) return to
    const there = here && Math.hypot(place.x - b.x, place.y - b.y) < 260
    if (!roomy || (shut && (there || place.held))) {
      dock = { side: place.side, up: place.up }
      return to
    }
    const ball = { ...goalNow("orb"), fx: shape.BALL }
    return now.fx.v > 60 || now.fy.v > 60 ? { ...ball, x: b.x, y: b.y } : ball
  }
  const inside = (p, r, by = 0) => p.x >= r.x + by && p.x <= r.x + r.width - by && p.y >= r.y + by && p.y <= r.y + r.height - by

  function frame(t) {
    raf = 0
    if (!placed) return
    const dt = last ? Math.min(0.1, (t - last) / 1000) || 1 / 60 : 1 / 60
    last = t
    if (!now) now = shape.rest(goalNow())
    if (place.held || !roomy) {
      now.x = { v: place.x, s: 0 }
      now.y = { v: place.y, s: 0 }
    }
    const was = dock
    const to = aim()
    const moving = shape.step(now, to, dt, calm())
    draw(to)
    if (moving || dock !== was) raf = requestAnimationFrame(frame)
    else {
      last = 0
      const landed = landing
      landing = false
      stopLeaving()
      if (landed && makeWay(sizeNow()) !== size) showPill()
      // Without the words that left, the line may be shorter; or the ball has a new side.
      if (dock.side !== place.side || dock.up !== place.up || shape.step(now, aim(), 0, false)) raf = requestAnimationFrame(frame)
    }
    sizeWindow()
  }

  function draw(to) {
    const { clamp, BALL, BAR, LINE } = shape
    const v = Object.fromEntries(Object.entries(now).map(([k, q]) => [k, q.v]))
    for (const k of ["nx", "ny", "fx", "fy"]) v[k] = Math.max(BALL, v[k])
    const left = dock.side === "left"
    const { up } = dock
    stage.dataset.side = dock.side
    if (up) stage.dataset.up = ""
    else delete stage.dataset.up
    if (roomy) {
      stage.style.transform = `translate(${v.x - place.win.x}px, ${v.y - place.win.y}px)`
      // The window follows the ball to its new screen.
      const out = !inside(pull ? { x: v.x + pull.x, y: v.y + pull.y } : v, place.win)
      if (out && !hopping) bridge?.hop?.()
      hopping = out
    }
    const r = shape.rectOf(v, dock.side, up)
    const s = place.win
    if (roomy && !pull && !landing && inside(v, s, BALL)) {
      r.left = Math.max(r.left, s.x)
      r.right = Math.min(r.right, s.x + s.width)
      r.top = Math.max(r.top, s.y)
      r.bottom = Math.min(r.bottom, s.y + s.height)
    }
    const w = r.right - r.left
    const h = r.bottom - r.top
    const glass = clamp((w - 44) / 40)
    const open = clamp((v.fy - 36) / 20)
    const css = (el, o) => Object.assign(el.style, o)
    css($("shape"), {
      left: `${r.left - v.x}px`,
      top: `${r.top - v.y}px`,
      width: `${w}px`,
      height: `${h}px`,
      borderRadius: `${Math.min(v.r, w / 2, h / 2)}px`,
      background: `rgb(var(--glass) / ${0.95 * glass})`,
      boxShadow: `0 ${0.4 * SHADOW}px ${SHADOW}px -4px rgb(0 0 0 / ${0.4 * glass * (1 - v.full)}), inset 0 0 0 1px rgb(255 255 255 / ${0.13 * glass * (1 - v.full)})`,
    })
    const far = up ? "bottom" : "top"
    css($("pill"), { [far]: `${v.ny + LOW}px`, [up ? "top" : "bottom"]: "", [dock.side]: `${v.nx - BAR}px`, [left ? "right" : "left"]: "", opacity: clamp(1 - v.pic * 2.4) * open })
    for (const n of leaving) if (n.className.includes("pill")) n.style.cssText = $("pill").style.cssText
    const bar = BAR * 2 * (1 - v.full)
    drawPicture(v, { height: Math.max(0, h - bar), [up ? "top" : "bottom"]: "0px", [far]: "", opacity: clamp(v.pic * 1.6 - 0.5) * open }, to)
    const shows = (at) => clamp((v.fx - at) / 12)
    for (const [id, at] of [["mic-mark", 53], ["speaker-mark", 88]]) css($(id), { opacity: shows(at), pointerEvents: shows(at) > 0.5 ? "auto" : "none" })
    // The edge of the shape uncovers the line, so its words are never outside.
    const wide = size === "picture" || size === "full"
    const frame = offered && !closed && size !== "orb"
    const room = Math.min(size === "full" ? 150 : 560, to.fx - LINE - 14)
    $("line").style.width = size === "orb" && v.fy < 40 ? "" : `${Math.max(0, room)}px`
    $("line").style.maxWidth = size === "orb" ? "" : "none"
    // The window buttons stay in sight with the picture; by the words the one that opens it waits for the pointer.
    const see = frame && (wide || pointed || focused) ? clamp((v.fx - 150) / 40) : 0
    const buttons = wide ? 98 : 28
    stage.style.setProperty("--frame", size !== "full" && see ? `${buttons + 10}px` : "0px")
    const hidden = Math.max(0, $("line").offsetWidth - (v.fx - LINE - 8 - (buttons + 10) * see))
    $("line").style.clipPath = `inset(0 ${left ? hidden : 0}px 0 ${left ? 0 : hidden}px)`
    const says = !tip.hidden || [...$("head").children].some((n) => !n.hidden && n.textContent.trim())
    css($("chip"), { [dock.side]: `${-BAR}px`, [left ? "right" : "left"]: "", width: `${BAR + LINE + (says ? room + 14 : 0)}px`, opacity: clamp(v.full * 2 - 1) })
    $("frame").hidden = !frame
    css($("frame"), { [dock.side]: `${v.fx - 14 - buttons}px`, [left ? "right" : "left"]: "", opacity: see, pointerEvents: see > 0.5 ? "auto" : "none" })
    if (v.fx < 53) stage.dataset.shut = ""
    else delete stage.dataset.shut
  }
  let hopping = false

  // --- The picture (#3941) ---
  // Lumen's own page, shown inside the shape. It plays its own sound and has its
  // own buttons; it says what it wants ("small", "full"), and here that becomes
  // a size of the one element.
  let frameAt = { w: 520, h: 292.5 } // the size the page is laid out at; on the way it is scaled
  let drawn = false // it plays an answer
  function drawPicture(v, css, to) {
    if (!offered) return
    const pic = $("pic")
    Object.assign(pic.style, { ...css, height: `${css.height}px`, visibility: css.opacity > 0 ? "visible" : "hidden" })
    if (to.pic) frameAt = { w: to.nx + to.fx, h: to.ny + to.fy - shape.BAR * 2 * (1 - to.full) }
    const w = v.nx + v.fx
    const k = Math.max(w / frameAt.w, css.height / frameAt.h)
    Object.assign(pic.firstElementChild.style, {
      width: `${frameAt.w}px`,
      height: `${frameAt.h}px`,
      transform: `translate(${(w - frameAt.w * k) / 2}px, ${(css.height - frameAt.h * k) / 2}px) scale(${k})`,
    })
  }
  /** `url`: the page with the drawings, or "" when there is none (any more). */
  function offer(url) {
    const pic = $("pic")
    offered = false
    closed = false
    drawn = false
    pic.replaceChildren()
    if (overPicture) pointPicture(false)
    pic.hidden = !url
    if (url) {
      const page = document.createElement("iframe")
      page.title = "Answer drawings"
      page.addEventListener("load", () => {
        offered = page.isConnected
        bridge.pictureLook?.(size)
        fit()
      })
      page.src = url
      pic.append(page)
    } else control.call({}, "voice") // full screen went with it: a way home that waited for that goes on
    showPill()
    glow()
    fit()
  }
  /** Back to the ball, also with the pointer still where the picture was. A live talk goes on. */
  function shrink() {
    over = false
    overPicture = false
    leftIt()
    ask({ size: "orb" }, "person")
  }
  function pictureSaid(what) {
    const open = size === "picture" || size === "full"
    if (what === "new" || what === "window") closed = false
    if (what === "playing" || what === "quiet") {
      drawn = what === "playing"
      glow()
    } else if (what === "small") shrink()
    else if (what === "esc" && open) ask({ size: size === "full" ? "picture" : "orb" }, "person")
    else if (what === "full") ask({ size: size === "full" ? "picture" : "full" }, "person")
    else if (what === "window") ask({ size: "picture" }, "person")
    else if (what === "over" || what === "out") pointPicture(what === "over")
    else if (what === "new" && !open) ask({ size: "picture" }, "agent")
  }
  bridge?.onPicture?.(offer)
  bridge?.onPictureSaid?.(pictureSaid)
  bridge?.picture?.().then(offer, () => {})

  /** Not on macOS: the window takes the size of what is shown, no more
   *  (transparent space would still catch clicks meant for the apps beneath).
   *  It grows before the shape does, and shrinks once the shape has. */
  function sizeWindow() {
    if (!bridge || roomy) return
    const to = goalNow()
    // Grown at once, and shrunk only when the shape has come to rest.
    const at = (k, was) => Math.max(Math.ceil(CELL + to[k] + SHADOW), raf ? was : 0)
    const width = at("fx", sent[0])
    const height = at("fy", sent[1])
    if (sent[0] === width && sent[1] === height) return
    sent = [width, height]
    bridge.resize(width, height)
  }

  // --- The words on what is pointed at ---
  // Of whatever has data-tip, in the bar: at once while the bar is free, after
  // a short rest where they take the place of the words there. A press puts
  // them away.
  const TIP_MS = 450
  const TIP_NEXT_MS = 300 // over the gap between two buttons they stay
  let tipOf = null // what is pointed at
  let tipTimer = 0
  function setTip(el, words) {
    el.dataset.tip = words
    if (el === tipOf && !tip.hidden) placeTip()
  }
  function placeTip() {
    if (!tipOf) return
    tip.textContent = tipOf.dataset.tip
    tip.hidden = false
    fit()
  }
  function pointTip(el, soon) {
    // A notice or an error is read with the pointer on the ball: it stays.
    if (stage.dataset.tone && $("title").textContent && el?.closest(".orb-wrap")) el = null
    if (el === tipOf) return
    clearTimeout(tipTimer)
    tipOf = el
    icon()
    if (!el) tipTimer = setTimeout(hideTip, TIP_NEXT_MS)
    else if (soon || !tip.hidden || size === "orb") placeTip()
    else tipTimer = setTimeout(placeTip, TIP_MS)
  }
  function hideTip() {
    if (tip.hidden) return
    tip.hidden = true
    fit()
  }
  /** Away, until something else is pointed at. */
  function dropTip() {
    clearTimeout(tipTimer)
    hideTip()
  }
  stage.addEventListener("mouseover", (e) => e.buttons || pointTip(e.target.closest("[data-tip]")))
  stage.addEventListener("pointerdown", dropTip)
  stage.addEventListener("keydown", dropTip)

  // --- Recording ---
  let rec = null // { mr, stream, chunks, t0, lastPass, busy, ctx, raf, timer, stopped }
  let wanted = false // held now; a release before the microphone opened cancels
  let opening = false // the microphone is being opened (getUserMedia not settled)

  function meterOf(stream, onLevel) {
    const ctx = new AudioContext()
    const an = ctx.createAnalyser()
    an.fftSize = 512
    ctx.createMediaStreamSource(stream).connect(an)
    const buf = new Uint8Array(an.fftSize)
    let raf = 0
    const tick = () => {
      an.getByteTimeDomainData(buf)
      let sum = 0
      for (let i = 0; i < buf.length; i++) sum += ((buf[i] - 128) / 128) ** 2
      onLevel(Math.min(1, Math.sqrt(sum / buf.length) * 4))
      raf = requestAnimationFrame(tick)
    }
    tick()
    return { ctx, stop: () => (cancelAnimationFrame(raf), ctx.close().catch(() => {})) }
  }

  function take() {
    const type = (rec && rec.mr.mimeType) || "audio/webm"
    return new Blob(rec.chunks, { type })
  }

  // --- Qwen Live (#2796) ---
  const LIVE_IN_RATE = 16000
  const LIVE_OUT_RATE = 24000
  const LIVE_FRAME = 1024 // 64 ms of microphone per message
  let live = null // { mic, out, next, playing }
  let liveOpening = false // the app is opening the talk
  let liveHeld = false // still held while it opened: a failure goes on turn by turn
  // Off until the person turns them on again (the app holds both, for the
  // buttons beside the ball and the menus).
  let micOff = false // nothing is recorded; a live talk hears silence
  let speakerOff = false // every voice and sound goes on in time, unheard
  let soundsOn = true // the tray's "Orb sounds"
  let listenLater = false // on a call: the agent spoke while the microphone was off
  let early = null // the microphone of a press whose talk still opens (listen())
  let openId = 0 // bumped by every opening and every cancel: an older answer is void
  const EARLY_FRAMES = 940 // about 60 s of microphone kept while a talk opens

  // The live talk's hint line (#2838 follow-up, Anis 12-01: how to cut in, end
  // or unmute). The page owns it: only here is it known whether the voice is playing.
  function liveHint() {
    if (!live) return ""
    if (micOff) return "AgentX hears nothing; unmute to talk."
    if (live.playing.size) return "Talk to cut in; press the orb to end."
    return "Talk any time; press the orb to end."
  }
  function liveChrome() {
    showPill()
    const hint = liveHint()
    $("hint").textContent = hint
    $("hint").hidden = !hint
    glow()
  }
  /** Redraws the hint when it changed (the voice started or stopped playing). */
  function liveHintChanged() {
    if ($("hint").textContent === liveHint()) return glow()
    liveChrome()
    fit()
  }
  /** Turns one side off or on: here at once, and in the app for the rest. */
  function mute(which, off) {
    applyMutes({ mic: micOff, speaker: speakerOff, [which]: off })
    bridge?.mute?.(which, off)
  }
  function applyMutes(m) {
    const mic = micOff
    const speaker = speakerOff
    micOff = m.mic === true
    speakerOff = m.speaker === true
    for (const [id, off, name] of [["mic-mark", micOff, "microphone"], ["speaker-mark", speakerOff, "speaker"]]) {
      $(id).setAttribute("aria-pressed", String(off))
      setTip($(id), `${off ? "Turn on" : "Mute"} ${name}`)
    }
    if (micOff !== mic) {
      if (micOff) {
        level(0)
        if (early) dropRecording(early)
        // What was said before is sent; hands-free, it waits for the microphone.
        if (rec && rec.handsFree && !rec.heard) {
          listenLater = true
          dropTake(true)
        } else if (rec || wanted) stopTalk()
      } else if (listenLater) {
        listenLater = false
        if (!rec && !wanted && !live && stage.dataset.state === "idle") startTalk(true)
      }
      if (live) liveChrome()
    }
    fit() // a button that is off stays in sight
    if (speakerOff !== speaker) {
      cues?.enable(soundsOn && !speakerOff)
      if (player?.audio) player.audio.muted = speakerOff
      // A voice of the system's keeps the volume it started with: say the rest again.
      player?.again?.()
      if (live?.vol) live.vol.gain.value = speakerOff ? 0 : 1
    }
  }

  /** A recording of the stream, from now. */
  function record(stream) {
    const mr = new MediaRecorder(stream)
    const chunks = []
    mr.ondataavailable = (e) => e.data && e.data.size && chunks.push(e.data)
    mr.start(500)
    return { mr, chunks, t0: Date.now() }
  }

  /** Opens the microphone for a live talk. What it hears is kept here, in
   *  order, until the talk is open (`send` is set); nothing leaves the page
   *  before that. `held`: also recorded, so a talk that does not open goes on
   *  turn by turn with the words already said. */
  function listen(held) {
    const m = { ready: null, stream: null, ctx: null, proc: null, take: null, frames: [], send: null, off: false, error: null }
    m.ready = (async () => {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } })
      if (m.off) {
        // Not wanted any more while the microphone opened.
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      m.stream = stream
      if (held && !micOff) m.take = record(stream)
      m.ctx = new AudioContext({ sampleRate: LIVE_IN_RATE })
      m.proc = m.ctx.createScriptProcessor(LIVE_FRAME, 1, 1)
      m.proc.onaudioprocess = (e) => {
        const f = e.inputBuffer.getChannelData(0)
        const pcm = new Int16Array(f.length)
        // Muted: the talk goes on and hears silence (no echo, no room noise, no cut-in).
        if (!micOff) {
          let sum = 0
          for (let i = 0; i < f.length; i++) {
            const v = Math.max(-1, Math.min(1, f[i]))
            pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff
            sum += v * v
          }
          // While the voice plays, the ball follows the voice (openLive()).
          if (!live?.playing.size) level(Math.min(1, Math.sqrt(sum / f.length) * 4))
        }
        if (m.send) m.send(pcm.buffer)
        else if (m.frames.length < EARLY_FRAMES) m.frames.push(pcm.buffer)
      }
      m.ctx.createMediaStreamSource(stream).connect(m.proc)
      // A script processor only runs while connected; it writes silence.
      m.proc.connect(m.ctx.destination)
      cues?.play("ready")
      if (early === m && liveOpening) {
        if (shown.state === "listening") liveSay("Listening. Still connecting…")
        else render({ state: "listening", text: "Listening. Still connecting…" })
      }
    })()
    m.ready.catch((err) => {
      m.error = err
      // No microphone: do not open a talk that cannot hear.
      if (early === m && liveOpening) bridge.liveStop()
    })
    return m
  }

  /** Stops feeding a talk from this microphone; the stream itself goes on. */
  function unfeed(m) {
    m.frames = []
    m.send = null
    if (m.proc) {
      m.proc.onaudioprocess = null
      m.proc.disconnect()
    }
    m.ctx?.close().catch(() => {})
    level(0)
  }

  /** Ends a recording nobody wants. */
  function dropRecording(m) {
    if (!m.take) return
    m.take.mr.ondataavailable = null
    if (m.take.mr.state !== "inactive") m.take.mr.stop()
    m.take = null
  }

  /** Closes the microphone and forgets everything it heard. */
  function closeMic(m) {
    if (!m || m.off) return
    m.off = true
    dropRecording(m)
    unfeed(m)
    m.stream?.getTracks().forEach((t) => t.stop())
  }

  /** The person pressed again (or Escape) while their talk still opened:
   *  nothing heard is kept or sent. False when there is nothing to cancel. */
  function cancelOpening() {
    if (!liveOpening || !early) return false
    openId++
    liveOpening = false
    closeMic(early)
    early = null
    bridge.liveStop()
    render({ state: "idle" })
    return true
  }

  function micFailed(e) {
    const denied = e && (e.name === "NotAllowedError" || e.name === "SecurityError")
    render({ state: "idle", title: denied ? "The microphone is blocked" : "Could not open the microphone", text: denied ? "Allow AgentX in the system's privacy settings." : "" })
    cues?.play("error")
    setTimeout(() => shown.state === "idle" && render({ state: "idle" }), 6000)
  }

  /** True when a live talk started (or is starting); false: record turn by turn.
   *  `held`: the press is still down; a tap (not held) never records turn by turn.
   *  `call`: an agent's call, not a press: the microphone waits for the talk. */
  async function tryLive(held = true, call = false) {
    if (!bridge || !bridge.liveStart) return false
    const id = ++openId
    liveOpening = true
    liveHeld = held
    stopPlaying(false)
    // The person talks from the press on; the talk opens meanwhile.
    const m = call ? null : listen(held)
    early = m
    let r
    try {
      r = await bridge.liveStart()
    } catch {
      r = { ok: false, note: "" }
    }
    if (id !== openId) return true // cancelled: its microphone is closed already
    liveOpening = false
    if (r && r.ok) {
      early = null
      await openLive(m || listen(false))
      return true
    }
    // Still held, or let go with words already recorded: startTalk goes on
    // turn by turn with this microphone.
    if (liveHeld || m?.take) return false
    early = null
    closeMic(m)
    if (m?.error) {
      micFailed(m.error)
      return true
    }
    // Let go while it opened: nothing to record. Say why, if there is a why.
    if (r && r.note) {
      render({ state: "idle", title: "Qwen Live", text: r.note, tone: "error" })
      setTimeout(() => shown.state === "idle" && render({ state: "idle" }), 6000)
    } else render({ state: "idle" })
    return true
  }

  /** Shows a spoken line on the pill, the hint stays under it (#2950). */
  function liveSay(text) {
    put({ text })
    // #3605: a spoken line follows the setting too, it does not open the pill.
    showPill()
    fit()
  }

  /** The talk is open: it hears `m` from its first sound on. */
  async function openLive(m) {
    // said: the line whose audio comes next; line: the one heard now; shows: its timers, until played.
    const mine = { mic: m, out: null, vol: null, an: null, meter: null, next: 0, playing: new Set(), said: "", line: "", shows: new Set() }
    live = mine
    liveChrome()
    fit()
    try {
      await m.ready
    } catch (e) {
      if (live === mine) closeLive(true)
      micFailed(e)
      return
    }
    // The talk ended while the microphone opened (closeLive closed it).
    if (live !== mine) return
    dropRecording(m)
    mine.out = new AudioContext({ sampleRate: LIVE_OUT_RATE })
    mine.vol = mine.out.createGain()
    mine.vol.gain.value = speakerOff ? 0 : 1
    mine.vol.connect(mine.out.destination)
    mine.an = mine.out.createAnalyser() // before the volume: a muted voice still shows
    for (const pcm of m.frames) bridge.liveAudio(pcm)
    m.frames = []
    m.send = (pcm) => bridge.liveAudio(pcm)
  }

  /** Ends the live talk here. `tell`: the person ended it, the app is told. */
  function closeLive(tell) {
    const l = live
    live = null
    if (!l) return
    closeMic(l.mic)
    flushLive(l)
    l.out?.close().catch(() => {})
    level(0)
    liveChrome()
    fit()
    if (tell) bridge?.liveStop()
  }

  /** The voice stopped: the ball no longer follows it. */
  function quiet(l) {
    if (!l.meter) return
    l.meter.stop()
    l.meter = null
    level(0)
    voiceSays("")
  }

  function flushLive(l) {
    for (const src of l.playing) {
      try {
        src.stop()
      } catch {
        // not started yet or already ended
      }
    }
    l.playing.clear()
    quiet(l)
    l.next = 0
    // Words not yet said are dropped with their audio.
    l.shows.forEach(clearTimeout)
    l.shows.clear()
    l.said = ""
    l.line = ""
    liveHintChanged()
  }

  bridge?.onLiveAudio?.((buf) => {
    const l = live
    if (!l || !l.out) return
    const ab = buf instanceof ArrayBuffer ? buf : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    const pcm = new Int16Array(ab, 0, ab.byteLength >> 1)
    if (!pcm.length) return
    const b = l.out.createBuffer(1, pcm.length, LIVE_OUT_RATE)
    const ch = b.getChannelData(0)
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000
    const src = l.out.createBufferSource()
    src.buffer = b
    src.connect(l.vol)
    src.connect(l.an)
    // In order, with no gap: each piece starts where the last one ends.
    const at = Math.max(l.next, l.out.currentTime + 0.05)
    src.start(at)
    l.next = at + b.duration
    l.playing.add(src)
    l.meter ??= voiceMeter(l.an)
    // The first audio of a said line: its words show as it starts to play (#2950).
    if (l.said) {
      const text = l.said
      l.said = ""
      const id = setTimeout(() => {
        l.shows.delete(id)
        if (live !== l) return
        l.line = text
        liveSay(text)
        voiceSays(text)
      }, Math.max(0, (at - l.out.currentTime) * 1000))
      l.shows.add(id)
    } else if (l.playing.size === 1 && !l.shows.size) voiceSays(l.line) // the same line goes on after a gap
    src.onended = () => {
      l.playing.delete(src)
      if (!l.playing.size) quiet(l)
      if (live === l) liveHintChanged()
    }
    liveHintChanged()
  })
  bridge?.onLiveSaid?.((text) => {
    if (live && text) live.said = String(text)
  })
  bridge?.onLiveFlush?.(() => live && flushLive(live))
  bridge?.onLiveEnd?.(() => closeLive(false))
  // An agent's call was answered: its talk opens live, the agent speaks first.
  // Not held: a talk that does not open never records turn by turn here.
  bridge?.onLiveCall?.(() => {
    if (!live && !liveOpening && !rec && !wanted) tryLive(false, true)
  })

  /** @param {boolean} [handsFree] on a call, after the agent spoke: no key held, ends on quiet */
  async function startTalk(handsFree) {
    if (live || liveOpening) return
    if (rec || wanted) return
    if (!handsFree && bridge && bridge.liveStart && (await tryLive())) return
    // The microphone of a press whose live talk did not open: it goes on here.
    const m = early
    early = null
    if (rec || wanted || live) return closeMic(m)
    if (micOff) {
      closeMic(m)
      if (handsFree) listenLater = true
      else {
        render({ state: "idle", title: "The microphone is off", text: "Click the red microphone on the orb to turn it on." })
        setTimeout(() => shown.state === "idle" && shown.title === "The microphone is off" && render({ state: "idle" }), 6000)
      }
      return
    }
    const letGo = !!m && !liveHeld
    wanted = true
    if (opening) {
      // Pressed again while the microphone still opens: that take goes on.
      render({ state: "listening", text: "" })
      return
    }
    stopPlaying(false)
    bridge?.begin()
    render({ state: "listening", text: "" })
    let stream
    let heard = null
    opening = true
    try {
      if (m) {
        await m.ready
        stream = m.stream
        heard = m.take
        unfeed(m)
      } else stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    } catch (e) {
      opening = false
      wanted = false
      // The app was told this take began: end it there too, or the orb
      // stays busy and agent calls go missed (#2726).
      bridge?.cancel(true)
      micFailed(e)
      return
    }
    opening = false
    if (!wanted) {
      // B1: let go before the microphone opened (on macOS the first time,
      // while the permission prompt is up): nothing was recorded. Close the
      // stream, end the turn begun above, and rest.
      if (m) closeMic(m)
      else stream.getTracks().forEach((t) => t.stop())
      bridge?.cancel()
      render({ state: "idle" })
      return
    }
    const { mr, chunks, t0 } = heard || record(stream)
    rec = { mr, stream, chunks, t0, lastPass: Date.now(), busy: 0, meter: null, timer: 0, words: "", handsFree: handsFree === true, heard: 0 }
    if (!m) cues?.play("ready") // else it played when the microphone opened
    // Let go while the live talk still opened: what was said is the take.
    if (letGo) return stopTalk()
    rec.meter = meterOf(stream, (v) => {
      level(v)
      if (rec && rec.handsFree && quietEnd(v)) return
      if (rec) maybePass()
    })
    rec.timer = setTimeout(() => stopTalk(), MAX_MS)
  }

  // Hands-free (#2523): true when the take ended here, sent after quiet or
  // dropped because nothing was said.
  function quietEnd(v) {
    const now = Date.now()
    if (v >= SPEECH_LEVEL) rec.heard = now
    if (rec.heard && now - rec.heard >= SILENCE_MS) {
      stopTalk()
      return true
    }
    if (!rec.heard && now - rec.t0 >= NO_SPEECH_MS) {
      dropTake(true)
      return true
    }
    return false
  }

  /** Ends a take without sending it. `tell`: the app rests the orb. */
  function dropTake(tell) {
    wanted = false
    if (!rec) return
    const r = rec
    rec = null
    clearTimeout(r.timer)
    r.meter?.stop()
    level(0)
    r.mr.onstop = () => r.stream.getTracks().forEach((t) => t.stop())
    r.mr.stop()
    if (tell) bridge?.cancel()
  }

  // C11: one pass at a time, every 2.5 s at most, only under the cap.
  function maybePass() {
    const ms = Date.now() - rec.t0
    if (ms > CAP_MS) {
      if (!rec.capped) {
        rec.capped = true
        render({ state: "listening", text: rec.words || "Still listening…" })
      }
      return
    }
    if (rec.busy || Date.now() - rec.lastPass < EVERY_MS || !rec.chunks.length || !bridge) return
    // rec.busy holds the id of the pass asked for; the app answers each id once.
    const id = ++passIds
    rec.busy = id
    rec.lastPass = Date.now()
    const r = rec
    take()
      .arrayBuffer()
      .then((buf) => bridge.partial(buf, r.mr.mimeType || "audio/webm", ms, id))
      .catch(() => {
        // N6: the take could not be read: free the next pass.
        if (r.busy === id) r.busy = 0
      })
  }
  let passIds = 0
  bridge?.onPartial((text, id) => {
    // An answer to an older pass (or an older take) is not this one's.
    if (!rec || rec.busy !== id) return
    rec.busy = 0
    if (text && !rec.capped) {
      rec.words = text
      render({ state: "listening", text })
    }
  })

  function stopTalk() {
    // A live talk goes on after the press: a second press ends it.
    if (liveOpening) liveHeld = false
    if (live || liveOpening) return
    const held = wanted
    wanted = false
    if (!rec) {
      // B1: let go while the microphone still opens: rest now; startTalk
      // closes the stream and ends the turn when it settles.
      if (held && opening) render({ state: "idle" })
      return
    }
    const r = rec
    rec = null
    clearTimeout(r.timer)
    r.meter?.stop()
    level(0)
    const ms = Date.now() - r.t0
    r.mr.onstop = () => {
      r.stream.getTracks().forEach((t) => t.stop())
      const blob = new Blob(r.chunks, { type: r.mr.mimeType || "audio/webm" })
      if (!bridge) return render({ state: "idle" })
      blob
        .arrayBuffer()
        .then((buf) => bridge.final(buf, blob.type, ms))
        .catch(() => {
          // N6: the take could not be read (nothing went to the app): say so.
          render({ state: "idle", title: "Could not read the recording", text: "Try again." })
          cues?.play("error")
          setTimeout(() => shown.state === "idle" && render({ state: "idle" }), 6000)
        })
    }
    r.mr.stop()
    cues?.play("sent")
    render({ state: "thinking", text: r.words || "Writing it down…" })
  }

  // --- Playing the answer ---
  let player = null // { audio?, meter?, url? }
  let playGen = 0 // bumped by every stop; a play reports its end only while current

  function stopPlaying(tell) {
    playGen++
    voiceSays("")
    // The text stops with the voice (#2708).
    if (voice) stopTimed(voice)
    if (player) {
      player.audio?.pause()
      player.meter?.stop()
      if (player.url) URL.revokeObjectURL(player.url)
      player = null
    }
    if (window.speechSynthesis) speechSynthesis.cancel()
    level(0)
    if (tell) bridge?.cancel()
  }

  bridge?.onPlay((p) => {
    stopPlaying(false)
    // The spoken phrases on the pill now, if any: they follow this voice (#2708).
    const v = voice && voice.mine === reading ? voice : null
    // Only this play may report its end: cancel() on an older one fires its
    // onend/onerror later, and that must not rest a newer turn (#2597).
    const mine = playGen
    const done = () => {
      if (mine !== playGen) return
      stopPlaying(false)
      bridge?.played()
    }
    if (p.audio) {
      const url = URL.createObjectURL(new Blob([p.audio], { type: p.type || "audio/mpeg" }))
      const audio = new Audio(url)
      audio.muted = speakerOff
      player = { audio, url, meter: null }
      audio.onended = done
      audio.onerror = done
      if (v) followAudio(v, audio)
      // The voice is heard from its first "playing" on; the app tells Lumen.
      let told = false
      const heard = () => {
        if (!told && mine === playGen) bridge?.playing?.()
        told = true
        if (v && mine === playGen) voiceSays(v.phrases[v.at].text)
      }
      const followed = audio.onplaying
      audio.onplaying = () => {
        followed?.()
        heard()
      }
      try {
        const ctx = new AudioContext()
        const an = ctx.createAnalyser()
        const src = ctx.createMediaElementSource(audio)
        src.connect(an)
        an.connect(ctx.destination)
        const m = voiceMeter(an)
        player.meter = { stop: () => (m.stop(), ctx.close().catch(() => {})) }
      } catch {
        // No meter: the bars still move on their own.
      }
      audio.play().catch(done)
      return
    }
    if (p.text && window.speechSynthesis && window.SpeechSynthesisUtterance) {
      let at = 0 // the letter the voice has reached
      let now = null
      let told = false
      const speak = () => {
        const from = at
        const u = new SpeechSynthesisUtterance(p.text.slice(from))
        now = u
        u.volume = speakerOff ? 0 : 1
        // Said again from here (the speaker went off or on): the older one's end is not this play's.
        const over = () => now === u && done()
        u.onend = over
        u.onerror = over
        if (v) followSpeech(v, u, p.text, from)
        const { onstart, onboundary } = u
        u.onstart = () => {
          onstart?.()
          if (!told && now === u && mine === playGen) bridge?.playing?.()
          told = true
          if (v && now === u && mine === playGen) voiceSays(v.phrases[v.at].text)
        }
        u.onboundary = (e) => {
          if (now !== u) return
          at = from + (Number(e && e.charIndex) || 0)
          onboundary?.(e)
        }
        speechSynthesis.speak(u)
      }
      player = {
        again: () => {
          now = null
          speechSynthesis.cancel()
          speak()
        },
      }
      speak()
      return
    }
    done()
  })

  // --- Moving: the ring around the orb, or Option/Alt + drag on it (#2549) ---
  // A press there only moves the orb, in any state, and never talks.
  const grip = $("grip")
  let moving = null
  /** It is a ball while it is dragged; the place it gets is the person's choice.
   *  `moved` false: a press that moved nothing chooses nothing. */
  function dragged(on, moved = true) {
    if (dragging === on) return
    dragging = on
    if (on) stage.classList.add("moving")
    else {
      stage.classList.remove("moving")
      if (moved) control.call({ at: {} }, "person")
    }
    showPill()
    fit()
  }
  // The open picture moves as it is, with the hand that pulls it (#3941). Only on
  // macOS: there is no picture elsewhere. A live talk goes on.
  function pulled(step, x, y) {
    if (step === "start" && !pull && roomy && now && size === "picture" && dock.side === place.side && dock.up === place.up) {
      const to = goalNow()
      const at = { x: now.x.v, y: now.y.v }
      pull = { to, from: { x, y }, x: x - at.x, y: y - at.y }
      landing = false
      bridge.dragStart(at, { x: pull.x, y: pull.y, ...shape.rectOf({ ...to, x: 0, y: 0 }, dock.side, dock.up) })
    } else if (step === "move" && pull && !pull.over) bridge.dragMove(x - pull.from.x, y - pull.from.y)
    else if (step === "end" && pull && !pull.over) pullEnd()
  }
  /** Let go: it stays as it is until the app says where it belongs; `gone`: the picture is no longer shown. */
  function pullEnd(gone) {
    if (!pull.over) {
      bridge.dragEnd()
      control.call({ at: {} }, "person")
    }
    pull.over = true
    if (gone) pull = null
    left()
  }
  bridge?.onPicturePull?.(pulled)
  // The bar under the picture is a handle too: it moves the same way.
  let grabbed = null
  for (const bar of [$("shape"), $("line")]) {
    bar.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || size !== "picture" || e.target.closest("button")) return
      grabbed = { x: e.screenX, y: e.screenY }
      bar.setPointerCapture(e.pointerId)
    })
    bar.addEventListener("pointermove", (e) => {
      if (!grabbed) return
      if (!pull && Math.hypot(e.screenX - grabbed.x, e.screenY - grabbed.y) > 4) pulled("start", grabbed.x, grabbed.y)
      pulled("move", e.screenX, e.screenY)
    })
    const ungrab = () => {
      if (grabbed) pulled("end")
      grabbed = null
    }
    bar.addEventListener("pointerup", ungrab)
    bar.addEventListener("pointercancel", ungrab)
  }
  /** macOS: a ball still on its way is caught where it is. One that only
   *  stepped aside says so: a press that does not move it changes no place. */
  function caught() {
    if (!roomy || !now) return undefined
    const at = { x: now.x.v, y: now.y.v }
    if (raf && Math.hypot(at.x - place.x, at.y - place.y) > 1) return at
    return home && place.side !== home.side ? { ...at, aside: true } : undefined
  }
  function moveStart(el, e) {
    el.setPointerCapture(e.pointerId)
    moving = { x: e.screenX, y: e.screenY, moved: false }
    dragged(true)
    bridge?.dragStart(caught())
  }
  function moveTo(e) {
    if (!moving) return
    moving.moved = true
    bridge?.dragMove(e.screenX - moving.x, e.screenY - moving.y)
  }
  function moveEnd() {
    if (!moving) return
    const { moved } = moving
    moving = null
    bridge?.dragEnd()
    dragged(false, moved)
  }
  grip.addEventListener("pointerdown", (e) => e.button === 0 && moveStart(grip, e))
  grip.addEventListener("pointermove", moveTo)
  grip.addEventListener("pointerup", moveEnd)
  grip.addEventListener("pointercancel", moveEnd)

  // --- The agent switch (#2721) ---
  // A click on the agent's name, or a right-click on the orb, opens the
  // app's agent list; the next talk goes to the one picked.
  $("who").addEventListener("click", () => bridge?.pickAgent?.())
  orb.addEventListener("contextmenu", (e) => {
    e.preventDefault()
    bridge?.pickAgent?.()
  })

  // --- The orb: hold to talk, drag to move, tap to stop ---
  // A move of more than 4 px drags the window; a press in idle records until
  // release; a press while the agent works or speaks stops it; a tap in idle
  // while a note or a picture shows puts it away; any other tap in idle
  // starts a live talk when Qwen Live is on (#2796).
  let press = null
  /** What a press would stop: an answer the picture plays counts as speaking. */
  const busy = () => (stage.dataset.state === "idle" && drawn ? "speaking" : stage.dataset.state)
  orb.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return
    if (e.altKey) return moveStart(orb, e)
    // A press during a live talk ends it (#2796).
    if (live) {
      closeLive(true)
      return
    }
    if (cancelOpening()) return
    orb.setPointerCapture(e.pointerId)
    const before = busy()
    press = { x: e.screenX, y: e.screenY, dragging: false, before, holding: false }
    bridge?.dragStart(caught())
    if (before === "speaking" || before === "thinking") {
      stopPlaying(true)
      press.stopped = true
      return
    }
    // A ringing call (#2523): the orb is the Answer button.
    if (before === "callback") {
      press.answer = true
      return
    }
    if (before === "idle") {
      // Talk only once it is clearly a hold, not the start of a drag.
      press.holdTimer = setTimeout(() => {
        if (press && !press.dragging) {
          press.holding = true
          startTalk()
        }
      }, 150)
    }
  })
  orb.addEventListener("pointermove", (e) => {
    if (moving) return moveTo(e)
    if (!press) return
    const dx = e.screenX - press.x
    const dy = e.screenY - press.y
    if (!press.dragging && !press.holding && Math.hypot(dx, dy) > 4) {
      press.dragging = true
      clearTimeout(press.holdTimer)
      dragged(true)
    }
    if (press.dragging) bridge?.dragMove(dx, dy)
  })
  const release = () => {
    moveEnd()
    if (!press) return
    clearTimeout(press.holdTimer)
    if (press.holding) stopTalk()
    else if (press.answer && !press.dragging) bridge?.call?.("answer")
    else if (!press.dragging && press.before === "idle" && !$("pill").hidden) {
      // A tap while a note is being read (#2597): put it away and rest.
      stopReading()
      render({ state: "idle" })
      bridge?.cancel()
    } else if (!press.dragging && press.before === "idle" && (size === "picture" || size === "full")) {
      ask({ size: "orb" }, "person")
    } else if (!press.dragging && press.before === "idle" && !press.stopped && !(live || liveOpening || rec || wanted)) {
      // A tap in idle starts a live talk when Qwen Live is on (#2796: "press
      // once, no need to hold"). With the classic engine a tap does nothing.
      void tryLive(false)
    }
    bridge?.dragEnd()
    press = null
    dragged(false)
  }
  orb.addEventListener("pointerup", release)
  orb.addEventListener("pointercancel", release)

  // Space or Enter on the focused orb: hold to talk, the keyboard way; Escape stops.
  // In a live talk, Escape with the picture open only makes the picture smaller
  // (the listener below), and a key held down does not go on to end the talk.
  orb.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && live && (e.repeat || size === "picture" || size === "full")) return
    if ((e.key === " " || e.key === "Enter" || e.key === "Escape") && live) {
      e.preventDefault()
      closeLive(true)
      return
    }
    if ((e.key === " " || e.key === "Enter" || e.key === "Escape") && !e.repeat && cancelOpening()) return e.preventDefault()
    if ((e.key === "m" || e.key === "M") && live && !e.repeat) {
      e.preventDefault()
      mute("mic", !micOff)
      return
    }
    if ((e.key === " " || e.key === "Enter") && !e.repeat) {
      e.preventDefault()
      const s = busy()
      if (s === "speaking" || s === "thinking") stopPlaying(true)
      else if (s === "idle") startTalk()
    } else if (e.key === "Escape") {
      stopPlaying(true)
    }
  })
  orb.addEventListener("keyup", (e) => {
    if ((e.key === " " || e.key === "Enter") && (rec || wanted || liveOpening)) stopTalk()
  })

  // Escape also makes the picture smaller, then puts it away; a live talk goes on.
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.repeat && !e.defaultPrevented && (live || stage.dataset.state === "idle")) pictureSaid("esc")
  })

  // The talk key from the app (global-key.ts): hold mode gives start then
  // stop; press-twice gives the same two edges on two presses.
  // While a call rings, the talk key answers it (#2523).
  bridge?.onTalk((edge) => {
    if (stage.dataset.state === "callback") return edge === "start" && bridge.call?.("answer")
    if (live && edge === "start") return closeLive(true)
    if (edge === "start" && cancelOpening()) return
    return edge === "start" ? startTalk() : stopTalk()
  })

  // --- Agent calls (#2523 item 0) ---
  // The buttons on the pill: Answer, Later, Decline while it rings; Hang up on the call.
  for (const id of ["actions", "call-actions"]) {
    $(id).addEventListener("click", (e) => {
      const action = e.target && e.target.dataset ? e.target.dataset.action : ""
      if (action) bridge?.call?.(action)
    })
  }
  // The only microphone and speaker buttons, each off or on.
  $("mic-mark").addEventListener("click", () => mute("mic", !micOff))
  $("speaker-mark").addEventListener("click", () => mute("speaker", !speakerOff))
  $("grow").addEventListener("click", () => ask({ size: size === "picture" ? "full" : "picture" }, "person"))
  $("shrink").addEventListener("click", shrink)
  // Closed: gone until there is a new one. What it says stops too, but a live talk goes on.
  $("shut").addEventListener("click", () => {
    closed = true
    shrink()
    if (!live && busy() === "speaking") stopPlaying(true)
  })
  // The ring tone, where the app plays no system sound itself.
  bridge?.onRing?.((on) => (on ? ringTone?.start() : ringTone?.stop()))
  // The agent finished speaking on the call: listen for the answer, no key held.
  bridge?.onListen?.(() => {
    if (!rec && !wanted && stage.dataset.state === "idle") startTalk(true)
  })
  // The call ended: stop listening and playing, send nothing.
  bridge?.onHush?.(() => {
    listenLater = false
    ringTone?.stop()
    dropTake(false)
    stopPlaying(false)
  })

  const q = new URLSearchParams(location.search)
  render({ state: q.get("state") || "idle", title: q.get("title") || "", text: q.get("text") || "", unread: Number(q.get("unread")) || 0, level: Number(q.get("level")) || 0, tone: q.get("tone") || "", call: q.get("call") === "1", agent: q.get("agent") === "1", asked: q.get("recap") ? { recap: q.get("recap"), words: q.get("asked") || "" } : undefined })
  if (q.get("open") === "1") openAsked()
  bridge?.onState(render)
  // The tray's "Orb sounds" (#2626): asked once, then told on every change.
  const sounds = (yes) => {
    soundsOn = yes
    cues?.enable(soundsOn && !speakerOff)
  }
  bridge?.onSounds?.(sounds)
  bridge?.sounds?.().then(sounds, () => {})
  applyMutes({ mic: q.get("mic") === "off", speaker: q.get("speaker") === "off" })
  bridge?.onMutes?.(applyMutes)
  bridge?.mutes?.().then(applyMutes, () => {})
  bridge?.onPlace?.((p) => {
    const first = !placed
    // Let go on the screen the window is on: it glides home open, also from over the edge.
    landing = !p.held && (!!pull || landing) && p.win.x === p.screen.x && p.win.y === p.screen.y
    if (!p.held) pull = null
    place = home = p
    placed = true
    stage.style.visibility = ""
    if (first || !now) {
      dock = { side: p.side, up: p.up }
      now = null
    } else if (p.v) {
      now.x.s = p.v.x
      now.y.s = p.v.y
    }
    if (!roomy) dock = { side: p.side, up: p.up }
    if (now && now.x.v && inside({ x: now.x.v, y: now.y.v }, p.win)) hopping = false
    fit()
  })
  bridge?.onWriting?.((w) => {
    writing = w
    showPill()
    fit()
  })
  const away = (off) => {
    offline = off === true
    glow()
  }
  bridge?.onOffline?.(away)
  bridge?.offline?.().then(away, () => {})
  // Words on hover (#3576): the pointer on the orb opens them, leaving puts them away.
  const pointAt = (on) => {
    if (pointed === on) return
    pointed = on
    showPill()
    fit() // the two buttons too
  }
  // macOS: the window takes the clicks only over something drawn (#3920).
  let holding = false
  const hold = (on) => {
    if (!roomy || holding === on) return
    holding = on
    bridge?.hold?.(on)
  }
  // Over the picture its frame gets the pointer, and this page may hear nothing
  // of it: the frame says so itself (orb-preload.ts).
  let over = false // on the shape, as this page sees it
  let overPicture = false
  stage.addEventListener("mouseenter", () => {
    over = true
    pointAt(true)
  })
  stage.addEventListener("mousemove", (e) => {
    over = true
    if (!e.buttons) hold(true)
  })
  function pointPicture(on) {
    overPicture = on
    if (!on) return left()
    hold(true)
    pointAt(true)
  }
  // While the picture is pulled the window keeps the clicks: the hand may be ahead of it.
  const left = () => over || overPicture || (pull && !pull.over) || leftIt()
  function leftIt() {
    hold(false)
    pointTip(null)
    pointAt(false)
  }
  stage.addEventListener("mouseleave", () => {
    over = false
    left()
  })
  // Should the frame not say that it was left, a move beside it does.
  document.addEventListener("mousemove", (e) => overPicture && e.target.tagName !== "IFRAME" && pointPicture(false))
  // After a hop to another screen the hand may let go here, not in the frame.
  document.addEventListener("mouseup", () => pulled("end"))
  // The keyboard focus opens it as well, and says what has it.
  stage.addEventListener("focusin", (e) => {
    focused = e.target.matches(":focus-visible")
    fit()
    if (focused) pointTip(e.target.closest("[data-tip]"), true)
  })
  stage.addEventListener("focusout", () => {
    focused = false
    pointTip(null)
    fit()
  })
  // A font that arrives after its words changes their size.
  document.fonts?.addEventListener("loadingdone", fit)
  // "Always show the orb's text" (voice.orbTextAlways): asked once, then told on every change.
  const pin = (yes) => {
    pinned = yes === true
    showPill()
    fit()
  }
  bridge?.onTextAlways?.(pin)
  bridge?.textAlways?.().then(pin, () => {})
  if (roomy) stage.style.visibility = "hidden" // until the app says where
})()
