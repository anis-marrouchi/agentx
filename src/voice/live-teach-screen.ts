// The real screen for live teach: mac-helper's reader (accessibility tree,
// OCR fallback) and its point/click/type verbs. Kept apart from
// live-teach.ts so the lesson loop can be tested without a Mac.

import { HELPER, readScreen, rectFor } from "@/computer-use/screen"
import { openOnScreen, scrollArgv, type HelperReply } from "@/computer-use/act"
import { residentCall } from "@/computer-use/resident"
import { execFile } from "child_process"
import { promisify } from "util"
import type { RawElement } from "@/computer-use/candidates"
import type { ActResult, ScreenView, TeachDeps } from "./live-teach"


const DIALOG_SUBROLE = /^AX(System|Application)?(Alert)?Dialog$/

/** The open dialog or sheet, by its title or its first words: a macOS sheet
 *  or alert, or a web page's own dialog. The last one is the one on top. */
export function dialogIn(elements: RawElement[]): string | null {
  const d = elements.filter((e) => e.role === "AXSheet" || DIALOG_SUBROLE.test(e.subrole ?? "")).at(-1)
  if (!d) return null
  const inside = new Set([d.id])
  // A parent always comes before its children in a read.
  for (const e of elements) if (inside.has(e.parent)) inside.add(e.id)
  const words = elements.find((e) => inside.has(e.id) && e.role === "AXStaticText" && (e.label || e.value))
  return (d.label || words?.label || words?.value || "A dialog").slice(0, 60)
}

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

/** Press or type for real. The helper's own guards still apply: it will
 *  not click what something else covers, nor type into a send field.
 *  `quick` skips the real mouse's travel and the helper's own ring, for a
 *  caller whose drawn pointer already shows the target (#3410). */
export const actWith = (call: Run = helper, quick = false, log: (line: string) => void = (l) => process.stderr.write(l + "\n")): TeachDeps["act"] => async (step): Promise<ActResult> => {
  const run = async (argv: string[]) => replyOf(await call(argv)).error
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
    const argv = ["key", "--name", name, ...(parts.length ? ["--mod", parts.join("+")] : [])]
    if (!step.check) return { error: await run(argv) }
    const r = replyOf(await call([...argv, "--check"]))
    return { error: r.error, changed: changedOf(r.out) }
  }
  if (step.action === "keys") {
    // One helper for the whole burst (Skydive 2048 run, 12-17).
    const r = replyOf(await call(["keys", "--names", step.keys.join(","), "--delay", String(step.delayMs),
      ...(step.forMs ? ["--for", String(step.forMs / 1000)] : [])]))
    if (r.error) return { error: r.error }
    return { error: null, changed: changedOf(r.out), pressed: Number(r.out.pressed ?? 0), stopped: r.out.stopped === true }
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
  // A plain click on a control from the tree: pressed through Accessibility
  // first, so the real pointer stays with the person (#3504). The lesson
  // (not quick) shows the real mouse on purpose.
  if (quick && action === "click" && named && role?.startsWith("AX") && !button &&!(clicks && clicks > 1) && !modifiers?.length) {
    const at = ["--x", String(Math.round(rect.x + rect.width / 2)), "--y", String(Math.round(rect.y + rect.height / 2))]
    const pressed = replyOf(await call(["press", ...at, "--settle", "0.1", "--expect", expect]))
    if (!pressed.error) return { error: null, changed: changedOf(pressed.out) }
    log(`[computer] Accessibility press not used for "${expect}": ${pressed.error}; clicking with the pointer`)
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
  if (clicked.error || action === "click") return { error: clicked.error, changed: changedOf(clicked.out) }
  return { error: await run(["type", "--text", text ?? ""]) }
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
