// What a scheduled run does before it starts its work: the picture at the
// top of docs/automations/situation-check.md.
import { C, createDiagram } from "./kit.mjs"

const ROW = 152
const COL = (920 - 88 - 40) / 3
const twoColumns = 44 + 2 * COL + 20

const d = createDiagram({
  height: 690,
  title: "How a scheduled run checks the situation before it acts",
  desc:
    "Five steps in two parts. Before the run: the time of the job comes, AgentX gathers what changed since the last run on this machine and the connected ones, " +
    "and agents that worked on the same issue may add what only they know. The run: the agent reads the facts and answers five questions, then goes ahead, changes its plan, or asks instead of acting. " +
    "If nobody answers in time, the run starts with the facts at hand.",
})

d.header("A run looks before it acts", "What changed since last time comes first, the work second.", [
  [C.accent, "The agent doing the job"],
  [C.ink, "AgentX and the others"],
])

let y = 148
d.band(104, ROW + 64, "BEFORE THE RUN", { tint: C.tintGrey })
const before = d.row(
  [
    { title: ["The job's time comes"], note: ["or an event", "wakes the agent"], who: "ink" },
    { title: ["AgentX gathers", "what changed"], note: ["here and on your", "other machines"], who: "ink" },
    { title: ["Others add what", "only they know"], note: ["agents that worked on", "the same issue since"], who: "ink" },
  ],
  y,
  { h: ROW },
)

const band = y + ROW + 36
y = band + 44
d.band(band, ROW + 64, "THE RUN", { dx: 48 })
d.wrap(before.at(-1), d.x0 + 26, y)
d.row(
  [
    { title: ["The agent reads it", "and asks itself"], note: ["is the reason for", "this run still true?"], who: "accent" },
    { title: ["It goes ahead, adjusts", "or asks"], note: ["the outcome is kept", "with the run"], who: "accent" },
  ],
  y,
  { h: ROW, to: twoColumns },
)
const end = d.now
d.callout(twoColumns + 20, y + (ROW - 68) / 2, COL, {
  title: "Nobody answers",
  note: "The run starts with the facts.",
  delay: end + 0.3,
})
d.list(d.x0, y + ROW + 56, {
  title: "IF IT DOES NOT WORK",
  columns: 2,
  items: [
    ["No check in the run", "See that tuning.enabled is on."],
    ["Runs start late", "Lower tuning.replyWindowSeconds."],
  ],
  delay: end + 1,
})

export default d.svg()
