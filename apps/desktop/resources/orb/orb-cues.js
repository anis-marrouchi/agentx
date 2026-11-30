// The orb's sound cues (#2626): short tones made here with Web Audio, no
// sound files and nothing copied from other products.
//   ready   — two rising notes: the microphone is open, speak now
//   sent    — two falling notes: the take ended and goes to the agent
//   waiting — one soft low note, again and again while the answer comes
//   error   — two low notes: something failed
// Every cue but waiting ends within 300 ms; waiting stops at once when the
// orb leaves "thinking" or shows a calm notice (AgentX restarting, #2731),
// and by itself after WAIT_MAX_PLAYS notes (about two minutes), so it never
// loops without end. The tray's "Orb sounds" turns them all off.
"use strict"
;(() => {
  // [frequency Hz, start s, length s] per note.
  const NOTES = {
    ready: [
      [880, 0, 0.07],
      [1320, 0.08, 0.09],
    ],
    sent: [
      [1320, 0, 0.07],
      [880, 0.08, 0.09],
    ],
    waiting: [[660, 0, 0.12]],
    error: [
      [330, 0, 0.11],
      [247, 0.13, 0.13],
    ],
  }
  const GAIN = { ready: 0.08, sent: 0.07, waiting: 0.035, error: 0.08 }
  const WAIT_FIRST_MS = 900 // after the sent cue, not on top of it
  const WAIT_EVERY_MS = 1600
  const WAIT_MAX_PLAYS = 75 // 75 × 1.6 s: two minutes, then quiet until the next wait

  let on = true
  let ctx = null
  let waitTimer = 0

  function audio() {
    if (ctx) return ctx
    try {
      ctx = new AudioContext()
    } catch {
      ctx = null // no Web Audio: the orb stays silent, as before
    }
    return ctx
  }

  function play(name) {
    const notes = NOTES[name]
    if (!on || !notes) return
    const c = audio()
    if (!c) return
    if (c.state === "suspended") c.resume().catch(() => {})
    const t0 = c.currentTime + 0.01
    for (const [hz, at, len] of notes) {
      const osc = c.createOscillator()
      const g = c.createGain()
      osc.type = name === "error" ? "triangle" : "sine"
      osc.frequency.value = hz
      g.gain.setValueAtTime(0, t0 + at)
      g.gain.linearRampToValueAtTime(GAIN[name], t0 + at + 0.008)
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len)
      osc.connect(g)
      g.connect(c.destination)
      osc.start(t0 + at)
      osc.stop(t0 + at + len + 0.02)
    }
  }

  /** true: play the waiting note until told false (at most WAIT_MAX_PLAYS
   *  times); repeated trues keep one loop and do not start a spent one again. */
  let waitPlays = 0
  let waitSpent = false
  function wait(yes) {
    if (!yes || !on) {
      clearTimeout(waitTimer)
      waitTimer = 0
      waitSpent = false
      return
    }
    if (waitTimer || waitSpent) return
    waitPlays = 0
    const next = (ms) => {
      waitTimer = setTimeout(() => {
        play("waiting")
        if (++waitPlays >= WAIT_MAX_PLAYS) {
          waitTimer = 0
          waitSpent = true
          return
        }
        next(WAIT_EVERY_MS)
      }, ms)
    }
    next(WAIT_FIRST_MS)
  }

  function enable(yes) {
    on = yes !== false
    if (!on) wait(false)
  }

  window.agentxOrbCues = { play, wait, enable, NOTES }
})()
