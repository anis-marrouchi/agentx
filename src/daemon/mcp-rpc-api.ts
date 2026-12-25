import type { ServerResponse } from "http"
import { answerMcpMessage } from "@/mcp"
import { envForCaller } from "@/mcp/caller"

// --- The light helper's calls (#3811) ---
//
//   POST /mcp/rpc   { cwd, env, message }
//
// An agent run's helper passes each MCP message here and the daemon runs the
// tool, so the helper itself holds no AgentX code. The answer is one JSON
// message a line: a tool that asks its user something writes the question
// first, and the user's answer comes back as a POST of its own.
//
// Answers only while node.lightHelper is on and only to this machine: a call
// acts in the name of the run its env says. Gated by isMeshGatedPath too.

export interface McpRpcBody {
  /** The install folder the helper was started for. */
  cwd?: unknown
  env?: unknown
  /** The MCP message, exactly as the client wrote it. */
  message?: unknown
}

export function mcpRpcRefusal(
  body: McpRpcBody,
  ctx: { enabled: boolean; local: boolean; cwd: string },
): { status: number; error: string } | null {
  if (!ctx.enabled) return { status: 404, error: "The light helper is off on this node (node.lightHelper)." }
  if (!ctx.local) return { status: 403, error: "Only a helper on this machine may call this." }
  if (typeof body.message !== "string" || !body.message) return { status: 400, error: "message is required." }
  // The tools read the install's files from the working folder, which here is
  // the daemon's. Another install's helper must not get this one's data.
  if (body.cwd !== ctx.cwd) return { status: 409, error: "This daemon runs from another folder." }
  return null
}

export async function handleMcpRpc(res: ServerResponse, body: McpRpcBody, log: (line: string) => void): Promise<void> {
  res.writeHead(200, { "Content-Type": "application/x-ndjson" })
  // Sent now: a tool can take minutes, and the helper must know it was taken.
  res.flushHeaders()
  await answerMcpMessage(body.message as string, {
    env: envForCaller(body.env),
    toolSet: "full",
    send: (m) => { if (!res.destroyed) res.write(JSON.stringify(m) + "\n") },
  }, (...a) => { if (a[0] === "Error:") log(`[mcp] ${a.map(String).join(" ")}`) })
  res.end()
}
