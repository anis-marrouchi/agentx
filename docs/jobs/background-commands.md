# Leave a long command running

Some commands take longer than an agent should wait: a build, a video render, a job on a server. With `agentx background` the agent starts the command, ends its run, and is woken once when the command ends.

The wake says how it ended:

- **It ended**: with its exit code (the number a command gives back: `0` means it worked, anything else means it failed).
- **It died**: it was stopped from outside, so there is no exit code.
- **It never started**.

The agent is told even if AgentX restarted in the meantime. This works on Mac and Linux, not on Windows.

## Start a command

Agents are told about this command, so you can ask in plain words: "render the video in the background and tell me when it is ready". The agent then does this in its own run:

1. **Terminal:** put the command after `--`:
   ```sh
   agentx background -- pnpm build
   ```
   It answers at once:
   ```text
   Started cmd-1a2b3c4d. You are woken once when it ends, with its exit code. You can end this run now.
   Output: /srv/agentx/.agentx/background/cmd-1a2b3c4d/output.log
   ```
2. End the run. If the work is a job, state it as waiting on that id.

For a command that uses pipes or `&&`, pass it to a shell:

```sh
agentx background -- sh -c 'pnpm build && pnpm test'
```

For a job on a server, keep the connection open for as long as the job runs. The exit code is then the job's own:

```sh
agentx background --label "nightly export" -- ssh build-host './export.sh'
```

If the connection drops, `ssh` ends with `255`. The job on the server may still be running, so look there before you start it again.

::: tip Passwords and keys
The label is the command itself unless you give one, and it is stored and shown in the wake. If the command holds a password or a key, give a `--label`. Better still, keep the secret in a file the command reads.
:::

For work that needs a lot of memory, use both commands, so it also [waits for room](/jobs/session-queue#let-heavy-work-take-turns):

```sh
agentx background --label build -- agentx heavy --mem 4096 -- pnpm build
```

## How the agent is woken

| When the command ends | What happens |
|---|---|
| Its job is still open | The job's next run starts, with the exit code. |
| A run is on that job or chat | AgentX waits for that run to end, then wakes the agent. |
| The job is closed or blocked, or there is none | A run starts in the chat the command came from. An agent gets at most 6 of these an hour. |
| The job reached its limit of wakes or cost, or the 6 runs are used up | The agent reads it at the start of its next run. |

Commands that end together for the same job or chat are told together, up to 3 in one wake.

An agent can have 20 commands running at a time. The output is deleted 7 days after the agent was told.

## What a restart does

On a Mac, the command goes on while AgentX restarts.

On Linux, a service started by systemd normally stops everything it started, this command included. The agent is then told that it died once AgentX is back. To let commands go on, set `KillMode=process` for the service, in the file described in [Give a background service enough time](/jobs/restart-safely#give-a-background-service-enough-time). Other programs AgentX started are then left running too.

## Check it worked

1. In a chat, ask an agent: "Run `sleep 30` with agentx background and tell me when it ends."
2. The agent answers with an id that starts with `cmd-`.
3. After about half a minute a new run of that agent starts. **Terminal:** find it in the log of AgentX: a line with `[background]`, the id and `ended with exit code 0`.

## If something is wrong

| What you see | What to do |
|---|---|
| `run this from an agent's own run on this machine` | The command was typed in your own terminal. Only an agent's run can be woken: ask the agent to start it. |
| `the daemon at … cannot be reached` | AgentX is not running. Start it, then try again. Nothing was started. |
| `the daemon at … is on another machine` | Take `--node` away, or give the address of AgentX on this machine. |
| `it needs /bin/sh` | This machine is not a Mac or Linux. The command is not supported there. |
| `already has 20 background commands running` | Wait for one to end, or stop one. |
| Exit code `127` | The program was not found. Check its name, or give its full path. |
| "stopped without an exit code" after each restart on Linux | systemd stopped it. See [What a restart does](#what-a-restart-does). |
| It ended, but no run started | Look for `[background]` in the log. A run may still be on that job or chat: the wake comes after it. |
