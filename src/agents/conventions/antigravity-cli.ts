import { join } from "path"
import type { ListedModel, RuntimeConventions } from "./types"

/** `agy models` prints `<id>\t<label>` per line (agy 1.5.x, 30 Nov 2026),
 *  after a "Fetching available models..." line on stderr. */
export function parseAgyModels(out: string): ListedModel[] {
  return out.split("\n").flatMap((l) => {
    const [id, label] = l.split("\t").map((s) => s.trim())
    return id && label ? [{ id, label }] : []
  })
}

// Antigravity CLI (`agy`) reads project skills from .agents/skills/<name>/
// SKILL.md and follows AGENTS.md at the workspace root (both checked with a
// headless run of agy 1.5.19, 28 Nov 2026, #2348).
//
// Accounts (#2348 box 1): agy keeps its Google sign-in under HOME, not in a
// config folder it can be pointed at (--gemini_dir and ANTIGRAVITY_GEMINI_DIR
// leave it where it is; checked with agy 1.5.20, 29 Nov 2026). On the default
// HOME the sign-in is in the macOS keychain; under another HOME agy writes it
// to <HOME>/.gemini/antigravity-cli/antigravity-oauth-token. So an account is
// a folder agy runs with as its HOME. AgentX passes it as AGENTX_AGY_HOME and
// sets HOME from it on agy's process only (agyAccountEnv in antigravity-cli.ts).
// agy signs in only in a terminal: run without -p it asks for the sign-in.
export const antigravityCli = {
  tier: "antigravity-cli",
  skillDirs: (ws: string) => [join(ws, ".agents", "skills")],
  // skills.sh has no agent name checked for agy; nothing is offered until one is.
  addSkillCommand: () => null,
  instructionsFile: "AGENTS.md",
  cli: {
    command: "agy",
    label: "Antigravity",
    account: {
      provider: "antigravity" as const,
      envVar: "AGENTX_AGY_HOME",
      defaultDir: (h: string) => h,
      signIn: "HOME=<dir> agy, then sign in with Google",
      // agy 1.5.x first asks how to sign in; 1 (Google OAuth) is picked (#2113 D5 spike, 30 Nov).
      loginPty: { menu: /select login method/i, select: "\r" },
      signedInFile: (dir: string) => join(dir, ".gemini", "antigravity-cli", "antigravity-oauth-token"),
    },
    listModels: { args: ["models"], parse: parseAgyModels },
  },
  // agy 1.5.19 has no command that prints quota or credits (#2348 spike):
  // the Hub shows the tokens its runs used today and says why there is no bar.
  usage: { limit: "tokens", short: "Antigravity", full: "Antigravity CLI", unread: "The Antigravity CLI gave no limits on agy /usage (signed out, or it did not answer), so no limit bar is shown" },
} satisfies RuntimeConventions
