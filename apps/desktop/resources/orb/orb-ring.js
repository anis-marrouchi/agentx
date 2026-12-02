// The orb's ring tone for an agent call (#2523 item 0), made here with Web
// Audio, no sound file. The app uses it where it has no ring file to play
// (Windows, Linux, or a ring sound that is not on the Mac or will not play);
// on macOS it plays the phone ring (#2963) or the configured system sound
// itself. A call always rings: the tray's "Orb
// sounds" turns the cues off, not this.
//   one ring = four short alternating notes (about 0.8 s), again every 2.5 s
//   (RING_EVERY_MS in src/orb-call-flow.ts), until the app says stop.
"use strict"
;(() => {
  const EVERY_MS = 2500
  const NOTES = [
    [784, 0, 0.18],
    [988, 0.2, 0.18],
    [784, 0.4, 0.18],
    [988, 0.6, 0.18],
  ]
  const GAIN = 0.09
  let ctx = null
  let timer = 0

  function audio() {
    if (ctx) return ctx
    try {
      ctx = new AudioContext()
    } catch {
      ctx = null // no Web Audio: the pill still shows the call
    }
    return ctx
  }

  function once() {
    const c = audio()
    if (!c) return
    if (c.state === "suspended") c.resume().catch(() => {})
    const t0 = c.currentTime + 0.01
    for (const [hz, at, len] of NOTES) {
      const osc = c.createOscillator()
      const g = c.createGain()
      osc.type = "sine"
      osc.frequency.value = hz
      g.gain.setValueAtTime(0, t0 + at)
      g.gain.linearRampToValueAtTime(GAIN, t0 + at + 0.01)
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len)
      osc.connect(g)
      g.connect(c.destination)
      osc.start(t0 + at)
      osc.stop(t0 + at + len + 0.02)
    }
  }

  function start() {
    stop()
    once()
    timer = setInterval(once, EVERY_MS)
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = 0
  }

  window.agentxOrbRing = { start, stop, ringing: () => timer !== 0 }
})()
