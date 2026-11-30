# Agent components

The Hub draws what an agent is doing with one set of parts: its plan, each tool call, its thinking and the questions it waits on. Every page that shows agent work uses these parts, so a state looks the same everywhere. They live in `src/hub/ui/agent/` and you can see each one, in every state, on the Hub's component catalog (`#page=catalog`, owner only).

## The parts

| Part | What it shows | Where it is used |
|---|---|---|
| `AgentPlan` | A request's plan as a checklist: each step's state, who holds it, what proves it done, and its proof link. The header reads "2 of 5". | Task page, Plan tab |
| `ToolCall` | One tool call as a folded row: its name, state and how long it took. Open it to see the Input and the Output, or the Error. | Catalog (the run view uses it next) |
| `Reasoning` | The agent's thinking, folded. It says "Thinking…" while it runs and "Thought for 4 s" when done. | Catalog (the run view uses it next) |
| `ApprovalCard` | A question that waits on you: what it asks, what the agent suggests, what happens with no answer, when it expires, and Deny or Approve. Once answered, it shrinks to one line. | Feed (cards that wait on you) |

## States

Every part uses the same seven states, with the same icon and word:

| State | Word |
|---|---|
| pending | Not started |
| running | Working |
| waiting | Waiting |
| done | Done |
| skipped | Skipped |
| failed | Failed |
| cancelled | Cancelled |

Colour is used only for the state. Skipped steps count as done in "2 of 5".

## Where the data comes from

The parts never fetch anything. A page reads its data and passes it through `src/hub/ui/agent/adapt.ts`, which turns what the daemon sends (plan steps, owner cards) into the parts' input, written in `src/hub/ui/agent/types.ts`. If the input shape changes later, only those two files change.

## Sources

`ToolCall`, `Reasoning` and `ApprovalCard` follow the matching parts of shadcn/ui AI Elements (MIT). `AgentPlan` and the state set are AgentX's own. The notice is in `src/hub/ui/NOTICE.md`.

## Check it worked

1. **Browser:** open the Hub as its owner and go to `#page=catalog`.
2. Scroll to **Agent parts**. Each of the four parts shows in every state, with the same icon and word for a state.
3. Open a task that has a plan and select the **Plan** tab. Its checklist looks like the `AgentPlan` in the catalog, and the header reads how many steps are done out of all of them.

## If something is wrong

- **`#page=catalog` does not open:** the catalog is for the Hub's owner only. Sign in as the owner.
- **A state shows a different icon or word on one page:** that page draws the state itself instead of using the parts. File an issue naming the page.
- **The Plan tab is empty:** the request has no plan yet. Plans appear once an agent writes one; see [Tracked plans](../jobs/tracked-plans.md).
