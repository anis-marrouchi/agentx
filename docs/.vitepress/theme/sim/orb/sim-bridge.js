// Runs in the frame on /try, before the desktop app's own orb scripts (#2664).
// It gives the page its link to the "app" (orb/host.ts, set on the frame by
// OrbSim.vue), and makes sure that no microphone is opened and no sound is made.
// This frame is the whole simulated screen, so its own px are the screen's.
;(() => {
  const host = window.frameElement?.orbHost
  if (!host) return
  window.agentxOrb = host.bridge
  window.orbPicture = host.picture

  for (const [screen, client] of [["screenX", "clientX"], ["screenY", "clientY"]]) {
    Object.defineProperty(MouseEvent.prototype, screen, { get() { return this[client] } })
  }

  const Audio = window.AudioContext
  // Plays into nothing: the page's meters still hear it, the visitor does not.
  window.AudioContext = class extends Audio {
    #silent = null
    get destination() {
      if (!this.#silent) {
        this.#silent = this.createGain()
        this.#silent.gain.value = 0
        this.#silent.connect(super.destination)
      }
      return this.#silent
    }
  }
  const silence = async () => {
    const ctx = new Audio()
    const { stream } = ctx.createMediaStreamDestination()
    for (const t of stream.getTracks()) {
      const stop = t.stop.bind(t)
      t.stop = () => { stop(); if (ctx.state !== "closed") void ctx.close() }
    }
    return stream
  }
  // Not there at all on a page without https.
  Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: silence } })

  // A finger on the orb moves the orb, not the page around it.
  document.documentElement.style.touchAction = "none"
  document.addEventListener("pointerdown", () => host.touched(), true)
  document.addEventListener("keydown", (e) => {
    if (![" ", "Enter", "Escape", "m", "M"].includes(e.key)) return
    host.touched()
    if (e.key.toLowerCase() === "m" || e.target?.id !== "orb" || !host.endShown()) return
    e.preventDefault()
    e.stopPropagation()
  }, true)
})()
