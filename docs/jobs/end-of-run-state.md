# Say where the work stands when a run ends

An agent's run can end before its work does. It may be waiting for a review, have work left for later, or be stuck. Before, a run that ended without an error counted as finished, so work like this went quiet.

Now a run of agent work ends by stating its **job's state**:

| State | What the run gives |
|---|---|
| `done` | The proof: a link, an id, or what it checked. |
| `continue` | What is left, and when it carries on. |
| `waiting` | On whom or what, and until when. |
| `blocked` | Why. |

This applies to work one agent gives another (`a2a`), scheduled jobs (`cron`), reminders and events. Chat answers to a person are not checked.

## How an agent states it

There are two ways. The agent can call the `agentx_job_state` tool before it ends the run:

```json
{ "state": "waiting", "on": "devops review", "until": "2026-11-14T21:00:00Z" }
```

Or it can end its reply with one line:

```
State: done — https://github.com/acme/app/pull/9
```

The line may sit in backticks, behind a list bullet or behind a quote mark (`>`): it is read the same way.

On a `waiting` line, what comes after `until` is read as the time: `State: waiting — devops review, until 2026-11-14T21:00:00Z`. On a `continue` line, a time in brackets at the end, or an ISO date after the last comma, is read as when the work carries on: `State: continue — the docs (tomorrow)`.

`agentx_waiting` also counts: a run that called it ends `waiting`.

Every run on these channels starts with one line that reminds the agent of the rule.

## When a run states nothing

1. AgentX starts no second run to ask for it. A small model (Haiku) reads the run's own last answer and the names of the tools it called, with nothing else, and gives the state or says it cannot tell. A state read this way is marked **inferred**: the job's proof, note or reason starts with `[inferred]`, the daemon log line ends with `(inferred)`, and the line added to the answer reads `[Job state] [inferred] …`. The asking agent still gets the run's own answer.
2. If the small model cannot tell, or its call fails, the job is **stalled**. A line is added to the answer: `[Job stalled] <agent> ended its run without saying whether the work is done, continuing, waiting or blocked…`. The agent that asked reads it with the answer. One `job_stalled` [failure signal](./failure-signals.md) is recorded.

A state given with the tool, or inferred, is added to the end of the answer as `[Job state] …`, so the agent that asked sees it too. A state already on the answer's last line is not repeated. Only answers that go back to an agent (`a2a`, `events`) get the line. A scheduled job's or a reminder's answer goes to a person, so its state is kept on the job only: no `[Job state]` or `[Job stalled]` line is added, the run's own `State:` line is taken off, and a schedule's exit-code line stays last.

A schedule that [reports only exceptions](./daily-report.md#report-only-when-something-is-wrong) stays quiet. If its answer is `NOTHING_TO_REPORT`, the job is **done** and AgentX asks nothing. Any `State:` line is taken off the answer, and no `[Job state]` line is added, so nothing is posted.

## Agents that answer only in JSON

An agent counts as JSON-only when its task or its config sets `responseFormat`, or its system prompt asks for JSON only. It does not get the reminder line, and no state line is ever added to its answer, so whatever parses the answer still can. Its state is read in this order:

1. The state it gave with the tool, or on a `State:` line. The `State:` line is taken off the answer.
2. The fields of its JSON answer, named as in the tool: `{"state": "waiting", "on": "devops review"}`, `{"state": "blocked", "why": "no access"}`.
3. Any other JSON object or array means **done**: the JSON is what was asked for.
4. An answer that is not JSON, or an unfinished state without its detail, goes to the small model as above. If that cannot tell, the job is **stalled**.

## What the asking agent is told

When one agent handed the work to another, the state decides how the answer comes back. Only `done` is reported as finished.

| State | Status on the answer | What the asking agent reads |
|---|---|---|
| `done` | `done` | The work finished. |
| `continue` | `waiting` | The work is not finished: the helper has work left. |
| `waiting` | `waiting` | The work is not finished, what it waits for, and until when if the time is an ISO date. |
| `blocked` | `error` | The work is not finished: the helper says it is blocked, and why. |
| stalled | `error` | The work is not finished: the helper did not say whether it is done. |

For every state except `done`, the state line is moved to the top of the answer. A very long answer is cut at the end on its way back, and the state must not be cut with it. A long `done` answer gets the same treatment, so its proof stays in sight.

## On the job

When the run belongs to a job in the jobs ledger, the state is written on that job:

- `done` closes the job with its proof.
- `continue` stores what is left and when to wake it. With no time, or `now`, it is due at once, and the next run starts within seconds, unless the agent's [hourly batch](../automations/event-subscriptions.md) holds it. Any other time that is not an ISO date (such as "tonight") is kept in the note, and the job is looked at again after one hour. With `"events": { "jobResume": false }`, a `continue` with no time also waits one hour.
- `waiting` stores who it waits on and until when. With no readable time, it is due after one hour.
- `blocked` stores why.
- A stalled job is marked `stalled`, and its requester counts as told: the answer they received says so.
- On these channels, a run that ends cleanly without a state is no longer closed as done ("the run ended without error"). It takes the inferred state, or it stalls.
- To list inferred states: `SELECT id, job_state, evidence, job_note FROM requests WHERE evidence LIKE '[inferred]%' OR job_note LIKE '[inferred]%'` (a `done` keeps its proof in `evidence`; the other states keep their text in `job_note`).

### Close a job whose chat is gone

`agentx_job_state` works only from a run in the job's own chat. When that chat is closed, no run can start there, so a stalled job could not be closed. Its requester or its assignee closes it from the install folder:

```bash
agentx requests close-job <job id> --proof "<what shows it is finished, a link where there is one>"
agentx requests close-job <job id> --drop --proof "<why it is dropped>"
```

Run from an agent's shell, the close is that agent's (`AGENTX_AGENT_ID`); from your own shell it is `owner`. Anyone who is not the job's requester or assignee is refused. A job with a run on it (`working`) is refused too: that run states its own state. A request you asked for yourself closes with `agentx requests done` or `drop`. The job keeps who closed it (`closedBy` in `GET /jobs/<id>`), when, and the proof.

## Settings

| Key | Default | What it does |
|---|---|---|
| `jobState.enabled` | `true` | Turns the check on or off. |
| `jobState.channels` | `["a2a", "cron", "reminder", "events"]` | Channels whose runs must state a job's state. Workflow steps are not on the list: the workflow engine already asks each step for done or failed. |

## Check it worked

1. **Terminal:** send an agent a task from another agent, with `agentx daemon send` or `agentx_send_agent`. Ask it to end with `State: done — <a link>`. The answer that comes back ends with that line, and the daemon log shows `[job-state] <agent> a2a …: done — <the link>`. Then ask it to end with `State: blocked — <a reason>`: the log line for the hand-off ends with `error`, and the answer the asking agent gets says the work is not finished and starts with `[Job state] blocked`.
2. **Terminal:** send a task and ask the agent to answer `ok` and state nothing. The log shows `ended with no state, none inferred; stalled`, with no second run. The answer ends with `[Job stalled]`, and `agentx improve signals --kind job_stalled` lists one row. Ask it again to write "PR #9 is merged" and state nothing: the log line ends with `(inferred)` and the answer ends with `[Job state] [inferred] done — …`.
3. **Terminal:** send a person's chat message on Telegram. Its run gets no reminder line and no question.
4. **Terminal:** for a stalled job, run `agentx requests close-job <job id> --proof "<link>"` as its requester or assignee. It prints `✓ <job id> closed as done by <you>`, and `curl -s localhost:<port>/jobs/<job id>` shows `"state":"done"` with your `closedBy` and proof.

## If something is wrong

- **Every agent-to-agent answer ends with `[Job stalled]`:** the agents do not state a state yet. Check that `agentx_job_state` is in their tool list (`session.lean.agentxTools` keeps it), and that the daemon was restarted after the update.
- **`Not closed: only its requester (…) or its assignee (…) may close`:** run the command from that agent's shell, or as `owner` when the job's requester is `owner`.
- **An answer has an extra turn you did not expect:** that is the one question for a state. Ask the agent to end with a `State:` line, or turn the check off for that channel by removing it from `jobState.channels`.
- **An answer comes back as failed, but the helper ran without an error:** the helper stated `blocked`, or stated nothing and none could be read from its answer. Read the first line of the answer: it starts with `[Job state] blocked` or `[Job stalled]`.
- **The job in the ledger did not change:** the run belongs to no job. Only runs a door opened a job for are written; the answer still carries the state.
- **`no running turn matches this call`:** `agentx_job_state` works only from inside the agent's own run, on its own machine.
