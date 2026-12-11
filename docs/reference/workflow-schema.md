# Workflow schema

A V2 workflow is a directed graph stored as JSON or YAML under `.agentx/workflows/`. The editor's canvas displays the same definition. Use `agentx workflow validate <file>` before importing a hand-written file.

| Term | Meaning |
|---|---|
| Workflow | The named automation definition |
| Node | One unit of work, such as a trigger, an agent call, or an output action |
| Edge | A connection from one node ID to another; a branch can choose a named output port |
| Run | One execution of a workflow |
| Pause / resume | Stops and later continues a run where supported |

## Required structure

| Field | Meaning |
|---|---|
| `id` | Stable lowercase ID using letters, digits, hyphens or underscores |
| `version` | `2` |
| `title` | Human-readable title |
| `nodes` | Nonempty array of `{ id, type, config }` objects |
| `edges` | Connections such as `{ "from": "start", "to": "report" }` |
| `state` | Dispatch control: `active`, `disabled`, or `quarantined` |
| `status` | Review metadata: `draft`, `review`, `active`, or `deprecated` |

Optional fields for [follow-up workflows](../jobs/follow-up-workflows.md):

| Field | Default | Meaning |
|---|---|---|
| `autoStart` | `false` | An agent that picks this workflow for a request starts it without telling you first. |
| `approval` | the `workflows.followUp.approval` setting | When you approve `person.message` steps: `start` (all at once, when a run starts) or `step` (each before it is sent). |
| `followUp` | — | `{ stallMinutes, maxNudges }`: nudge timing for this workflow's agent steps, over the `workflows.followUp` settings. `stallMinutes` is at most 10080; `maxNudges` is 0 to 20. |

**`state` controls execution.** A workflow marked `status: "draft"` can still run if its `state` is active. Use `state: "disabled"` for a proposal that must not fire yet. A quarantined workflow is held because of a detected conflict; investigate that conflict before reactivating it.

## A small example

Download [demo-report.json](/examples/demo-report.json). It contains three nodes: `trigger.manual`, `agent`, and `end`. The agent node uses `config.agentId: "cx"` and a fixed report prompt. Replace `cx` with your registered agent before using it outside the demo.

```sh
agentx workflow validate demo-report.json
agentx workflow add demo-report.json
```

The example is deliberately disabled. After reviewing it, set `state` to `active`, import the updated file, and test it:

```sh
agentx workflow run demo-report --watch
agentx workflow runs demo-report
```

`agentx workflow run <id>` starts only the workflow you name. It stops with an error, and starts nothing, when the workflow is disabled or quarantined, or when the `entityId` or `chatId` in the input already has a run of another workflow that has not finished.

The daemon must have `workflows.enabled: true`. These commands use `http://127.0.0.1:18800` by default; pass `--daemon <url>` when working against another endpoint where that option is available.

## Inputs and error handling

Node configuration can reference earlier outputs with templates such as <code v-pre>{{trigger.payload.text}}</code>. A manual run can supply JSON using `--input '{"text":"Prepare a summary"}'`. Each node may declare `retry: { maxAttempts, backoffMs }`; retrying an external write can repeat its side effect, so use it only when the action can safely be repeated.

Run files and the run API show a run's context, so AgentX removes credentials from it. A string field whose name ends in `token`, `secret`, `password`, `passwd`, `apikey` or `authorization` is dropped from trigger payloads and node outputs, and a template that reads one renders empty. Pass a credential to a step through `envAllow` and <code v-pre>{{env.NAME}}</code> instead.

An `agent` node needs a registered `agentId`. It can also set `timeoutMinutes`. When set, AgentX stops the step once that many minutes have passed and frees the agent's slot, and the step fails with "timed out after …s". Leave it empty for no limit. Give agent work room: a review or a code change can take 20 minutes or more. See [time limits and cancel](/reference/config#time-limits-and-cancel). It can also set `home`, the issue or merge request the step works on (`group/project#12`, `group/project!12`, a link, or a template such as <code v-pre>{{inputs.home}}</code>): the step then waits while another run of the same agent works on that home, and is refused with `home_busy` if it is still held after 25 minutes (see [one run per agent and issue](/jobs/ask-another-agent#one-run-per-agent-and-issue-home-lease)). A home that renders empty means none; a bare `#12` or `!12` fails the step. An `action.run` node fails the run when its action fails (a shell command that exits with a code other than 0, for example). Set `onError: "continue"` on it to go on instead: the step ends with `ok` set to `false` and the action's output, so a `branch` on <code v-pre>{{step.ok}}</code> can send the failure to the step that reports it. See [a deploy that rolls back](#a-deploy-that-rolls-back). An `action.send` node needs a live channel and destination. `branch` uses named ports to choose an edge; `checkpoint` pauses for review. Node configuration is validated by the corresponding handler, so passing the top-level file validator alone does not prove that credentials or destinations work.

### When AgentX stops before a signal arrives

A run paused on `signal.wait` gets its signal even if AgentX stopped right after the signal was sent. Each signal is written to [the event log](/reference/events) first. When AgentX starts again, a waiting run takes the oldest logged signal that matches it and was sent after its wait began.

The logged copy has no fields named like a password or token. A run resumed this way does not see them, and a `match` on one of them waits for the next signal. A run that was already waiting before this version only takes new signals.

### When an agent step waits for room

An agent step goes through the machine's queue like any other run, so it can wait before it starts, for example when the disk is nearly full. Four settings on the `agent` node keep that wait short and visible:

- `priority: "critical"`: a person is waiting for this step, such as the answer to a chat message. It starts ahead of normal work and is not held by high swap or load. Low disk, low memory and the session limit still hold it. `critical` is the only value; leave it out for normal work.
- `queueTimeoutMinutes`: how long the step may wait to start. It defaults to `timeoutMinutes`, so a 15-minute step no longer waits an hour. When it runs out, the step fails with the kind `queue_timeout`. A step that started in time is not cut by it.
- `heldNoticeMinutes`: after this many minutes held (default 10, `0` = never), the run logs it and the workflow's `ownerAgent` gets one notice: which step, what holds it and its place in the queue. When the `ownerAgent` is the held step's own agent, that notice would wait behind the held run, so the owner is told on their channel instead.
- `onError: "continue"`: a failed turn does not fail the run. The step ends with `reply` empty and `error` and `errorKind` set, and the next step routes it. A `branch` that sends an empty reply to your failure step catches a `queue_timeout` this way.

```json
{ "id": "answer", "type": "agent", "config": {
  "agentId": "pm-agent", "prompt": "…", "timeoutMinutes": 15,
  "priority": "critical", "onError": "continue" } }
```

## Node types

| Type | What it does |
|---|---|
| `trigger.manual`, `trigger.channel`, `trigger.cron`, `trigger.hook`, `trigger.form`, `trigger.poll` | Starts a run: by hand, from a channel message, on a schedule, on an `on:*` event, from a form, or for each new item a command prints |
| `agent` | Runs an agent with a prompt and passes its answer on |
| `classify` | Picks one label with a confidence; the port named after the label fires, or `unsure` |
| `transform` | Picks or reshapes values from earlier steps |
| `branch` | Chooses an outgoing port; edges match it with `fromPort` |
| `rule` | Checks a declared rule and can stop the run early |
| `gateway.parallel` | Waits for parallel branches to join |
| `action.send`, `action.react`, `action.editMessage` | Sends a message, reacts to one, or edits one, through a channel |
| `action.createIssue`, `action.setLabel`, `action.readLabel`, `action.logTime` | Creates an issue (GitLab or GitHub), or changes labels, reads labels or logs time on a GitLab issue or merge request |
| `action.callHTTP` | Makes an outgoing HTTP request |
| `action.run`, `action.builtin` | Runs a registered action, or a built-in one, by name |
| `signal.emit`, `signal.wait` | Publishes a signal, or pauses until one arrives |
| `timer.boundary` | Pauses until a timer runs out |
| `owner.notify`, `owner.ask` | Tells you something, or asks you on a decision card |
| `person.message`, `person.wait` | Sends a message to a person after your approval, or waits for a person's reply |
| `subProcess` | Starts another workflow and waits for its run to end, see [Run another workflow](#run-another-workflow) |
| `checkpoint` | Pauses for review until a resume event arrives |
| `end` | Closes the run with the given status |

Each type's config is checked by its handler in `src/workflows/nodes/`.

While an `action.run` step runs, its action gets a proof that it acts for the run's agent (the agent that started the run, or else `ownerAgent`): the environment variable `AGENTX_STEP_PROOF` for a shell action, `{{agentx_step_proof}}` in a header for an http action. The proof is not in the run's context, output or log, and it ends with the step. If the action prints the proof, or the address it calls sends it back, the text `[step proof hidden]` is saved in its place. Its one use is closing that agent's own card ([Approvals](../dashboard/approvals.md#when-you-answer-in-chat-instead)). In a shell command, read it from the environment inside the script: `$AGENTX_STEP_PROOF` written in the command text is filled in from the daemon's environment before the command runs, so it comes out empty there. An http action gets the proof only when its url is on this machine's loopback address (`127.0.0.1`, `localhost` or `::1`), and it does not follow redirects then. Cancelling the run ends the proof at once.

One limit to know: while a shell step runs, another program running under the same operating system user account as AgentX can read the step's environment, and so the proof. AgentX does not hide it from that account, because a program running under it can already read AgentX's own files. The proof stays narrow all the same: it closes that one agent's own cards, on this machine, until the step ends. Run AgentX under a user account that only it uses.

A run started by a webhook, a poll, a schedule or by hand has no starting agent, so its `action.run` steps act for `ownerAgent`. If such a workflow takes a card id from the trigger's payload, whoever can send that trigger chooses which of that agent's cards the step closes. Take the card id from the workflow's own steps, not from the payload.

A `timer.boundary` wait is kept on disk, so it still fires after the daemon restarts. If its due time passed while the daemon was off, the run moves on within a second of startup. As a safety net, the daemon also checks every minute, and once at startup, for runs that are still waiting on a timer more than two seconds after it was due. It moves those runs on and notes `timer-recovered` on the step's history and in the daemon log.

### Wake a timer early

A `timer.boundary` can end early when someone writes on the work it waits for:

```json
{ "id": "wait_review", "type": "timer.boundary",
  "config": { "after": "PT30M",
              "wake": { "on": ["note", "label"], "refs": "{{check.watch}}", "self": "{{check.wroteLabels}}", "minGapSec": 60 } } }
```

- `refs` lists GitLab issues (`group/project#12`) and merge requests (`group/project!3`), comma-separated or as a list. It is rendered each time the run pauses here, so refs an earlier step found later join on the next pause.
- A new note, or a label change, on one of them moves the pending timer to now. The timer itself is kept, so nothing changes when no event comes.
- Within `minGapSec` of the last wake (default 60), the timer moves to the end of that gap instead: many notes give one tick now and one more at most.
- A note edit, an AgentX status note, or a note carrying `<!-- agentx:no-wake -->` posted from an account AgentX posts with does not wake.
- Labels cannot carry that mark. A step that sets labels itself lists them in `self` (`"group/project#12 +Doing, group/project#12 -To Do"`, rendered like `refs`). When a label change from an account AgentX posts with is exactly a recorded one, it is the run's own write and does not wake (`result=self`); each record is used once. Any other label change wakes, even from the same bot account.
- The node that receives the GitLab webhook passes the wake to its mesh peers, so the run may live on another node. Upgrade the nodes holding the runs first: an older node answers the wake with 400 and its timers run as before.
- Each wake logs `wake run=<id> node=<node> event=<note|label>:<ref> result=woke|debounced|self|stale`, or `result=no-run` when no run watches the ref.

## Run another workflow

A `subProcess` step starts a run of another workflow (the child) and pauses its own run (the parent) until the child's run ends.

```json
{ "id": "call", "type": "subProcess",
  "config": { "workflowId": "nightly-report",
              "inputMap": { "trigger": { "day": "{{trigger.day}}" } },
              "timeoutMin": 30 } }
```

| Key | Default | Meaning |
|---|---|---|
| `workflowId` | required | The id of the workflow to run |
| `inputMap` | none | Values handed to the child. Each top-level key is a step id in the child, usually its trigger; `"*"` hands over everything the parent has |
| `timeoutMin` | none | The most minutes the parent waits. Leave it out to wait until the child's run ends |

The step leaves on one of two ports:

| Port | When | Edge |
|---|---|---|
| `done` | The child's run completed | An edge without `fromPort` |
| `error` | The child's run failed or was canceled, or `timeoutMin` passed first | An edge with `"fromPort": "error"` |

```json
{ "from": "call", "to": "next_step" },
{ "from": "call", "fromPort": "error", "to": "tell_owner" }
```

- **A child's failure reaches the parent.** When a step in the child fails after its retries, the child's run fails and the parent moves on at once by the `error` port. The same happens when the child's run is canceled, or ends on an `end` step whose status is `failed` or `canceled`.
- **No `error` edge.** The parent's run fails at the `subProcess` step, and the step's note says which child step failed and why. It does not stay paused.
- **Timeout.** When `timeoutMin` passes, the parent leaves by the `error` port and the child's run is canceled. The timer is kept on disk, so it still fires after a daemon restart.
- **Output.** Later steps read <code v-pre>{{call.status}}</code> (`completed`, `failed`, `canceled` or `timedOut`), <code v-pre>{{call.error}}</code> (why the child did not complete), <code v-pre>{{call.childRunId}}</code>, and <code v-pre>{{call.output}}</code> (the output of the child's last successful step), for a step with id `call`.
- **A child with no `end` step.** A child's run that runs out of steps counts as completed.

## Follow-up steps

These steps let a workflow work with you and with other people. How they are used: [Let a workflow follow a request](../jobs/follow-up-workflows.md).

| Type | Config | Ports |
|---|---|---|
| `owner.notify` | `text` (required) | — |
| `owner.ask` | `ask` (required), `recommend`, `draft`, `choices`, `expires`, `title`, `context` | `yes`, `no`, `expired` |
| `person.message` | `channel`, `chatId`, `text` (required), `to` (the person's name, shown on the card), `accountId` | `sent`, `declined` |
| `person.wait` | `reminds` (a `person.message` step id) or `channel` and `chatId`; `from`, `timeout` (default one day), `remindAfter`, `maxReminders` (default 1 with `remindAfter`), `accountId` | `reply`, `timeout` |

- **Ports.** The first port listed is the main one: an edge without `fromPort` leaves on it. A step that ends on another port with no edge for it stops the run, and the owner's summary says why.
- **Durations.** `timeout` and `remindAfter` take minutes as a number, `"30m"`, `"4h"`, `"2d"`, or ISO `"PT4H"`, `"P2D"`.
- **Approval.** A `person.message` is never sent without the owner's yes: on its own card, where the owner can edit the text, or on the run's start card when the workflow's `approval` is `start`. The start card covers only messages whose chat and text use nothing but the run's inputs (the values of its `start` step); any other message, or one that reads differently when its turn comes, gets its own card. Cards always show the real channel and chat id, whatever `to` says.
- **Replies.** A `person.wait` step takes the next message in its chat, on its channel; that message is not routed to an agent. Its output has `text`, `from`, `fromName`, `media`, `channel`, `chatId` and `at`, so later steps read <code v-pre>{{reply.text}}</code> for a step with id `reply`.
- **Reminders.** With `reminds`, a reminder repeats the approved text of that step to the person, starting `Reminder: `. Without it, the reminder goes to the owner.

**Supervised agent steps.** In a followed run (started with `--follow`, or by an agent), an `agent` step's prompt asks the agent to end with `RESULT: done` and the proof, or `RESULT: blocked` and a reason (`failed` counts as blocked; `approved`, `skipped`, `ok` and `completed` count as done). A step with neither waits; after `stallMinutes` the agent gets a nudge, and after `maxNudges` nudges the step is blocked and the owner is told once. An agent step's config can set:

| Key | Meaning |
|---|---|
| `supervise` | `false` turns supervision off for this step in a followed run; `true` turns it on in a run that is not followed. |
| `stallMinutes`, `maxNudges` | Override the workflow's and the node's values for this step. |

## Event trigger filters

A `trigger.hook` node subscribes to an `on:*` event, such as `on:gitlab-mr` or `on:github-pr`. Its `config.filter` narrows which events start a run. Events that don't match are dropped before any agent is woken.

| Filter | Events | Fires only when |
|---|---|---|
| `topic` | `on:n8n` | The topic in `/webhook/n8n/<topic>` is listed |
| `phase` | `on:situation` | The talk's new phase is listed: `during`, `ending`, `ended` or `cleared` (see [Stop goodbye loops](/jobs/stop-goodbye-loops#closing-steps-after-a-talk-ends)) |
| `action` | GitLab issue and MR events | The action, such as `open`, is listed |
| `mentions` | `on:gitlab-note` | The comment @-mentions a listed username |
| `noteableType` | `on:gitlab-note` | The comment is on a listed type: `merge_request` or `issue` |
| `assigneesAdded`, `reviewersAdded`, `labelsAdded` | GitLab issue and MR events | The update added a listed assignee, reviewer, or label |
| `skipSelfAuthored` | Events with an author | The author is not one of this workflow's own agents (off by default) |
| `ignoreAuthors` | Events with an author | The author is not in the list. Leading `@` and letter case are ignored |
| `maxFiresPerTarget` | Issue, MR, PR, and note events | This workflow has fired fewer than `count` times for the same issue, MR, or PR within `windowMinutes` (default 60) |

**Loop guard.** With `skipSelfAuthored: true`, a workflow skips events written by the bot identity of any agent it runs, so a routine's own comment or label change cannot restart it. It is off by default, because label-driven lifecycle workflows react to their own agent's transitions on purpose. To find that identity, AgentX checks the GitLab adapter's username-to-agent map, the signature on AgentX comments, and each agent's `gitlabUsernames` or `githubUsernames` in `agentMappings`. If the identity can't be resolved, the daemon logs this once and only `ignoreAuthors` applies. On GitLab issue and MR events the identity comes only from the username map. When all agents share one GitLab token, they post as one user, which maps to a single agent, so a workflow run by a different agent won't see those events as self-authored. Comments avoid this because AgentX reads the signature on each comment.

This check can't catch two routines that trigger each other, such as a generator and a critic. Neither one sees its own identity. Use `maxFiresPerTarget` for that case:

```json
{ "event": "on:gitlab-note",
  "filter": { "noteableType": ["merge_request"], "ignoreAuthors": ["ci-bot"],
              "maxFiresPerTarget": { "count": 3, "windowMinutes": 60 } } }
```

A note and an update on the same MR count toward the same limit. Every loop-guard skip still claims the event, unless the trigger sets `passthrough`. That way the adapter's fallback (the project's default agent, or the legacy @-mention path) doesn't wake the agent instead. Every skip is logged as `[workflows] <id> skipping <event> (<reason>)`. The counters are held in memory, so a daemon restart resets them.

## Poll trigger

A `trigger.poll` node runs a registered action on an interval and starts one run for each new item it prints. Use it when the source can't call AgentX, such as a local store or an API with no webhook.

```yaml
- id: trigger
  type: trigger.poll
  config:
    actionId: wacli-new-messages
    everySeconds: 60
    key: msgId
    filter:
      - { kind: matches, params: { path: text, regex: "^\\s*@[Hh]akim\\b" } }
      - { kind: equals, params: { path: fromMe, value: false } }
```

| Key | Default | Meaning |
|---|---|---|
| `actionId` | required | A registered action in `.agentx/actions/`. It takes no inputs and prints one JSON object per line |
| `everySeconds` | `60` | Seconds between polls, from 5 to 86400. The next poll is timed from the end of the last one |
| `key` | `id` | The field that identifies an item. A dotted path such as `message.id` works |
| `filter` | none | Conditions of the same kinds as `branch` (`equals`, `contains`, `matches`, `exists`), with paths relative to the item. All must match |
| `maxPerPoll` | `20` | The most runs one poll starts. The rest wait for the next poll |

The item becomes the trigger payload, so later steps read its fields as <code v-pre>{{trigger.msgId}}</code> or <code v-pre>{{trigger.text}}</code>. Item fields come from outside AgentX; treat them as untrusted in later steps.

AgentX keeps the seen keys in `<workflows dir>/_poll/<workflow id>.json`, so they survive a restart, and the action needs no state of its own: it can list the latest items each time. The rules:

- The first poll only records what is already there. It starts no runs. The same happens after you change `actionId` or `key`.
- A key is recorded before its run starts, so an item starts at most one run, even if the daemon stops mid-poll.
- An item the filter rejects is recorded too. Loosening the filter later does not replay old items.
- A poll with nothing new starts nothing and leaves no run record.
- If the action fails, times out, or prints more than 32 KB, the poll is logged as `[workflows] <id> poll failed` and tried again at the next interval. It never starts a run. A failure that repeats with the same error is logged once, until a poll succeeds.
- The action must exit non-zero when its source fails. An action that prints nothing and exits 0 on the first poll records an empty baseline, and the next good poll starts a run for every item it lists. In a shell pipe the exit code is the last command's, so check the source first: `out=$(my-source) || exit 1; printf '%s\n' "$out" | jq -c '.[]'`.
- Only an `active` workflow polls. The daemon re-reads the workflow files every 30 seconds and on `POST /reload`, so a saved, enabled or disabled workflow needs no restart.

`examples/workflows/wacli-mention.yaml` and `examples/actions/wacli-new-messages.json` show the full case: answer WhatsApp messages that start with a mention, read from the `wacli` store.

The editor's assistant can propose a workflow from a request. **Apply to canvas replaces the current graph.** Review the agent, input, destination, and error path before saving. The complete implementation is in `src/workflows/types.ts` and `src/workflows/nodes/`.

<!-- No screenshot needed: this is the machine-readable counterpart to the illustrated automation guide. -->

## GitHub owner sweep example

The checkout includes `examples/workflows/github-owner-sweep.yaml` and its shell action, `examples/actions/github-owner-sweep.json`. The action runs `scripts/owner-sweep.mjs` to find missing ownership, review and CI follow-ups. It needs an authenticated GitHub CLI (`gh`). Adapt the repository, agent IDs, assignee and checkout path before using the example.

The action passes `--review-ready-only`. With this flag, draft pull requests still get an owner and failing CI is sent back for repair, but review requests wait until the pull request is marked ready. Without the flag, drafts can receive review requests too. Existing review labels and completed reviews are kept.

For a report that does not change GitHub, run from a checkout in a terminal without `--assignee`:

```sh
node scripts/owner-sweep.mjs --repo example/project --state .agentx/owner-sweep/example.json --review-ready-only
```

The script writes its local state file and prints `RESULT steps=…` followed by the proposed follow-ups. Adding `--assignee <login>` lets it assign issues and pull requests and add ownership/review labels. The workflow's agent handles the remaining proposed steps; the script does not merge pull requests.

## A deploy that rolls back

A deploy that fails or rolls back must not end as if it worked. The checkout includes `examples/workflows/deploy-rolled-back.json`, a child workflow for that case:

1. The deploy workflow's wait or verify step is an `action.run` with `onError: "continue"`, followed by a `branch` on its `ok`.
2. On a failure, the deploy workflow starts `deploy-rolled-back` with a `subProcess` step. Its `inputMap` hands over `in.target`, `in.verifyOutput`, `in.mergeRequest`, `in.channel` and `in.chatId`.
3. The child wakes the owner agent with the target, the output and the merge request. The owner ends its answer with `RESULT: refix` (the Coder fixes it on the same merge request) or `RESULT: redeploy` (DevOps deploys again).
4. Any other answer, a failed turn or the 240-minute limit posts a note on the thread, and the child's run ends `failed`.
5. Both ports of the `subProcess` step (`done` and `error`) go to an `end` step with `status: "failed"`. The deploy did not work, so its run ends `failed`, whatever the owner chose.

Change the agent ids (`owner-agent`, `coder`, `devops`) to your own before you use it.

## Check it worked

1. **Terminal:** run `agentx workflow validate <file>`. It reports no errors.
2. **Terminal:** run `agentx workflow list`. Your workflow is listed with its state.
3. **Terminal:** after a test run, `agentx workflow runs <id>` shows the run and its result.

## If something is wrong

- **The workflow never fires:** check `state` is `active` (not only `status`) and that the daemon has `workflows.enabled: true`.
- **An `agent` step fails:** its `agentId` must match an agent in `agentx.json`.
- **An `agent` step waits long or fails with `queue_timeout`:** the machine held it before it could start. The held notice and `agentx daemon logs` (look for `Workflow step "<id>"`) say what held it, such as low disk. Free the resource, set `priority: "critical"` when a person waits on the step, and set `onError: "continue"` with a branch to your failure step so the run reports it.
- **A poll trigger starts nothing:** look for `[workflows] <id> poll` in `agentx daemon logs`. `poll baseline` means the first poll recorded the existing items; `poll failed` shows the action's error; `poll skipped` means lines were not a JSON object with the `key` field.
- **An event trigger doesn't fire:** look for `[workflows] <id> skipping` in `agentx daemon logs`; a filter or loop guard dropped the event.
- **A run stays paused on a timer after its due time:** look for `timer-recovered` or `timer … dropped` in `agentx daemon logs`. `dropped` names the reason, such as a workflow that is not loaded. Such a run stays paused until its workflow loads again; the next check then moves it on.
- **A run stops partway:** `agentx workflow trace <runId>` shows which step failed and why.
- **A run failed at a `subProcess` step:** the child's run did not complete and the step has no edge for `error`. The step's note in `agentx workflow trace <runId>` names the child's run and the step that failed. Add an edge with `"fromPort": "error"` to handle it in the parent.
- **A run failed at an `action.run` step and nobody was told:** the action failed and the step has no `onError`. Set `onError: "continue"` and add a `branch` on the step's `ok` that goes to the step that reports it.
- **A run stays paused on a `subProcess` step:** the child's run has not ended. Find it with `agentx workflow runs <child id>`, then stop it with `agentx workflow cancel <runId>` or let it finish; either way the parent moves on. Set `timeoutMin` to limit the wait.
- **A followed run stopped after `no`, `expired`, `declined` or `timeout`:** the step has no edge for that port. Add one with that `fromPort`.
