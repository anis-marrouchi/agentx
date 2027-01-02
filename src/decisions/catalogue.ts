// --- The choices Settings › Decisions shows (#3962) ---
//
// One line per seat, in plain words: what it does and what it sends. Shared
// by the page and the daemon's settings API, so it is data only: no imports.
// A new seat needs a line here (test/decisions/settings.test.ts fails
// without one), or a line in NOT_SHOWN with the reason.

/** The services a person can pick, by backend name. `envKey` is the block in
 *  decisions.backends that names the key's variable. */
export const DECISION_SERVICES = [
  { id: "jev", label: "OpenRouter", block: "jev", keyEnv: "OPENROUTER_API_KEY" },
  { id: "typesafe", label: "TypeSafe", block: "typesafe", keyEnv: "TYPESAFE_API_KEY" },
  { id: "local", label: "Claude Haiku", block: null, keyEnv: null },
] as const

export type ServiceId = (typeof DECISION_SERVICES)[number]["id"]

/** A service's name on the page; a backend of your own keeps its own name. */
export const serviceLabel = (id: string): string => DECISION_SERVICES.find((s) => s.id === id)?.label ?? id

export const DECISION_GROUPS = [
  { id: "talk", label: "Talk and screen", help: "Choices made while you talk or while an agent uses the screen." },
  { id: "models", label: "Models and cost", help: "Which model does a job, and how much it reads first." },
  { id: "work", label: "Watching the work", help: "Notices promises, stuck jobs and risky commands." },
  { id: "messages", label: "Messages and Desk", help: "Where a message goes and if it needs an answer." },
  { id: "wiki", label: "Wiki", help: "Finding and checking articles." },
] as const

export type DecisionGroupId = (typeof DECISION_GROUPS)[number]["id"]

export interface DecisionDef {
  /** The seat's name in agentx.json. */
  seat: string
  group: DecisionGroupId
  label: string
  help: string
  /** What leaves this Mac, after "Sends to X:". null: nothing, it runs here. */
  sends: string | null
  /** Asked first when agentx.json names no service. Unset: the default one. */
  first?: ServiceId
  /** Asked when the first fails and agentx.json names no second one. */
  second?: ServiceId
  /** Its answer is not used yet, so it cannot be switched On. */
  watchOnly?: true
  /** Settings of which one must be filled in before On changes anything. */
  needs?: { settings: readonly string[]; text: string }
}

const watchOnly = true as const

export const DECISIONS: readonly DecisionDef[] = [
  { seat: "orb-side", group: "talk", label: "Orb makes room for what you talk about", help: "Picks the orb's size and place during a talk.", sends: "the words of the talk and the answer. Not the screen.", first: "jev", second: "typesafe" },
  { seat: "presence-mode", group: "talk", label: "Talk, act or watch", help: "Decides if the agent answers, works, teaches or stays quiet.", sends: "what you said, the agent's name, the app in front, its window name, if it may act, and how it behaved before." },
  { seat: "screen-done", group: "talk", label: "Know when a screen task is finished", help: "Stops a hands-free task as soon as the goal is reached.", sends: "the goal, the app and its window name, what was done, and control names.", first: "typesafe" },
  { seat: "voice-narration", group: "talk", label: "Short spoken updates", help: "Picks a ready phrase while an agent works, or silence.", sends: "the tool in use, up to 600 characters of its input, and for how long it runs." },
  { seat: "ui-element", group: "talk", label: "Find the button you mean", help: "Matches your words to a control on the screen.", sends: "your request, the app, its window name, and the names and values of its controls, and what was already tried." },
  { seat: "screen-state", group: "talk", label: "Check what the screen shows", help: "Tests a claim about the screen before the agent says it.", sends: "the claim, a vision model's reading and text description of the screen, and what the system itself reports about it. Not the picture." },
  { seat: "screen-risk", group: "talk", label: "Stop before a risky click", help: "Asks you first if a step could send, delete or pay.", sends: "the app and its window name, the step, the control's name, and the goal.", first: "typesafe" },
  { seat: "paste-transform", group: "talk", label: "Shape a paste", help: "Picks the best form for what you paste.", sends: "the start of the clipboard, its size, and the app and field it goes to." },

  { seat: "task-tier", group: "models", label: "Use a cheaper model when it is enough", help: "Small jobs go to a cheaper model.", sends: "the task, up to 2,000 characters, with the agent and channel.", needs: { settings: ["decisions.routing.cheapModels", "decisions.routing.cheapModel"], text: "No cheaper model is chosen yet, so nothing changes." } },
  { seat: "task-edge", group: "models", label: "Use the strongest model when it is needed", help: "Hard jobs go to the strongest model.", sends: "the task, up to 2,000 characters, and a short part of the agent's instructions.", needs: { settings: ["decisions.routing.edgeModels"], text: "No strongest model is chosen yet, so nothing changes." } },
  { seat: "tool-set", group: "models", label: "Load only the tools a job needs", help: "Watch only for now: it measures, it changes nothing.", sends: "the task, up to 2,000 characters, and a short part of the agent's instructions.", watchOnly },
  { seat: "session-continuity", group: "models", label: "Start fresh when the subject changes", help: "Opens a new session for a new subject.", sends: "the new message, the one before it, your recent requests, the agent and channel, and how long the session is." },
  { seat: "request-gate", group: "models", label: "Skip preparation for simple requests", help: "Answers a simple request straight away.", sends: "the request, up to 2,000 characters, with the agent and channel." },
  { seat: "request-context", group: "models", label: "Leave out context that does not help", help: "Drops parts of memory, wiki or chats that do not fit.", sends: "the request and the first 400 characters of each part." },
  { seat: "skill-select", group: "models", label: "Pick the right skill", help: "Chooses which skill fits the task.", sends: "the task, up to 1,200 characters, with skill names and descriptions." },

  { seat: "due-time", group: "work", label: "Notice promised times", help: "Finds a time an agent promised, so it is kept.", sends: "the end of the agent's last reply, its latest notes, the agent and the channel." },
  { seat: "turn-progress", group: "work", label: "Notice stuck work", help: "Sees if a long job moves, loops or is blocked. Watch only for now.", sends: "the request, the agent, and the latest steps: each tool, up to 300 characters of its input and of its result, and the call repeated most.", watchOnly },
  { seat: "turn-handoff", group: "work", label: "Catch a question left open", help: "Sees if a job ended on a question to you. Watch only for now.", sends: "the request and the end of the reply.", watchOnly },
  { seat: "approval-binding", group: "work", label: "Match your \u201cyes\u201d to the right proposal", help: "Checks what a short yes answers. Watch only for now.", sends: "your message and the end of the reply before it.", watchOnly },
  { seat: "monitor-prefilter", group: "work", label: "Pick runs worth a review", help: "Skips the review of runs that went well.", sends: "the request, the result, and which steps failed." },
  { seat: "guard-risk", group: "work", label: "Spot dangerous commands", help: "Can only ask you more often, never less.", sends: "the command, the file and the folder, with the agent and tool." },
  { seat: "status-claim", group: "work", label: "Check \u201cit is done\u201d claims", help: "Sees if a claim of merged, live or closed was checked.", sends: null },

  { seat: "situation-phase", group: "messages", label: "Know if \u201cok\u201d needs an answer", help: "Decides if a short thanks or ok needs a reply.", sends: "the message, the kind of sender and the channel. No names.", needs: { settings: ["situations.seat.maxFalseNoReply"], text: "On acts only after a limit for wrong answers is set in agentx.json. Until then it watches." } },
  { seat: "intent-path", group: "messages", label: "File messages under the right work", help: "Links a message to the work it belongs to.", sends: "the message, its channel and sender, and the agent." },
  { seat: "desk-triage", group: "messages", label: "Sort cards on the Desk", help: "Groups waiting cards by kind.", sends: "the card's title, question and choices, who raised it, and where it came from." },
  { seat: "workflow-classify", group: "messages", label: "Sorting step in workflows", help: "Off: a workflow with this step stops there.", sends: "the text the workflow gives it." },

  { seat: "wiki-rerank", group: "wiki", label: "Best article first", help: "Orders the articles a search finds.", sends: "the question and parts of up to 30 found articles." },
  { seat: "article-quality", group: "wiki", label: "Check article quality", help: "Marks weak articles.", sends: "the article's title, type, tags and text." },
  { seat: "article-fields", group: "wiki", label: "Check article details", help: "Checks that an article has the facts its type needs.", sends: "the article's title, type and text." },
  { seat: "entry-triage", group: "wiki", label: "Keep or drop a new entry", help: "Measured and not good enough yet: watch only.", sends: "the entry's text, its date and where it came from.", watchOnly },
]

/** Seats in the code that the page leaves out, and why. */
export const NOT_SHOWN: Readonly<Record<string, string>> = {
  "wake-gate": "nothing calls it",
}

export const decisionDef = (seat: string): DecisionDef | undefined => DECISIONS.find((d) => d.seat === seat)

/** `second` in agentx.json when a person chose to have none. */
export const NO_SECOND = "none"

/** Who a seat asks: first, then second, from its settings and the built-in
 *  choice. A backend named in agentx.json that is not one of the services (a
 *  server of your own) gets no built-in second: whoever chose it did not
 *  choose to send the words anywhere else. */
export function seatServices(
  seat: string,
  settings: { backend?: string; second?: string } | undefined,
  defaultBackend: string,
): { first: string; second: string | null } {
  const def = decisionDef(seat)
  const first = settings?.backend ?? def?.first ?? defaultBackend
  let second = settings?.second ?? null
  if (settings?.second === undefined && def?.first && def.second) {
    // The pair stands in for each other, whichever of them goes first.
    second = first === def.first ? def.second : first === def.second ? def.first : null
  }
  return { first, second: second === NO_SECOND || second === first ? null : second }
}
