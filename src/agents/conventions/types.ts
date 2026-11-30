// --- Where each agent runtime keeps its own things (#1062) ---
//
// AgentX adds skills where the runtime itself reads them, and points people
// at the runtime's own install command, instead of keeping a store of its
// own. One file per runtime; sdk and orchestrator agents run inside AgentX
// and read skills the way AgentX does.

export type ConventionTier = "claude-code" | "codex-cli" | "opencode" | "antigravity-cli" | "sdk" | "orchestrator"

export interface RuntimeConventions {
  tier: ConventionTier
  /** Folders the runtime reads skills from, in a workspace. The first is
   *  where AgentX adds one. Empty: the runtime has no project skills. */
  skillDirs(workspace: string): string[]
  /** The shell command that adds a skills package the runtime's way. Shown
   *  to people and given to agents; AgentX itself never runs it. */
  addSkillCommand(pkg: string, workspace: string): string | null
  /** The instructions file the runtime reads at the workspace root. */
  instructionsFile: "CLAUDE.md" | "AGENTS.md"
  /** How the runtime's CLI is run, when it is one (#2349). Its models are in
   *  seed-models.ts, which the Hub bundle can read. */
  cli?: CliFacts
  /** How the Hub's usage popover shows it (#2594). A tier registered here
   *  gets its row with no popover code change. */
  usage: EngineUsageFacts
}

export interface EngineUsageFacts {
  /** "plan": a CLI plan with limit windows; "api": billed per token, no limit;
   *  "tokens": a plan AgentX cannot read, shown as tokens used today (#2348). */
  limit: "plan" | "api" | "tokens"
  /** Its name on the bar. */
  short: string
  /** Its name in the popover. */
  full: string
  /** Why its plan usage cannot be read, when AgentX has no reader for it. */
  unread?: string
}

export interface CliFacts {
  /** The binary's name on the PATH. */
  command: string
  /** The CLI's name as people see it. */
  label: string
  /** Its sign-in folder, when AgentX can switch accounts (cli-accounts.ts). */
  account?: CliAccount
  /** A command that prints whether the CLI is signed in, run on demand only. */
  signInStatus?: { args: string[]; parse(out: string): boolean | null }
  /** A command that prints the models the signed-in account can use, run on
   *  demand only (agents/cli-models.ts). Absent: the seed list is the list. */
  listModels?: { args: string[]; parse(out: string): ListedModel[] }
}

/** One model a CLI listed: the id it takes, and its own name for it. */
export interface ListedModel { id: string; label?: string }

export interface CliAccount {
  /** The key in cli-accounts.json. */
  provider: string
  /** The variable that points the CLI at a config folder. */
  envVar: string
  defaultDir(home: string): string
  /** How to sign in to a folder, shown in the Hub. */
  signIn: string
  /** The arguments of the CLI's own sign-in command, which AgentX runs for
   *  the Hub's Add account with envVar set to the new folder (#2113 A3). It
   *  prints a sign-in link; some CLIs then read a pasted code on stdin.
   *  Absent: the CLI signs in only in a terminal, and the Hub says how. */
  loginArgs?: string[]
  /** The CLI signs in only in a terminal: AgentX runs it under a pseudo-
   *  terminal (`script`), picks the first sign-in way with `select` (written
   *  once `menu` shows), and takes the link it prints. Sign-in is done when
   *  signedInFile appears; the CLI is then stopped (#2113 D5). */
  loginPty?: { menu: RegExp; select: string }
  /** A file that is there once the folder is signed in. Only its presence is
   *  checked, never its content. Its absence on the default folder says
   *  nothing (the CLI may keep that sign-in in the keychain). */
  signedInFile?(dir: string): string
}
