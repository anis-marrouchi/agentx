# Restart without losing work

You restart AgentX after an update or a settings change. Agents may be in the middle of a task at that moment: answering a message, reviewing a merge request, running a scheduled job.

When AgentX is asked to stop, it now:

1. Stops taking new work. Messages and scheduled jobs wait; anything that asks it to start a task gets "restarting, try again shortly".
2. Lets the tasks already running finish, for up to 5 minutes.
3. Writes one line to its log saying why it stopped and how many tasks were running.
4. Exits.

This page shows how to restart so that this works, including when AgentX runs as a background service.

The daemon is the AgentX program that keeps running in the background. It can be started three ways, and the restart command works with each:

- by **launchd**, the Mac's built-in service manager (a `.plist` settings file in `~/Library/LaunchAgents/`),
- by **systemd**, the Linux service manager (an `agentx.service` unit),
- or by hand, with `agentx daemon start --detach`.

## Restart when no task is running (recommended)

Use this after an update, and in deploy scripts, instead of `launchctl kickstart -k` or `systemctl restart`.

1. **Terminal:** go to the folder that holds `agentx.json`.
2. **Terminal:** run:
   ```sh
   agentx daemon restart --when-idle
   ```
3. Read what it prints. It names the service manager it found, then:
   - `Waiting: 2 task(s) running...` while agents are still busy. It checks every 5 seconds.
   - `No tasks running.` once it has seen zero running tasks twice in a row.
   - `Daemon is back (PID …) after 4s.` when the new daemon answers. The command only reports success at this point.

It waits up to 30 minutes. If tasks are still running after that, it restarts anyway and says so. Those tasks still get the usual time to finish, and anything cut off is picked up again after the restart ([see below](#work-that-gets-cut-off-anyway)).

Options:

| Option | What it does |
|---|---|
| `--timeout <minutes>` | Wait this long instead of 30 minutes. |
| `--abort-on-timeout` | When the wait runs out, don't restart. The command exits with an error and AgentX keeps running. Use this in deploy scripts that can try again later. |
| `--interval <seconds>` | How often to check. The default is 5. |
| `--reload-service` | Also re-read the service's settings file. Use it after you edit the `.plist` or the systemd unit. |
| `--boot-timeout <minutes>` | How long the new daemon may take to answer before the command reports a failure. The default is 5. A large setup can take over a minute to start. |
| `--dry-run` | Show what it would run, without restarting. |

Without `--when-idle`, the restart starts right away. Running tasks still get the usual time to finish.

**On a Mac, over SSH:** a daemon restarted from an SSH session may not be able to read the Claude login in the macOS keychain, and agents then answer that the session is logged out. Restart it again from Terminal on the Mac's own desktop.

### What it runs

| AgentX runs under | The command |
|---|---|
| launchd | Asks launchd to stop AgentX, waits for it to exit, then starts the job again. With `--reload-service`, it unloads the job, waits until launchd has let it go, then loads the `.plist` again. |
| systemd, system unit | `systemctl restart <unit>`. When you are not root, it uses `sudo`, which may ask for your password. Without a terminal it won't ask. If `sudo` needs a password, it stops and prints the exact command to run. |
| systemd, user unit | `systemctl --user restart <unit>`. No `sudo`. |
| Started by hand | Stops the daemon, waits until it has exited, then runs `agentx daemon start --detach` in the same folder. |

If a step fails before AgentX was stopped, it stays running and the command prints how to restart it by hand. `agentx daemon deploy <host> --restart` runs this same command on the other machine.

## Move to a new release (Mac)

A release folder is a built copy of AgentX: a folder that holds `dist/cli.js`. When the launchd settings file runs AgentX from such a folder, use `agentx daemon upgrade` to move to a new one. Don't edit the `.plist` and run `launchctl` by hand: `launchctl bootstrap` fails while the old daemon is still finishing its tasks, which leaves AgentX down.

1. **Terminal:** build the new release into its own folder, for example `/opt/agentx/releases/2.4.0`.
2. **Terminal:** go to the folder that holds `agentx.json`.
3. **Terminal:** run:
   ```sh
   agentx daemon upgrade /opt/agentx/releases/2.4.0 --expect-version 2.4.0
   ```
4. Read what it prints. It starts a one-time background job, then shows that job's log:
   - `better-sqlite3 with /usr/local/bin/node: loaded (modules 127)` first. The upgrade loads the release's database module with the same Node that launchd runs the daemon with. If it doesn't load (the folder was built with another Node), it rebuilds the module for that Node and says `rebuilt`. If that fails too, it ends with `RESULT refused` and changes nothing.
   - `light helper: copied from … (same source)` when the old release folder has the [light tool helper](/reference/config-agents) and the new one doesn't. If the helper's source changed, or is not in both folders, nothing is copied: the log and the `RESULT` line say `light helper NOT carried over` and what to add. The upgrade goes on, and runs use the usual helper until then.
   - `new run starts held until …; 12 queued run(s) kept, 2 running` once it begins to wait. From here no new run starts on this node, so the running ones can finish even when the queue is full. Chat messages, agent-to-agent messages, scheduled jobs, workflow steps and plan steps that arrive meanwhile wait in the queue, and the time held does not count toward `admission.maxWaitMinutes`. Only a helper that a running task started and waits on still starts, so the hold cannot get stuck. If the switch comes first, each waiting run is picked up by the new release: chat messages are replayed; a message from another agent is kept and runs on the new daemon, with the answer going back to that agent; a message forwarded from another machine is kept and answered through it; a workflow step pauses and runs again; a scheduled job's run is caught up once; a plan step is handed to its agent again. A kept run that waited longer than `admission.maxWaitMinutes` (24 hours when that is 0) is logged as `Parked run expired, not started` instead. `agentx queue` shows `Starts held` while this is on.
   - `waiting: 2 task(s) running` while agents are still busy.
   - `switching with 12 queued run(s) held` once no task is running.
   - `… 1 path(s) → /opt/agentx/releases/2.4.0` for the daemon and for every other running job that uses the same release folder, such as the dashboard.
   - `daemon answers: 2.4.0 PID … after 95s` once the new daemon answers.
   - `RESULT ok` at the end.

The work runs in its own launchd job (`<daemon label>.upgrade`), so it carries on even when the command was typed by an agent that stops along with the daemon. That job runs once. It is never started again, and it doesn't run at login.

If the new release doesn't answer within `--boot-timeout`, the command puts the old settings files back, starts the old release, and ends with `RESULT rolled-back`. The outcome is also written to `.agentx/upgrade/last.json`, and a copy of each settings file to `.agentx/upgrade/backup-<time>/`.

If the upgrade is refused or rolled back, it reopens new run starts (`new run starts reopened` in the log) and the queued runs start as usual. If the upgrade job itself dies, the daemon reopens them on its own `--timeout` plus 10 minutes after the hold began, and never more than 2 hours after; asking again cannot make the hold last longer. Only a caller with this folder's operator key (`.agentx/operator.key`, which the upgrade job sends) can hold or reopen starts, so an agent on the node cannot shut the queue. `drain` in `last.json` records when the hold began (`startedAt`), how many runs were queued then and at the end (`heldAtStart`, `heldAtEnd`), how long it took to reach no running task (`idleAfterSeconds`), when starts were reopened, if they were (`reopenedAt`), and what the old daemon's queue did at the switch: chat messages kept for replay (`keptAtSwitch`), runs from other agents or machines carried across to the new daemon (`carriedAtSwitch`) and other waiting runs answered `the daemon is restarting` (`refusedAtSwitch`; the workflow steps, scheduled jobs and plan steps among them are picked up as above). When the old daemon left no such record, the log says `no record of the old daemon's queue at the switch in …` and both counts are absent. An older daemon that cannot hold starts logs `this daemon cannot hold new run starts` and the upgrade waits for idle as before.

Once the new release answers `/health`, two more checks run (#2227):

- **Version check.** Every mesh peer in `agentx.json` is asked for its `/health`. A peer on another version or commit, or one that doesn't answer, is logged as `VERSION SKEW` and listed under `peerSkew` in `last.json` and on the `RESULT` line. The upgrade is still `ok`: the peer is upgraded on its own. Whoever ran the upgrade tells DevOps.
- **Hub check.** The dashboard's real page (`/`) must answer 200 with an HTML page, and the chat route (`/api/app/conversations`) must answer JSON below 500 (a `401` for an unpaired device counts as answering). The result is under `hub` in `last.json`. If either fails while `/health` is fine, the upgrade ends with `RESULT degraded`. It is not rolled back: only a failed `/health` rolls back.

After a `RESULT ok` upgrade only, every symlink in the node's bin folder and global `node_modules` that points into another release folder (such as `agentx.target -> …/agentx-release-<sha>/dist/cli.js`, the global `agentx` CLI) is moved to the same path in the new folder, logged as `link moved: …` and listed in `cliLinks` in `last.json`; this runs also with `--keep-releases 0`. Then old release folders are deleted (#2495). A release folder is one beside the new one, with the same name up to its last `-` (such as `agentx-release-`), that holds `dist/cli.js` and has no `.git` entry (dev worktrees such as `agentx-2495` are never touched, and nothing is pruned when the new folder is itself a worktree). The new folder and the one it switched from are always kept, then the newest others up to `--keep-releases` (2 by default, so just those two). A folder changed after the new one (built or staged for the next upgrade) is not old: it is always kept, outside that count, logged as `release kept, newer than live: …` and listed in `keptNewer` (#2517). A folder named by any settings file in `~/Library/LaunchAgents`, by a running process or by a symlink that could not be moved is never deleted; this is checked again just before each delete, and the log says `release kept, in use: …`. Each delete is logged with its size (`release deleted: … (0.45 GiB)`), then one `releases: kept …, deleted …, freed …` line. `releases` in `last.json` lists `pruned` (folder and bytes), `keptInUse` and `freedBytes`; when pruning stopped, `error` says why (if the process list cannot be read, nothing is deleted). Nothing is deleted on `degraded`, `rolled-back`, `down` or `refused`.

**The desktop app follows the release.** Once the new daemon answers (on `ok` and `degraded`), the upgrade checks the AgentX desktop app (`AgentX.app` in `~/Applications` or `/Applications`). Every build of the app carries a stamp of the sources it was built from. When the new release's `apps/desktop` differs from that stamp, or the app has no stamp yet, the upgrade builds the app from the release, puts it in place of the old one and starts it again if it was running. This takes a few minutes; nothing is rebuilt when `apps/desktop` did not change. The log says `desktop app: rebuilt`, `unchanged`, `not-installed` (the upgrade never installs the app: `agentx desktop orb` does) or `skipped`, and `desktop` in `last.json` holds the app, the build it had (`from`) and the one it has now (`to`). If the build fails, the old app stays as it was and keeps running, the `RESULT` line says `desktop app NOT rebuilt, still the old build: …`, and the daemon is not rolled back. `--no-desktop-app` leaves the app alone. To see which build the app runs, look at the line above **Quit AgentX** in its menu, or at `desktop` in the daemon's `/health` (`stale: true` means it was not built from this release).

Options:

| Option | What it does |
|---|---|
| `--expect-version <version>` | Refuse to start unless the release folder reports this version. |
| `--timeout <minutes>` | How long to wait for running tasks to finish, with new run starts held. The default is 60. When the wait runs out, nothing is changed and new runs start again. |
| `--force` | When `--timeout` runs out, upgrade anyway. Running tasks still get the usual time to finish. |
| (default) | The upgrade waits only for runs in the owner's own chats and in clients' chats: people listed in `people` with the role `owner` or `client`. Other people's chats and the agents' own work (one agent asking another, request loops, schedules, workflow steps, GitHub and GitLab events) are not waited for. They get the usual time to finish, then they are stopped. The log names each one, and so does `cut` in `.agentx/upgrade/last.json`. With none of these runs going, the switch starts at once. A daemon older than this rule marks no runs, so then every run off the agents' own channels is waited for. |
| `--wait-all` | Wait for every run to finish, the agents' own work included: the full-idle wait used before. |
| `--people-only` | The default now; kept so older commands still work. |
| `--boot-timeout <minutes>` | How long the new daemon may take to answer before rolling back. The default is 5. |
| `--keep-releases <n>` | Release folders kept after an ok upgrade, the new one and the one switched from included. The default is 2; `0` keeps every folder. |
| `--no-desktop-app` | Do not rebuild the installed desktop app, even when the release changes it. |
| `--no-follow` | Start the upgrade and return straight away. Read the log or `.agentx/upgrade/last.json` later. |
| `--dry-run` | Show what would change, without changing anything. |

This command works with launchd only. On Linux, point the systemd unit at the new release, then run `agentx daemon restart --reload-service`.

## Restart from the dashboard

The dashboard can ask a node to restart itself as soon as no task is running. This needs launchd or systemd, because a service manager has to start AgentX again after it exits. On a daemon started by hand, use the terminal command above.

1. **Browser:** open the dashboard. In **Search agents and pages** at the top of the side menu, type **Sessions** and open it. You can also open `/hub#page=home&pane=sessions`.
2. **Browser:** under **Machines**, find the node's card, then select **Restart when idle**.

   ![Machine cards on Sessions: Restart when idle, the Claude Code sessions attached with their agent and start time, and Connect a CLI session](/screenshots/wall/live-machines.png)
3. **Browser:** the button reads **Restart once idle?**. Select it again within a few seconds to confirm.
4. The card shows **Restart waiting · 2 running · until 14:30** while it waits. To call it off, select **Cancel restart**.
5. When no task is running, it shows **Restarting…**, is unreachable for a few seconds, then comes back **up**.

The node waits up to 30 minutes, then restarts anyway. It refuses straight away, with a message saying why, when nothing would start it again:

- It was started by hand.
- On a Mac, the `.plist` has no `KeepAlive`, or sets it to `false`.
- On Linux, the unit has `Restart=no` (the default), `on-abnormal`, `on-abort` or `on-watchdog`. Set `Restart=always` to use the button.

With `Restart=on-failure`, or a Mac `KeepAlive` that only restarts after a failed exit, AgentX exits with code 75 so that the service manager starts it again.

Only you can use the button: the dashboard asks for its key (`dashboard.token`) when one is set, and the node takes the request only from the same machine or from another node with its mesh token. Pages from other websites are refused.

## Stop and start by hand

1. **Terminal:** stop the daemon. The command waits until running tasks have finished:
   ```sh
   agentx daemon stop
   ```
   If tasks are running, it says so and waits. It prints `Daemon stopped` when it's done.
2. **Terminal:** start it again:
   ```sh
   agentx daemon start --detach
   ```

Don't start the daemon again before `stop` has finished: two daemons would compete for the same port.

## Give a background service enough time

If AgentX runs as a service that the system starts for you, the system decides how long to wait before forcing it closed. Its default is shorter than AgentX needs, so set it once.

**On Linux (systemd):**

1. **Terminal:** open an override file for the service (named `agentx` here; use your service's name):
   ```sh
   sudo systemctl edit agentx
   ```
2. Add these lines, then save:
   ```ini
   [Service]
   TimeoutStopSec=360
   KillMode=mixed
   ```
   `TimeoutStopSec` gives AgentX 6 minutes to finish. `KillMode=mixed` sends the stop request to AgentX only. Without it, systemd also stops the agents' own programs at the same moment, and the running tasks fail straight away.
3. **Terminal:** reload systemd's settings:
   ```sh
   sudo systemctl daemon-reload
   ```

**On a Mac (launchd):**

1. **Terminal:** open the service's settings file in `~/Library/LaunchAgents/` (for example `com.example.agentx.plist`).
2. Add this inside the main `<dict>`:
   ```xml
   <key>ExitTimeOut</key>
   <integer>360</integer>
   ```
   Without it, macOS forces AgentX closed after about 20 seconds.
3. **Terminal:** reload the service so the setting applies:
   ```sh
   agentx daemon restart --when-idle --reload-service
   ```
   This unloads the job, waits until macOS has let it go, then loads the settings file again. Running the two `launchctl` commands back to back can fail, because the second one runs before the first has finished, and AgentX then stays stopped.

## Change how long it waits

The daemon waits up to 5 minutes for running tasks. To change that for every agent:

1. **Terminal:** in the folder with `agentx.json`, set the wait in seconds:
   ```sh
   agentx config set shutdown.drainTimeoutSeconds 600
   ```
2. Raise the service's stop time to at least a minute longer (`TimeoutStopSec` or `ExitTimeOut`, [as above](#give-a-background-service-enough-time)), or the system will force AgentX closed first.

Some agents do work that takes much longer, such as rendering a video. You can give only those agents more time, and keep the short wait for the rest:

1. **Terminal:** set the agent's own wait, in seconds (here for an agent named `editor`):
   ```sh
   agentx config set agents.editor.drainTimeoutSeconds 1800
   ```
2. Raise the service's stop time above the longest of these waits.

A stop then waits as long as the longest wait among the agents that are still busy. An agent's own wait can make a stop longer, never shorter.

The older `AGENTX_DRAIN_TIMEOUT_MS` setting (in milliseconds, in the `.env` file next to `agentx.json`) still works. It is used only when `shutdown.drainTimeoutSeconds` is not set.

A task still running when the wait ends is stopped. It reports `killed by daemon restart (drain limit …s, requested by …)`, not a time limit of its own, and nothing is posted to its chat. When AgentX starts again, the task is picked up again or reported, as described below.

<!-- No screenshot: every step is a terminal command or a settings file. -->

## Hold restart requests, or give them a daily time

A deploy script can ask for "restart when idle" and, after the wait, restart anyway. If your agents do long work, such as rendering a video, that wait cuts it off. You can make AgentX refuse that, and hold requests from anyone but named requesters until a quiet hour:

1. **Terminal:** in the folder with `agentx.json`, allow only the requesters you name (a regular expression matched against the request's `by`), and pick the daily time at which everyone else's request runs:
   ```sh
   agentx config set shutdown.restart.allowBy '^(operator|restart-window)'
   agentx config set shutdown.restart.window 03:00
   ```
2. **Terminal:** make every request idle-only, so a wait that runs out gives up instead of restarting:
   ```sh
   agentx config set shutdown.restart.forbidOnTimeoutRestart true
   ```
3. Restart AgentX once (at a quiet moment) so it reads the new settings.

From then on, a request from a deploy script gets the reply `state: "deferred"` with the time it will run, and the dashboard shows it as waiting. At that time AgentX waits up to `windowWaitMinutes` (3 hours by default) for a moment with no task running, then restarts; if that moment never comes, it gives up and nothing is cut off. A request from a requester you named runs at once, as before. Without a `window`, held requests are refused with HTTP 403.

Every reply to `POST /daemon/restart`, and `GET /daemon/restart`, now lists the tasks a restart would cut off, with the agent, the chat, the step and how long each has been running, so a deploy script can decide for itself.

<!-- No screenshot: every step is a terminal command or a settings file. -->

## Work that gets cut off anyway

Some work still gets cut off: a task that runs longer than the wait, a crash, or a machine that loses power. When AgentX starts again, it looks at every task that was cut off and decides what to do with each one:

| The task came from | What happens |
|---|---|
| A chat (Telegram, WhatsApp, GitLab, GitHub, Slack…) in the last 30 minutes | It's picked up again. The chat gets a short note first: "AgentX restarted while working on this. Picking it up again." The answer arrives in the same chat. |
| A chat another node received and passed to this one (a GitLab event that arrives on your server, for an agent that lives on your Mac) | It's picked up again, and the note and the answer are posted through the node that received it. Both nodes need this version; if that node is down, you get the "didn't resume" message instead. |
| A scheduled job | Nothing. The next scheduled run does the work. |
| A workflow step | Reported. The workflow decides whether to retry. |
| A step of a [request's plan](./tracked-plans.md) | The step is not blocked. Within a minute of the restart, the plan hands it to its agent again, as `agentx requests step <id> <step> --retry` would. You are not told. |
| One agent asking another, when the run knows which agent asked | It's picked up again, and the answer is handed to the agent that asked, as a new turn, with a note saying the work was cut off and run again. That agent then decides what to do with it. |
| Anything else (voice, webhooks, the API) | Reported, because nothing would deliver the answer. |
| Anything older than 30 minutes | Reported. |

"Reported" means the task isn't run again. Its chat gets a note saying so, or, when there's no chat, you get one message listing them (at `notifications.destination`).

A task that is picked up again is told it was interrupted, along with the steps it had already taken, and asked to check before repeating anything that affects the outside world, such as posting a message, pushing code or deploying.

### Helpers that a restart stops

An agent can hand part of a task to a helper that works in the background, for example a builder that writes code in its own copy of a project (a "clone"). Helpers run inside the agent's task, so a restart stops them too, and they are not started again. Their unsaved changes stay in their folders.

When AgentX starts again, it looks at every folder the cut-off task named in its steps. For each folder that is tracked by git and still holds changes that were never committed (saved in git), or commits that were never pushed (sent to the shared copy), it lists the folder, its branch, and what is unsaved:

- **The task is picked up again:** the agent is told which helpers were stopped and which folders still hold unsaved work, so it can finish that work instead of starting over. It is asked to check first that the work is its own, because a shared folder can hold someone else's changes.
- **The task is not picked up:** you get the list in the message at `notifications.destination`, under "These folders still hold unsaved work".

Either way, each folder is also written to the log, in a line like `[resume] dev-agent t1: unsaved work in /tmp/app-12 (branch 12-new-form): 3 changed files not committed`.

Each folder is shown the way the task named it. On a Mac, `/tmp/app-12` stays `/tmp/app-12`, even though the Mac stores it under `/private/tmp`. Folders with nothing unsaved are left out. AgentX only reads the folders; it never commits, pushes or deletes anything in them.

To stay safe, AgentX never picks the same task up twice:

- A task cut off again while being picked up is reported, not retried.
- After 3 restarts within 10 minutes, it stops picking tasks up and reports them instead. A task that keeps crashing AgentX can't keep doing so.

### Change what gets picked up

Set these in `agentx.json` under `resume`. Every value shown is the default:

```json
"resume": {
  "enabled": true,
  "maxAgeMinutes": 30,
  "maxAttempts": 1,
  "reportOnlyChannels": [],
  "directChannels": [],
  "crashLoop": { "restarts": 3, "windowMinutes": 10 }
}
```

- `reportOnlyChannels`: chats whose tasks are only reported, never picked up. For example `["gitlab"]`.
- `directChannels`: non-chat sources to pick up anyway, such as `["voice"]`. Their answer isn't delivered anywhere; only the work gets done. Add a source only when the work is what matters.
- `"enabled": false` turns picking up off; everything is reported.

## Work that runs past its time limit

Each agent has a time limit for one run, `maxExecutionMinutes` (20 minutes unless you change it). When a run passes it, AgentX stops the run, and the run's [job](/dashboard/jobs) carries the work on. The daemon wakes the job: a new run starts in the same conversation, under the job's caps of runs and cost. The agent is told that its last run hit its time limit, and which steps it had already taken. Whoever asked gets the time-limit error at once, saying which job continues it. The new run states the job's state when it ends, as every run of agent work does.

The same exceptions apply as after a restart:

| The run came from | What happens |
|---|---|
| One agent asking another, the API, an issue mention | Its job is woken. |
| Your own request in a chat | It ends with the time-limit error. The request's own checks bring it back to you. |
| A scheduled job | It ends with the time-limit error. The next scheduled run does the work. |
| A workflow step | It ends with the time-limit error. The workflow decides whether to retry. |
| Another node (the agent lives there) | That node picks it up itself. |

When the work is handed to its job, the error ends with `Its job <id> continues it in a new run.` When it is not, the error says why, for example `Claude Code timed out after 30m. … It was not continued (no job's wake took it: no job, the wake is off, or the job is at its cap).`

How many times one job is woken, and what its runs may cost, are the job's caps (`requests.jobs.wake.maxWakes` and `maxCostUsd`). The older time-limit continuation count is gone; an `agentx.json` that still has it starts as before, without it.

Set it in `agentx.json` under `resume`. The value shown is the default:

```json
"resume": {
  "timeLimit": { "enabled": true }
}
```

- `"enabled": false` turns it off: a run that passes its time limit ends with the error and its job stays blocked.

If a kind of task always needs longer, raise the agent's `maxExecutionMinutes` instead.

## Check it worked

To check the restart command:

1. **Terminal:** while an agent is working on something, run `agentx daemon restart --when-idle`.
2. It prints `Waiting: 1 task(s) running...`, then `No tasks running.` once the agent has answered.
3. It ends with `Daemon is back (PID …) after …s.`
4. **Terminal:** `agentx daemon logs` shows `Shutdown: SIGTERM requested by agentx daemon restart (…); 0 task(s) in flight; …`

To check the dashboard button:

1. **Browser:** on the Hub's **Sessions** page, select **Restart when idle** on a machine's card, then **Restart once idle?**.
2. The card shows **Restart waiting**, then **Restarting…**, then **up** again.
3. **Terminal:** on that node, `agentx daemon logs` shows `Restart when idle: no tasks running`, then `Shutdown: restart requested by restart-when-idle from the dashboard (…)`.

To check which version is running after an update:

1. **Terminal:** ask the daemon (use your `node.bind` address):
   ```sh
   curl -s http://127.0.0.1:18800/health
   ```
2. Read three values near the top of the answer:
   - `version`: the AgentX version the daemon is running, for example `"0.61.0"`.
   - `commit`: a short code that identifies the exact build, or `null` when AgentX was built outside a git folder or runs straight from source.
     If it ends in `-dirty`, the build had local changes, so it doesn't match that commit exactly.
   - `startedAt`: when this daemon started.
3. These describe the program that is running, not the files on disk. If `version` is still the old one, or `startedAt` is older than your update, the daemon hasn't restarted yet: restart it as above.

To check a plain stop:

1. **Terminal:** while an agent is working on something, run `agentx daemon stop`.
2. **Terminal:** open the log with `agentx daemon logs`. You should see, in order:
   - `Shutdown: SIGTERM requested by agentx daemon stop (…); 1 task(s) in flight; …`
   - `Draining 1 in-flight task(s) …`
   - `Drain complete (…ms)`
3. The agent's answer arrives as usual, and `stop` prints `Daemon stopped`.

To check that cut-off work is picked up:

1. **Terminal:** while an agent is answering a chat message, force AgentX closed, for example with `kill -9` on the daemon's process.
2. **Terminal:** start the daemon again.
3. Within a few seconds the chat shows the "Picking it up again" note, then the answer.
4. **Terminal:** `agentx daemon logs` shows `Resume: 1 resumed, 0 reported, 0 skipped, 0 failed`.

To check that a stopped helper's work is listed:

1. **Terminal:** ask an agent to start a background helper that changes a file in a git folder, such as `/tmp/app-12`, without committing.
2. **Terminal:** while the helper works, force AgentX closed (`kill -9` on the daemon's process), then start it again.
3. **Terminal:** `agentx daemon logs` shows `[resume] … unsaved work in /tmp/app-12 (branch …): 1 changed file not committed`.

To check that work past its time limit is picked up:

1. **Terminal:** on a test agent, set `maxExecutionMinutes` to `1` in `agentx.json`.
2. **Browser or chat:** ask that agent for something that takes a few minutes.
3. **Terminal:** after a minute, `agentx daemon logs` shows `[resume] … stopped at its 1m time limit; its job <id> continues it`, then `[jobs] <id>: stopped at its time limit, wake armed`.
4. **Browser:** the [Jobs page](../dashboard/jobs.md) (`/hub#page=jobledger`) shows the job as `continue`, then a new run on it within a minute.
5. **Terminal:** set `maxExecutionMinutes` back.

To check an upgrade on a Mac:

1. **Terminal:** run `agentx daemon upgrade <release-folder> --dry-run`. It names the release folder in use now and the new one.
2. **Terminal:** run it again without `--dry-run`. It logs `new run starts held` and ends with `RESULT ok`, also on a busy node with runs waiting in the queue.
3. **Terminal:** `curl -s http://127.0.0.1:18800/health` shows the new `version`.
4. **Terminal:** `launchctl list | grep upgrade` lists no running upgrade job, and `ls ~/Library/LaunchAgents | grep upgrade` lists nothing.

A restart by systemd or launchd shows `from systemd` or `from launchd (…)` in the first line, instead of `requested by`.

## If something is wrong

- **`restart` says `The daemon is not answering`:** AgentX isn't running, or listens on another address. Check `node.bind` in `agentx.json`, then start it with `agentx daemon start --detach` or through its service.
- **`restart` stops and prints a `sudo systemctl restart …` command:** `sudo` needed a password and no terminal was attached. AgentX is still running. Run the printed command yourself, or allow that one command in `sudoers`.
- **`restart` says `The daemon did not come back within 5 min`:** the new daemon didn't start, or starts slowly. Check `curl -s http://127.0.0.1:18800/health` once more. If it still doesn't answer, run the `Start it with:` command it printed, then read `agentx daemon logs`.
- **`upgrade` says `Another upgrade is running`:** wait for it to end. Its log is the newest `.agentx/logs/upgrade-*.log`.
- **New runs do not start after an upgrade ended:** run `agentx queue`. If it shows `Starts held`, the hold ends by itself at the time it shows; to end it now, from the AgentX folder run `curl -s -X POST -H "x-agentx-operator: $(cat .agentx/operator.key)" http://127.0.0.1:18800/daemon/upgrade/hold/release`.
- **`upgrade` ends with `RESULT refused`:** nothing was changed. The reason follows: tasks still running (raise `--timeout` or add `--force`), the wrong version, a settings file that doesn't run a release folder, or `better-sqlite3 does not load with the daemon's Node`. For that last one, run the `pnpm rebuild better-sqlite3` command it prints inside the release folder, then run `upgrade` again. If the reason is `daemon did not answer 24 checks in a row`, AgentX stopped answering for about 10 minutes while the upgrade waited for it to be idle: check `curl -s http://127.0.0.1:18800/health`, then run `upgrade` again. A daemon that is only slow for a minute or two no longer stops the upgrade.
- **`upgrade` ends with `RESULT rolled-back`:** the new release didn't answer in time and the old one is running again. Read `agentx daemon logs` for why the new one failed to start.
- **`upgrade` ends with `RESULT degraded`:** the new release runs and answers `/health`, but the Hub page or the chat route failed. Read `hub` in `.agentx/upgrade/last.json`: its `detail` says why each check failed, such as `fetch failed: connect ECONNREFUSED 127.0.0.1:4202`. Then read the dashboard logs, `~/.agentx/logs/dashboard-stdout.log` and `~/.agentx/logs/dashboard-stderr.log`. Nothing was rolled back.
- **`upgrade` ends with `RESULT ok` but says `peer and Hub checks skipped`:** the upgrade worked, but `agentx.json` did not load when the checks ran, so no peer or Hub was checked. `checksSkipped` in `.agentx/upgrade/last.json` gives the error. Fix `agentx.json`, then open the Hub to check it by hand.
- **`upgrade` ends with `RESULT down`:** neither release answers. Run the `launchctl bootstrap …` command it printed. The old settings files are in `.agentx/upgrade/backup-<time>/`.
- **`upgrade` ends with `RESULT killed`:** the upgrade job itself was stopped (`SIGTERM`, `SIGHUP` or `SIGINT`). The reason says how far it got and what it left:
  - `before the switch; nothing changed`: the old release still runs. Run `upgrade` again.
  - `after the settings files were switched, before any restart; files restored to …`: the settings files were put back on the old release and the daemon was not restarted. Run `upgrade` again.
  - `restoring them FAILED (…), they still point to …`: the settings files still name the new release, so the next launchd start boots it. The reason ends with the backup folder; copy those files back by hand if you want the old release.
  - `while the daemon (…) was restarting`: the files are left on the new release, since the daemon may already run it. Check `curl -s http://127.0.0.1:18800/health` first; the reason names the backup folder.
  - `after the upgrade; the daemon (…) answers <version> on …`: the new release is up and answers `/health`, and the settings files stay on it. The other jobs, the peer and Hub checks, the release prune or the desktop app rebuild did not finish. Run `upgrade` again only for those, or reload the other jobs and rebuild the desktop app by hand.
  - `during the roll-back; settings files restored to …`: the files are back on the old release, but the daemon may be down. Check `/health` first.
- **`restart --abort-on-timeout` exited with `Not restarting`:** tasks were still running when the wait ran out. Try again later, or raise `--timeout`.
- **The dashboard says `would not start AgentX again`:** set `KeepAlive` to `true` in the `.plist`, or `Restart=always` on the unit, as the message says. Or use `agentx daemon restart --when-idle` in a terminal.
- **The dashboard has no Restart when idle button:** the node runs an older AgentX. Update it first.
- **The restart button gives `401` for another node:** the dashboard needs that node's mesh token in `dashboard.daemons`.
- **Tasks still fail right away on a Linux service:** check `systemctl show -p KillMode agentx`. It must say `mixed`.
- **The log shows no `Shutdown:` line at all:** the system forced AgentX closed before it could start. Raise `TimeoutStopSec` or `ExitTimeOut` as above.
- **`Drain timeout after … task(s) still in flight`:** a task took longer than the wait and was stopped. The next line, `Interrupted … run(s): killed by daemon restart (…)`, says which limit applied and who asked for the restart. Raise `shutdown.drainTimeoutSeconds`, or the busy agent's own `drainTimeoutSeconds`, and the service's stop time with it.
- **A task says `timed out after 90m` although it ran for a few minutes:** the daemon that ran it is older than this fix. After an update, a task a restart cuts off says `killed by daemon restart` instead.
- **`stop` says the daemon is still finishing tasks:** wait, then check with `agentx daemon status` before starting it again.
- **Another tool got `503 daemon is restarting`:** it asked for new work during a restart. It can try again a little later.
- **A chat task wasn't picked up:** the log line starting `[resume]` says why. The usual reasons are that it was older than 30 minutes, it was already a second attempt, or there were several restarts in a row.
- **A helper's work isn't listed after a restart:** AgentX only finds folders the task named in its steps, such as `cd /tmp/app-12`. A folder the helper never named, or one that isn't tracked by git, can't be found. Look for it by hand, and ask agents to work in a folder they name in their commands.
- **A plan step shows blocked with `killed by daemon restart`:** it was cut off by a version from before this change. Run `agentx requests step <id> <step> --retry`. Newer versions hand such a step back on their own; the daemon log says `cut by a restart; handed to it again after the restart`, or `cut by a crash; …` when the daemon stopped without a drain (a crash, `kill -9`, a power cut).
- **A task that passed its time limit wasn't picked up again:** the log line `[resume] … not continued — …` says why: it was a scheduled job or a workflow step, or no job's wake took it (no job, jobs turned off, or the job at its cap). Raise the agent's `maxExecutionMinutes` if the task always needs longer.
- **You got a "didn't resume" message you didn't expect:** that task came from somewhere with no chat to answer in. Send the request again, or add its source to `directChannels`.
