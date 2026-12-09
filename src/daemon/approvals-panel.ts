import type { IncomingMessage, ServerResponse } from "http"
import { resolve } from "path"
import { AgentMemory } from "@/agents/agent-memory"
import { MemoryStore } from "@/agents/memory-store"
import { showRun, undoRun } from "@/improve/tidy"
import { decide, listInbox, type InboxAction, type InboxContext } from "@/approvals/inbox"
import { answeredSince, readAnswered } from "@/approvals/answered"
import { todaysPlans } from "@/approvals/helper"
import { popAgain } from "@/approvals/popup-runner"
import { parseDestination, readApprovalSettings, readDeskRouting, updateApprovalSettings, type ApprovalSettingsPatch } from "@/approvals/settings"
import { readOwnerList } from "@/desk/owner-list"
import { DESK_REACH, type DeskReach } from "@/desk/route"
import { handleRequestsPanel, REQUESTS_PANEL_PREFIX } from "./requests-panel"

// --- Dashboard side of the Approvals inbox ---
//
// The operator's surface. Runs in the dashboard process (`agentx board
// serve`), behind the same checks as every /api/admin route: the dashboard
// token when one is configured, and X-Requested-With from a same-origin page
// (browser-origin.ts refuses pages from other origins before this runs).
// Agents never reach decide() through the daemon; see daemon-api.ts.
//
//   GET  /approvals                        moved: to the Hub's Needs you (#1440)
//   GET  /api/admin/approvals[?all=1]      inbox + settings, and `desk`: the
//                                          owner's one list with its count
//                                          (desk/owner-list.ts, #1138 step C);
//                                          ?answered=1 adds what was answered,
//                                          newest first, and answered_since
//                                          (answered.ts, #1440)
//   POST /api/admin/approvals/decide       { key, action: yes|no|later, note?, force?, choice?, text?, seen? }
//   POST /api/admin/approvals/tidy/<runId>/undo  { change?, force? }: undo a
//                                          memory tidy run or one change (#2117);
//                                          owner only
//   POST /api/admin/approvals/popup        { key }: show the card on the Mac again
//   POST /api/admin/approvals/settings     settings form

const ACTIONS: readonly InboxAction[] = ["yes", "no", "later"]
const TIDY_UNDO = /^\/api\/admin\/approvals\/tidy\/([^/]+)\/undo$/

/** Undo a memory tidy run, or one change of it (#2117), as
 *  `agentx memory tidy undo` does. The run's approvals item stays until
 *  it is answered or expires. */
export function undoTidyRoute(ctx: InboxContext, runId: string, body: Record<string, unknown>): { status: number; body: unknown } {
  const change = body.change
  if (change !== undefined && !(typeof change === "number" && Number.isInteger(change) && change >= 1)) {
    return { status: 400, body: { error: "change must be a change number, 1 or more" } }
  }
  const store = new MemoryStore(ctx.root)
  if (!showRun(store, runId)) return { status: 404, body: { error: `no tidy run ${runId}` } }
  try {
    const r = undoRun(store, runId, {
      change: change as number | undefined, force: body.force === true, now: ctx.now,
      notes: new AgentMemory({ baseDir: resolve(ctx.root, ".agentx") }),
    })
    return { status: 200, body: { ok: true, ...r } }
  } catch (e: any) {
    return { status: 409, body: { error: String(e?.message ?? e).slice(0, 300) } }
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" })
  res.end(JSON.stringify(body))
}

async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw new Error("body too large")
    chunks.push(chunk as Buffer)
  }
  const raw = Buffer.concat(chunks).toString("utf-8")
  if (!raw.trim()) return {}
  const parsed = JSON.parse(raw)
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("expected a JSON object")
  return parsed
}

/** A card's pick and edited message, as the dashboard and the phone app
 *  send them. resolveAnswer (choices.ts) checks them against the card. */
export function choiceAnswer(body: Record<string, unknown>): { choice?: string | number; text?: string; seen?: string } {
  const c = body.choice
  return {
    ...(typeof c === "number" || (typeof c === "string" && c.trim()) ? { choice: typeof c === "string" ? c.trim() : c } : {}),
    ...(typeof body.text === "string" && body.text.trim() ? { text: body.text } : {}),
    ...(typeof body.seen === "string" && body.seen ? { seen: body.seen } : {}),
  }
}

export interface ApprovalsPanelOpts {
  ctx?: InboxContext
  configPath?: string
  /** Hot-reload the daemon after config writes. Default true. */
  reload?: boolean
  /** How this node is named on the owner's list. */
  node?: { url: string; name: string }
  /** The Wall's owner check (#1440): sent back as `owner`, so the page
   *  shows read-only cards to anyone else. The guard still decides. */
  owner?: boolean
}

/** Returns false when the path isn't one of ours. */
export async function handleApprovalsPanelApi(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  url: URL,
  opts: ApprovalsPanelOpts = {},
): Promise<boolean> {
  if (!path.startsWith("/api/admin/approvals")) return false
  const method = (req.method || "GET").toUpperCase()
  const ctx: InboxContext = opts.ctx ?? { root: process.cwd(), configPath: opts.configPath, reload: opts.reload }

  if (method !== "GET" && req.headers["x-requested-with"] !== "agentx-board") {
    sendJson(res, 400, { error: "missing X-Requested-With: agentx-board" })
    return true
  }

  try {
    if (path.startsWith(REQUESTS_PANEL_PREFIX)) {
      const r = await handleRequestsPanel(method, path, method === "POST" ? await readJson(req) : {}, ctx)
      sendJson(res, r.status, r.body)
      return true
    }

    if (method === "GET" && path === "/api/admin/approvals") {
      const listing = listInbox(ctx, { includeSnoozed: url.searchParams.get("all") === "1" })
      const desk = readOwnerList(ctx, opts.node ?? { url: "", name: "this computer" })
      const answered = url.searchParams.get("answered") === "1" ? { answered: readAnswered(ctx.root), answered_since: answeredSince(ctx.root) } : {}
      const owner = opts.owner === undefined ? {} : { owner: opts.owner }
      // The decision helper's plans for today, in shadow (#2499 part 4, M5).
      const helper = todaysPlans(ctx.root)
      sendJson(res, 200, { ...listing, desk, helper, ...answered, ...owner, settings: { ...readApprovalSettings(ctx.configPath), desk: readDeskRouting(ctx.configPath) } })
      return true
    }

    if (method === "POST" && path === "/api/admin/approvals/decide") {
      const body = await readJson(req)
      const key = typeof body.key === "string" ? body.key : ""
      const action = body.action as InboxAction
      if (!key || !ACTIONS.includes(action)) {
        sendJson(res, 400, { error: "send { key, action: yes | no | later }" })
        return true
      }
      const settings = readApprovalSettings(ctx.configPath)
      const r = await decide(ctx, key, action, {
        note: typeof body.note === "string" ? body.note : undefined,
        force: body.force === true,
        laterHours: settings.laterHours,
        by: "operator (dashboard)",
        ...choiceAnswer(body),
      })
      if (!r.ok) { sendJson(res, 409, { error: r.error }); return true }
      sendJson(res, 200, { ok: true, message: r.message })
      return true
    }

    const tidyUndo = method === "POST" && TIDY_UNDO.exec(path)
    if (tidyUndo) {
      if (opts.owner === false) { sendJson(res, 403, { error: "Undoing a memory tidy is for the owner." }); return true }
      const body = await readJson(req)
      const r = undoTidyRoute(ctx, decodeURIComponent(tidyUndo[1]), body)
      sendJson(res, r.status, r.body)
      return true
    }

    if (method === "POST" && path === "/api/admin/approvals/popup") {
      const body = await readJson(req)
      const r = popAgain(ctx, typeof body.key === "string" ? body.key : "", !!readApprovalSettings(ctx.configPath).popup?.enabled)
      if (!r.ok) { sendJson(res, 409, { error: r.error }); return true }
      sendJson(res, 200, { ok: true, message: r.message })
      return true
    }

    if (method === "POST" && path === "/api/admin/approvals/settings") {
      const body = await readJson(req)
      const patch: ApprovalSettingsPatch = {}
      const num = (k: string) => {
        const v = body[k]
        if (v === undefined) return undefined
        if (typeof v !== "number" || !(v > 0)) throw new Error(`${k} must be a positive number`)
        return v
      }
      patch.defaultExpiryDays = num("defaultExpiryDays")
      patch.maxExpiryDays = num("maxExpiryDays")
      patch.laterHours = num("laterHours")
      if (typeof body.notifyAgent === "boolean") patch.notifyAgent = body.notifyAgent
      if (typeof body.digestEnabled === "boolean") patch.digestEnabled = body.digestEnabled
      const reach = (k: string): DeskReach | undefined => {
        const v = body[k]
        if (v === undefined) return undefined
        if (!DESK_REACH.includes(v as DeskReach)) throw new Error(`${k} must be one of ${DESK_REACH.join(", ")}`)
        return v as DeskReach
      }
      patch.deskPhone = reach("deskPhone")
      patch.deskComputer = reach("deskComputer")
      if (typeof body.digestTime === "string") patch.digestTime = body.digestTime
      if (typeof body.destination === "string") {
        const raw = body.destination.trim()
        if (!raw) patch.destination = null
        else {
          const d = parseDestination(raw)
          if (!d) throw new Error("digest destination takes channel:chat id, for example telegram:123456")
          patch.destination = d
        }
      }
      const r = await updateApprovalSettings(patch, { configPath: ctx.configPath, reload: ctx.reload })
      if (!r.success) { sendJson(res, 400, { error: r.error }); return true }
      sendJson(res, 200, { ok: true, settings: { ...readApprovalSettings(ctx.configPath), desk: readDeskRouting(ctx.configPath) } })
      return true
    }
  } catch (e: any) {
    sendJson(res, 400, { error: String(e?.message ?? e).slice(0, 300) })
    return true
  }

  sendJson(res, 404, { error: "Not found" })
  return true
}
