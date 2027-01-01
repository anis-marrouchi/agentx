// The page with the drawing inside the orb on /try (#2664). It stands in for
// Lumen's own page and says the same words: that the pointer is over it, that a
// hand pulls it, that it was asked to close or go full size. In the app they go
// through apps/desktop/src/orb-preload.ts; here straight to orb/host.ts.
;(() => {
  const host = window.parent.orbPicture
  if (!host) return
  const words = document.getElementById("words")
  host.onWords((text) => (words.textContent = text))

  // After the frame's own load event: then the orb has the page.
  addEventListener("load", () => setTimeout(host.ready))

  // The parts of the drawing come one after another.
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const parts = document.querySelectorAll("[data-part]")
    parts.forEach((p, i) => p.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 600, delay: 300 + i * 550, fill: "backwards", easing: "ease-out" }))
  }

  /** Where the pointer is in the orb's frame: this page lies in it, scaled. */
  const at = (e) => {
    const r = window.frameElement.getBoundingClientRect()
    return { x: r.left + (e.clientX * r.width) / innerWidth, y: r.top + (e.clientY * r.height) / innerHeight }
  }
  let from = null // where it was pressed: in the orb's frame, and on the real screen
  let pulling = false
  let tapped = 0
  const full = () => innerWidth >= window.parent.innerWidth
  const letGo = () => {
    if (pulling) host.pull("end")
    from = null
    pulling = false
  }
  addEventListener("pointerdown", (e) => {
    window.parent.frameElement?.orbHost?.touched()
    if (e.button !== 0) return
    from = { ...at(e), sx: e.screenX, sy: e.screenY }
    document.documentElement.setPointerCapture(e.pointerId)
  })
  addEventListener("pointermove", (e) => {
    if (!from) return e.pointerType === "touch" || host.says("over")
    const dx = e.screenX - from.sx
    const dy = e.screenY - from.sy
    if (!pulling && !full() && Math.hypot(dx, dy) > 4) {
      pulling = true
      host.pull("start", from.x, from.y)
    }
    // The page moves with the hand, so how far it went is read on the real screen.
    if (pulling) host.pull("move", from.x + dx, from.y + dy)
  })
  addEventListener("pointerup", (e) => {
    // A second tap in a short while: full size and back, as in Lumen's window.
    const was = pulling
    letGo()
    if (was) return
    if (e.timeStamp - tapped < 350) { tapped = 0; host.says("full") } else tapped = e.timeStamp
  })
  addEventListener("pointercancel", letGo)
  document.addEventListener("mouseleave", () => host.says("out"))
  addEventListener("keydown", (e) => e.key === "Escape" && !e.repeat && host.says("esc"))
})()
