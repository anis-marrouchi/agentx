import { matchesPath } from "@/quality/review-gate"

// --- Product areas of AgentX (#2619) ---
//
// A precedent card is tagged with the areas its changed files touch; a new
// brief is tagged with the areas its words and named paths point at. Cards
// and briefs meet on a shared area.
//
// The words describe a general area of the product, never the wording of
// one issue. lead-agent curates this table through ordinary PRs.

export interface Area {
  id: string
  /** Globs over repository paths (`**` crosses folders, a folder covers
   *  everything under it). */
  paths: string[]
  /** Words or short phrases, matched whole and without case. */
  words: string[]
}

export const AREAS: readonly Area[] = [
  {
    id: "sessions",
    paths: ["src/admission", "src/agents/sessions.ts", "src/agents/session-*.ts", "src/agents/resume", "src/agents/resume-gate.ts",
      "src/agents/rotation-*.ts", "src/agents/task-session.ts", "src/agents/await-slot.ts", "src/agents/message-queue.ts", "src/agents/turn-seats.ts"],
    words: ["session", "sessions", "admission", "swap hold", "resume", "rotation", "warm session", "turn seat", "run queue"],
  },
  {
    id: "requests",
    paths: ["src/requests", "src/jobs", "src/daemon/requests-panel.ts", "src/commands/requests*.ts"],
    words: ["request", "requests", "promise", "job state", "close proof", "due time", "owed", "standing order"],
  },
  {
    id: "hub",
    paths: ["src/hub", "src/web", "src/daemon/ui", "vite.hub.config.ts", "tsup.web.config.ts"],
    words: ["hub", "dashboard", "page", "sidebar", "screen", "styling", "orca"],
  },
  {
    id: "phone",
    paths: ["apps/phone", "apps/android", "src/daemon/app-*.ts"],
    words: ["phone", "android", "ios", "mobile app"],
  },
  {
    id: "voice",
    paths: ["apps/mac-voice", "src/voice", "src/calls", "src/daemon/voice-*.ts", "src/whisper"],
    words: ["voice", "orb", "call", "calls", "speech", "talk"],
  },
  {
    id: "desktop",
    paths: ["apps/desktop", "apps/mac-helper", "src/desktop", "src/computer-use", "src/screen"],
    words: ["desktop app", "mac app", "mac helper", "computer use", "screen control"],
  },
  {
    id: "forge",
    paths: ["src/channels/github.ts", "src/channels/gitlab*.ts", "src/channels/ci-*.ts", "src/channels/review-wait.ts", "src/quality", "src/trackers"],
    words: ["github", "gitlab", "pull request", "merge request", "review gate", "merge policy", "ci"],
  },
  {
    id: "chat-channels",
    paths: ["src/channels/telegram*.ts", "src/channels/whatsapp*.ts", "src/channels/push*.ts", "src/channels/ntfy.ts", "src/channels/email", "src/mail"],
    words: ["telegram", "whatsapp", "slack", "discord", "push notification", "email"],
  },
  {
    id: "mesh",
    paths: ["src/a2a", "src/daemon/delegation-wiring.ts", "src/agents/mesh-safety.ts", "src/agents/edge-routing.ts"],
    words: ["mesh", "peer", "hand-off", "handoff", "delegation", "agent-to-agent", "a2a"],
  },
  {
    id: "wiki-memory",
    paths: ["src/wiki", "src/memory", "src/rag", "src/agents/memory-*.ts", "src/agents/owner-decisions.ts", "src/agents/rules-registry.ts"],
    words: ["wiki", "memory", "recall", "rules registry", "decision page"],
  },
  {
    id: "schedules",
    paths: ["src/crons", "src/workflows", "src/reminders"],
    words: ["schedule", "schedules", "cron", "workflow", "workflows", "reminder"],
  },
  {
    id: "approvals",
    paths: ["src/approvals", "src/desk", "src/decisions"],
    words: ["approval", "approvals", "desk", "decision card", "owner card"],
  },
  {
    id: "runtimes",
    paths: ["src/runtime", "src/agents/*-process.ts", "src/agents/antigravity-cli.ts", "src/agents/claude-*.ts", "src/agents/codex-*.ts", "src/agents/cli-accounts.ts", "src/agents/engine-model.ts"],
    words: ["codex", "claude code", "opencode", "antigravity", "runtime", "model", "usage limit", "plan usage"],
  },
  {
    id: "context",
    paths: ["src/agents/context.ts", "src/agents/context-planner.ts", "src/agents/injected-context.ts", "src/agents/claude-md-chain.ts", "src/agents/prompt-*.ts", "src/agents/compaction.ts"],
    words: ["context", "prompt", "brief", "system prompt", "compaction"],
  },
  {
    id: "install",
    paths: ["install.sh", "docker", "Dockerfile", "docker-compose*.yml", "release-please-config.json", "src/commands/daemon-upgrade*.ts", "src/commands/init.ts", "scripts"],
    words: ["install", "release", "upgrade", "docker", "onboarding"],
  },
]

/** Paths that say nothing about a product area: every change touches them. */
const NEUTRAL = ["docs", "test", "CHANGELOG.md", "package.json", "pnpm-lock.yaml", ".github"]

/** The areas a set of changed files touches, in table order. */
export function areasOfPaths(paths: readonly string[], areas: readonly Area[] = AREAS): string[] {
  const relevant = paths.filter((p) => !NEUTRAL.some((n) => matchesPath(p, n)))
  return areas.filter((a) => relevant.some((p) => a.paths.some((g) => matchesPath(p, g)))).map((a) => a.id)
}

/** Repository paths named in free text (src/..., apps/..., docs/...). */
export function pathsIn(text: string): string[] {
  const out = new Set<string>()
  for (const m of text.matchAll(/(?:^|[\s`'"(\[])((?:src|apps|docs|scripts|test)\/[\w./*-]+)/g)) out.add(m[1].replace(/[.,;:)]+$/, ""))
  return [...out]
}

function escape(w: string): string {
  return w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "[\\s-]+")
}

/** The areas free text points at: a path it names, or at least two
 *  different words of the area (one word alone is too weak a sign). */
export function areasOfText(text: string, areas: readonly Area[] = AREAS): string[] {
  const named = pathsIn(text)
  const lower = text.toLowerCase()
  return areas.filter((a) => {
    if (named.some((p) => a.paths.some((g) => matchesPath(p, g)))) return true
    let hits = 0
    for (const w of a.words) {
      if (new RegExp(`(?:^|[^\\w])${escape(w.toLowerCase())}(?:$|[^\\w])`).test(lower) && ++hits >= 2) return true
    }
    return false
  }).map((a) => a.id)
}
