// The examples, in the order the /try picker shows them (#2639). Add a new
// file here too (README.md, "Add an example").
import type { Scenario } from "../types"
import askAnAgent from "./ask-an-agent.json"
import sayYes from "./say-yes.json"
import aTeam from "./a-team.json"
import connectTelegram from "./connect-telegram.json"
import talkToLumen from "./talk-to-lumen.json"

export const scenarios = [askAnAgent, sayYes, aTeam, connectTelegram, talkToLumen] as Scenario[]

/** One example by id (a docs page that shows only that one, #2664). */
export const scenario = (id: string): Scenario => {
  const s = scenarios.find((x) => x.id === id)
  if (!s) throw new Error("no example " + id + " in docs/.vitepress/theme/sim/scenarios")
  return s
}
