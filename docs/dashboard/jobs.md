# Jobs — every piece of assigned work, and what it is doing now

Work reaches an agent in several ways: you ask, another agent hands it over, someone mentions the agent on an issue, a schedule fires, a workflow reaches a step. **Jobs** lists all of it in one place. Each piece of work is one **job**, and each job has one status line that says what is happening to it now.

**Jobs** is a page of the [Hub](./hub.md), the dashboard's home. It only reads. Nothing on it changes a job.

![The Jobs page in a demo: the state chips with their counts, the Door filter, and seven open jobs, each with its status line, one blocked in amber and one stalled in red](/screenshots/wall/job-ledger.png)

The page that lists your recurring jobs and their value line is now called **Schedules** (it was called Jobs before). See [See recurring jobs and their value line](./hub.md#see-recurring-jobs-and-their-value-line).

## What a job is

A job is one record for one piece of assigned work. It names who asked, which agent owes the work, and where the work lives (its issue or merge request, when it has one). The record stays until the work is done or dropped, across as many runs as it takes.

The **door** is how the work came in:

| Door | The work started when |
|---|---|
| Owner | You asked an agent in a chat. This is also one of your [open requests](../jobs/open-requests.md). |
| Agent hand-off | One agent gave work to another. |
| Issue mention | Someone mentioned the agent on an issue or a merge request. |
| Cron | A schedule fired. |
| Workflow | A workflow reached a step that an agent runs. |
| API | A script or another program started the work through the daemon. |

The daemon's own messages are not jobs: an answer coming back from a hand-off, a digest of notices, a wake-up, or the question asking a run for its job state. The daemon adds no row for them. The rule and notice lines it puts in front of a message are not kept in the job's text either. On its first start after the update, the daemon drops the open jobs that were only such a message, with the note "a message from the daemon, not work".

## Open the page

1. **Browser:** open the dashboard. On the Hub, select **Jobs** in the nav, under **Work**. On a phone, select the menu button at the top left, then **Jobs**.
2. The page opens on the **Open** jobs, most recently active first. Its address is `/hub#page=jobledger`.
3. The number beside **Jobs** in the nav is how many jobs are stalled or blocked. It shows after the page has been opened once.

On **Open** with **All sources**, the work comes first, in three groups:

1. **Needs you:** a job that is blocked, or waiting on you. When there is none, the line reads "Nothing waits on you.". A job you asked for that an agent is still working on does not count here.
2. **Moving:** the jobs under way. It shows 3 rows, then **Show all** with the count.
3. **Nobody on it:** stalled jobs. It starts folded, and only shows when there is one.

The state chips, the **Started by** filter and the [Queue block](#the-queue-block) come after the groups. When you pick another state or one door, the chips and the filter stay at the top and the list is not grouped.

The page reads every machine the Hub reads. With more than one machine, each row names its machine. A machine that does not answer is named above the list. The list is read again every minute while the page is open.

## Read a row

Each row has:

- **The job's name:** its headline, written by whoever asked. An agent writes it with the `headline` field of `agentx_send_agent`. A message that opens with "About the subject:" uses that subject. Otherwise the daemon writes a short one with a small model call within a few minutes, for open jobs opened in the last 7 days, a few per pass. A call that fails or times out is tried again an hour later, at most three calls per job. A job the daemon starts itself is named when it opens: a schedule run reads **Run schedule** and the schedule's id (**Run missed schedule** for a missed run), and an event reads **Handle**, the event type, **from** the agent's name and the event's ref (for example **Handle task:completed from Coder (#3007)**). A job with no headline yet takes the headline of the job it was handed from, or of a hand-off it made. With neither, it takes the daemon's tag (for example **Event: task:completed from Coder** or **GitHub PR #2900 CI FAILED**) or the whole message when it is 80 characters or less, or the message's first line when that line is 3 words or more and 80 characters or less. Any other job reads **Untitled job from** and the name of whoever asked, in grey, so the gap shows and is counted. The page never cuts the start of the message into a title.
- **The status line:** the main thing on the row. See [What the status line means](#what-the-status-line-means).
- **Who asked and who owes it:** for example `PM → Coder`. Each agent goes by the name the side menu shows; its id is in the tooltip. "you" is you, and an agent on another machine reads, for example, "DevOps on clawd".
- **What would move it:** on a blocked, waiting or stalled job, one more line, for example "Moves when you answer Coder.". A blocked job reads "Blocked until the thing it waits for is cleared. Then Coder goes on.". A job that waits on someone other than you names what wakes it, for example "Wakes when DevOps answers, or a person comments on or labels noqta/agentx#12; else it looks again at 18:00.". It can be an answer to one of its hand-offs, a job it handed out that ends, a comment or label on its GitLab issue or merge request, or anything that happens on an issue or merge request its waiting line names (that part reads "something happens on noqta/agentx#12"). When nothing wakes it, the line reads "No event wakes it: it looks again at …" (or "has no check time"). The page reads this from the same records the daemon uses to wake the job, so the two always agree; nothing new is stored.
- **The door.**
- **The home:** a link to the issue or merge request, when the job has one.
- **Last move:** the job's latest change of state, what made it and how long ago, for example "Waiting, by Coder 5 min ago" or "Sleeping, woken by a comment on noqta/agentx#12 2 min ago". What made it is the agent that owes the job when its own run stated it, the person who opened or closed it, "woken by …" when an event woke it, "no word from its run" when the daemon marked it stalled, or "by AgentX" otherwise. A job with no move recorded shows **updated** and how long ago it last changed. The full local time is in the tooltip.
- **Your request:** a tag on a job that you asked for yourself. **See it in Requests** opens **Waiting on you** on its **Requests** chip, where you can answer or close it.
- **Handed to:** when the job handed work to another agent and that job is on the list too, the hand-off is not a row of its own. It is one line under the row, **Handed to** and the agent's name, with its status line. Select the name to open it. A hand-off of a hand-off sits under the same row. The one you opened keeps a row of its own while it is open.

## What the status line means

The daemon writes the status line from facts it has: the run that is live now and its last tool call, the wake that is set, the name and due time of whoever the job waits on, or the absence of all three. It is never what the agent says about itself. The row shows it in plain words: agents by name, and no `dlg-`, `req-`, `prm-`, `job-` or `run-` ids. Every UTC time in it is your local time: `16:30` today, else for example `Dec 4 16:30`. A run held by the Claude plan reads, for example, `Held: Claude week at 76%, goes on Dec 4 17:00`, and a provider quota used up reads `Held: third-party model quota used up (it said: resets in 4 d)`. The line as the daemon wrote it is in the tooltip, and the job's own id is under **Ids** in its details.

| State | Chip | A status line looks like | It means |
|---|---|---|---|
| Working | **Working** | `working, last tool call 40 s ago` | A run is on the job now. |
| Continue | **Sleeping** | `sleeping until 18:00 for the build` | The last run ended with work left. The daemon starts the next run at that time. |
| Waiting | **Waiting** | `waiting on devops until 19:00` | The job waits on someone named, until a due time. |
| Blocked | **Blocked** | `blocked: no access to the server` | The job cannot go on. The line says why. Shown in amber. |
| Stalled | **Stalled** | `stalled, run ended 3 h ago with no state` | No run is on it, no wake is set and it waits on nobody. The daemon found this itself. Shown in red. |
| Done | **Done** | `done: merged in the release` | Finished, with its proof. |
| Dropped | under **All** | `dropped` | Declined or dropped. |

A line that starts with `nobody on it` is an open job that nothing holds right now. The daemon marks it stalled at its next check. It is shown in red too.

Every open job is meant to have one of three things: a live run, a set wake, or a named person or agent it waits on with a due time. A job with none of them is stalled, and that is what the page is for: to make such a job visible instead of quiet.

## The Queue block

When `requests.dueTimes.mode` is `"shadow"` or `"on"`, a **Queue** block sits above the list. It shows how AgentX works out due times from the open work: one line per agent, the busiest first. A line reads, for example, `@writer · 3 jobs, 2 h of work · next ends in 40 min · clear in 2 h · correction ×1.5`:

- **jobs** and **of work:** the agent's open jobs that wait for its time, and their minutes, with its correction factor applied.
- **next ends:** when the first of them would end.
- **clear:** when the last of them would end.
- **correction:** how long the agent's work really took against its estimates. It is not shown when it is 1.

![The Jobs page in a demo with due times in shadow mode: the Queue block above the list, one line per agent with its jobs, minutes of work, when the next ends and when it is clear](/screenshots/wall/job-ledger-queue.png)

The block only reads. See [Due times the daemon gives](../jobs/open-requests.md#due-times-the-daemon-gives-the-queue) for how the times are worked out and how to turn it on.

## How long a job is kept

Jobs leave the list by themselves after the number of days set in **Keep closed requests for (days)** (`requests.retentionDays`, 90 by default; see [open requests](../jobs/open-requests.md)).

- A finished job leaves that many days after it finished.
- A working, blocked or stalled job leaves that many days after it last moved. This clears the jobs of a schedule that keeps failing, and jobs whose run was cut by a restart.
- A sleeping or waiting job is kept: its wake or its due time decides what happens to it.
- Your own requests follow the rules of [open requests](../jobs/open-requests.md): an open request is never removed.

## Filter by state or door

1. Select a chip to list one state: **Open** (every state that is not finished), **Working**, **Sleeping**, **Waiting**, **Blocked**, **Stalled**, **Done** or **All**. Each chip shows how many jobs it holds.
2. Choose a door under **Started by** to keep only the jobs that came in that way. Point at **Started by** to read what it filters. **All sources** shows every door again. When no job of that door is in the state you picked, the list reads "No jobs were started this way in this state.".
3. The address keeps both, so you can share or bookmark a filtered list.

The list shows the 100 most recently active jobs that match. A line under the list says so when there are more.

## Open a job and follow its tree

1. Select a row. It opens in place.
2. The details show the full text of what was asked, and every run of the job: its status, when it started, how long it took and what it cost. A run with no status leaves that cell empty. In the list, a job with no requester shows only its agent's @handle.
3. **Part of** names the job this one came from, when an agent handed it out while working on another job. Select it to open that job.
4. **Handed out from this job** lists the jobs this one started. Select one to open it.
5. Select the row again to close it.

![A job opened in place: what was asked, the two jobs handed out from it with their status lines, and its three runs with status, start, duration and cost](/screenshots/wall/job-ledger-open.png)

**A job handed to another machine.** When an agent hands work to an agent on another machine, the job is kept on both: here it waits on that machine, there the agent works on it. The two rows have the same id. Opened here, the job shows **On** and the machine's name, with the job's status line as that machine gives it now and the jobs it **handed out there**. Select one to open it on that machine. In the list, the row here quotes the other machine's line, for example `waiting on devops@clawd (there: working, last tool call 40 s ago)`; the daemon reads it again every minute, 30 jobs at a time. With more than 30 open jobs on other machines, each is read in turn, so a line can be a few minutes old. If the Hub does not read that machine, or that machine keeps no jobs or runs an older AgentX, the details say the job was not read and the row keeps its own line.

![A job handed to another machine, opened on this one: under "On clawd", its status line there, working, and the two jobs handed out there, one working and one stalled in red; the row above quotes that line after "waiting on devops@clawd"](/screenshots/wall/job-ledger-mesh.png)

Parent and children are the job's tree. Start at your own request and follow it down to see which agent has each part now, and which part is stalled.

## How a job keeps going

Work often takes more than one run. The daemon, not the agent, keeps a job going between runs.

- **Continue:** a run that ends with work left says when to go on and what is left. At that time the daemon starts the next run, in the same chat, and gives it the job's note. The job shows `sleeping until …` in between.
- **One wake run per agent per hour:** when several jobs of one agent fall due, the daemon starts one run for the oldest and lists the others in it. The agent states each listed job with `agentx_job_state` and that job's `jobId`. A listed job it does not state is woken again an hour later. A job that falls due within the hour after an agent's last wake run waits for the next one, also after a daemon restart. Your own requests are never held: those of one agent that fall due within 5 minutes of each other go in one run. Change the hour with `requests.jobs.wake.batchMinutes`; `0` wakes each job at once, as before.
- **Request wake-ups wait for the same hour:** the requests check and the plan sweep (a plan step handed over, a quiet step nudged, a missed due time, a missing due time or PR) start a run only for the first of an agent's wake-ups in its hour. The ones after it, and any for a request the agent already has a run on, are kept as a line at the head of the agent's next run that takes notices (a hand-off, a schedule, a workflow), under "Work held for this run". One line per plan step: a nudge replaces the hand-over still waiting, it does not add to it. With no run in the meantime, they go as one run after an hour (wake kind `request-batch`). A line whose request closed, or whose step finished or moved to another agent, is dropped before the agent reads it. A nudge that only replaced a line still waiting does not count toward the step's three nudges. Never held: your own words on a request, a request picked up for you, and the proof checks.
- **Answers to an agent's own hand-offs too:** when an agent asked another agent for something with no person waiting, the answer starts a run of its own only if the asking agent had no wake run in the hour. Otherwise it waits in the same list, failed answers first, with a pointer to read it in full (`agentx_lookup handoff=<id>`). An answer a person waits on is never held.
- **A cap on every job:** the daemon wakes one job at most 5 times, and stops once its runs have cost 10 US dollars. The reply an agent writes on its own when background work ends counts toward that cost too. A job at its cap is marked stalled, and its line says which cap. Change the caps with `requests.jobs.wake.maxWakes` and `requests.jobs.wake.maxCostUsd`.
- **A wake that cannot start:** when the agent is busy, the woken run waits for a free slot; it is never put in the chat's message queue, so its reply is not posted in a chat where nobody asked for it. If no run could start at all, the daemon tries again 5 minutes later. If the run started and then failed (a model error), the daemon does not try again: the job shows `blocked` with the reason. A run stopped at its time limit is the exception: its job is woken again, within its caps.
- **Background work:** when a run ends but left a script or a build running, the job waits on it (`waiting on its background work until …`) instead of closing. When that work ends, the daemon wakes the job that waits on it and gives it the work's closing reply; another job in the same chat is left as it is. Before, that reply was dropped. The agent's process is kept for up to 3 hours while such work is open (`processPool.maxBackgroundSeconds`); before, it was stopped after 45 minutes.
- **The check each minute:** an open job must have a live run, a set wake, or someone named it waits on with a due time. The daemon checks this every minute. A job with none of the three for 10 minutes (`requests.jobs.wake.graceMinutes`) is marked stalled, with the reason on its status line.
- **A stalled job is told:** at the same check, the daemon tells the agent that asked for the work, once, with a `[Job stalled]` line that gives the job, the reason and what was asked. The line is a notice: the agent reads it at the start of its next run, and no run is started for it. A schedule has nobody who asked, so its own agent is told. The agent that owes the job is told when the one who asked is not an agent on this machine (a person's request, a comment on an issue, an agent on another machine). Notices are kept on disk, so one not yet read when the daemon restarts is still delivered after it (see [A notice instead of a run](../jobs/ask-another-agent.md#a-notice-instead-of-a-run)).
- **A run that only read notices:** nobody asked for anything in it, so it owes no state. If it states none, its job closes as done instead of stalled. If it did name a wait or work left, and nothing came of it, the job is stalled as usual, but its `[Job stalled]` line waits for the agent's next run and never starts one. A run that also carried held work must still state its state.
- **A job handed to another machine:** the check above leaves it to that machine. When that machine still has no record of the job 6 hours after it last moved here, the hand-off never started there or was lost. The job is marked stalled with that reason, and the one who asked is told. Every open job on another machine is checked this way, however many there are and however old. This applies only when that machine keeps jobs and says it has no such job. A machine that keeps no jobs (`requests.jobs.enabled` is off there), or that runs an older AgentX that cannot say which, may have done the work: the job here is left as it is.
- **A job that ended on the other machine:** while the hand-off is still out, its answer ends the job here. Once the answer is back, the job here follows what that machine says. Before, such a job stayed `waiting` here for good.
  - **Done there:** the job here is done, and its proof is that machine's line, for example `on build-box: done: <link>`.
  - **Dropped there:** the job here is dropped too.
  - **Stalled there:** the job here is marked stalled with that machine's line as the reason, for example `on build-box: stalled, nobody on it`, and the one who asked here is told once. The daemon keeps reading it: when it is done there later, it is done here; when an agent there takes it up again, it is `waiting` here again.
  - **Blocked there:** the job here keeps `waiting` and quotes why, for example `waiting on devops@build-box (there: blocked: no access to the server)`. The one who asked here is told once, with a `[Job blocked]` line. If it moves on there and is blocked again later, they are told again.
- **A schedule's job that says `continue`:** the daemon does not wake it. The schedule's next firing goes on with the same job, so it is not marked stalled while its schedule is on. It is marked stalled when the schedule was turned off or removed.

Your own requests keep their own checks (quiet time, resend, pick-up). The check each minute holds one of them only after a run has stated a job state on it.

When the daemon wakes one of your requests (a due time came, a resend, a pick-up), the wake is used up as soon as its run starts. The request then shows its own state again (`working` while it is in progress), and a new due time the agent gives arms a new wake. A request that a run had already given a job state shows `working` instead; a new due time arms a wake on it too. Only a state a run gave since (waiting, blocked) keeps a new due time from arming one. A request left showing `continue` with no wake set, from an older AgentX, is handed back to its own checks at the next minute check.

Three older paths now go through the job's wake:

- **Resend once:** a request that a usage limit or a restart stopped is sent back once by waking its job, with the reason as its note. If the wake does not take it, the pick-up turn sends it, as before.
- **Time limit:** a run stopped at its agent's time limit wakes its job, with a note listing the tool calls it had made. The run no longer gets a continuation of its own. See [work that runs past its time limit](/jobs/restart-safely#work-that-runs-past-its-time-limit).
- **Pick-up:** when you reply to a request, hand it to an agent, or ask for it to be picked up again, the requests check wakes its job, with your words as the note. A `blocked` or `stalled` state a run put on the request is lifted by your pick-up: your word decides. The daemon's own resend does not lift it. If the wake does not take it (jobs turned off, the job at its cap, or your words too long for a note), the pick-up turn goes as before.

All of them count toward the job's caps. Task watchers are removed: a job that is not finished is followed by its own wake and the stalled check. An old `agentx.json` that still has their section loads; the section is ignored. Their table in the database (`task_watchers`) is deleted at start when it is empty; one that still holds rows is left as it is.

Hand-offs (work one agent hands to another) are kept in their own table, `handoffs`, in the same database as the jobs (`.agentx/db.sqlite`). It is not a list of jobs: it is how a hand-off that was still out when the daemon restarted is reported as lost, and how an answer a restart kept from reaching the agent that asked is passed on once more. A hand-off's job is the job row `job-<hand-off id>`; the two are joined by that id. Ended hand-offs are deleted after `requests.retentionDays`, like finished jobs. One whose answer is still waiting to be passed on is kept until it is.

The old delegation log (`.agentx/a2a/delegations.jsonl`) is no longer written. If a machine still has one, AgentX adds what is in it to the table once at start, then renames it to `delegations.jsonl.imported`, which is never read again. The daemon log says `[delegation] N line(s) of … merged into the handoffs table` and then `… renamed to …delegations.jsonl.imported`. If the rename fails, the file is removed instead (`… removed after its import`). If that fails too, the log says `[delegation] WARNING: … could not be renamed or removed; … fix permissions`, and the file is read again at every start until the permissions on `.agentx/a2a/` are fixed. Roll back only to 0.235.0 or later. Rolling back further, the older daemon does not report hand-offs still out as lost, does not re-run answers on their way back, and drops a peer's late answer; those hand-offs are reported lost late after coming forward again. If you must go further back, first rename `.agentx/a2a/delegations.jsonl.imported` back to `delegations.jsonl` (restores what the older daemon can read, as of the import). On a machine without the database, the file is left where it is.

On a machine where the database cannot open, hand-offs are kept in memory only. The daemon log says so at start with a line beginning `[delegation] WARNING: no database`, you get one notice "Hand-offs not saved on one machine" (it names the machine by its `node.label`, else by its node name and computer name, and says you have nothing to do now), and `GET /health` shows `"handoffs": "memory-only"` (`"database"` otherwise). A restart then forgets every hand-off still out, and nobody is told it was lost.

Jobs are kept while `requests.enabled` is on. To keep jobs on a node where requests are off, set `requests.jobs.enabled` to `true`: every run that is not your own turn gets its job, and your own requests leave no record there. Set it to `false` to keep no jobs at all.

To turn the wake and the check off, set `requests.jobs.wake.enabled` to `false` in `agentx.json`. An agent's process with background work open is then stopped after 45 minutes again, not 3 hours. The settings are listed under [`requests`](../reference/config-automation.md#requests).

## Read the jobs from a script

`GET /jobs` on the daemon (loopback, or a mesh token) gives the same list as JSON. Agents and scripts use it. Without filters it gives the open jobs, most recently active first, at most 100. Filters, all optional:

| Filter | Keeps |
|---|---|
| `state=` | `open` (the default), `all`, or one or more of `working`, `continue`, `waiting`, `blocked`, `stalled`, `done`, `dropped`, separated by commas |
| `door=` | `owner`, `a2a` (agent hand-off), `mention`, `cron`, `workflow` or `api` |
| `agent=` | Jobs this agent owes |
| `requester=` | Jobs this requester asked for |
| `parent=` | The children of this job |
| `roots=1` | Jobs with no parent |
| `limit=`, `offset=` | A page of the list. `limit` is 1 to 500. |

The reply has `jobs` (each with its `status` line), `total` and `counts` (jobs per state). `GET /jobs/<id>` gives one job with its `runs`, its `parent`, its `children` and its `origin`: `askedFirst` (`null` when not recorded), `channel`, `rootId` and the `chain` of names from the first asker to this job. Add `?tree=1` and a job handed to another machine also comes with `remote`: that machine's own `job`, `runs` and `children`, or an `error` saying why it could not be read. Both only read.

When the daemon has no job with that id, `GET /jobs/<id>` answers `404` with `ledger`: `"on"` means this machine keeps jobs and has no such job; `"off"` means this machine keeps no jobs, so it cannot say whether the work happened.

## Check it worked

1. **Browser:** send an agent a small task that it must hand to another agent.
2. On the Hub, select **Jobs** in the nav. The **Open** list has a row for the hand-off, with the door **Agent hand-off** and a status line that starts with `working`.
3. Select the row. Its details list a run, and its status is **running**.
4. When the work ends, select **Done**. The job is there, and its status line starts with `done`.
5. **Terminal:** run `curl -s "http://127.0.0.1:18800/jobs?state=all"`. The same job is in `jobs`, with the same `status`.
6. **Browser:** a row has a name; **Untitled job from …** in grey only for a job with no message. A schedule's row reads **Run schedule** and its id, and an event's row names the agent, not its id. No row starts with `[Job state]` or `[agentx:`, and no status line shows a time like `2026-12-04T15:59:59Z` or `… UTC`.
7. **Browser:** a hand-off whose parent is on the list shows as a **Handed to** line under that row, not as a row of its own.
8. **Browser:** a job waiting on another agent has a line under it that starts with "Wakes when" or "No event wakes it", and each row ends with its last move, for example "Working, by Coder 2 min ago".
9. **Browser:** with `requests.dueTimes.mode` set to `"shadow"`, select **Refresh** on the Jobs page. The **Queue** block lists each agent that has open work.

## If something is wrong

- **Jobs is not in the nav:** this machine runs an older AgentX. Update it, then reload the page.
- **The list is empty but agents are working:** the jobs may be on another machine. Check for a **Not read** line above the list; it names each machine that did not answer. A machine with an older AgentX has no jobs to show; update AgentX on it.
- **A job stays `working` with no recent tool call:** open it and look at its runs. A run that is still **running** may be on a long step. If no run is running, the daemon marks the job stalled at its next check.
- **A job is stalled:** open it to see its last run and its tree. Ask the agent that owes it to pick it up, or, when it is your own request, select **See it in Requests** and decide on it there.
- **One of your requests shows `continue` but no time to wake:** this machine runs an AgentX older than the fix; the next minute check after the update hands it back to its request's checks. If it stays, check that `requests.jobs.wake.enabled` is not `false`.
- **A job handed to another machine stays `waiting` for days:** that machine may keep no jobs, or run an older AgentX. Open the job: it shows **Not read from** and that machine's name. The daemon does not mark such a job stalled, because it cannot tell whether the work happened. Update AgentX on that machine, or set `requests.jobs.enabled` to `true` there.
- **The page says "Could not read the jobs":** the machine answered with an error or refused the dashboard's key. Select **Refresh** on the Hub. If it stays, see [It's not answering](../help/its-not-answering.md).
- **No Queue block above the list:** `requests.dueTimes.mode` is `"off"` on that machine, or no agent there has open work.
- **Many rows are named from the first words of their message, not a headline:** headlines from the model need `requests.headlines.enabled` (on by default) and a working provider; the daemon log says `headline not written` with the reason. Jobs opened more than 7 days ago are not given one, and a job whose three calls all failed keeps no headline.
- **You were looking for your recurring jobs:** they are under **Schedules** in the nav, under **Automation**.
