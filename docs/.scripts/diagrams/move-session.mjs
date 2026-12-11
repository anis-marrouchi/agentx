// How a chat moves to another computer, and how a kept copy is taken over:
// the picture at the top of docs/jobs/move-a-session.md.
import { C, createDiagram } from "./kit.mjs"

// Three steps to a row. Each row is ROW high; rows inside one band sit GAP apart.
const ROW = 136
const COL = (920 - 88 - 40) / 3
const twoColumns = 44 + 2 * COL + 20

const d = createDiagram({
  height: 840,
  title: "How a chat moves to another computer",
  desc:
    "Two ways, in two parts. Move it by hand: wait until the chat is idle, run agentx sessions move with --to and the other computer's name, and the transcript and the task worktree are made again there; the next messages are answered there. " +
    "Keep a copy: after each answer the laptop sends a copy to the server, which keeps it without running it. When the laptop is asleep, run agentx sessions take on the server; it refuses while the laptop answers or for 10 minutes after its last answer. " +
    "When the laptop wakes, it asks the server first, learns the server took the chat, and sends the run there. A chat runs on one computer at a time.",
})

d.header("How a chat moves to another computer", "One computer runs a chat at a time. You decide when it moves.", [
  [C.accent, "You, the owner"],
  [C.ink, "AgentX on each computer"],
])

// Part 1: a move by hand.
let y = 148
d.band(104, ROW + 64, "MOVE IT BY HAND")
d.row(
  [
    { title: ["Wait until the chat", "is idle"], note: ["no run going on it"], who: "accent" },
    { title: ["sessions move --to server"], note: ["on the computer that", "runs the chat now"], who: "accent" },
    { title: ["It runs on the server"], note: ["transcript and task worktree,", "same branch and commit"], who: "ink" },
  ],
  y,
)

// Part 2: keep a copy, take it when the laptop sleeps.
let band = y + ROW + 36
y = band + 44
d.band(band, ROW + 64, "KEEP A COPY, TAKE IT WHEN THE LAPTOP SLEEPS", { tint: C.tintGrey })
d.row(
  [
    { title: ["A copy after each answer"], note: ["stageSessionsTo: server;", "the server keeps it, idle"], who: "ink" },
    { title: ["sessions take", "on the server"], note: ["when the laptop is asleep"], who: "accent" },
    { title: ["The laptop wakes"], note: ["it asks the server first,", "then sends the run there"], who: "ink" },
  ],
  y,
)
const refusalY = y + ROW + 36

const end = d.now
d.callout(d.x0 + COL + 20, refusalY, COL, {
  title: "Take is refused",
  note: "laptop on, or its last answer < 10 min",
  delay: end + 0.4,
})
d.list(d.x0, refusalY + 120, {
  title: "IF IT DOES NOT WORK",
  columns: 2,
  items: [
    ["“a run is going on this chat”", "Wait for the answer, then move it."],
    ["“turn on worktrees for …”", "Turn on task worktrees on the other computer."],
    ["“could not be reached to check …”", "Turn the server on, or --here --force."],
    ["“no checkout of …”", "Clone the repository on the other computer."],
  ],
  delay: end + 1.6,
})

export default d.svg()
