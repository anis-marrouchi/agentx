import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { createCard, listCards, readCard, verdictMessage, STANDING_APPROVAL, STANDING_APPROVAL_BY, type CardInput } from "../src/approvals/cards"
import { readAnswered } from "../src/approvals/answered"

// #3275 item 5: the raising agent says whose decision a card is. What must hold:
//   - internal cards are approved at once under the standing approval and
//     never wait on the owner; the agent is told, quoting it
//   - client cards, and cards with no decision, stay with the owner
//   - a card carries one decision: a client list is refused at creation
//   - the daemon never guesses: nothing but the field decides

const NOW = Date.parse("2026-12-10T12:00:00.000Z")
let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "agentx-decision-")) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

const base = { raised_by: "helper", title: "Rename the staging bucket", ask: "Rename it today?", recommend: "Yes: nothing reads it", if_silent: "keep" }
const raise = (extra: CardInput = {}) => createCard(root, { ...base, ...extra }, { now: NOW })

describe("card decision field", () => {
  it("approves an internal card at once and quotes the standing approval", () => {
    const r = raise({ decision: "internal" })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.card).toMatchObject({ status: "decided", verdict: "yes", decision: "internal", decided_by: STANDING_APPROVAL_BY })
    expect(r.card.agent_notified_at).toBeUndefined()
    expect(listCards(root, "pending")).toHaveLength(0)
    const msg = verdictMessage(readCard(root, r.card.id)!)
    expect(msg).toContain(STANDING_APPROVAL)
    expect(msg).not.toContain("The operator said YES")
    expect(msg).not.toContain("Operator note")
    expect(readAnswered(root).some((a) => a.key === `card:${r.card.id}` && a.by === STANDING_APPROVAL_BY)).toBe(true)
  })

  it("keeps client cards and cards with no decision with the owner", () => {
    const client = raise({ decision: "client", client: "GTI", source: "a" })
    const none = raise({ source: "b" })
    expect(client.ok && client.card).toMatchObject({ status: "pending", decision: "client", client: "GTI" })
    expect(none.ok && none.card.status).toBe("pending")
    expect(none.ok && none.card.decision).toBeUndefined()
  })

  it("refuses a bundle of clients", () => {
    for (const c of ["GTI, Lina Reserve, Hasanah", "GTI / Lina Reserve", "GTI and Hasanah", "GTI + Hasanah"]) {
      const r = raise({ decision: "client", client: c })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.error).toContain("one card per client")
    }
    expect(raise({ decision: "client", client: ["GTI", "Hasanah"] }).ok).toBe(false)
    expect(listCards(root)).toHaveLength(0)
  })

  it("refuses fields that don't fit together", () => {
    expect(raise({ decision: "client" }).ok).toBe(false)
    expect(raise({ decision: "internal", client: "GTI" }).ok).toBe(false)
    expect(raise({ client: "GTI" }).ok).toBe(false)
    expect(raise({ decision: "maybe" }).ok).toBe(false)
  })

  it("leaves an internal card with the owner when its choices suggest none", () => {
    const r = raise({ decision: "internal", choices: ["Monday", "Tuesday"], recommend: "Either works" })
    expect(r.ok && r.card.status).toBe("pending")
  })

  it("never approves a daemon-raised card", () => {
    const r = createCard(root, { ...base, decision: "internal" }, { now: NOW, origin: { kind: "reminder" } as any })
    expect(r.ok && r.card.status).toBe("pending")
  })
})
