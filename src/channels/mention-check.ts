// --- @mentions in agent-written notes (#3122 AC4) ---
//
// An agent writes "@devops" or "@lead-agent" in a GitLab note, but the bot
// account that agent posts as is another username, so the mention reaches
// nobody. Before an agent's note goes out, each @mention is checked:
//   - a configured alias (channels.gitlab.mentionAliases: alias -> agent id
//     or username) becomes the agent's real username;
//   - an agent id whose agent posts as another username becomes that one;
//   - a name that looks like an agent's (ends in "-agent" or "_bot") but is
//     no known account loses its "@", so it pings nobody by mistake, and is
//     reported;
//   - anything else (a person's username) is left as it is.
// Code (inline `…` and fenced ``` blocks) is left as it is.

export interface MentionCheckOptions {
  /** alias (lowercase) -> agent id or GitLab username. */
  aliases?: Record<string, string>
  /** The username an agent posts as, when known. */
  usernameOf(agentId: string): string | undefined
  /** True for an agent id this node knows. */
  isAgent(id: string): boolean
  /** True for a username known to be a real account AgentX posts as or maps. */
  isKnownUsername(username: string): boolean
}

export interface MentionCheck {
  text: string
  resolved: Array<{ from: string; to: string }>
  /** Mentions dropped: they named no known account. */
  rejected: string[]
}

/** A name shaped like an agent's or a bot's, not a person's. */
const AGENT_SHAPED = /(?:-agent|_bot)$/i

/** An @mention: not inside a word, an email address or a path. */
const MENTION = /(^|[^\w@./`-])@([A-Za-z0-9_][\w.-]*)/g

/** Split into [text, code, text, code, ...]: code parts are left alone. */
const CODE = /(```[\s\S]*?```|`[^`\n]*`)/g

export function checkAgentMentions(text: string, o: MentionCheckOptions): MentionCheck {
  const resolved: MentionCheck["resolved"] = []
  const rejected: string[] = []
  const aliases = Object.fromEntries(Object.entries(o.aliases ?? {}).map(([k, v]) => [k.toLowerCase().replace(/^@/, ""), v.replace(/^@/, "")]))
  const one = (raw: string): string | null => {
    const name = raw.replace(/[.-]+$/, "")
    const lc = name.toLowerCase()
    const target = aliases[lc]
    if (target !== undefined) {
      const to = o.isAgent(target) ? o.usernameOf(target) : target
      if (!to) { rejected.push(name); return name + raw.slice(name.length) }
      if (to.toLowerCase() !== lc) resolved.push({ from: name, to })
      return "@" + to + raw.slice(name.length)
    }
    if (o.isAgent(lc)) {
      const to = o.usernameOf(lc)
      if (to && to.toLowerCase() !== lc) {
        resolved.push({ from: name, to })
        return "@" + to + raw.slice(name.length)
      }
      return null
    }
    if (AGENT_SHAPED.test(name) && !o.isKnownUsername(lc)) {
      rejected.push(name)
      return name + raw.slice(name.length)
    }
    return null
  }
  const out = text.split(CODE).map((part, i) => i % 2 === 1 ? part : part.replace(MENTION, (m, pre: string, raw: string) => {
    const r = one(raw)
    return r === null ? m : pre + r
  })).join("")
  return { text: out, resolved, rejected }
}
