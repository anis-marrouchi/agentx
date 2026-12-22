import type Database from "better-sqlite3"
import { listCards } from "@/approvals/cards"
import { gateEventsSince } from "@/gates/events"
import { FOR_NOTHING, PUBLISH_STOP_GATE } from "./service"

export interface PublishStopCounts {
  /** Versions stopped, each once however often it was tried. */
  stopped: number
  /** Of those, the ones the owner said were stopped for nothing. */
  forNothing: number
}

export function publishStopCounts(db: Database.Database, root: string, since: number, until: number): PublishStopCounts {
  const refused = gateEventsSince(db, PUBLISH_STOP_GATE, since).filter((e) => e.outcome === "refused" && e.at < until)
  const said = listCards(root, "decided").filter((c) => {
    const at = Date.parse(c.decided_at ?? "")
    return c.origin?.kind === "publish-stop" && c.verdict === "yes" && FOR_NOTHING.test(c.note ?? "") && at >= since && at < until
  })
  return { stopped: new Set(refused.map((e) => e.ref)).size, forNothing: said.length }
}
