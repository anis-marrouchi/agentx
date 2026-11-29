// The examples, in the order the /try picker shows them (#2639). Add a new
// file here too (README.md, "Add an example").
import type { Scenario } from "../types"
import askAnAgent from "./ask-an-agent.json"
import sayYes from "./say-yes.json"
import aTeam from "./a-team.json"

export const scenarios = [askAnAgent, sayYes, aTeam] as Scenario[]
