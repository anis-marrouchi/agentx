# Let agents follow events

An agent normally only works when someone messages it. With **event subscriptions**, an agent can also hear about what happened on its machine while it was idle. For example, another agent finished a task, a workflow run failed, or a task was handed to another machine. An event is one short record of something that happened. The [events reference](/reference/events) lists them all.

You choose, per agent, which events it follows and how it hears about them.

## How an agent hears about events

Each subscription has a **delivery** mode:

| Delivery | What happens |
|---|---|
| `pull` (default) | Nothing happens on its own. The agent asks when it wants to know, with the `agentx_events` tool. You can ask too, with `agentx events --agent <id>`. |
| `digest` | When the agent starts a **fresh** conversation (not a continued one), a short list of matching events since its last finished task is added to what it reads first. At most 10 events are listed. A continued conversation gets nothing added, so it never grows turn after turn. |
| `notice` | The event is kept and put at the top of the agent's next task, as a short line. No task starts for it, so it costs nothing until the agent works anyway. If no task comes within an hour, the waiting notices go as one task. An event sent as **urgent** starts a task straight away, like `wake`. |
| `wake` | A matching event starts a task for the agent straight away. Use it with care. It is off unless you choose it. |

Every subscription can also be read with `pull`, whatever its delivery.

For events other agents send you, `notice` is usually the right choice: you hear about every one, and only urgent ones cost a task.

A woken agent is protected against loops and floods. Notices follow the same rules, except the hourly limit:

- An agent is never woken by its own events. This covers its own comments on GitHub; see [Follow comments on GitHub](#follow-comments-on-github).
- An agent is never woken by an event that came out of its own work. Events share a `rootId` with the message, schedule or webhook that started them. When an agent has worked on a `rootId`, later events with that `rootId` don't wake it.
- One `rootId` wakes an agent at most once.
- `pr.merged` and `deploy.done` start a task only for an agent that waits on that exact pull request, version or run. For everyone else they are a notice. See [Wait for a merge or a deploy](#wait-for-a-merge-or-a-deploy).
- Each `wake` subscription wakes the agent at most its own `maxPerHour` times in any hour. When every matching subscription has used up its hour, the event is skipped, and the daemon log says `wake skipped for <agent>: rate-limit`.
- A second wake that arrives while the agent is still busy with the first waits for it to finish, then runs as its own task. Wakes are never merged into one task.
- A wake waits up to 25 minutes for the agent to have a free slot. If the agent is still busy after that, the wake is not lost: it is held and tried again, like a wake held by a dispatch limit (next point). The daemon log says `wake of <agent> held: Agent "<agent>" busy — slot wait timed out`.
- A wake can have a **deadline**. A warning such as "restarts in 1 minute" is no use 20 minutes later. The deadline is the event's own expiry time (set with `--expires-in` when it is sent) or the subscription's `maxDelayMin`, whichever comes first. A wake that has not started by its deadline is dropped, and the daemon log says `wake of <agent> expired`. The woken task's message also states the deadline, so the agent skips the event if it starts just too late.
- Events from other machines (the [mesh feed](/reference/events#events-from-other-machines)) wake an agent only when the subscription lists that machine in `nodes`. Pull and digest subscriptions see them either way. Wakes from another machine have tighter limits: `maxPerHour` is 2 unless the subscription sets it, a wake that has not started 60 minutes after the event is dropped unless the event or the subscription sets its own deadline, one machine's events wake agents here at most 20 times an hour in all (more are skipped as `rate-limit`, still readable by pull and digest), and an event that came out of work on this machine never wakes anyone here (`node-root`).
- A wake starts a new conversation, so it counts against the [dispatch limits](/reference/config-agents#session) (`session.maxClaudeCodeDispatchesPerHour` and `session.maxClaudeCodeDispatchesPer5h`) and the plan window. When the plan fills up, a wake counts as `agent` work and waits for people first (see [Decide which work runs first](/help/costs#decide-which-work-runs-first-when-the-plan-fills-up)). When one of them holds the wake, it is not lost: the daemon tries again after 5 minutes, then 10, 20 and every 30 minutes, for about 7 hours. Each hold is logged as `wake of <agent> held: <reason>`. After the last try the log says `dropped after 16 retries`. At most 100 held wakes wait at once.

## The settings

Subscriptions go in `agentx.json`, under `agents.<id>.subscriptions`. It is a list; each entry has these fields:

| Field | Type | Default | What it does |
|---|---|---|---|
| `kinds` | list of text | required | Which events. Each entry is an event `kind`, such as `run`, or a `type`, such as `task:completed`. `*` means every event. |
| `agents` | list of text | — | Only events about these agents. |
| `nodes` | list of text | — | Only events from these machines (their `node.name`). |
| `match` | text | — | Only events whose summary contains this text. Upper and lower case count as the same. |
| `refs` | list of text | — | Only events whose `ref` is one of these, for example `group/project#12`, `owner/repo#12`, a hand-off id or a job id. Compared exactly, ignoring upper and lower case and a trailing `/`. The link of an issue, pull request or merge request works too: it matches the short form. |
| `delivery` | `"pull"` \| `"digest"` \| `"notice"` \| `"wake"` | `"pull"` | How the agent hears about a match (see the table above). |
| `maxPerHour` | number (1–60) | `4` (`2` for events from another machine) | For `wake`, and `notice` on an urgent event: the most times this subscription wakes the agent in an hour. Each subscription counts its own wakes. Plain notices have no limit. |
| `prompt` | text (up to 2,000 characters) | — | For `wake` and `notice`: what the agent should do when this event arrives. It is added after the event, in the woken task's message or the notice. |
| `maxDelayMin` | number (1–1440) | — | For `wake` only: the most minutes after the event that the woken task may start. A wake that is still waiting (for a busy agent, or a dispatch limit) after that is dropped. Without it, a wake can start hours late, except a wake for an event from another machine, which has 60 minutes. |

An agent does not see its own events unless it lists its own id in `agents`.

Events are kept in memory only, up to `events.ringSize` (1,000 by default), and the list starts empty when the daemon restarts. Only events published on the agent's own machine are included.

## Set up a subscription

1. **Editor:** open `agentx.json` in the folder where the daemon runs.
2. **Editor:** under your agent, add a `subscriptions` list. This example makes the agent `helper` follow tasks that `reviewer` finishes, and briefs it on failed workflow runs when it starts fresh:
   ```json
   "agents": {
     "helper": {
       "name": "Helper",
       "workspace": "./workspaces/helper",
       "subscriptions": [
         { "kinds": ["task:completed"], "agents": ["reviewer"] },
         { "kinds": ["run"], "match": "failed", "delivery": "digest" }
       ]
     }
   }
   ```
3. **Editor:** save the file. The daemon reads the change on its own within a few seconds.
4. **Terminal:** run `agentx config check`. It prints `✓ Config valid`.

To wake the agent instead, set `"delivery": "wake"` and, if you like, a lower `maxPerHour`:

```json
{ "kinds": ["task:completed"], "agents": ["reviewer"], "match": "failed", "delivery": "wake", "maxPerHour": 2 }
```

A woken task runs on the `events` channel, in a conversation of its own (`events:<agent-id>`). Its answer stays in that conversation and is not sent anywhere. Ask the agent in its instructions to message someone when an event needs attention.

The loop protection has limits. The daemon remembers which `rootId` values an agent worked on for 24 hours, and at most 2,000 per agent. It only remembers them for agents that had a `wake` subscription when the event happened, and it forgets them when the daemon restarts. Outside those limits, `maxPerHour` is the only thing that stops a loop, so keep it low.

## Send your own named events

Besides the built-in events, any script or agent can send a **named event**, such as `render:ready` or `build:done`. Agents that follow that name hear about it like any other event. With `wake`, they start working on their own, without anyone sending them a message.

A name is 1 to 64 letters, digits or `:` `.` `_` `-`, and starts with a letter or a digit. The event's `kind` is `custom` and its `type` is the name.

1. **Editor:** in `agentx.json`, give the agent that should react a subscription to the name, with `wake` and a `prompt`:
   ```json
   "subscriptions": [
     { "kinds": ["render:ready"], "delivery": "wake", "maxPerHour": 6, "prompt": "Check the new batch and upload it." }
   ]
   ```
2. **Editor:** save the file.
3. **Terminal:** where the work finishes (the end of a script, for example), run:
   ```bash
   agentx events emit render:ready --summary "batch 3 done" --ref renders/batch-3
   ```
   It prints `✓ Emitted render:ready on <machine>`.

An agent sends one with the `agentx_emit` tool (`name`, and optionally `summary` and `ref`). When an agent runs `agentx events emit` itself, or calls the tool, the event is recorded as that agent's. It also carries the `rootId` of the agent's task, so the loop protection above still applies: the event never wakes the agent whose work led to it.

| Option | What it does |
|---|---|
| `--summary <text>` | One short line on what happened. Without it, the summary is the name. |
| `--ref <ref>` | Where to find the details: an issue, a file path, a run ID. |
| `--by <name>` | Who sent it. An agent ID is recorded as that agent. Any other name goes in front of the summary. Inside an agent's task, the default is that agent. |
| `--expires-in <duration>` | How long the event stays worth acting on, for example `90s`, `5m` or `2h` (at most 7 days). A woken task that has not started by then is dropped. The `agentx_emit` tool takes the same value as `expiresIn`. |
| `--urgent` | The agents that follow it must act now: a `notice` subscription starts a task instead of keeping a notice. It still counts against the subscription's `maxPerHour`; over that, the event is kept as a notice. It does not change who `pr.merged` and `deploy.done` wake. The `agentx_emit` tool takes `urgent: true`. |
| `--node <url>`, `--token <token>` | Send it to another machine's daemon. That needs its mesh token. |

The woken task's message gives the event's name, summary, `ref` and who sent it, followed by the subscription's `prompt`. A notice gives the same line, with the `prompt` after it.

### Standard names

Use these names so the agent that sends and the agents that follow agree without asking:

| Name | Send it when |
|---|---|
| `pr.ready` | a pull or merge request is ready for review (`ref`: its link) |
| `pr.merge_ready` | a pull request is Ready and its review passed on its head commit. The daemon sends it itself; see [Merge-ready cue](../jobs/merge-policy.md#merge-ready-cue) (`ref`: its link) |
| `pr.merged` | a pull or merge request was merged (`ref`: its link, or `owner/repo#12`). The daemon also sends it itself when the GitHub or GitLab webhook reports the merge |
| `deploy.done` | a deploy or release finished (`ref`: the version or run) |
| `job.done` | a job others wait for is done (`ref`: its issue or request) |
| `job.blocked` | a job is stuck and needs someone (`ref`: its issue or request) |
| `article.posted` | an article or post went live (`ref`: its link) |

Any other name still works, except the names only the daemon sends, such as `machine.disk_low` or `handoff.answered`. See [The event log](/reference/events#the-event-log).

To wake an agent on another machine, list the sending machine in that agent's subscription: `"nodes": ["<machine name>"]`.

## Listeners an agent adds itself

An agent can add its own standing listeners with the `agentx_listen` tool, without a change to `agentx.json`. They have the same fields and the same limits as a subscription, and are kept in the `listeners` table of the node's database, so they last through a restart.

- `agentx_listen` `list` shows the agent's listeners and its newest wakes. Subscriptions from `agentx.json` are listed too, as `locked`: only `agentx.json` changes them.
- `add` takes `kinds` and the other fields above, plus `why` and, optionally, `number` (the tracked number that shows the listener is still useful). `delivery` is `wake` when it is not given. A `wake` listener on every event (`*`) needs `refs` or `agents`. An agent may add 20 listeners.
- `remove`, `pause` and `resume` take the listener's `id`.

**A waiting job needs no listener.** When a run declares its job `waiting`, the job is woken by what it waits for, as soon as it happens:

- the answer to a hand-off it sent, when the answer is not delivered to its chat (a delivered answer starts the run already);
- one of its child jobs ending: done, blocked, stalled or dropped;
- a person's note or label on its home issue or merge request on GitLab, or a person's comment or review on its home issue or pull request on GitHub (not AgentX's own);
- any event whose `ref` the waiter names, for example `waiting on DevOps (dlg-mxhf7p06)`. The `ref` must have at least 6 characters.

The job moves to `continue`, and that move starts its run in the job's own chat within seconds, under the job's limits on wakes and cost. Its check time stays the backup. Turn this off with `"events": { "jobListeners": false }`.

**A job with more to do and nothing to wait for does not wait for a clock.** When a run ends its job as `continue` and names no time, the move itself (the `job.state` event) starts the next run. The hourly batch still applies: an agent that had a batched job wake in the last hour gets this one with its next batch. A `continue` that names a time sleeps until then. With `"events": { "jobResume": false }`, a `continue` with no time is looked at after one hour, and due wakes start at the daemon's check, once a minute.

Every wake, from a subscription, a listener or a waiting job, is also written to the `wake_log` table (kept 30 days), with the listener that took it.

### Follow comments on GitHub

When GitHub sends its webhooks (messages about what happens in a repository) to your machine, each new comment and review becomes an event:

| Event | When |
|---|---|
| `issue.commented` | someone comments on an issue |
| `pr.commented` | someone comments on a pull request |
| `pr.reviewed` | someone submits a review. Its line comments come with it, as one event |

The `ref` is always `owner/repo#12`. The summary says who wrote it and, for a review, the verdict: `pr.reviewed owner/repo#12 by octocat: approved`. The text of the comment is never in it. Edited and deleted comments are not events.

1. **Browser:** in the repository on GitHub, open **Settings → Webhooks** and edit the webhook that points to AgentX.
2. **Browser:** under **Let me select individual events**, select **Issue comments**, **Pull request reviews** and **Pull request review comments**, then save.
3. Ask the agent to follow the pull request. It calls `agentx_listen` like this:

```json
{ "action": "add", "kinds": ["pr.commented", "pr.reviewed"], "refs": ["owner/repo#12"], "why": "answer the review of my pull request" }
```

To hear only about approvals, add `"match": "approved"`.

**An agent's own comment never wakes it.** AgentX knows who wrote a comment in this order:

- A comment that AgentX posted, or that an agent posted with its own `gh` or `glab` command, is that agent's. AgentX keeps the comment's id. That agent is not woken; the others are.
- A comment with the hidden line `<!-- agentx:<agent id> -->` is from the agent it names, when that agent was running at that time. That agent is not woken; the others are.
- A comment from an account AgentX posts with, without that line, could be from an agent or from a person who shares the account. An agent that was running when the comment was written is not woken by it. The others are.
- A comment from any other account is a person's, and wakes every agent that follows it.

So when you share your GitHub account with your agents, your own comment does not wake an agent that is busy at that moment. Give the agents an account of their own and every comment of yours counts. A script that an agent leaves running, and that comments after the agent's task has ended, must add the hidden line itself.

Two agents that follow the same pull request and answer each other's comments wake each other. `maxPerHour` limits how often.

### Wait for a merge or a deploy

Many agents may follow `pr.merged` and `deploy.done`, but usually only one of them is waiting for a given merge or deploy. So these two events start a task only for the agent that waits on that exact `ref`. Everyone else who follows them gets a notice, also when their subscription says `wake` and also when the event is sent as urgent. As with every notice, if no task comes within an hour, the waiting notices go as one task.

An agent waits on the exact `ref` in one of two ways:

- Its job is `waiting` and names it, for example `waiting on the merge of owner/repo#12` or `waiting on the deploy of v1.4.0`.
- It has a listener or subscription with the `ref` in `refs`:

```json
{ "action": "add", "kinds": ["pr.merged"], "refs": ["owner/repo#12"], "why": "start the release notes when it is merged" }
```

For a pull or merge request, the link and the short form (`owner/repo#12`, or `group/project!3` on GitLab) count as the same. Any other `ref` must match in full: `v1.4.0` is not `v1.4.0-rc1`.

**Who sends them.** AgentX sends `pr.merged` itself when a GitHub or GitLab webhook tells this machine about the merge. On GitHub, the webhook needs the **Pull requests** event; on GitLab, **Merge request events**. An agent or a script may send it as well: the same merge reaches a listener once. AgentX does not know how you deploy, so your deploy script or the agent that deploys sends `deploy.done` when it has finished:

1. **Terminal:** at the end of the deploy, run `agentx events emit deploy.done --ref v1.4.0 --summary "v1.4.0 is live"`.

Use the same `ref` that the waiting agent named. The agent that sends the event is not woken by it.

## See wakes and replies on the Hub

**Browser:** open the Hub and select **Events**. Each named event shows the agents it woke on every machine: whether the task ran, how long it waited for a free slot, whether it was held, timed out or skipped, and why. Events the woken agents sent back are listed under it. See [See events and who answered them](../dashboard/hub.md#see-events-and-who-answered-them).

An event an agent sends from a task that a wake started records the event that woke it (its `parentId`), so the Hub files it as a reply.

## Read events yourself

1. **Terminal:** run `agentx events --agent helper`. You see the events that match `helper`'s subscriptions, oldest first, with each event's ID.
2. **Terminal:** to see only newer ones, copy the command printed on the last line, for example `agentx events --agent helper --since <event-id>`, and run it.
3. **Terminal:** run the command printed on the last line again until it says `no events`. With `--since`, each run shows the oldest events after that ID, so you see every event once, in order.

Without `--agent`, `agentx events` lists the recent events of the whole machine. All flags are in the [CLI reference](/reference/cli-commands#events-advanced).

Without `--since`, you get the newest events only.

The agent reads the same list with the `agentx_events` tool. Each answer ends with `next: <event-id>`, which the agent passes back as `since` to read the next events.

Anyone on the daemon's own machine can read any agent's list, just as they can read `/events/recent`. The lists hold short summaries only, never messages or answers. From another machine, a mesh token is needed.

## Check it worked

1. **Terminal:** send the followed agent a task, for example `agentx daemon send reviewer "Reply with a short hello"`.
2. **Terminal:** when it has answered, run `agentx events --agent helper`. You see a `task:completed reviewer@<machine>` line.
3. For a `wake` subscription, **Terminal:** run `agentx daemon logs`. You see `waking helper`, followed by a task for `helper` on the `events` channel.
4. For a named event, **Terminal:** run `agentx events emit test:ping --summary "hello"`, then `agentx events --kind custom`. You see a `test:ping` line.
5. For a `wake` subscription, **Browser:** open the Hub and select **Events**. The event's card lists the woken agent with **ran**.
6. For GitHub comments, **Browser:** comment on an issue from a personal account. **Terminal:** run `agentx events --kind fact`. Within a few seconds you see an `issue.commented` line with the issue's `owner/repo#12`.
7. For a merge or a deploy, **Terminal:** run `agentx events emit deploy.done --ref test-1.0.0`. An agent with a listener on `test-1.0.0` starts a task: `agentx daemon logs` says `waking <agent>`. For an agent that follows `deploy.done` without that `ref`, it says `notice kept for <agent>`.

## If something is wrong

- **`agentx events --agent helper` says the agent has no subscriptions:** the daemon hasn't read the change yet, or the list is under the wrong agent. Check the spelling of the agent id, then run `agentx daemon restart`.
- **No events show up:** the event list is in memory only and starts empty after a restart. Events from other machines are only included when the mesh feed is on. Check `kinds`: use a `type` such as `task:completed` or a `kind` such as `agent`, as listed in the [events reference](/reference/events#kinds-and-types).
- **`config check` names a field under `subscriptions`:** a value is wrong, for example an unknown `delivery` or an empty `kinds` list. Compare it with the settings table above.
- **The agent isn't woken by another machine's events:** add that machine's `node.name` to the subscription's `nodes`.
- **The agent isn't woken:** look in `agentx daemon logs` for `wake skipped for <agent>`. The reason follows: `rate-limit` (raise `maxPerHour` or wait), `maybe-own` (a comment from an account AgentX posts with, written while the agent was running, so it may be its own; see [Follow comments on GitHub](#follow-comments-on-github)), `own-root` (the event came from the agent's own work), `node-root` (an event from another machine that came out of work on this machine) or `duplicate-root` (it already had this event: the same `rootId`, or the same merge reported twice).
- **An agent with a `wake` subscription to `pr.merged` or `deploy.done` only gets a notice:** the subscription does not name the event's `ref`. Add it to `refs`, or let the agent's job wait on it. Run `agentx events --kind custom` and `agentx events --kind fact` to see the `ref` that was sent.
- **A merge gives no `pr.merged` event:** the webhook does not send pull request or merge request events, or it does not reach this machine. Check it as in the next point.
- **A GitHub comment gives no event:** the webhook does not send it, or it does not reach this machine. In the repository on GitHub, open **Settings → Webhooks**, select the webhook and check its events and **Recent Deliveries**.
- **`agentx events emit` says `"…" is a name only the daemon sends`:** the name is reserved, so that an agent waiting on it can trust it. Use another one; the list is in [The event log](/reference/events#the-event-log).
- **`agentx events emit` says `name must be 1-64 letters…`:** use only letters, digits and `:` `.` `_` `-`, and start with a letter or a digit.
- **The log says `wake of <agent> held`:** a dispatch limit or the plan window is holding new conversations, or every slot of the agent stayed busy (`slot wait timed out`). The daemon tries again on its own. To let it through sooner, raise the limit named in the reason, or the agent's `maxConcurrent`.
- **The log says `wake of <agent> expired` or `wake skipped for <agent>: expired`:** the wake did not start before its deadline (the event's `--expires-in` or the subscription's `maxDelayMin`), so it was dropped on purpose. If the agent should still have reacted, give the event a longer expiry or raise `maxDelayMin`.
- **A fresh conversation shows no digest:** only events since the agent's last finished task are listed, and only for `digest` subscriptions. A continued conversation never gets one. The agent can call `agentx_events` instead.
- **The same events show up in the digest again:** the digest counts from the agent's last task that returned an answer or an error. A task that was cancelled, timed out or was cut off by a restart does not count, so the events after it are listed again in the next fresh conversation.
- **`agentx_events` answers `Unauthorized: mesh token required`:** the tool reached the daemon through an address other than this machine's own. It uses `AGENTX_DAEMON_URL` when set, and otherwise the address in `node.bind`. The call carries a token only when one is set: `AGENTX_TOKEN`, `MESH_TOKEN` or `dashboard.token`. Set `AGENTX_TOKEN` to the node's `MESH_TOKEN`, or set `AGENTX_DAEMON_URL` to `http://127.0.0.1:<port>` for the agent, or use a `node.bind` of the form `0.0.0.0:<port>`.
- **`agentx events` returns `401`:** the command reached a daemon on another machine. Pass `--token <mesh-token>`.
