# Keep a small machine from running out of memory

Every agent reply starts a *session*: a program that runs the agent's model and tools. Each one takes memory. On a small machine, many sessions starting at once can fill the memory and the *swap* (disk space the system uses when memory runs out), and the machine slows down or stops.

AgentX checks first. Before any session starts (a chat message, a scheduled job, a message from another agent), it waits in one **queue** until the machine has room. The work waits and starts on its own once there is room. Work that waits longer than an hour (`admission.maxWaitMinutes`) is refused with a plain message saying why.

Only agents that start a program on this machine are held by the checks below (the `claude-code`, `codex-cli`, `opencode` and `antigravity-cli` tiers, set in `admission.tiers`). A run of any agent also waits in this queue while another run holds something it needs. See [Why a run waits](#why-a-run-waits).

A session starts only when all of these hold:

| Check | Default | Setting |
|---|---|---|
| Free memory (memory the system can hand out without swapping) | at least 10% of the memory, and at least 512 MB | `admission.minAvailableMemoryPercent`, `admission.minAvailableMemoryMB` |
| Swap in use | at most half the swap size; where the system grows swap as needed (macOS), at most three quarters of the memory size | `admission.maxSwapUsedMB` (0 = default) |
| Free disk where AgentX runs | at least 2048 MB | `admission.minDiskFreeMB` (0 = no check) |
| Load (how many programs wait for the processor, over the last minute) | at most 2 per processor | `admission.maxLoadPerCpu` (0 = no check) |
| Sessions running on this machine | one per GB of memory above the first 2 GB, at least 2 (6 on an 8 GB machine) | `admission.maxSessions` (0 = default) |
| The agent itself | a free place for the agent (its `maxConcurrent`) | the agent's settings |
| Sessions of one kind, such as browser jobs | as you set | `admission.classes` |

Two things can start while these checks say no, on purpose:

- If nothing of AgentX's is running, one session still starts even when memory is short (`admission.allowOneWhenIdle`). The pressure then comes from other programs, and a machine that never answers is worse than one slow answer. Set it to `false` to hold everything.
- Owner work skips the start pace (below) and may go one session over the limit.
- Owner work, and critical work such as an alert, is not held by the swap or load checks. Critical work is held by the disk check only when less than 500 MB is free. See [Alerts that must not wait](#alerts-that-must-not-wait).

When a running agent hands part of its work to a helper agent, the helper may go two sessions over the limit (`admission.delegationHeadroom`). The first agent keeps its place while it waits for the helper, so without this room a full machine would wait on itself.

## Why a run waits

Every run that waits is in this one queue, with its place and its reason:

| Reason | What it waits for |
|---|---|
| `memory`, `swap`, `disk`, `load`, `session cap` | Room on the machine (the table above) |
| `agent busy` | Its agent already runs as many sessions as it may, or answers in the same chat |
| `another run is on the same request` | The other run on that request. After its limit, this run starts anyway |
| `home … busy` | The run that works on the same issue, pull request or folder |
| the agent's rate limit | Room under the agent's limit on runs per minute, hour or day |

A chat message that comes while its chat is being answered does not become a run of its own. It is listed under **Chat messages held**, and is answered when the running turn ends.

**When it starts.** The queue shows a time with `~`, such as `starts ~14:05`. It is a guess from how long the agent's last runs of the same kind took, and it changes as runs finish. With fewer than five such runs, or while the machine itself holds the run, it shows `no estimate yet`.

**When it gives up.** A run that waits for its busy agent has a limit, shown as `dropped if not started by 14:30`. A run close to its limit goes first in its agent's line. When a run is dropped, whoever asked for it is told.

## Who goes first

The queue is ordered by priority, then by age:

1. **owner**: you, on voice or the phone app, or anyone with the owner role in `people`. Owner work may go one session over the limit (`admission.ownerExtraSessions`) and is not held by the swap or load checks, but never goes past the memory or disk checks. A turn of a live talk (the orb's Agent voice or Qwen Live) always gets through, alongside any other work, because you hear silence while it waits. The session limit, the start pace, the swap and load checks and work queued before it don't hold it. The disk check holds it only when less than 500 MB is free, and the memory check still holds it. Work you asked for that one agent handed to another on this machine keeps this rank, but not the extra session or the skipped checks. See [Who asked first](ask-another-agent.md#who-asked-first).
2. **critical**: agents listed in `admission.priority.criticalAgents`, and messages sent with `"priority": "critical"` (see below). The disk check holds it only when less than 500 MB is free.
3. **normal**: everything else, such as chat messages and messages from other agents.
4. **background**: scheduled jobs and heartbeats (`admission.priority.backgroundChannels`).

## Alerts that must not wait

On macOS, swap stays in use long after the machine has free memory again. Work held only by the swap check can then wait up to an hour, and an alert (a battery warning, a full disk) arrives too late.

Critical work is therefore not held by the swap check or the load check. A low-disk alert must not wait for the disk it reports, so critical work goes past the disk limit down to 500 MB free, the same floor as a live talk. It still waits when:

- free memory is below its limit,
- less than 500 MB of disk is free (`agentx queue` then shows `needs 500 MB (floor for live and critical runs)`),
- the machine already runs as many sessions as it may, or
- the start pace (below) says wait.

Only the time held by these checks counts toward `admission.maxWaitMinutes`, so critical work is never refused because swap stayed high.

Owner work follows the same rule, for the same reason: you are waiting for the answer, and owner work ranks above critical work. Something you say to the desktop assistant or type in the phone app starts while swap is high, as long as free memory and free disk are above their limits. On a machine that is really short of memory it still waits, and the desktop assistant then shows **Waiting for room** on the request (see below).

To send a message as critical, add `"priority": "critical"` to a `POST /send/agent` request, or `priority: "critical"` to the `agentx_send_agent` tool. It works for an agent on another machine too. For example (terminal):

```sh
curl -s -X POST http://127.0.0.1:18800/send/agent -H 'Content-Type: application/json' \
  -d '{"agentId":"helper","senderAgentId":"watcher","priority":"critical","text":"Battery at 10%, not charging."}'
```

A critical message still waits for a free slot of its agent. An alert about the machine itself does not: see the next section.

Use it for alerts only. Any other value of `priority` is ignored, and a message from the owner keeps its owner priority.

## Alerts about the machine have their own slot

An agent runs only so many things at once (`maxConcurrent`). An alert about a full disk must not wait for the long run that is filling it. So each agent has one extra slot that only machine alerts use. Project runs and voice runs cannot take it.

Two kinds of message use that slot:

- an [incident](/jobs/sensor-incidents) that this machine's own sensors report, and
- a message from a script on the same machine that says which shortage it reports, with `alert`.

For example (terminal):

```sh
curl -s -X POST http://127.0.0.1:18800/send/agent -H 'Content-Type: application/json' \
  -d '{"agentId":"helper","senderAgentId":"watcher","alert":"disk","text":"Disk: 3 GB free."}'
```

`alert` is a short name: letters, digits, `.`, `_` or `-`, up to 40 characters. Use `disk`, `memory` or `swap` for those three, so your script and the sensors name the same shortage. The message is then critical too.

- One alert runs at a time per agent. The next one waits for it.
- When an alert for the same shortage already waits, a new one does not add a run. The waiting one starts with the newest text from each sender.
- The memory and disk limits above, the session limit and the start pace still apply.
- `alert` is ignored, and the log says why, when an agent or another machine sends it. The message then goes as a plain one.

The incident says **Waiting for** the agent **to start** until the run has started, and **is handling it** from then on.

## After a restart

For the first five minutes after AgentX starts, at most two sessions start every 30 seconds (`admission.boot`). Any two starts are also at least 10 seconds apart (`admission.minStartGapSeconds`), so the machine's memory reading includes the last session before the next one starts. Owner work skips both.

When AgentX stops, waiting work is not lost. Chat messages run again after the restart, through the queue. A message from another agent, or one another machine forwarded, is kept and runs once after the restart; the answer goes back to that agent or machine, and the log says `[parked] … started`. A workflow step that had not started pauses and runs again after the restart. A scheduled job's run that had not started is caught up once after the restart. A kept run that waited longer than `admission.maxWaitMinutes` (24 hours when that is 0) is logged and not run.

## Tell the person their message is waiting

A chat message that has waited 2 minutes (`admission.waitNotice.afterSeconds`, default `120`; `0` turns it off) gets one written line on its thread. The line says the message arrived, why it has not started yet, and that the answer will come there. Only channels in `admission.waitNotice.channels` get it (default `["gitlab"]`).

The line is sent once per message, also across restarts. On GitLab it is a top-level note that everyone on the project can read, so it holds a plain reason only ("short of free disk space", "working on another request"), never numbers or machine names. The full reason is in the log, on the line that starts with `[wait-notice]`.

A request made with the desktop assistant is told the same way, without a setting for the channel: after the same wait, its row in the assistant's requests list changes from **Thinking** to **Waiting for room**, and the pill says once that the answer will still come. The row goes back to **Thinking** when the session starts. The assistant keeps waiting for the answer for as long as the queue may hold it.

On the same channels, the two ends without a start are also told in plain words:

- **Refused after `admission.maxWaitMinutes`:** the line says the message could not start and is no longer queued, and asks for it again.
- **Plan limit reached:** the message is not kept, so the line asks for it again after a time in UTC, when that time is known. It is posted once per thread. It is posted again after that time has passed, or after a run on the thread has answered.

## Idle sessions make room

A session that has finished its reply stays open for a while (`processPool.maxIdleSeconds`), so the next message in that chat starts faster. An open session still holds memory. When work is waiting only because memory or swap is short, AgentX closes some idle sessions early:

1. It closes up to three sessions, the ones that have been quiet longest first (`admission.closeIdle.maxPerRound`).
2. It waits 30 seconds (`admission.closeIdle.settleSeconds`) and reads the memory again, because swap keeps falling for a while after a session closes.
3. It repeats until the gate opens, then stops.

These sessions are never closed this way:

- a session writing a reply, with a background task open, or writing a reply nobody asked for
- a session quiet for less than 60 seconds (`admission.closeIdle.minQuietSeconds`)
- a session whose chat has work waiting or running
- the session of an open live voice talk

Nothing is lost when a session closes. The next message in that chat continues the same conversation, and only starts a little slower.

Closing idle sessions does not help with a full disk or a high load, so AgentX does not close any for those. To turn this off, set `admission.closeIdle.enabled` to `false`. In `observe` mode, AgentX only logs `[admission] observe: would close`.

## Limit one kind of work

To let only one browser job run at a time:

1. Open `agentx.json`.
2. Add a class under `admission`:

```json
{
  "admission": {
    "classes": {
      "browser": { "max": 1, "agents": ["web-tester"] }
    }
  }
}
```

3. Save the file. AgentX reads the change without a restart.

A class can also match by channel, with `"channels": ["cron"]`. A full class holds only its own work; the rest of the queue keeps moving.

## Let heavy work take turns

A build, an install, a video encode, a browser or a dev server can use more memory and disk than a whole session. Run it through `agentx heavy` with what it needs:

```bash
agentx heavy --mem 2048 --disk 1024 -- pnpm build
```

1. It books 2048 MB of memory and 1024 MB of disk in the queue. Room booked by heavy work already running counts as used.
2. If the work does not fit next to that, it waits and prints why and its place, for example `waiting, place 1 of 2: room: needs 2048 MB memory, 1500 MB available after 1 heavy run(s) booked 1500 MB (keeps 819 MB free)`.
3. When it fits, the command runs in its own process group, with its own temp folder (`TMPDIR`).
4. When the command ends, or `agentx heavy` is stopped, it stops every process the command left running, deletes the temp folder and frees the booking. If `agentx heavy` itself dies, the daemon frees the booking when its connection closes.
5. When `agentx heavy` runs on the same machine as the daemon, it gives the daemon its process group and temp folder once the command starts. If `agentx heavy` is killed before it can clean up (for example with `kill -9`), the daemon stops what is left of that group and deletes the folder when the booking closes. The daemon deletes only `agentx-heavy-*` folders in the system temp folder, and it takes no process group from another machine.

Heavy work takes no session seat and no class slot, and does not hold back chat runs. It never starts past the gate when the node is idle: it must fit. It keeps its place in the queue order, so heavy work waiting behind held chat work shows `behind earlier work` until the run ahead of it starts. `agentx queue` shows heavy work with `[heavy … MB mem, … MB disk]` and the total booked.

A run the queue refuses after `maxWaitMinutes` exits with code 75 and never starts. When no daemon answers, the command runs at once with a warning.

## Try it without holding anything

1. Run this in a terminal: `agentx config set admission.mode observe`
2. Watch the log for lines starting `[admission] observe: would hold`.
3. Run `agentx config set admission.mode enforce` to turn holding back on.

To turn the queue off completely, set `admission.enabled` to `false`.

In an emergency, start the daemon with the environment variable `AGENTX_ADMISSION=off`. The queue is then off whatever the settings say, until the daemon runs without it.

## Check it worked

1. Run this in a terminal: `agentx queue`
2. Read the output. It shows when the machine was checked, its memory, swap, disk and load, whether the gate is open, the limits, what is running, what is waiting in order and why, about when each run starts, and what runs next. The last part has one line per agent: `working on … (+2 waiting)`, `waiting for …, position 3` or `idle`.
3. For the same data as JSON, run `agentx queue --json`, or open `/api/queue` on the daemon (by default `http://localhost:18800/api/queue`).
4. To see idle sessions making room, look in the daemon log for `[process-registry] closed idle`. There is one line for each session closed, with the reason.
5. To see a critical message go past a swap hold, look in the daemon log for `started <agent> (critical) past the gate (swap: …)`.
6. To count waits by reason, look in the daemon log for `waiting→`. Each run that waited has one line when it leaves the queue, such as `[admission] writer adm-12 waiting→started after 42s (reasons: slot, home)`. The other endings are `dropped`, `delivered`, `cancelled` and `gone` (its caller went away). The reasons are `slot`, `chat`, `request` and `home` for other runs, `class` for a class limit, `node` for the machine and `hold` for a start hold.

## See it in the Hub

Select **Queue** in the Hub's side menu. The page shows what holds new work, then what is **Waiting**, the chat **Messages held**, what is **Running now** and one line per agent under **Agents**, and reads again every 15 seconds. A waiting run also shows why it waits, about when it starts and when it gives up.

Each run is one row:

- **A headline** that says what the run is doing: the headline given with a hand-off, the title of the job it continues, or the first words of the request.
- **Under it,** the agent, who asked, **asked first by** and a name when the work was passed on from someone else, the issue or pull request (select it to open it) and the step the run is on. A part that is not known is left out.
- **On the right,** how long it has run or waited, and since when, in your own time.

Select a row, or move to it with Tab and press **Enter**, to open the run's own page, where you can watch and steer it. A run that is still waiting has not started, so its row opens the request it works on, or the agent's chat when it has none.

![Queue showing why each run waits and about when it starts, the chat messages held, what runs now and one line per agent](/screenshots/queue/light-1180.png)

<details>
<summary>See the Queue on other screens and in dark mode</summary>

![Queue in light mode at 1440 pixels](/screenshots/queue/light-1440.png)

![Queue in dark mode at 1440 pixels](/screenshots/queue/dark-1440.png)

![Queue in dark mode at 1180 pixels](/screenshots/queue/dark-1180.png)

![Queue in light mode at 390 pixels](/screenshots/queue/light-390.png)

![Queue in dark mode at 390 pixels](/screenshots/queue/dark-390.png)

</details>

## If something is wrong

- **Work waits a long time.** Run `agentx queue` and read the "held by" line under each waiting item. If swap stays high long after the machine is quiet, raise `admission.maxSwapUsedMB`.
- **The desktop assistant shows Waiting for room for a long time.** The machine is short of free memory or disk, which hold owner work too. Run `agentx queue` to see which, then close programs you are not using.
- **An alert still waits.** Check that the sender adds `"priority": "critical"`. If `agentx queue` shows it held by `memory:`, `disk:` (under 500 MB free) or `session cap`, that is on purpose: the machine is really short.
- **The log says `no idle session to close` and work keeps waiting.** Every open session is in use, or the memory is held by other programs. Stop those programs or wait for the running work to finish.
- **Chats often start slower while the machine is busy.** Idle sessions are being closed to make room. Raise `admission.closeIdle.minQuietSeconds` to keep them open longer.
- **The machine still runs out of memory.** Lower `admission.maxSessions`, or raise `admission.minAvailableMemoryPercent`.
- **`agentx queue` says HTTP 404.** The daemon is older than the command. Restart it after updating AgentX.
