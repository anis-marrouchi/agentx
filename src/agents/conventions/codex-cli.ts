import { join } from "path"
import { skillsAdd } from "./shared"
import type { ListedModel, RuntimeConventions } from "./types"

/** `codex debug models` prints {"models":[{slug, display_name, visibility}]}.
 *  Models it hides (visibility "hide") are left out, as its own picker does.
 *  A debug command: anything else in the output is ignored, and output that
 *  is not that JSON gives an empty list (checked with codex-cli 0.171.0). */
export function parseCodexModels(out: string): ListedModel[] {
  let v: any
  try { v = JSON.parse(out) } catch { return [] }
  if (!Array.isArray(v?.models)) return []
  return v.models.flatMap((m: any) => typeof m?.slug === "string" && m.visibility !== "hide"
    ? [{ id: m.slug, ...(typeof m.display_name === "string" ? { label: m.display_name } : {}) }]
    : [])
}

// Codex CLI reads project skills from .agents/skills/<name>/SKILL.md in
// every folder from the project root down to its working folder (checked
// against openai/codex ext/skills host_roots.rs and codex-cli 0.155.1,
// 2026-10-19). Its older $CODEX_HOME/skills is user-wide, not per agent.
export const codexCli = {
  tier: "codex-cli",
  skillDirs: (ws: string) => [join(ws, ".agents", "skills")],
  addSkillCommand: skillsAdd("codex"),
  instructionsFile: "AGENTS.md",
  cli: {
    command: "codex",
    label: "Codex",
    account: {
      provider: "codex" as const,
      envVar: "CODEX_HOME",
      defaultDir: (h: string) => join(h, ".codex"),
      signIn: "CODEX_HOME=<dir> codex login",
      loginArgs: ["login"],
    },
    listModels: { args: ["debug", "models"], parse: parseCodexModels },
  },
  usage: { limit: "plan", short: "Codex", full: "Codex" },
} satisfies RuntimeConventions
