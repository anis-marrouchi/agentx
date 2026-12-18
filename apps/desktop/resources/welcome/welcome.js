// The welcome page (#3428, #3512). Reads the switches every second and
// patches the rows in place, so focus and the open page survive a check.
// Enter presses the one primary action; Esc closes (Done is not saved then).
;(function () {
  "use strict"
  const bridge = window.agentxWelcome
  const $ = (id) => document.getElementById(id)
  const rows = new Map() // grant -> { li, mark, state, button, who, title }
  let asking = null
  let polling = false
  let focused = false

  function icon(on) {
    return $(on ? "icon-on" : "icon-off").content.firstElementChild.cloneNode(true)
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag)
    if (cls) e.className = cls
    if (text !== undefined) e.textContent = text
    return e
  }

  function buildRows(s) {
    const list = $("grants")
    for (const step of s.steps) {
      const li = el("li", "row")
      li.dataset.slot = "welcome-grant"
      li.dataset.grant = step.grant
      const mark = el("span")
      const text = el("div", "row-text")
      text.append(el("p", "row-title", step.title), el("p", "row-why", step.why))
      const state = el("span", "row-state")
      const button = el("button", "btn btn-outline", "Allow…")
      button.type = "button"
      button.dataset.slot = "button"
      button.addEventListener("click", () => allow(step.grant, button))
      li.append(mark, text, state, button)
      list.append(li)
      rows.set(step.grant, { li, mark, state, button, who: step.who, title: step.title })
    }
    const dl = $("privacy")
    for (const p of s.privacy) {
      const div = el("div")
      div.dataset.slot = "welcome-privacy-row"
      div.append(el("dt", "", p.what), el("dd", "", p.where))
      dl.append(div)
    }
  }

  function setVariant(button, primary) {
    button.classList.toggle("btn-primary", primary)
    button.classList.toggle(button.id === "done" ? "btn-ghost" : "btn-outline", !primary)
    button.dataset.variant = primary ? "default" : button.id === "done" ? "ghost" : "outline"
  }

  function render(s) {
    if (!rows.size) buildRows(s)
    $("talk").textContent = s.talkLine
    $("no-helper").hidden = s.helper
    for (const [grant, r] of rows) {
      const on = s.allowed[grant] === true
      const was = r.li.dataset.state
      r.li.dataset.state = on ? "on" : "off"
      if (was !== r.li.dataset.state) r.mark.replaceChildren(icon(on))
      r.state.textContent = on ? "Allowed" : ""
      r.state.hidden = !on
      r.button.hidden = on
      r.button.disabled = asking === grant || (r.who === "helper" && !s.helper)
      r.button.textContent = asking === grant ? "Asking…" : "Allow…"
      r.button.setAttribute("aria-label", `Allow ${r.title}`)
      setVariant(r.button, grant === s.next)
    }
    setVariant($("done"), s.next === null)
    // Default focus on the primary action; later only when focus fell to
    // the page (the focused Allow… hid once its switch turned on).
    if (!focused || document.activeElement === document.body) {
      focused = true
      primary()?.focus()
    }
  }

  function primary() {
    return document.querySelector(".btn-primary:not(:disabled):not([hidden])")
  }

  async function refresh() {
    if (polling || !bridge) return
    polling = true
    try {
      const s = await bridge.state()
      if (s) render(s)
    } finally {
      polling = false
    }
  }

  async function allow(grant, button) {
    if (asking) return
    asking = grant
    button.disabled = true
    button.textContent = "Asking…"
    try {
      await bridge.allow(grant)
    } finally {
      asking = null
      await refresh()
    }
  }

  $("tour").addEventListener("click", () => bridge?.tour())
  $("done").addEventListener("click", () => bridge?.done())
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault()
      bridge?.close()
    } else if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) {
      const p = primary()
      if (p) {
        e.preventDefault()
        p.click()
      }
    }
  })

  void refresh()
  setInterval(() => void refresh(), 1000)
})()
