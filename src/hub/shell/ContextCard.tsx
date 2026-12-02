// The composer's context card (#2755, scope addition 2): the box changes
// with what is typed. A "/" opens the commands, the typed letters are
// marked in each name (UI SDK's text match, @ui-sdk/core, Apache-2.0), and
// a whole command shows its live view above the box before anything is
// sent. The idea is the highlight-input demo of UI SDK; the code is ours.
//
// One command for now: /usage, the usage meter on GET /api/admin/hub/usage
// (hub-usage-api.ts), the same reading as the bottom bar.
import { useQuery } from "@tanstack/react-query"
import { fuzzyScore, matchRanges, matchSegments } from "@ui-sdk/core/text-match"
import type { HubUsage } from "../../daemon/hub-usage-api"
import { apiGet } from "../api"
import { AfSkeletonRows, UsageMeter, cn, usageParts, type UsageAccountLike } from "../ui"

export interface ContextCommand { name: string; hint: string }

export const CONTEXT_COMMANDS: ContextCommand[] = [
  { name: "/usage", hint: "Will we hit a limit: every account, live" },
]

export const USAGE_URL = "/api/admin/hub/usage"

/** The command word at the start of the text ("/us" of "/us more"), or null. */
export function commandWord(text: string): string | null {
  const m = /^\/\S*/.exec(text)
  return m ? m[0] : null
}

/** True when the whole message is a context command (/usage): it shows
 *  here and is never sent to the agent. */
export function isLocalCommand(text: string): boolean {
  const t = text.trim()
  return CONTEXT_COMMANDS.some((c) => c.name === t)
}

/** The commands the word could mean, best first, each with its marked parts. */
export function commandMatches(word: string, list: ContextCommand[] = CONTEXT_COMMANDS) {
  return list
    .map((c) => ({ c, score: fuzzyScore(c.name, word) }))
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ c }) => ({ ...c, parts: matchSegments(c.name, matchRanges(c.name, word, "fuzzy")) }))
}

const ENGINE: Record<string, string> = { "claude-code": "Claude", "codex-cli": "Codex" }

/** Every engine's accounts as the meter reads them; an engine with no
 *  extra accounts counts as one account, its own rows. */
export function usageAccounts(u: HubUsage): UsageAccountLike[] {
  return u.engines.flatMap<UsageAccountLike>((e) => e.accounts?.length
    ? e.accounts
    : [{ name: ENGINE[e.engine] ?? e.engine, active: true, rows: e.rows }])
}

function LiveUsage() {
  const q = useQuery({ queryKey: ["context-usage"], queryFn: () => apiGet<HubUsage>(USAGE_URL), refetchInterval: 60_000 })
  if (q.isPending) return <AfSkeletonRows rows={2} />
  if (q.isError) return <p className="text-xs text-destructive">Could not read usage: {(q.error as Error).message}</p>
  const windows = usageParts(usageAccounts(q.data))
  if (!windows.length) return <p className="text-xs text-muted-foreground">No account reports a usage share yet.</p>
  return <UsageMeter windows={windows} now={Date.now()} title="Usage now" />
}

export function ContextCard({ text, onPick }: { text: string; onPick: (name: string) => void }) {
  const word = commandWord(text)
  if (!word) return null
  const whole = CONTEXT_COMMANDS.find((c) => c.name === word)
  if (whole?.name === "/usage") return <div data-shell="context-card"><LiveUsage /></div>
  const found = commandMatches(word)
  if (!found.length) return null
  return (
    <ul data-shell="context-commands" aria-label="Commands" className="flex flex-col gap-0.5">
      {found.map((c) => (
        <li key={c.name}>
          <button type="button" className="flex w-full items-baseline gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-muted" onClick={() => onPick(c.name)}>
            <span className="font-mono">
              {c.parts.map((p, i) => <span key={i} className={cn(p.match ? "font-semibold text-foreground" : "text-muted-foreground")}>{p.text}</span>)}
            </span>
            <span className="text-xs text-muted-foreground">{c.hint}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}
