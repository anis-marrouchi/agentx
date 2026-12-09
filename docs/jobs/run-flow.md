# See where a run spends its tokens

Every run of an agent costs **tokens** (the unit AI models are billed in) and time. AgentX already records each run's totals. The **flow** of a run shows where those totals went: each call the agent made to its model, the tools it used between calls, and what filled the prompt of its first call.

The flow is read from what is already recorded: the run's trace in `.agentx/db.sqlite` and the agent's Claude Code session log. Nothing new is captured and no model is called to draw it.

## Open a run's flow

- **Hub:** open a task, then the **Flow** tab in the side panel. It shows the run you are looking at (the one going, or the newest). While the run goes, the flow is read again every few seconds, so it builds as the agent works.
- **Terminal:** `agentx trace flow <taskId>`, from the folder that holds `agentx.json`. Add `--sources` to see where each number comes from, `--json` for the data.
- **From an agent:** the typed action `trace.flow` with `{"taskId": "<id>"}` returns the same data.

## What the flow shows

| Part | What it shows | Measured or estimated |
|---|---|---|
| Model call | Tokens read (new, from cache, written to cache), tokens written, how long it took, its cost. The costliest call is marked. | Tokens and time are measured. The cost, shown as `~$`, is an estimate: the run's own cost split across its calls by list price. |
| Tool | The tool's name, how long it took, how big its result was, and whether it failed. Tools sit under the call that asked for them. | Measured. |
| Prompt of call 1 | What filled the first prompt: the Claude Code system prompt, tool schemas, the workspace memory index, CLAUDE.md files, and AgentX's blocks (rules, wiki, memory, context). | The total is measured. The split is by size, so each part is an estimate. |
| Checks | Whether the calls add up to the run's totals, whether the tool calls match the run's steps, and on a new conversation whether the run's cost equals Claude Code's own total. | Measured. |

Each part names its source. In the Hub, hover a step's name or numbers, or switch the waterfall to its table, which has a **Source** column.

Runs on other engines (Codex, Gemini) show their totals only for now.

## Check it worked

1. Run `agentx trace flow --check --since 24h --limit 50`.
2. The line `N runs read · N with a log · N add up exactly` should show the same number three times.
3. Open a finished task in the Hub and pick **Flow**. Under the waterfall you should read **The numbers add up**.

## If something is wrong

| What you see | Why | What to do |
|---|---|---|
| "No Claude Code log was found for this run" | The agent's `workspace` in `agentx.json` moved, or the session log was deleted. | Check the agent's `workspace` path. Logs live in `~/.claude/projects/<workspace path with - for each / and .>/`. |
| "The run has no session id" | Runs from before this change did not save their session id, so the log was found by time. | Nothing to do: new runs save it. When two sessions of one workspace ran at once, the one whose calls add up closest is kept. |
| "N calls went out after the run ended" | Claude Code made calls after AgentX had already closed the run. The run's totals do not count them, so neither does the flow. | Nothing to fix in the flow. Tell the AgentX team if it happens often: that spend is not counted in the run. |
| A check says the numbers do not add up | The log holds a call that the run row did not count, or the other way round. | Run `agentx trace flow <taskId> --json` and send the run id with the `checks` part to the AgentX team. |
