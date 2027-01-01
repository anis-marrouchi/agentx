// --- The desktop simulator's shared shapes (#2639) ---
//
// A scenario is plain data: what the fake backend starts with (seed) and the
// steps the player runs, one after the other. The same file drives the docs
// page, screenshots and clips. The scene (DesktopSim.vue) runs the steps; an
// app.* step goes to the AgentX window through an AppBridge (bridge.ts),
// which talks to the real Hub build running in an iframe on a fake backend.

/** One example on the page. Files live in ./scenarios/<id>.json. */
export interface Scenario {
  id: string
  /** Short name on the picker, a few words. */
  title: string
  /** One plain sentence under the picker. */
  blurb: string
  /** What the fake backend holds when the example starts (see SimSeed). */
  seed: SimSeed
  steps: Step[]
}

/** Where an app step points: a visible text in the app (`text:Send`), an
 *  aria-label (`label:Send`), a placeholder (`placeholder:Message`) or a CSS
 *  selector (`css:[data-slot=button]`). The first visible match wins. */
export type Target = string

/** Which screen a step is for. A step with no `on` plays on both. On a
 *  phone the terminal steps are left out: a phone has no terminal. */
export type Form = "computer" | "phone"

export type Step = StepBody & { on?: Form }

type StepBody =
  /** The line at the bottom of the scene says what is happening. "" hides it. */
  | { do: "caption"; text: string }
  | { do: "wait"; ms: number }
  /** Opens the Terminal window (or brings it to the front). */
  | { do: "terminal.open"; title?: string }
  /** Types `text` at the prompt, presses Enter, then prints `output` one line
   *  at a time (`delayMs` between lines, default 120). */
  | { do: "terminal.type"; text: string; output?: string[]; delayMs?: number }
  | { do: "terminal.close" }
  /** Starts the AgentX desktop app (dock icon, window opens) on this Hub hash,
   *  e.g. `#page=home&agent=builder`. */
  | { do: "app.open"; hash: string }
  /** The app moves to another page, as a click in its menu would. */
  | { do: "app.go"; hash: string }
  /** The pointer moves to the target and clicks it. */
  | { do: "app.click"; target: Target }
  /** The pointer moves to the field, clicks it and types the text: at the
   *  end of what the field holds, or right after the first `after` in it
   *  (an edit inside a file, such as agentx.json). */
  | { do: "app.type"; target: Target; text: string; after?: string }
  /** Something happens on the backend: an agent replies, a question arrives. */
  | { do: "app.push"; event: SimEvent }
  /** Opens the chat app window (a simulated Telegram, #2664) with these
   *  chats in its list, or brings it to the front. */
  | { do: "chat.open"; chats: SimChat[]; title?: string }
  /** The pointer clicks a chat in the list; it opens. */
  | { do: "chat.select"; chat: string }
  /** The pointer taps the open chat's Start button: it sends `/start`. */
  | { do: "chat.start" }
  /** The pointer clicks the message box, types the text and sends it. */
  | { do: "chat.send"; text: string }
  /** A message arrives in that chat, after a short "typing…" (`typingMs`,
   *  default 900). Markdown is not drawn: plain text, line breaks kept. */
  | { do: "chat.receive"; chat: string; text: string; typingMs?: number }
  /** Brings a window to the front without anything else. */
  | { do: "focus"; window: Win }
  /** Opens the Files window (on a file: `page` is its path, e.g.
   *  "reports/sales-week-48.md") or the Browser (on a tab: "issue", "shop",
   *  "docs"). Computer only; a phone leaves these steps out. */
  | { do: "window.open"; window: "files" | "browser"; page?: string }
  | { do: "window.close"; window: "files" | "browser" }
  /** The orb (#2664): every field left out stays as it is. `show` puts the
   *  ball on the desktop or takes it away; `state` is what it is doing;
   *  `you` is what the person said, shown above the words; `say` is the
   *  answer, shown word by word; `draw` is Lumen's drawing; `size` is how
   *  much of the shape shows (ball, words, picture, full). */
  | ({ do: "orb" } & OrbCmd)

export type OrbSize = "orb" | "words" | "picture" | "full"
export type OrbState = "idle" | "listening" | "thinking" | "speaking"
/** A drawing in orb-pictures.ts; "" takes the drawing away. */
export type OrbDrawing = "rain" | ""

/** What an orb step changes (see the step). */
export interface OrbCmd { show?: boolean; size?: OrbSize; state?: OrbState; you?: string; say?: string; draw?: OrbDrawing }

/** The scene's windows. */
export type Win = "terminal" | "app" | "chat" | "files" | "browser"

/** One chat in the chat app's list. */
export interface SimChat {
  id: string
  /** Its name in the list and the chat's header. */
  name: string
  /** One line under the name in the list. */
  line?: string
  /** A bot: its header says "bot", and an empty chat shows a Start button. */
  bot?: boolean
}

/** The fake backend's starting data. Every list may be empty. */
export interface SimSeed {
  agents: SimAgent[]
  /** Chat threads the shell shows, newest last. */
  threads?: SimThread[]
  /** Questions waiting on you (the "Waiting on you" page and the Needs card). */
  waiting?: SimWaiting[]
  /** Requests already on the feed when the example starts. */
  requests?: SimRequest[]
  /** The Telegram part of agentx.json (`channels.telegram`) when the example
   *  starts, as the daemon keeps it: Settings › Channels and Settings ›
   *  Machine › agentx.json read and change it (#2664). Default: none. */
  telegram?: SimTelegram
  /** How long the app's first read of each page waits, in ms (default 60),
   *  so the Hub's own loading skeletons show as they do on a real daemon
   *  (#2639 review C3). Later reads of the same page answer at once. */
  loadMs?: number
}

/** `channels.telegram` in agentx.json (src/daemon/config.ts). A token is a
 *  `${NAME}` reference to a .env variable. */
export interface SimTelegram {
  enabled?: boolean
  accounts?: Record<string, { token: string; agentBinding: string; botUsername?: string; allowFrom?: string[] }>
  policy?: { dm?: string; group?: string; allowFrom?: string[] }
}

/** A request on the feed and its Task page. */
export interface SimRequest {
  id: string
  /** Its title on the feed row and the Task page. */
  headline: string
  /** The agent that owns it. */
  agent: string
  /** Who asked (the Task page's Facts). Default "you". */
  askedBy?: string
  /** The chat it came from (the Task page's Facts: "Chat"), e.g.
   *  `{ "channel": "telegram", "chatId": "5550001" }`. */
  chat?: { channel: string; chatId: string }
  /** Default in_progress. */
  state?: "in_progress" | "waiting_owner" | "done"
  /** The plan's steps, in order; all start "pending". */
  plan?: { name: string; agent?: string; doneWhen?: string }[]
}

/** One line of a run's live output: plain reply text (markdown), a tool
 *  call that folds with its result, a thought, or a tick of a plan step. */
export type SimRunLine =
  | string
  | { tool: string; input?: string; result?: string }
  | { thought: string }
  | { plan: number; state: "active" | "done" }

export interface SimAgent {
  id: string
  name: string
  /** One line: what this agent does. */
  role?: string
  model?: string
  status?: "idle" | "working" | "done"
}

export interface SimThread {
  id: string
  agent: string
  title?: string
  messages: { role: "user" | "assistant"; text: string }[]
}

export interface SimWaiting {
  key: string
  agent: string
  question: string
  /** Shown under the question. */
  detail?: string
  /** Default yes / no. */
  choices?: string[]
}

export type SimEvent =
  /** The agent answers in a chat thread. The reply streams in word by word. */
  | { kind: "reply"; thread: string; text: string }
  /** A new question waits on you. */
  | { kind: "waiting"; item: SimWaiting }
  /** An agent starts or stops working, or has finished today's work. */
  | { kind: "agent"; agent: string; status: "idle" | "working" | "done" }
  /** A new request shows on the feed (Working). */
  | { kind: "request"; request: SimRequest }
  /** A run of the request goes: its lines stream on the Task page one by
   *  one (`lineMs` apart, default 900), tool calls folded. With `result` the
   *  run ends the request: Done, and the text in the Result tab. It plays
   *  on while the next steps run; `await: true` waits for its end. */
  | { kind: "run"; request: string; agent?: string; lines: SimRunLine[]; lineMs?: number; result?: string; await?: boolean }

/** A box in the app window's own pixels (0,0 = top-left of the app's page). */
export interface SimRect { x: number; y: number; w: number; h: number }

/** What the scene needs from the AgentX window. bridge.ts makes one from the
 *  iframe; a test can pass its own. Every call resolves when it is done. */
export interface AppBridge {
  /** Loads the app on `hash` with this seed; resolves once it has drawn. */
  load(hash: string, seed: SimSeed): Promise<void>
  go(hash: string): Promise<void>
  /** The target's box, or null when it is not on screen. */
  rect(target: Target): Promise<SimRect | null>
  click(target: Target): Promise<void>
  /** Types into the field, one character at a time (`perCharMs`, default 35),
   *  at its end or right after the text `after`. */
  type(target: Target, text: string, perCharMs?: number, after?: string): Promise<void>
  push(event: SimEvent): Promise<void>
  /** Light or dark, to follow the docs page. */
  theme(dark: boolean): void
}
