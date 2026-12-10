// --- The agent filter of Tasks and Waiting on you (#3189) ---
//
// Everyone, or one agent by its display name ("Rassam", not "artist-3d"),
// each with how many items it has. The pick is in the address (`by=`), so
// Back and a shared link keep it; the caller says where a pick goes.
import { Icon, Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue, cn } from "../ui"

/** Radix Select has no empty value: "everyone" is this one. */
const ALL = "__all__"

/** The agents with items, by display name; one picked from a link that has
 *  none now still shows, so the filter says what is applied. */
export function agentChoices(counts: Map<string, number>, by: string | null, nameOf: (id: string) => string): string[] {
  const ids = [...counts.keys()]
  if (by && !counts.has(by)) ids.unshift(by)
  return ids.sort((a, b) => nameOf(a).localeCompare(nameOf(b)))
}

export function AgentFilter({ counts, by, nameOf, onPick, className }: {
  counts: Map<string, number>; by: string | null; nameOf: (id: string) => string; onPick: (by: string | null) => void; className?: string
}) {
  const total = [...counts.values()].reduce((a, b) => a + b, 0)
  const count = (n?: number) => <span data-count className="ml-auto pl-3 text-xs tabular-nums text-muted-foreground">{n ?? 0}</span>
  const ids = agentChoices(counts, by, nameOf)
  return (
    <Select value={by ?? ALL} onValueChange={(v) => onPick(v === ALL ? null : v)}>
      <SelectTrigger aria-label="Agent" data-shell="agent-filter" className={cn("max-w-[128px] text-xs sm:max-w-[200px]", className)}>
        <Icon name="bot" className="size-3.5 text-muted-foreground" />
        <SelectValue placeholder="Everyone">{by ? nameOf(by) : "Everyone"}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}><span className="flex w-full items-center">Everyone{count(total)}</span></SelectItem>
        {ids.length ? <SelectSeparator /> : null}
        {ids.map((id) => (
          <SelectItem key={id} value={id} data-agent={id}>
            <span className="flex w-full items-center"><span className="truncate">{nameOf(id)}</span>{count(counts.get(id))}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
