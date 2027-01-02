// Settings › Decisions (#3962): the rows the pane draws, made from the
// catalogue the daemon checks a save against (src/decisions/catalogue.ts).
import { DECISIONS, DECISION_SERVICES, type DecisionDef } from "../../../decisions/catalogue"
import type { SettingsRowDef } from "../panes"

/** How many rows the open group shows before "Show … more". */
export const TALK_SHOWN = 3
const talkMore = new Set(DECISIONS.filter((d) => d.group === "talk").slice(TALK_SHOWN).map((d) => d.seat))

/** The fold a seat sits in; the first rows of the open group have none. */
export const seatFold = (d: DecisionDef): string | undefined =>
  d.group !== "talk" ? `dec-${d.group}` : talkMore.has(d.seat) ? "dec-talk-more" : undefined

const SERVICE_HELP: Record<(typeof DECISION_SERVICES)[number]["id"], { help: string; words: string }> = {
  jev: { help: "Key saved on this Mac. It is never shown again.", words: "service key open router model qwen jev" },
  typesafe: { help: "Key saved on this Mac. It is never shown again.", words: "service key type safe noul" },
  local: { help: "Uses your Claude sign-in. No key needed.", words: "service claude haiku anthropic local" },
}

export const DECISIONS_ROWS: readonly SettingsRowDef[] = [
  { id: "dec-on", label: "Fast decisions", help: "One switch for everything on this page. Off: nothing below runs or sends.", words: "on off main switch privacy send outside" },
  ...DECISION_SERVICES.map((s) => ({ id: `svc-${s.id}`, label: s.label, ...SERVICE_HELP[s.id] })),
  ...DECISIONS.map((d) => ({
    id: `seat-${d.seat}`, label: d.label, help: d.help,
    words: `${d.seat} ${d.seat.replace(/-/g, " ")} decision off watch only on service second choice`,
    open: seatFold(d),
  })),
]
