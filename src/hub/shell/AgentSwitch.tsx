// --- Who answers, and a one-step switch (#2721) ---
//
// The owner, 2026-11-30: "shall display on the label who you are as an agent and
// quickly allow me to change the agents, the shortest possible". Every
// answer in the Hub chat, and the chat's title, carry the answering agent's
// picture (or initials) and name. One click opens a searchable list of the
// agents (Popover + Command, orca-design C13); one more switches the chat to
// the agent picked, on the same page. Without a list or a switch (a read-only
// conversation) the label is plain text.
//
// #2109 S2: the same list also holds the coding sessions open on this Mac
// (Claude Code, Codex, Gemini CLI), under "On this Mac", so one pick moves
// from an agent's chat to a running session's thread, read only.
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { apiGet } from "../api"
import { localHref, localLine, localName, type LocalRow } from "../local-sessions"
import { Avatar } from "../feed/parts"
import {
  Button, Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, Icon,
  Popover, PopoverContent, PopoverTrigger, Tooltip, TooltipContent, TooltipTrigger, cn,
} from "../ui"

export interface SwitchAgent { id: string; name: string }

/** GET /api/admin/pictures answers { agent: { id: url }, person: {...} }. */
export function agentPictures(reply: { agent?: Record<string, unknown> } | null | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [id, url] of Object.entries(reply?.agent ?? {})) if (typeof url === "string" && url) out[id] = url
  return out
}

/** The agent a pick switches to; null for the agent already answering. */
export function switchTarget(current: string, picked: string): string | null {
  return picked && picked !== current ? picked : null
}

/** The picker's rows: each agent once, found by its name or its id. */
export function pickerRows(agents: SwitchAgent[]): (SwitchAgent & { keywords: string[] })[] {
  const seen = new Set<string>()
  return agents.filter((a) => !seen.has(a.id) && !!seen.add(a.id)).map((a) => ({ id: a.id, name: a.name, keywords: [a.name] }))
}

/** Who answers a thread: its own agent (`threadAgent`), so a switch never
 *  renames older answers; the agent in view until the thread is read. */
export function answeringAgent<A extends SwitchAgent>(threadAgent: string | undefined, inView: A | undefined, agents: A[] = []): A | SwitchAgent | undefined {
  if (!threadAgent || threadAgent === inView?.id) return inView
  return agents.find((a) => a.id === threadAgent) ?? { id: threadAgent, name: threadAgent }
}

/** The agents' pictures; none while the list loads or when it fails. */
export function useAgentPictures(): Record<string, string> {
  const q = useQuery({
    queryKey: ["agent-pictures"],
    queryFn: () => apiGet<{ agent?: Record<string, unknown> }>("/api/admin/pictures"),
    staleTime: 5 * 60_000,
  })
  return agentPictures(q.data)
}

/** The agent's face: its picture when one is set, else its initials. */
function Face({ name, src, big }: { name: string; src?: string; big?: boolean }) {
  const size = big ? "size-6" : "size-5"
  if (src) return <img src={src} alt="" aria-hidden="true" data-slot="agent-face" className={cn(size, "shrink-0 rounded-md border border-border object-cover")} />
  return <Avatar name={name} className={cn(size, big ? "text-[10.5px]" : "text-[10px]")} />
}

export interface AgentSwitchProps {
  /** The agent that answers here. */
  agent: SwitchAgent
  /** Everyone it can switch to (/api/agents). */
  agents?: SwitchAgent[]
  pictures?: Record<string, string>
  /** Switch the chat to this agent. Without it, the label does not open. */
  onSwitch?: (id: string) => void
  /** `title`: the chat's header; `turn` (default): above an answer. */
  size?: "turn" | "title"
  /** The coding sessions open on this Mac (#2109 S2); a pick opens one. */
  sessions?: LocalRow[]
  /** Open a session's thread; the Hub's hash link by default. */
  onOpenSession?: (id: string) => void
}

function openSessionHash(id: string): void {
  window.location.hash = localHref(id)
}

/** The answering agent's label; a click opens the agent picker. */
export function AgentSwitch({ agent, agents = [], pictures = {}, onSwitch, size = "turn", sessions = [], onOpenSession = openSessionHash }: AgentSwitchProps) {
  const [open, setOpen] = useState(false)
  const title = size === "title"
  const face = <Face name={agent.name} src={pictures[agent.id]} big={title} />
  const name = <span className={cn("truncate", title ? "text-sm font-medium text-foreground" : "text-[12.5px] font-medium text-muted-foreground")}>{agent.name}</span>
  if (!onSwitch || (agents.length < 2 && sessions.length === 0)) {
    return <span data-slot="agent-label" data-size={size} className="inline-flex min-w-0 items-center gap-1.5">{face}{name}</span>
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="ghost" size={title ? "sm" : "xs"} data-slot="agent-label" data-size={size}
              aria-haspopup="listbox" aria-expanded={open} aria-label={`${agent.name}, switch agent`}
              className={cn("min-w-0 max-w-full justify-start gap-1.5", title ? "-ml-1.5 h-8 px-1.5" : "-ml-1 h-6 px-1")}
            >
              {face}{name}
              <Icon name="chevron-down" className="size-3.5 shrink-0 text-muted-foreground" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Switch agent</TooltipContent>
      </Tooltip>
      <PopoverContent align="start" className="w-64 p-0" data-slot="agent-picker">
        <Command>
          <CommandInput placeholder={sessions.length ? "Search agents and sessions" : "Search agents"} />
          <CommandList>
            <CommandEmpty>{sessions.length ? "No agent or session found." : "No agent found."}</CommandEmpty>
            <CommandGroup heading={sessions.length ? "Agents" : undefined}>
              {pickerRows(agents).map((a) => (
                <CommandItem
                  // Not `data-agent`: the old Hub under the shell takes any
                  // click on a [data-agent] in the page (wall.client.ts) and leaves the chat.
                  key={a.id} value={a.id} keywords={a.keywords} data-pick={a.id}
                  onSelect={() => { setOpen(false); const to = switchTarget(agent.id, a.id); if (to) onSwitch(to) }}
                >
                  <Face name={a.name} src={pictures[a.id]} />
                  <span className="truncate">{a.name}</span>
                  <Icon name="check" className={cn("ml-auto size-3.5", a.id === agent.id ? "" : "invisible")} />
                </CommandItem>
              ))}
            </CommandGroup>
            {sessions.length ? (
              <CommandGroup heading="On this Mac" data-slot="session-picks">
                {sessions.map((r) => (
                  <CommandItem
                    key={r.sessionId} value={"session:" + r.sessionId} keywords={[localName(r), localLine(r)]} data-pick-session={r.sessionId}
                    onSelect={() => { setOpen(false); onOpenSession(r.sessionId) }}
                  >
                    <span aria-hidden="true" className="grid size-5 shrink-0 place-items-center rounded-md border border-border bg-card text-(--ax-text-2)">
                      <Icon name="square-terminal" className="size-3" />
                    </span>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{localName(r)}</span>
                      <span className="truncate text-[11.5px] text-muted-foreground">{localLine(r)}</span>
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
