// --- Who sent a hand-off: an agent or a named script (#2467 item 5) ---
//
// Every message one agent's work hands to another names who sent it, so
// an answer, a failure or a loop can be traced to its sender. A sender is
// named by `senderAgentId` (the agent that asks) or by `script` (the name
// of the script, cron or watcher that asks, recorded as "script:<name>").
// On /task a context that names its channel or sender (a person's chat,
// the Hub, a daemon feature) names it too.
//
// mesh.delegation.requireSender decides what happens to a request from
// this machine that names nobody: "refuse" answers 400, "warn" lets it go
// and logs it, "off" skips the check. Requests from a mesh peer are named
// by the peer's sign-in and are not checked here.

export type RequireSenderMode = "refuse" | "warn" | "off"

export const SCRIPT_PREFIX = "script:"

const SCRIPT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/** The 400 a request that names nobody gets in "refuse" mode. */
export const UNNAMED_SENDER_ERROR =
  'Name the sender: "senderAgentId" (the agent that asks) or "script" (the script\'s name: letters, digits, ".", "_" or "-", up to 64).'

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined
}

/** A valid `script` name from the body, or undefined. */
export function scriptNameOf(body: Record<string, unknown>): string | undefined {
  const s = str(body.script)
  return s && SCRIPT_NAME.test(s) ? s : undefined
}

/** The name a sender gave: its agent id, or "script:<name>". */
export function senderNameOf(body: Record<string, unknown>): string | undefined {
  const agent = str(body.senderAgentId)
  if (agent) return agent
  const script = scriptNameOf(body)
  return script ? SCRIPT_PREFIX + script : undefined
}

/** The context `sender` for a name: "script:x" stays as it is, an agent
 *  id becomes "agent:x". */
export function senderTagOf(name: string): string {
  return name.startsWith(SCRIPT_PREFIX) ? name : `agent:${name}`
}

/** A /task body's sender: a named one, else the sender or channel its
 *  context names. Undefined when it names nobody. */
export function taskSenderOf(body: Record<string, unknown>): string | undefined {
  const named = senderNameOf(body)
  if (named) return named
  const ctx = body.context && typeof body.context === "object" ? body.context as Record<string, unknown> : {}
  return str(ctx.sender) ?? (str(ctx.channel) ? `channel:${str(ctx.channel)}` : undefined)
}

export type SenderVerdict = "named" | "warn" | "refuse"

/** What to do with a request: named (go on), warn (go on, log it) or
 *  refuse (answer 400). Only a request from this machine is checked. */
export function senderVerdict(mode: RequireSenderMode, name: string | undefined, local: boolean): SenderVerdict {
  if (name || !local || mode === "off") return "named"
  return mode
}
