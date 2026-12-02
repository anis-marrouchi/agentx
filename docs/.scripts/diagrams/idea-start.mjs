// From an idea to a task: the picture at the top of docs/dashboard/ideas.md.
import { C, createDiagram } from "./kit.mjs"

// Three steps to a row. Each row is ROW high.
const ROW = 136

const d = createDiagram({
  height: 720,
  title: "From an idea to a task",
  desc:
    "Six steps in two parts. You catch an idea on the Hub or your phone: it waits in your inbox on the computer, seen by you only, until you start it. " +
    "When you start it, you pick an agent, and if you like a project and a Done when line; the agent gets it as a task within a minute. " +
    "The task links back to the idea, and starting the same idea again opens the same task.",
})

d.header("From an idea to a task", "Your ideas wait on your computer until you start one.", [
  [C.accent, "You"],
  [C.ink, "Your computer"],
])

let y = 148
d.band(104, ROW + 64, "YOU CATCH IT")
const setup = d.row(
  [
    { title: ["Drop an idea"], note: ["one line on the Hub", "or on your phone"], who: "accent" },
    { title: ["Kept in your inbox"], note: ["on the computer,", "seen by you only"], who: "ink" },
    { title: ["Start it"], note: ["pick the agent, a project", "and a Done when line"], who: "accent" },
  ],
  y,
)

const band = y + ROW + 36
y = band + 44
d.band(band, ROW + 64, "THEN", { tint: C.tintGrey, dx: 48 })
d.wrap(setup.at(-1), d.x0 + 26, y)
d.row(
  [
    { title: ["An agent gets a task"], note: ["within a minute,", "owed to you"], who: "ink" },
    { title: ["Linked both ways"], note: ["the task links to the idea,", "the idea to its task"], who: "ink" },
    { title: ["Start again"], note: ["opens the same task,", "never a second one"], who: "ink" },
  ],
  y,
)

const end = d.now
d.list(d.x0, y + ROW + 56, {
  title: "IF IT DOES NOT WORK",
  columns: 2,
  items: [
    ["“not a project on this computer”", "Pick one from the list."],
    ["“Requests are off”", "Turn requests on in Settings."],
    ["No Ideas on the phone", "Run agentx app ideas <id> on."],
    ["“Start did not finish”", "Press Start again."],
  ],
  delay: end + 0.6,
})

export default d.svg()
