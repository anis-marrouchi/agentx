// --- Finding, clicking and typing in the Hub, for the simulator (#2639) ---
//
// A scenario names what it points at the way a person would: the words on
// it (`text:Send`), its label (`label:Send`), its placeholder
// (`placeholder:Message`), or a CSS selector (`css:…`). The first match
// that is on screen wins.

const visible = (el: Element): el is HTMLElement => {
  if (!(el instanceof HTMLElement)) return false
  const r = el.getBoundingClientRect()
  if (r.width === 0 || r.height === 0) return false
  const s = getComputedStyle(el)
  return s.visibility !== "hidden" && s.display !== "none"
}

const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim().toLowerCase()

export function findTarget(target: string): HTMLElement | null {
  const i = target.indexOf(":")
  const kind = i > 0 ? target.slice(0, i) : "text"
  const want = i > 0 ? target.slice(i + 1) : target
  if (kind === "css") return [...document.querySelectorAll(want)].find(visible) ?? null
  if (kind === "label") return [...document.querySelectorAll(`[aria-label]`)].find((el) => norm(el.getAttribute("aria-label")) === norm(want) && visible(el)) as HTMLElement ?? null
  if (kind === "placeholder") return [...document.querySelectorAll(`[placeholder]`)].find((el) => norm(el.getAttribute("placeholder")).startsWith(norm(want)) && visible(el)) as HTMLElement ?? null
  // Words: the smallest clickable thing whose text is the words, else the
  // smallest element that contains them.
  const w = norm(want)
  const all = [...document.querySelectorAll<HTMLElement>("button, a, [role=button], [role=tab], [role=menuitem], [role=option], label, h1, h2, h3, p, span, div, li")]
  const exact = all.filter((el) => norm(el.textContent) === w && visible(el))
  const clickable = exact.find((el) => el.matches("button, a, [role=button], [role=tab], [role=menuitem], [role=option]"))
  if (clickable) return clickable
  if (exact.length) return exact[exact.length - 1].closest("button, a, [role=button]") as HTMLElement ?? exact[exact.length - 1]
  const contains = all.filter((el) => norm(el.textContent).includes(w) && visible(el))
  return contains.length ? contains[contains.length - 1] : null
}

/** A click as a pointer makes it: Radix menus open on pointerdown. */
export function clickEl(el: HTMLElement): void {
  const r = el.getBoundingClientRect()
  const at = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, pointerType: "mouse" }
  el.dispatchEvent(new PointerEvent("pointerdown", at))
  el.dispatchEvent(new MouseEvent("mousedown", at))
  el.focus?.()
  el.dispatchEvent(new PointerEvent("pointerup", at))
  el.dispatchEvent(new MouseEvent("mouseup", at))
  el.click()
}

/** Types into a text field one character at a time, as React sees typing.
 *  At the end of what it holds, or, with `after`, right after the first
 *  place that text is found (an edit inside a file, #2664); a textarea
 *  scrolls so the typing shows. */
export async function typeInto(el: HTMLElement, text: string, perCharMs: number, after?: string): Promise<void> {
  const field = (el.matches("textarea, input") ? el : el.querySelector("textarea, input")) as HTMLTextAreaElement | HTMLInputElement | null
  if (!field) throw new Error("not a text field")
  field.focus()
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const set = Object.getOwnPropertyDescriptor(proto, "value")!.set!
  let at = field.value.length
  if (after != null) {
    const i = field.value.indexOf(after)
    if (i < 0) throw new Error("not in the field: " + after)
    at = i + after.length
  }
  if (field instanceof HTMLTextAreaElement) {
    const line = field.value.slice(0, at).split("\n").length - 1
    const lh = parseFloat(getComputedStyle(field).lineHeight) || 18
    field.scrollTop = Math.max(0, line * lh - field.clientHeight / 3)
  }
  for (const ch of text) {
    const v = field.value
    set.call(field, v.slice(0, at) + ch + v.slice(at))
    at += ch.length
    field.setSelectionRange?.(at, at)
    field.dispatchEvent(new Event("input", { bubbles: true }))
    await new Promise((r) => setTimeout(r, perCharMs))
  }
}
