# Follow a request of several steps

![You ask for work that takes several steps. The agent writes a plan with a name, an owner and a done check for each step, and you approve the client message once. Agents do the steps in order while the daemon hands each one on, nudges a step that goes quiet, and checks the release is live. The daemon sends the approved message and you get one summary at the end.](/diagrams/tracked-plan.svg)

Some requests take several steps, done by different agents: build a fix, deploy it, check it is live, tell the client, tell you. Without a record of the whole chain, a step can wait between two agents and nobody notices. A **tracked plan** keeps that record. It follows each step until the whole request is done.

A plan is part of [open requests](./open-requests.md), so open requests must be on.

## How a plan works

1. You ask an agent for work that takes two or more steps.
2. The agent takes the request on and writes a **plan**: the steps in order. Each step has a name, an **owner** (the agent that does it) and a **done check** (what proves the step is finished, like "pull request merged" or "the site shows version 2.4.1").
3. Some steps need your yes before they run. By default these are **message** steps: a message the daemon sends for you, for example to a client. When the plan is made, each of these steps raises one [decision card](../dashboard/approvals.md). The message is on the card and you can edit it before you say yes.
4. The steps run one after the other, unless the plan says some can [run side by side](#steps-side-by-side). When a step starts, the daemon gives it to its owner agent. The agent reports progress, and reports the step as done with the proof. When the agent is busy, the hand-off waits in its queue. Just before it runs, the daemon checks the step again. If the step is done, skipped or blocked by then, or a running session of the same agent has already reported progress on it, the hand-off does not run. The plan's log shows `dropped` with the step and the reason. When the hand-off was dropped because of reported progress, the step still waits for its done report: the next plan turn (when the agent's turn ends) or the nudge after 30 minutes (point 7) asks for it.
5. A step can carry an address to check. The daemon reads that address every minute and marks the step done as soon as it answers (and shows the expected text, when one is given). Only public addresses are read: an address on this computer or its local network, such as `localhost` or `192.168.1.10`, is never opened, so such a step is reported as done by its agent instead. This daemon's own address (for example its `/health`) and the mesh peers' addresses are read, on their exact port only.
6. When the steps before an approved message are done, the daemon sends the message itself. It does not ask you again.
7. When a step shows no progress for a while (30 minutes by default), the daemon **nudges** its agent: it reminds the agent of the step and asks for a report. Every nudge is written to the plan's log. A nudge that has to wait (the agent is busy on the same request, or the computer has no room) is checked again just before it runs, like a hand-off in point 4: when the request was closed or the step finished meanwhile, it does not run, and the plan's log shows `dropped` with the reason. After the last nudge (3 by default), the step counts as **blocked**. When the agent reports new progress (words that differ from its last report), the nudges count from zero again. The plan's log marks that report with **(nudges reset from N)**, where N is how many nudges the step had. A report that only repeats the last one keeps the count, so a step that has stopped moving is still blocked. Nudges back off: when the agent only answers a nudge (a report within an hour of it), the next nudge waits 60 quiet minutes, then 120, then at most 240. A progress report the agent makes on its own, with no nudge in the hour before, ends the back-off, and the next nudge comes after the usual 30 minutes again.
8. You hear about a plan only twice at most: once when a step is blocked and needs you, and once at the end, with one summary of every step and its proof. Then the request closes as done.

Plans are on as soon as open requests are on. Agents make a plan only for work of two or more steps. One-step work stays an ordinary request.

## Steps side by side

A step can name the earlier steps it waits for, with `depends_on`. It starts as soon as those are done or skipped, so several steps can be in progress at once, each with its own agent.

```json
[
  { "name": "Write the fix", "done": "pushed" },
  { "name": "Run the tests", "done": "tests pass", "agent": "qa", "depends_on": [1], "proof": "test-pass@1" },
  { "name": "Update the docs", "done": "page updated", "agent": "writer", "depends_on": [1] },
  { "name": "Merge", "done": "merged", "depends_on": [2, 3], "proof": "pr-merged@1" }
]
```

- Without `depends_on`, a step waits for every earlier step.
- `[]` means the step waits for nothing.
- A step cannot be marked done before the steps it waits for.
- A blocked step holds only the steps that wait for it. The others go on. The plan finishes when every step is done or skipped.

## Ask for a proof of a set shape

A step with `proof` is marked done only with a proof that matches. Anything else is refused, and the answer names what is wrong.

| `proof` | The done report carries | Checked |
| --- | --- | --- |
| `pr-merged@1` | `proof: {kind: "link", url: "<pull or merge request>"}` | The daemon opens the link and looks for it merged. This follows `requests.proofCheck.mode`: `block` refuses, `warn` records the proof as unverified, `off` does not look. |
| `test-pass@1` | `proof: {kind: "test", passed: 12, failed: 0, command: "npm test"}` | `passed` is 1 or more, `failed` is 0, `command` is at most 300 characters. |

A message step, or a step with a `check`, takes no `proof`: the daemon finishes it itself.

## Keep a moving step going

A nudge only comes after 30 quiet minutes. With `requests.plans.continue` on, the daemon does not wait when the work is moving. When an agent's turn on a step ends and the step moved, the daemon starts the agent's next turn on that step at once. The step moved when:

- its count went down during the turn, if it has a count check (see `check.count` below), or
- the agent reported new progress during the turn, if it has no count check. A report that only repeats the last one does not count.

A turn that moved nothing is left to the nudge, as before. A step that is done or blocked goes on as usual. A step whose count is met when the turn ends is marked done right then, and the next step is handed on within a second.

Only turns the daemon itself started on the step count. A `POST /task` call that only names the request's chat does not start a continued turn.

These turns have a daily cap per goal, or per request when it has no goal: 10 turns and $5 by default. At the cap you are told once, and the nudges take over until 00:00 UTC. Every such turn is written to the plan's log as `continued`.

```bash
agentx config set requests.plans.continue.enabled true
# Try it on one plan first: its request id or goal id
agentx config set requests.plans.continue.only '["req-01M672EQ282FFN5VZANBZAJHY2"]'
agentx config set requests.plans.continue.maxTurnsPerDay 10
agentx config set requests.plans.continue.maxCostUsdPerDay 5
```

A plan follows the steps of one request. To work through a list of issues with several agents at once, the lead runs them as a sprint instead: see [Run a sprint in lanes](./sprint-lanes.md).

## Plan before starting

Some work should not start without a plan. By default, that is:

- **Code work**: changing a program, a site or a script.
- **Long work**: anything the agent expects to take more than 30 minutes.

When an agent takes on a request, it must say what kind of work it is, and how long it expects it to take. AgentX keeps both on the request, and shows them on its card and in `agentx requests show <id>`. If the work is code work, or is estimated at more than 30 minutes, the agent is told to plan first: AgentX turns down its "I'm taking this on" until it sends the steps of a plan. This is an instruction to the agent, not a lock: AgentX does not stop the agent from working, it only refuses to record the request as started without a plan.

Other requests are not affected. A quick answer or a short task starts straight away, with no plan.

What is covered:

- Only **recorded requests**: the messages you send yourself, on the channels where open requests are on (`requests.enabled`, see [Open requests](./open-requests.md)).
- Not covered yet: tasks that start from an @mention by someone else, a scheduled job (cron), or another agent (agent-to-agent tasks). These start without the plan check.

The plan shows in the same places as every other plan: on the request's card under **Open requests** on the **Approvals** page, and in `agentx requests show <id>`.

You choose which kinds of work need a plan, and the time limit. See [Change the settings](#change-the-settings).

## See a plan

In the dashboard:

1. **Browser:** open the [Hub](../dashboard/hub.md) and select the request's post.
2. **Browser:** under **Plan**, the post lists its steps, in order, with the agent that has each one and its state: not started, in progress, done (with the proof), blocked (with the reason) or skipped.

![An open post on the Hub with its plan: each step with its agent and state, and how many are done](/screenshots/wall/task.png)

In the terminal:

1. **Terminal:** go to the folder that holds `agentx.json`.
2. **Terminal:** run `agentx requests` to list the open requests and find the id.
3. **Terminal:** run `agentx requests show <id>`. You see the request, then the plan: each step with its owner, kind, state, done check, proof and number of nudges, and `waits until <time>Z` while its agent has paused the nudges. Below that is the plan's log, which records when each step started, every nudge, each approval and each message sent.

## Move a blocked step on

When a step is blocked you get one notice with the reason. You have three ways to move it on:

- **Answer the agent.** Comment on the request's post on the Hub, or write to the agent. When the agent reports the step again, it is no longer blocked.
- **Try again.** **Terminal:** run `agentx requests step <id> <step> --retry`. The daemon gives the step to its agent again, within a minute, and the nudges count from zero. For a message whose card expired, this counts as your yes.
- **Skip it, or say it is done.** **Terminal:** run `agentx requests step <id> <step> --skip` or `--done`. Add `--note "…"` to give the reason or the proof. The plan goes on with the next step.
- **Give it to another agent.** The plan named the wrong agent on a step. **Terminal:** run `agentx requests step <id> <step> --agent <agentId> --note "why"`. An agent can do the same with `agentx_request {action:"step", id, step, reassign:"<agentId>", note}`, if it wrote the plan or the request is its own. A finished step keeps its agent. An active or blocked step goes to the new agent within a minute, and the nudges count from zero. The old agent is told once, and the log shows the change as `reassigned`.

The step number is the one `agentx requests show` prints: 1 is the first step.

## Change the settings

In the dashboard:

1. **Browser:** on the [Hub](../dashboard/hub.md#choose-approvals-and-requests), select **Settings** at the foot of the side menu, then **Approvals**.
2. **Browser:** under **Plans**, set **Follow requests as plans** and **Nudge a stalled step after**. Open **Advanced** for the number of nudges, the minutes of work that need a plan, the step kinds you approve once, the kinds of work an agent must plan before it starts, and the agents that may not open a plan. Each change saves at once.

![Settings, the Requests section: open requests, plans and loop checks, with one Save](/screenshots/wall/settings-requests.png)

In the terminal:

| Command | What it does |
|---|---|
| `agentx requests settings` | Shows the settings, plans included. |
| `agentx requests settings --plans off` | Stops making plans. Plans already made stop moving on. `on` turns them back on. |
| `agentx requests settings --stall-minutes 60` | Minutes without progress before a step's agent is nudged. Default 30. |
| `agentx requests settings --max-nudges 2` | Nudges per step before it counts as blocked and you are told. Default 3. `0` tells you at the first stall. |
| `agentx requests settings --approve-kinds message,deploy` | Step kinds you approve once, when the plan is made. Default `message`. `none` approves nothing up front: a message step is then sent without a card. |
| `agentx requests settings --plans-off-for helper,scout` | Agents that may not make a plan. `none` clears the list. |
| `agentx requests settings --plan-for code,migration` | Kinds of work an agent must plan before it starts. Default `code`. `none` clears the list. |
| `agentx requests settings --plan-over 60` | Work estimated at more than this many minutes needs a plan. Default 30. `0` turns this off. |

The same settings are the `requests.plans` block in `agentx.json`: see [Configuration: automation](../reference/config-automation.md#requests).

## What an agent sends

Agents make a plan with their `agentx_request` tool, when they take the request on. For example:

```json
{
  "action": "accept",
  "work": "code",
  "estimateMinutes": 90,
  "steps": [
    { "name": "Build the fix", "done": "pull request merged" },
    { "name": "Deploy", "agent": "deployer", "kind": "deploy", "done": "version 2.4.1 is live",
      "check": { "url": "https://shop.example.com/version", "contains": "2.4.1" } },
    { "name": "Tell the shop", "kind": "message", "message": "The checkout fix is live.",
      "to": { "channel": "telegram", "chatId": "123456789" } }
  ]
}
```

- `work` is one short word for the kind of work, like `code`, `research` or `writing`. It is needed on an accept without `steps`, unless both plan-before-starting settings are off (`--plan-for none --plan-over 0`) or plans are off on the node or for that agent (`--plans off`, `--plans-off-for`). Without it the agent gets ``accept needs `work` ``.
- `estimateMinutes` is how many minutes the agent expects the work to take. It is optional.
- AgentX keeps `work` and `estimateMinutes` on the request. A later accept without them uses the kept values.
- A later accept can change them. AgentX also keeps the first values the agent gave, so `agentx requests show` and the dashboard card show both, like `Work: research (first declared: code, about 90 minute(s))`.
- When `work` is a kind on your plan-before-starting list, or `estimateMinutes` is over your limit, `steps` are needed. Without them the agent gets `Not started: … needs a plan before it starts`.
- `goal` is optional: the larger aim the request serves, as `{"id": "shop-relaunch", "title": "Relaunch the shop"}`. The plan has the goal of its request, and each step's agent is told its title. See [Group requests under a goal](./open-requests.md#group-requests-under-a-goal).
- `name` and `done` are needed on every step. A message step needs `message` and `to` instead of `done`.
- `agent` is the step's owner. It defaults to the agent that makes the plan.
- `kind` is one short word. The default is `task`. Only `message` changes what happens: the daemon sends it.
- `check` is optional: an `http` or `https` address the daemon reads every minute, and the text it must show.
- `check.count` is optional: a count of open items the daemon reads every 5 minutes, through the GitHub or GitLab connector of the `issue` check. The step is done when the count is at `max` or under. For example, `"check": { "count": { "provider": "github", "project": "acme/app", "what": "issues", "max": 0 } }`. `what` is `issues` (the default), `prs` or `all`, and `max` defaults to `0`. Each new count is written to the plan's log. A lower count is how a continued turn knows the step moved. On GitHub the count comes from its search, which can lag a few minutes behind issues just closed: a step can stay open for a few minutes after the last close.
- `stallMinutes` is optional. It sets this step's own time before a nudge, for a step that is slow by nature.

An agent reports a step with `{"action": "step", "id": "<request id>", "step": 2, "status": "progress" | "done" | "blocked"}`. A `done` report needs `evidence`, and a `blocked` report needs a `note`. Only the step's owner, or the agent that made the plan, can report on a step.

The first link in a step's `evidence` is its proof. The request's own home, or the issue its close check watches, proves nothing, so a `done` whose first link is one of them is refused: put the PR, commit or comment link first. A step that is already done can get a new proof: report `done` again with evidence that starts with the new link. The log shows it as `evidence`.

A `progress` report can also carry `waitUntil`, an ISO time up to 7 days ahead, for a step that waits on something with a known time (a 24-hour soak, a release window). Until that time the step gets no nudges and is not marked blocked, and the nudge count goes back to zero. After it, the usual minutes before a nudge count from `waitUntil`. A later `progress` report without `waitUntil` ends the wait. While the wait lasts, the step's line shows `waits until <time>Z`.

### A run that ends waiting

An agent sometimes ends its run with `State: waiting — devops, until 00:00Z` and reports nothing on the step it owns. The plan check then sees the step as quiet and nudges it, which starts a whole new run only to say it is still waiting. The setting `requests.waitingStep.mode` in `agentx.json` covers this:

| Mode | What happens |
|---|---|
| `"warn"` (default) | One log line, `[waiting-step] … would file step <request>#<step> progress, waits until <time> (warn)`, and one `waiting_step_unfiled` signal. The step is not changed. |
| `"on"` | The step gets a `progress` report with `waitUntil` set to that time, at most 7 days ahead. Its log shows `(waits until <time>)` and no nudge comes before then. |
| `"off"` | Nothing. |

The time is the `until` part of the line: a full ISO time, or a clock time such as `00:00Z`, read as UTC and taken as the next one to come. With no `until`, the last full ISO time in the line counts (`my check is at 2026-11-26T00:00Z`). Nothing is filed when the line has no time or the time is past, when the run is not linked to a request with an active plan step that the agent owns, or when the run already reported on that step.

To check it, set the mode to `"on"`, give an agent a plan step and have it end its run with `State: waiting — devops, until <a time an hour ahead>` and no step report. Run `agentx requests show <id>`. The step's line shows `waits until <time>Z`, and no `nudged` line is added to the log before that time.

## Check it worked

1. **Terminal:** run `agentx requests settings`. It says `Requests on` and `Plans on`.
2. Ask an agent for something of two steps or more: for example, "write the release note, then have the deployer publish it".
3. **Terminal:** run `agentx requests`, then `agentx requests show <id>`. You see a `Plan` with both steps: the first in progress, the second not started.
4. When the agent reports the first step done, run `agentx requests show <id>` again within a minute. The log shows the second step `started` and `dispatched` to its agent.
5. When the last step is done you get one notice, **Plan finished**, and the request is no longer listed.
6. **Terminal:** run `agentx requests settings`. The line `Plan before starting` lists the kinds of work and the time limit, for example `code work; work over 30 minute(s)`.
7. Ask an agent for a small code change. Run `agentx requests show <id>`: the request shows `Work: code` and has a plan, even if the change is quick.

## If something is wrong

- **A step was cut off by a restart of AgentX:** nothing to do. The step stays active and is handed to its agent again within a minute of the restart. See [Work that gets cut off anyway](./restart-safely.md#work-that-gets-cut-off-anyway).

- **The agent says plans are off:** turn them on with `agentx requests settings --plans on`. When the agent's name is in the agents that may not make a plan, remove it with `--plans-off-for none`.
- **`a plan needs 2 or more steps`:** for a single step, the agent takes the request on without a plan.
- **The agent says `Not started: … needs a plan before it starts`:** the work is code work, or longer than your limit. The agent sends its steps and starts. To stop asking for a plan on that kind of work, remove it with `--plan-for` (or `--plan-for none`). To change the time limit, use `--plan-over`.
- **Code work started with no plan:** run `agentx requests show <id>` and read the `Work:` line. If it names another kind, the agent did not call the work code work. If there is no `Work:` line, the task did not come from a recorded request (an @mention, a scheduled job or another agent), which this check does not cover yet. Also check `--plan-for` lists `code`, and that plans are not off for that agent (`--plans-off-for`).
- **The agent says ``accept needs `work` ``:** the agent took the request on without saying what kind of work it is. It accepts again with `work`. To stop asking, turn both settings off: `--plan-for none --plan-over 0`.
- **A message step stays at "not started" after the steps before it are done:** its card is still waiting for you. Answer it in the Approvals inbox. If the card expired, the step is blocked; run `agentx requests step <id> <step> --retry` to send it.
- **The message was not sent and the step is blocked:** the daemon tried three times and the channel refused it. Check the channel is connected (`agentx doctor`), then run `--retry`.
- **Nudges come while the work is simply slow:** the agent can report `progress` to reset the clock. To wait longer for every step, raise `--stall-minutes`. For one step, the agent sets `stallMinutes` on it. When the step waits for a known time, the agent reports `progress` with `waitUntil`.
- **A step with a check is never marked done:** the address did not answer, or did not show the expected text. Open the address in a browser. The agent can still report the step done with its proof.
- **A plan stopped and its request is gone from the list:** someone closed or dropped the request. The plan stops with it, and the log says `closed`.
