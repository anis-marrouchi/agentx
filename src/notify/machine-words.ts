import { hostname } from "os"

// --- A machine named in words people know (#3171) ---
//
// A push that says "AgentX on laptop-paris" means nothing to someone who
// does not know the node names: they cannot tell whose machine it is, or
// whether it is theirs at all. `node.label` is the name people use
// ("Anis's MacBook, Tunis"); without one, the node name is given together
// with the computer's own name, which is what the person sees on it.

export interface NodeNames { id?: string; name?: string; label?: string }

/** The computer's name as people see it: without the ".local" mDNS end. */
export function computerName(host: string = hostname()): string {
  return host.replace(/\.local\.?$/i, "").trim()
}

/** "Anis's MacBook, Tunis" when `node.label` is set; else
 *  `"mac-main" (computer MacBook-Pro)`; else the computer's name. */
export function machineWords(node: NodeNames, host: string = hostname()): string {
  const label = node.label?.trim()
  if (label) return label
  const name = (node.name || node.id || "").trim()
  const computer = computerName(host)
  if (name && computer && name.toLowerCase() !== computer.toLowerCase()) return `"${name}" (computer ${computer})`
  if (name) return `"${name}"`
  return computer ? `computer ${computer}` : "this machine"
}

/** The push sent when the hand-off record has no database (#1861, #3171):
 *  which machine, what it means, who fixes it, and that the owner has
 *  nothing to do now. The cause and the fix stay in the daemon log. */
export function memoryOnlyNotice(machine: string): { title: string; message: string } {
  return {
    title: "Hand-offs not saved on one machine",
    message:
      `AgentX on ${machine} could not open its database. Work there goes on, but hand-offs between agents are not saved: if it restarts before this is fixed, hand-offs still open are lost.\n` +
      `Who fixes it: whoever looks after AgentX on that machine. The cause and the fix are in its daemon log.\n` +
      `For you: nothing to do now.`,
  }
}
