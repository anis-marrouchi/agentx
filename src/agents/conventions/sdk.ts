import { join } from "path"
import { claudeCode } from "./claude-code"
import type { ConventionTier, RuntimeConventions } from "./types"

// sdk and orchestrator agents run inside AgentX, which matches skills from
// .claude/skills, .skills and skills into their prompt (agent/skills/
// loader.ts). New skills go to .claude/skills, where the claude-code add
// command puts them too.
// They are not a CLI, so they take no `cli` facts from claude-code.
const inAgentx = (tier: ConventionTier, short: string, full: string): RuntimeConventions => ({
  ...claudeCode,
  cli: undefined,
  tier,
  skillDirs: (ws) => [join(ws, ".claude", "skills"), join(ws, ".skills"), join(ws, "skills")],
  usage: { limit: "api", short, full },
})

export const sdk = inAgentx("sdk", "API", "Anthropic API")
export const orchestrator = inAgentx("orchestrator", "Orchestrator", "Orchestrator")
