import { join } from "path"
import { skillsAdd } from "./shared"
import type { ListedModel, RuntimeConventions } from "./types"

/** `opencode models` prints one provider/model id per line, for every
 *  provider it is set up with (453 rows here, 30 Nov 2026). All are kept;
 *  the picker's search narrows them (#2349 Q2). */
export function parseOpencodeModels(out: string): ListedModel[] {
  return out.split("\n").map((l) => l.trim()).filter((l) => l.includes("/")).map((id) => ({ id }))
}

// opencode reads project skills from .opencode/skills, and also from the
// Claude-compatible .claude/skills and the shared .agents/skills (opencode
// docs, "Agent Skills", 2026-10-19). `skills add -a opencode` installs into
// .agents/skills, so that is where AgentX adds one too.
export const opencode = {
  tier: "opencode",
  skillDirs: (ws: string) => [join(ws, ".agents", "skills"), join(ws, ".opencode", "skills"), join(ws, ".claude", "skills")],
  addSkillCommand: skillsAdd("opencode"),
  instructionsFile: "AGENTS.md",
  cli: { command: "opencode", label: "OpenCode", listModels: { args: ["models"], parse: parseOpencodeModels } },
  usage: { limit: "api", short: "OpenCode", full: "OpenCode" },
} satisfies RuntimeConventions
