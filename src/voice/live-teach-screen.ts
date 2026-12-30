// The real screen for live teach: mac-helper's reader (accessibility tree,
// OCR fallback) and its point/click/type verbs. Kept apart from
// live-teach.ts so the lesson loop can be tested without a Mac.

import { HELPER, readScreen, rectFor } from "@/computer-use/screen"
import { openOnScreen, scrollArgv, typedField, type HelperReply } from "@/computer-use/act"
import { residentCall } from "@/computer-use/resident"
import { execFile } from "child_process"
import { promisify } from "util"
import { dialogIn } from "@/computer-use/candidates"
import type { ActResult, KeysTo, ScreenView, TeachDeps } from "./live-teach"

export async function readScreenView(): Promise<ScreenView> {
  // A drawing app with a shape selected shows ~75 controls (colour, fill,
  // dash, size, font); at 45 its fonts and canvas were never offered.
  const s = await readScreen({ max: 80 })
  return {
    app: s.app,
    window: s.window,
    candidates: s.candidates.map((c) => ({ id: c.id, role: c.role, label: c.label, shown: c.shown, value: c.value, ...(c.closes ? { closes: c.closes } : {}) })),
    rectOf: (id) => rectFor(s, id),
    dialog: dialogIn(s.elements),
    texts: s.elements.flatMap((e) => [e.label, e.value ?? ""]).filter(Boolean),
  }
}

// key, click and point go through one warm helper (#3626).
const helper = (argv: string[]) => residentCall(argv, HELPER)

/** A helper run: its error alone, or its whole reply. */
type Run = (argv: string[]) => Promise<string | null | HelperReply>
const replyOf = (r: string | null | HelperReply): HelperReply => r !== null && typeof r === "object" ? r : { error: r, out: {} }
const changedOf = (out: Record<string, unknown>) => typeof out.changed === "boolean" ? out.changed : null

/** No answer from the helper: it may have pressed, so nothing presses again (#3756). */
const mayHaveActed = (error: string) => /^the helper (did not answer|stopped)\b/.test(error)

const OLD_HELPER = "the desktop helper app is too old to send keys to an app that is not in front, so no key is pressed: run `agentx desktop install`, or bring that app to the front first"
const keysTo = (to: KeysTo) => ["--app", to.app, ...(to.title ? ["--title", to.title] : []), "--refuse", to.refuse.join(",")]

/** A comma parts the keys of a burst, so the key itself goes by name. */
const burstName = (key: string) => key.replace(/,$/, "comma")

/** Press or type for real. The helper's own guards still apply: it will
 *  not click what something else covers, nor type into a send field
 *  unless the step is a `draft`.
 *  `quick` skips the real mouse's travel and the helper's own ring, for a
 *  caller whose drawn pointer already shows the target (#3410). */
export const actWith = (call: Run = helper, quick = false, log: (line: string) => void = (l) => process.stderr.write(l + "\n")): TeachDeps["act"] => async (step): Promise<ActResult> => {
  const run = async (argv: string[]) => replyOf(await call(argv)).error
  const burst = async (argv: string[]): Promise<ActResult> => {
    const r = replyOf(await call(argv))
    if (r.error) return { error: /unknown verb/.test(r.error) ? OLD_HELPER : r.error }
    return { error: null, changed: changedOf(r.out), pressed: Number(r.out.pressed ?? 0), stopped: r.out.stopped === true }
  }
  if (step.action === "open") return { error: (await openOnScreen(step.target)).error }
  if (step.action === "scroll") {
    // The wheel scrolls what is under the cursor: go there first.
    if (step.rect) {
      const r = step.rect
      const pointed = await run(["point", "--x", String(r.x), "--y", String(r.y), "--w", String(r.width), "--h", String(r.height), ...(quick ? ["--instant", "--hold", "0"] : ["--hold", "0.1"])])
      if (pointed) return { error: pointed }
    }
    // Through the warm helper too (#3635): ~1 s a scroll went on a new process.
    const argv = scrollArgv(step.text, quick)
    return { error: typeof argv === "string" ? argv : await run(argv) }
  }
  if (step.action === "key") {
    // "shift+." → --name . --mod shift
    const parts = step.keys.toLowerCase().split("+").map((k) => k.trim()).filter(Boolean)
    const name = parts.pop()
    if (!name) return { error: `no key in "${step.keys}"` }
    if (step.to) return burst(["bgkeys", ...keysTo(step.to), "--names", burstName([...parts, name].join("+"))])
    const argv = ["key", "--name", name, ...(parts.length ? ["--mod", parts.join("+")] : [])]
    if (!step.check) return { error: await run(argv) }
    const r = replyOf(await call([...argv, "--check"]))
    return { error: r.error, changed: changedOf(r.out) }
  }
  if (step.action === "keys") {
    // One helper for the whole burst (Skydive 2048 run, 12-17).
    return burst([...(step.to ? ["bgkeys", ...keysTo(step.to)] : ["keys"]), "--names", step.keys.map(burstName).join(","), "--delay", String(step.delayMs),
      ...(step.forMs ? ["--for", String(step.forMs / 1000)] : [])])
  }
  if (step.action === "hover") {
    const r = step.rect
    const at = r ? ["--x", String(r.x), "--y", String(r.y), "--w", String(r.width), "--h", String(r.height)]
      : ["--dx", String(step.dx ?? 0), "--dy", String(step.dy ?? 0)]
    return { error: await run(["point", ...at, "--hover", "--instant", "--hold", "0"]) }
  }
  if (step.action === "hold") {
    const secs = ["--seconds", String(step.seconds)]
    if (step.keys) {
      const parts = step.keys.toLowerCase().split("+").map((k) => k.trim()).filter(Boolean)
      const name = parts.pop()
      if (!name) return { error: `no key in "${step.keys}"` }
      const r = replyOf(await call(["hold", "--name", name, ...(parts.length ? ["--mod", parts.join("+")] : []), ...secs]))
      return { error: r.error, changed: changedOf(r.out) }
    }
    if (!step.rect) return { error: "hold needs a key or a place" }
    const r = step.rect
    const pointed = await run(["point", "--x", String(r.x), "--y", String(r.y), "--w", String(r.width), "--h", String(r.height), ...(quick ? ["--instant", "--hold", "0"] : ["--hold", "0.1"])])
    if (pointed) return { error: pointed }
    return { error: await run(["hold", "--button", step.button ?? "left", ...(step.modifiers?.length ? ["--mod", step.modifiers.join("+")] : []), ...secs]) }
  }
  const { action, rect, label, role, text, button, clicks, modifiers } = step
  // Check the click lands on the named control; the canvas and controls
  // named only "0" (an unlabelled web text box) are checked by role.
  const named = role !== "AXImage" && /\p{L}{2}/u.test(label)
  const expect = named || !role ? label.slice(0, 40) : role
  // A plain click leaves the person's pointer alone (#3504): pressed through
  // Accessibility, else sent to the app in the background. The real pointer
  // is for `drive`, the other clicks, and what neither of those reaches. The
  // lesson (not quick) shows the real mouse on purpose.
  if (quick && action === "click" && !step.drive && !button && !(clicks && clicks > 1) && !modifiers?.length) {
    const at = ["--x", String(Math.round(rect.x + rect.width / 2)), "--y", String(Math.round(rect.y + rect.height / 2)), "--settle", "0.1", ...(expect ? ["--expect", expect] : [])]
    if (named && role?.startsWith("AX")) {
      const pressed = replyOf(await call(["press", ...at]))
      if (!pressed.error) return { error: null, changed: changedOf(pressed.out), via: "accessibility" }
      if (mayHaveActed(pressed.error)) return { error: pressed.error }
      log(`[computer] Accessibility press not used for "${expect}": ${pressed.error}; clicking in the background`)
    }
    const sent = replyOf(await call(["bgclick", ...at]))
    if (!sent.error) return { error: null, changed: changedOf(sent.out), via: "background" }
    // Something else covers it: the pointer would be refused there too.
    if (mayHaveActed(sent.error) || /^refusing to click\b/.test(sent.error)) return { error: sent.error }
    log(`[computer] background click not used for "${expect}": ${sent.error}; clicking with the pointer`)
  }
  const where = ["--x", String(rect.x), "--y", String(rect.y), "--w", String(rect.width), "--h", String(rect.height)]
  const shown = quick ? ["--instant", "--hold", "0"] : ["--label", label.slice(0, 40), "--hold", "0.3"]
  const pointed = await run(["point", ...where, ...shown])
  if (pointed) return { error: pointed }
  // The lesson waits for the app to settle itself, so the helper need not.
  const how = [
    ...(button ? ["--button", button] : []),
    ...(clicks && clicks > 1 ? ["--clicks", String(clicks)] : []),
    ...(modifiers?.length ? ["--mod", modifiers.join("+")] : []),
  ]
  const clicked = replyOf(await call(["click", "--settle", "0.1", ...(expect ? ["--expect", expect] : []), ...how]))
  if (clicked.error) return { error: clicked.error, changed: changedOf(clicked.out) }
  if (action === "click") return { error: null, changed: changedOf(clicked.out), via: "pointer" }
  // The click may not have moved the cursor there: the helper checks, and
  // types nothing elsewhere (#3880). A button opens its field anywhere.
  const into = role === "AXButton" ? [] : ["--at", `${Math.round(rect.x + rect.width / 2)},${Math.round(rect.y + rect.height / 2)}`,
    ...(named ? ["--field", label.slice(0, 200)] : [])]
  const typed = replyOf(await call(["type", "--text", text ?? "", ...(step.draft ? ["--draft"] : []), ...into]))
  return { error: typed.error, ...(into.length ? typedField(typed) : {}) }
}

export const helperAct = actWith()

const run = promisify(execFile)

/** Bring an installed app to the front, launching it when it is not
 *  running. `name` comes from findApp (src/voice/instant.ts): a name found
 *  in an Applications folder, never a path. */
export async function openApp(name: string): Promise<{ error: string | null }> {
  try {
    await run("open", ["-a", name], { timeout: 5_000 })
    return { error: null }
  } catch (e: any) {
    return { error: String(e?.stderr || e?.message || "open failed").trim() }
  }
}
