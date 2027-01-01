# Look before acting

An agent on a schedule can be out of date: the issue was closed, a new version came out, or a colleague already did the work. So before a scheduled run, or a run woken by an event, AgentX tells the agent what changed since its last run. This is the **situation check**. It is on by default.

![Before a run, AgentX gathers what changed since last time and other agents may add to it; the agent then goes ahead, adjusts its plan or asks](/diagrams/situation-check.svg)

## What the agent sees

The check is a short block at the top of the run, before the job's own instructions:

```text
[Situation check]
Since your last run on 2026-12-21 08:00 UTC:
- AgentX on office-mac: release 1.4.0 → 1.5.0 (2026-12-27 10:12 UTC) [office-mac]
- writer worked on example/site#12 (ok): new images are in (2026-12-29 14:05 UTC) [studio-mac]
Concern from writer@studio-mac: hold, the page is being redrawn.
Now: AgentX release 1.5.0 on office-mac; example/site#12 is open.
```

The agent then answers five questions for itself:

1. What changed since the last run?
2. Is the reason for this run still true?
3. What is the current state of the thing it is about to touch?
4. Who else is acting on it now?
5. Would the owner be surprised to see this today?

If all is clear, it does the job. If something moved, it changes its plan. If an answer is doubtful, it asks the person or agent who knows and does not act. A regular job with no goal is also told to ask you **keep, change or drop** when it no longer fits what you work on.

## Where the facts come from

- **This machine.** AgentX reads its own records: its version, recent work on the same issue, who is working on it now, and other schedules on the same issue or goal.
- **Your other machines.** When the job names an issue or a goal, each connected machine is asked the same question and answers from its own records.
- **Other agents.** An agent is asked only if it worked on the same issue since the job's last run, and only when that run was at least 12 hours ago. It answers only if it knows something new. It cannot change anything while answering, so only agents that run on Claude Code are asked: AgentX cannot hold the others to reading only.

This question to the others is the **tuning call**. There is one per run, and an answer never starts another call. A retry of a failed run makes no second call.

A daily or weekly run may start up to two minutes later because of it. If a machine or an agent does not answer in time, the run starts with the facts at hand. A failed check never stops a job.

The check is left out for jobs that only run a command, and for urgent alerts. What people wrote in a chat is never quoted in it.

## When a goal stands still

A schedule that serves a [goal](../reference/config-automation.md#what-an-agent-may-do-with-its-own-job) is held, and you get a **Keep / Change / Drop** card, when the goal is closed or its issue has not moved for 30 days. 14 days are enough when AgentX was updated or you set newer goals in the meantime. The card says what moved. After you answer **Keep**, the job is not asked about again for 30 days.

## See what it changes

**Terminal:** in the folder with `agentx.json`, run `agentx schedule checks`.

```text
Situation checks, last 30 days (first one 2026-12-02)
Went ahead: 41   Adjusted: 6   Asked: 2   Not stated: 3
Owner's no, the 30 days before: 5 card(s) answered no, from 50 run(s)
Owner's no, since: 1 card(s) answered no, from 52 run(s)
```

The last two lines count the approval cards you answered **no** to, when the card was raised by an agent during one of its scheduled runs. It is a count by agent and time: a card the same agent raised for other work at that moment is counted too.

Runs woken by an event get the check, but are not counted.

## Change or turn it off

1. **Terminal:** to use recorded facts only and never ask agents, run `agentx config set tuning.askAgents false`.
2. **Terminal:** to shorten the wait, run `agentx config set tuning.replyWindowSeconds 60`.
3. **Terminal:** to turn the whole check off, run `agentx config set tuning.enabled false`.

All settings are in [`tuning`](../reference/config-automation.md#tuning).

## Check it worked

1. **Terminal:** wait for a scheduled job to run, then run `agentx schedule checks`. The run is counted under **Went ahead**, **Adjusted** or **Asked**.
2. **Terminal:** run `curl 'http://127.0.0.1:18800/events/recent?kind=custom&limit=20'`. A job that names an issue or a goal shows an event of type `agentx.tuning.call.v1`.

## If something is wrong

- **`schedule checks` says no run has stated an outcome yet:** no agent job has run since the update, or `tuning.enabled` is off.
- **Many runs are under "Not stated":** command jobs, failed runs and runs where the agent left out its closing line are counted there.
- **Runs start too late:** lower `tuning.replyWindowSeconds`, or set `tuning.askAgents` to `false`.
- **Another machine never adds anything:** it must be connected, run a version with this feature, and have a mesh token (see [Connect machines](../jobs/second-machine.md)). It also stays silent when nothing changed there.
- **A job asks instead of working:** read the run's answer. If the doubt is wrong, make the job's instructions say what to do in that case.
