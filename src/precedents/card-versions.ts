import type { DecisionCard } from "@/approvals/cards"
import { draftFor } from "@/approvals/choices"
import { parseVersion } from "./version-ref"
import type { WorkVersionStore } from "./work-versions"

// --- Approval cards that name a version write its record (#3727) ---

/** Records what the card says about its version: shown while it waits, the
 *  answer once the owner gave one. A card that expired, or that its agent
 *  closed, is no answer. */
export function recordCardVersion(store: WorkVersionStore, card: DecisionCard): void {
  // Also from a mesh peer, so it is checked again here.
  const named = card.version ? parseVersion(card.version) : null
  if (!named?.ok) return
  // A stopped publish asks by itself (src/publish-stop): only its answer
  // counts, else the stop would become one more version that waits.
  if (card.origin?.kind === "publish-stop" && card.status !== "decided") return
  store.shown({ ...named.value, maker: card.raised_by, at: Date.parse(card.created_at), card: card.id })
  if (card.status !== "decided" || !card.verdict || !card.decided_at) return
  store.answer({
    ...named.value, maker: card.raised_by, approved: card.verdict === "yes",
    words: [card.verdict === "yes" ? "Yes" : "No", editedText(card) && "with the card's text edited", card.note].filter(Boolean).join(": "),
    saidWhere: `approval card ${card.id}`, saidAt: Date.parse(card.decided_at), card: card.id,
  })
}

/** The owner changed the ready text before saying yes: said beside it, as
 *  the version itself does not hold that change. */
const editedText = (card: DecisionCard) => !!card.draft && !!card.text && card.text !== draftFor(card.draft, undefined)
