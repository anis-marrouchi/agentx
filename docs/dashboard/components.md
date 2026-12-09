# Agent components

The Hub draws what an agent is doing with one set of parts: its plan, each tool call, its thinking and the questions it waits on. Every page that shows agent work uses these parts, so a state looks the same everywhere. They live in `src/hub/ui/agent/` and you can see each one, in every state, on the Hub's component catalog (`#page=catalog`, owner only).

## The parts

| Part | What it shows | Where it is used |
|---|---|---|
| `AgentPlan` | A request's plan as a checklist: each step's state, who holds it, what proves it done, and its proof link. The header reads "2 of 5". When a step's proof is a pull or merge request, the step also shows its size, as "+48 −112" (lines added, lines removed), in the Changes tab's colours. | Task page, Plan tab |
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

## Data views

Four views show agent work over time, each with a one-line answer at the top and a **Chart / Table** switch, so every chart can also be read as a table. They live in `src/hub/ui/views/` and appear under **Data views** in the catalog, drawn from real records with client names changed.

| View | The question it answers | Reads |
|---|---|---|
| `RequestLanes` | Who holds the work, and since when? One lane per owner, time across, a line where the work passed to someone else. | A request's plan steps |
| `RunWaterfall` | Where did the run spend its time? Each step as a bar; a wait for another run or a person is its own dashed row; the slowest row says "Slowest". | A workflow run's history |
| `UsageMeter` | Will we hit a limit? The share used, then a dashed forecast to the reset at the pace so far: the rate measured from the last 3 hours of readings when the daemon has one, else the average since the window began. If it fills first, the row turns amber and offers **Switch account**. **How this is worked out** opens under each row to show which rate was used. | The usage reading |
| `DailyTokens` | What did the work use, by day? Each day split into read new, read from cache and written, the busiest day marked, and each agent's share. | Daily usage |

Like the agent parts, the views never fetch: `src/hub/ui/views/adapt.ts` turns the daemon's records into their input (`types.ts`).

## Sources

`ToolCall`, `Reasoning` and `ApprovalCard` follow the matching parts of shadcn/ui AI Elements (MIT). `AgentPlan`, the state set and the data views are AgentX's own; the data views take ideas, not code, from affectUI, ReUI and HeroUI. The notice is in `src/hub/ui/NOTICE.md`.

## Check it worked

1. **Browser:** open the Hub as its owner and go to `#page=catalog`.
2. Scroll to **Agent parts**. Each of the four parts shows in every state, with the same icon and word for a state.
3. Scroll to **Data views**. Each view has a summary line, and the table button shows the same data as a table.
4. Open a task that has a plan and select the **Plan** tab. Its checklist looks like the `AgentPlan` in the catalog, and the header reads how many steps are done out of all of them. A step whose proof is a pull or merge request shows "+N −M" beside its Proof link, the same numbers as that request's files in the **Changes** tab added up.

## If something is wrong

- **`#page=catalog` does not open:** the catalog is for the Hub's owner only. Sign in as the owner.
- **A state shows a different icon or word on one page:** that page draws the state itself instead of using the parts. File an issue naming the page.
- **A data view says "No step has run yet" or "Nothing used yet":** there is no record for it yet; it fills once the daemon has one.
- **The Plan tab is empty:** the request has no plan yet. Plans appear once an agent writes one; see [Tracked plans](../jobs/tracked-plans.md).
