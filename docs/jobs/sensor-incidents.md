# Let the right agent handle a machine problem

When the machine runs low on disk or memory, or work starts piling up, someone has to notice and fix it. In AgentX the work is split in two:

- A **sensor** reads one thing on the machine, such as free disk. When the reading crosses its line, the sensor sends an **event** (a short named message on the node's event bus). The sensor never fixes anything itself.
- The **owner** is the agent that listens for that event. It is woken, looks at the problem and fixes it.

Every problem a sensor raises becomes an **incident**. An incident stays on the list until its reading is back to normal, or until a person closes it. If no agent owns it, or the owner cannot fix it for good, it is listed as **unhandled**, so it is never lost.

## The sensors

| Event | Sent when | Line (setting) |
|---|---|---|
| `machine.disk_low` | Free disk on the volume the daemon runs from is under the line | `diskLowMB`, 5120 |
| `machine.memory_low` | Memory a new program could get without swapping is under the line | `memoryLowMB`, 1024 |
| `machine.swap_high` | Swap in use (disk space the system uses when memory runs out) is over the line | `swapHighMB`, 8192 |
| `program.memory_high` | An AgentX program (daemon, board, speech, an agent session) holds more memory than its own limit for 3 readings in a row, or grows steadily. Counted by macOS memory footprint, not RSS | `selfCare.programLimitsMB`: daemon 1500, board 800, speech 1000, agent session 1500 (starting values, not measured) |
| `session.limit` | The Claude plan's 5-hour window is nearly used up | `sessionLimitShare`, 0.9 |
| `queue.held` | This machine has held a run in the [session queue](/jobs/session-queue) longer than the line. A run that waits for its own busy agent does not count | `queueHeldMinutes`, 15 |
| `channel.down` | A channel this node runs is down or switched off (one set up only on another node does not count) | none: up or down |

Each event has a matching "back to normal" event: `machine.disk_ok`, `machine.memory_ok`, `machine.swap_ok`, `program.memory_ok`, `session.limit_ok`, `queue.held_ok` and `channel.down_ok`. It closes the incident. While a line stays crossed, the event is sent again every hour (`repeatMinutes`), so an owner whose first try did not work is woken again.

The sensors read every minute. A reading must come back past the line by 10% (`margin`) before it counts as normal again, so a value hovering at the line does not open and close the incident over and over.

## Make an agent the owner

1. Open the daemon's config file (`agentx.json`).
2. Under the agent that should handle the problem, add a subscription with `delivery` set to `wake`:

   ```json
   "agents": {
     "ops": {
       "subscriptions": [
         { "kinds": ["machine.disk_low", "machine.memory_low", "machine.swap_high"], "delivery": "wake", "maxPerHour": 2 }
       ]
     }
   }
   ```

3. In a terminal, reload the daemon: `agentx daemon reload`.

Any agent whose `wake` or `notice` subscription matches the event counts as its owner. A `pull` subscription only reads events; it does not make the agent an owner.

The owner's run starts even when the machine is short of what the event reports. In the [session queue](/jobs/session-queue), an incident wake has critical priority, so it does not wait behind normal work or for swap or load. A `machine.*` event raised on this machine also gets past its own shortage: the `machine.memory_low` owner starts while memory is short, and the `machine.disk_low` owner starts while disk is low. A disk under 500 MB still holds it, because the run needs room to write.

## What the owner does

The owner is woken with the event, for example `machine.disk_low: free disk 3.1 GiB, under the 5.0 GiB line`. It then:

1. Fixes it. For disk, AgentX has a ready fix: run `agentx self-care fix disk` in a terminal. It clears the npm and pnpm caches, deletes release folders beyond the last 2, and archives old conversations if disk is still low and [an archive](/reference/config-operations#selfcare-archive) is set up. It prints free disk before and after.
2. Says what it did, by sending an event back with the incident's name as `ref`:
   - `incident.handled`: fixed. The incident closes when the next reading is back to normal. If the next reading is still low, the incident shows as being with the owner again.
   - `incident.no_fix`: there is no lasting fix (for example, the disk is simply too small). The incident shows as unhandled, with the owner's words, so a person sees it.

   From inside an agent's run, the `agentx_emit` tool does it. From a terminal, name the owner with `--by`: `agentx events emit incident.handled --ref machine.disk_low --by ops --summary "cleared caches, 9 GB free"`. A word from someone who is not an agent of this node is not counted.

## See the incidents

In a terminal, run `agentx incidents`:

```text
Incidents: 2 open, 1 unhandled
  UNHANDLED  machine.swap_high: swap in use 9.2 GiB, over the 8.0 GiB line, since 2026-01-05 10:12. Owner: nobody. no agent listens for machine.swap_high
  with owner machine.disk_low: free disk 3.1 GiB, under the 5.0 GiB line, since 2026-01-05 10:11. Owner: ops. ops: running
```

Unhandled incidents come first. An incident is unhandled when:

- no agent listens for its event;
- the owner's run for it was skipped, given up, failed or timed out;
- the owner said there is no lasting fix.

`agentx queue` prints the same list under the queue. Other forms:

- `agentx incidents --closed 10` adds the last 10 closed incidents.
- `agentx incidents close machine.swap_high "known, more memory ordered"` closes one by hand.
- `GET /api/incidents` returns the list as JSON: `open`, `closed` and `unhandled`. A closed incident has `closedAt` (when it closed) and `closedBy`: `recovered` (the reading came back) or `person` (closed by hand), with `closeText`.

## Toasts in the Hub and the desktop app

Every open incident also shows as a small toast at the bottom right of the Hub, so in the desktop app too. It says what is wrong and which agent has it (or why no agent has it). It stays on screen until the sensor reports the problem cleared, then goes away by itself. Closing a toast hides it in that window only; the incident stays in `agentx incidents`. Only the machine's owner sees these toasts.

## Settings

All under `incidentSensors` in `agentx.json`. See [the config reference](/reference/config-operations#incidentsensors).

## Check it worked

1. Run `agentx incidents`. It prints `Incidents: none open` on a healthy machine.
2. Run `agentx daemon logs` and look for lines starting with `[sensors]`: each event the sensors send is logged there.

## If something is wrong

- **`HTTP 404 … (the daemon is older than this command)`**: the daemon runs an older AgentX. Upgrade it, then try again.
- **An incident says "no agent listens"**: add a `wake` subscription for that event to the agent that should own it (see above).
- **An incident stays "with owner" for hours**: the owner's run did not fix it. Read its run in the Hub, or ask the owner to send `incident.no_fix` so it is visible as unhandled.
- **No sensor lines at all**: check `incidentSensors.enabled` is `true` and that the daemon's environment does not set `AGENTX_SENSORS=off`.
