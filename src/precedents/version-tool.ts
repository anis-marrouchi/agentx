import { callerHeaders } from "@/calls/service"
import { shortHash, withFileHash } from "./version-ref"
import type { WorkVersion } from "./work-versions"

// --- agentx_version: which version the owner saw, and their answer (#3727) ---
//
// The MCP side of POST /versions. The daemon checks the words and the
// version; this hashes a file, sends the call and words the answer.

export async function runVersionTool(
  args: Record<string, unknown>,
  deps: { daemonUrl: string; fetch?: typeof fetch; env?: NodeJS.ProcessEnv; cwd?: string },
): Promise<string> {
  const env = deps.env ?? process.env
  const hashed = withFileHash(args, deps.cwd ?? process.cwd())
  if (!hashed.ok) return `Error: ${hashed.error}.`
  const { callerAgentId, ...input } = hashed.value
  try {
    const res = await (deps.fetch ?? fetch)(`${deps.daemonUrl.replace(/\/+$/, "")}/versions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...callerHeaders(env) },
      body: JSON.stringify({ ...input, agentId: env.AGENTX_AGENT_ID || callerAgentId }),
      signal: AbortSignal.timeout(10_000),
    })
    const data = await res.json().catch(() => ({})) as any
    if (!res.ok) return `Error: ${data?.error || `HTTP ${res.status}`}.`
    if (data.versions) return data.versions.length ? data.versions.map(line).join("\n") : "No version of this work is recorded."
    return `Saved. ${line(data.version)}`
  } catch (e: any) {
    return `Error: couldn't reach the daemon (${e?.message ?? e}).`
  }
}

const day = (at: number) => new Date(at).toISOString().slice(0, 10)

function line(v: WorkVersion): string {
  const said = v.saidAt ? `, ${day(v.saidAt)}: "${v.words}" (${v.saidWhere})` : ""
  return `${v.work} ${shortHash(v.hash)} ${v.link}: ${v.state}${said}${v.shownAt ? `, shown ${day(v.shownAt)}` : ""}, by ${v.maker}`
}
