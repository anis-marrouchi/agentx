// Computer use for agent sessions (#2955): the agentx_computer tool.
//
//   POST /computer   {agentId, action, target?, text?, keys?, rect?, confirmed?}
//                    with X-AgentX-Task, or X-AgentX-Channel + X-AgentX-Chat:
//                    a running turn of agentId (as POST /calls).
//
//   look    what is in the front window: controls and text, with rects
//   point   the agent's drawn cursor glides to `target` (words) or `rect`
//           and highlights it, `text` in its bubble. Never the real mouse.
//   scroll  `text` "down 5" / "up" / "page down", over `target` when given
//   open    `target` a web address or a file or folder path
//   click   `target`; type: `target` (the field) and `text`; key: `keys`
//
// look, point, scroll and open change nothing, so any agent may. click,
// type and key need agents.<id>.presence.allowActions, the switch the old
// orb's act mode had (Anis turns it on per agent). Kept from lessons:
// close controls and cmd+w only when the words ask to close (closeBlocked,
// closesByKeys), no key that leaves the app (leavesApp), the helper's
// --expect hit check and its send-field guard, and nothing while another
// holds the floor. Send, submit, pay, delete, Enter and a new line in
// typed text need `confirmed`:
// the person said yes in this turn.
//
// The screen moves on after a step (#3407): a page loads after open, a
// scroll coasts, a click navigates, the person switches windows. So open,
// scroll, click, type and key drop the drawn highlight (it marks where
// things were), and the next read waits for the screen to stop changing
// first: a point lands where things are, not where they were.
//
// Mesh-gated (isMeshGatedPath): it acts on this host's screen.

import { asksToClose, closeBlocked } from "@/computer-use/candidates"
import { coversRequest, matchByLabel, narrowToWords } from "@/computer-use/act"
import { closesByKeys, leavesApp } from "@/voice/live-teach-plan"
import type { Presence, Rect } from "@/voice/presence"
import type { Reply } from "@/daemon/voice-talk-api"
import type { CallerProof } from "@/calls/service"
import { DEFAULT_EXCLUDED_APPS, isExcludedApp, riskyClick, riskyKey } from "@/voice/safety"

export const COMPUTER_ACTIONS = ["look", "point", "scroll", "open", "click", "type", "key"] as const
export type ComputerAction = (typeof COMPUTER_ACTIONS)[number]

export interface ComputerItem { id: number; role: string; label: string; shown?: string; rect: Rect | null; closes?: boolean }
export interface ComputerScreen { app: string; window: string | null; items: ComputerItem[]; ocr: boolean }

export interface ComputerDeps {
  isRunningTurn(agentId: string, proof: CallerProof): boolean
  allowActions(agentId: string): boolean
  /** Who holds the floor when it is not this agent, else null. */
  floorHeldByOther(agentId: string): string | null
  /** The agent's warm drawn cursor (one per agent, kept between calls). */
  pointer(agentId: string): Presence
  /** The front window; with `ocr`, text read off it is added even when
   *  the accessibility tree is rich. */
  read(opts: { ocr: boolean; request?: string }): Promise<ComputerScreen>
  scroll(text: string, rect: Rect | null): Promise<string | null>
  open(target: string): Promise<{ opened: string | null; error: string | null }>
  press(step: { action: "click" | "type"; rect: Rect; label: string; role?: string; text?: string } | { action: "key"; keys: string }): Promise<{ error: string | null }>
  log(msg: string): void
  now?(): number
  /** The app in front, when it can be told. */
  frontApp?(): Promise<string | null>
  /** `voice.excludedApps`; unset: the default list. */
  excludedApps?(): string[] | undefined
  /** Wait, bounded, until the screen stops changing; `sinceMs` since the
   *  step that changed it. Null when it could not be watched. */
  settle?(sinceMs: number): Promise<{ stable: boolean } | null>
  /** Kept between calls: see ComputerState. */
  state?: ComputerState
}

/** What the last call left behind, so the next one knows to wait. */
export interface ComputerState {
  /** When open, scroll, click, type or key last changed the screen;
   *  null once a read has waited for it. */
  changedAt?: number | null
  /** The app in front at the last call. */
  front?: string | null
}

/** The name to say: a label with no letters ("0", a value) says little,
 *  the text shown on the control says what it is. */
const nameOf = (c: { label: string; shown?: string }) => (/\p{L}/u.test(c.label) ? c.label : c.shown ?? c.label)

const ENTER = /^(enter|return)$/i

const MAX_ITEMS = 120

export function isComputerPath(path: string): boolean {
  return path === "/computer"
}

function asRect(v: unknown): Rect | null {
  const r = v as Record<string, unknown> | null
  if (!r || typeof r !== "object") return null
  const [x, y, width, height] = [r.x, r.y, r.width ?? r.w, r.height ?? r.h].map(Number)
  return [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0 ? { x, y, width, height } : null
}

const center = (r: Rect) => `${Math.round(r.x + r.width / 2)},${Math.round(r.y + r.height / 2)}`

export async function handleComputer(
  deps: ComputerDeps,
  method: string,
  body: Record<string, unknown>,
  proof: CallerProof = {},
): Promise<Reply> {
  if (method !== "POST") return { status: 405, body: { error: "POST" } }
  const now = deps.now ?? Date.now
  const t0 = now()
  const agentId = String(body.agentId ?? "")
  const action = String(body.action ?? "") as ComputerAction
  if (!COMPUTER_ACTIONS.includes(action)) return { status: 400, body: { error: `action is one of ${COMPUTER_ACTIONS.join(", ")}` } }
  if (!agentId || !deps.isRunningTurn(agentId, proof)) return { status: 403, body: { error: "Only an agent's own running turn can use the computer." } }
  const target = typeof body.target === "string" ? body.target.trim().slice(0, 300) : ""
  const text = typeof body.text === "string" ? body.text.slice(0, 2000) : ""
  const confirmed = body.confirmed === true
  const refuse = (error: string, status = 409): Reply => {
    deps.log(`[computer] ${agentId} ${action} refused: ${error}`)
    return { status, body: { ok: false, action, error } }
  }
  const done = (out: Record<string, unknown>, timings: Record<string, number>): Reply => {
    const ms = { ...timings, totalMs: now() - t0 }
    deps.log(`[computer] ${agentId} ${action}${target ? ` "${target.slice(0, 40)}"` : ""} ${Object.entries(ms).map(([k, v]) => `${k}=${v}`).join(" ")}`)
    return { status: 200, body: { ok: true, action, ...out, ms } }
  }

  if (action !== "look") {
    const other = deps.floorHeldByOther(agentId)
    if (other) return refuse(`${other} holds the floor; nothing is done on screen until it is free.`)
  }
  const acts = action === "click" || action === "type" || action === "key"
  if (acts && !deps.allowActions(agentId)) {
    return refuse(`Clicking, typing and keys are off for ${agentId} (agents.${agentId}.presence.allowActions). ` +
      "Point at it with action point and let the person do it, or ask the owner to allow actions.", 403)
  }

  const excluded = deps.excludedApps?.() ?? DEFAULT_EXCLUDED_APPS
  const off = (app: string) => refuse(`${app} is an excluded app (voice.excludedApps): nothing is read or done in it.`, 403)
  const front = deps.frontApp ? await deps.frontApp() : undefined
  if (front && isExcludedApp(front, excluded)) return off(front)
  // Key, open and a point or scroll that brings its own rect never read
  // the screen, so the front app is their only check: unknown is a no.
  const given = asRect(body.rect)
  const unread = action === "key" || action === "open" || (action === "point" && given) || (action === "scroll" && (given || !target))
  if (front === null && unread) return refuse("The app in front could not be read, so nothing is done; look first and try again.")

  // Another app came forward since the last call: the highlight marks
  // something no longer there, and the new window may still be drawing.
  const state = deps.state
  const switched = !!(state?.front && front && front !== state.front)
  if (state && front) state.front = front
  if (switched) deps.pointer(agentId).clear()
  const changed = () => {
    if (state) state.changedAt = now()
  }
  // Wait for the screen to stop changing before it is read or pointed at.
  const settle = async (): Promise<Record<string, number>> => {
    if (!deps.settle || !(switched || state?.changedAt != null)) return {}
    const t = now()
    await deps.settle(state?.changedAt != null ? t - state.changedAt : 0).catch(() => null)
    if (state) state.changedAt = null
    return { settleMs: now() - t }
  }

  if (action === "open") {
    if (!target) return refuse("target: the web address or file path to open", 400)
    const app = target.replace(/\/+$/, "").split("/").pop() ?? ""
    if (isExcludedApp(app, excluded)) return off(app)
    deps.pointer(agentId).clear()
    const r = await deps.open(target)
    if (r.error) return refuse(r.error, 400)
    changed()
    // A link scheme (onepassword://…) can bring an excluded app forward.
    const opened = deps.frontApp ? await deps.frontApp() : undefined
    if (state && opened) state.front = opened
    if (opened && isExcludedApp(opened, excluded)) return off(opened)
    return done({ opened: r.opened }, { openMs: now() - t0 })
  }

  if (action === "key") {
    const keys = String(body.keys ?? text ?? "").trim()
    if (!keys) return refuse("keys: like cmd+l, down or shift+tab", 400)
    if (leavesApp(keys)) return refuse(`${keys} would leave the app in front; open what you need with action open instead.`)
    if (closesByKeys(keys) && !asksToClose(target || text)) return refuse(`${keys} closes a tab or window; only when the person asked to close it (say so in target).`)
    if (ENTER.test(keys.split("+").pop() ?? "") && !confirmed) return refuse("Enter may submit or send: ask the person, and call again with confirmed: true once they said yes.")
    const risk = riskyKey(keys)
    if (risk && !confirmed) return refuse(`${keys} may ${risk}: ask the person, and call again with confirmed: true once they said yes.`)
    deps.pointer(agentId).clear()
    const r = await deps.press({ action: "key", keys })
    if (r.error) return refuse(r.error, 502)
    changed()
    return done({ pressed: keys }, { keyMs: now() - t0 })
  }

  // look, point, scroll, click, type: a read of the front window, unless
  // point or scroll came with the rect itself (the fastest path).
  if (action === "point" && given) {
    const waited = await settle()
    const t1 = now()
    const p = deps.pointer(agentId)
    p.moveTo(given, { highlight: true })
    p.say(text || target)
    return done({ pointed: { rect: given } }, { ...waited, overlayMs: now() - t1 })
  }
  if (action === "scroll" && (given || !target)) {
    deps.pointer(agentId).clear()
    const err = await deps.scroll(text || "down", given)
    if (err) return refuse(err, 400)
    changed()
    return done({ scrolled: text || "down" }, { scrollMs: now() - t0 })
  }

  const waited = await settle()
  const tRead = now()
  let screen = await deps.read({ ocr: action === "look" && body.ocr === true, request: target || undefined })
  const readMs = now() - tRead
  if (isExcludedApp(screen.app, excluded)) return off(screen.app)
  if (action === "look") {
    return done({ app: screen.app, window: screen.window, ocr: screen.ocr, items: screen.items.slice(0, MAX_ITEMS) }, { ...waited, readMs })
  }
  if (!target) return refuse("target: the words on the control or text to find", 400)
  let found = matchByLabel(target, screen.items.filter((i) => i.rect))
  let ocrMs = 0
  // Not all in the accessibility tree: read the words off the window
  // (web pages and canvases publish little), and keep the better match.
  if ((!found || !coversRequest(target, found)) && !screen.ocr) {
    const t1 = now()
    const read = await deps.read({ ocr: true, request: target })
    ocrMs = now() - t1
    const again = matchByLabel(target, read.items.filter((i) => i.rect))
    if (again && (!found || coversRequest(target, again))) { screen = read; found = again }
  }
  if (!found?.rect) return refuse(`Nothing in ${screen.app} reads "${target}". Look first, or scroll to bring it into view.`, 404)
  // Text read off the window often carries an icon read as a letter ("E
  // Files changed"): aim at the words asked for, not the whole line.
  const rect = found.role === "OCRText" ? narrowToWords(found.label, found.rect, target) : found.rect
  const name = nameOf(found)
  const timings = { ...waited, readMs, ...(ocrMs ? { ocrMs } : {}) }

  if (action === "point") {
    const t2 = now()
    const p = deps.pointer(agentId)
    p.moveTo(rect, { highlight: true })
    p.say(text || name)
    return done({ pointed: { label: name, rect, at: center(rect) } }, { ...timings, overlayMs: now() - t2 })
  }
  if (action === "scroll") {
    deps.pointer(agentId).clear()
    const err = await deps.scroll(text || "down", rect)
    if (err) return refuse(err, 400)
    changed()
    return done({ scrolled: text || "down", over: name }, timings)
  }

  // click or type
  if (action === "type" && !text) return refuse("text: what to type into the field", 400)
  if (action === "type" && /[\r\n]/.test(text) && !confirmed) {
    return refuse("A new line in text may submit or send: ask the person, and call again with confirmed: true once they said yes.")
  }
  if (closeBlocked(found, `${target} ${text}`)) return refuse(`"${found.label}" closes a window, tab or app; only when the person asked to close it.`)
  // Typing clicks its target first, so a button typed "into" is pressed.
  if ((action === "click" || found.role === "AXButton") && riskyClick(found.label, found.role) && !confirmed) {
    return refuse(`"${found.label}" commits something: ask the person, and call again with confirmed: true once they said yes.`)
  }
  // Show where first, so the person sees what is about to be pressed.
  deps.pointer(agentId).moveTo(rect, { highlight: true })
  const t3 = now()
  const r = await deps.press({ action, rect, label: found.label, role: found.role, ...(action === "type" ? { text } : {}) })
  // Pressed or not, the press may have changed the screen.
  deps.pointer(agentId).clear()
  changed()
  if (r.error) return refuse(r.error, 502)
  return done({ [action === "click" ? "clicked" : "typed"]: { label: name, rect } }, { ...timings, actMs: now() - t3 })
}

/** The tool's answer, for the agent: what happened, or why not. */
export function describeComputer(data: any, status: number): string {
  if (!data || data.ok !== true) return `Not done (${status}): ${data?.error ?? "no answer from the daemon"}`
  const ms = data.ms ? ` (${Object.entries(data.ms).map(([k, v]) => `${k.replace(/Ms$/, "")} ${v} ms`).join(", ")})` : ""
  const r = (x: Rect) => `${x.x},${x.y} ${x.width}x${x.height}`
  switch (data.action) {
    case "look": {
      const items = (data.items ?? []) as ComputerItem[]
      return [`${data.app}${data.window ? ` — "${data.window}"` : ""}: ${items.length} items${data.ocr ? " (with text read off the window)" : ""}${ms}`,
        ...items.map((i) => `${i.role} "${(i.shown ?? i.label).slice(0, 80)}"${i.rect ? ` @ ${r(i.rect)}` : ""}${i.closes ? " [closes]" : ""}`)].join("\n")
    }
    case "point": return `Pointing at ${data.pointed?.label ? `"${data.pointed.label}"` : r(data.pointed.rect)}${ms}.`
    case "scroll": return `Scrolled ${data.scrolled}${data.over ? ` over "${data.over}"` : ""}${ms}.`
    case "open": return `Opened ${data.opened}${ms}.`
    case "click": return `Clicked "${data.clicked?.label}"${ms}.`
    case "type": return `Typed into "${data.typed?.label}"${ms}.`
    case "key": return `Pressed ${data.pressed}${ms}.`
    default: return JSON.stringify(data)
  }
}
