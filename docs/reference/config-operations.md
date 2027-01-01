# Configuration: dashboard, mesh and optional layers

This page lists every `agentx.json` setting for the dashboard, the mesh (other AgentX machines), voices, screen capture and the optional layers: business, boards, the intent graph and typed decisions. For the other sections, see the [Configuration reference](./config.md).

Each table gives the key, the kind of value it takes (its type), the value used when you leave it out (its default), and what it does. "required" means the file is rejected without it. A `<id>` in a heading is a name you choose.

## dashboard

The dashboard is the web page served by `agentx board serve`. See [Dashboard](/dashboard/).

| Key | Type | Default | What it does |
|---|---|---|---|
| `dashboard.enabled` | boolean | `false` | Turns the dashboard server on. |
| `dashboard.port` | number | `4202` | Port the dashboard listens on. |
| `dashboard.bind` | string | `"127.0.0.1"` | Address the dashboard listens on. Keep it local unless a reverse proxy sits in front ([your own address](/jobs/reverse-proxy)). |
| `dashboard.token` | string | — | Bearer token required for changes made through the dashboard and for its admin data, such as the Cost and Ledger pages' spend and budgets, the errors, checks and live log in Settings › Diagnostics, and the Activity map. Pages served by the dashboard send it for you. For live views, the page swaps it for a pass that works for one minute, so the token itself never goes in a web address. Unset means no token is needed. |
| `dashboard.daemonUrl` | string | `"http://localhost:18800"` | The main daemon the dashboard reads live data from. |
| `dashboard.daemons` | list of objects | `[]` | Extra daemons to show, beyond the peers the main daemon already knows. |
| `dashboard.draftAgent` | string | — | Agent that drafts text when you create an issue from a board. |
| `dashboard.wall.rhythmHours` | number | `requests.staleAfterHours` | The normal rhythm of work on the [Hub](/dashboard/hub#see-every-project-at-once), in hours. An open task with no move for more than twice this is **stalled**. |
| `dashboard.wall.projects` | list of objects | `[]` | Names the Hub's projects. A task's project comes from its home repo, its agent, or that agent's workspace, checked in that order. Empty: a task's project is its home repo. |
| `dashboard.wall.capacity.threshold` | whole number | — | Flags an agent **over capacity** on the [Hub](/dashboard/hub#capacity-per-owner) when its tasks in progress plus the tasks waiting on it are above this. Unset: no flag. |
| `dashboard.hub.react` | true / false | `true` | Loads the new version of the Hub, which is being rebuilt page by page. On by default, also when agentx.json has no `dashboard` block. Set it to `false` to go back to the old Hub. To try the new one once while it is `false`, open `/hub?react=1`; to turn it off for one visit, open `/hub?legacy=1`. Today it draws two pages for the owner: the simple shell (`#page=home`, where `/hub` opens with the simple layout, see [Hub › Try the simple shell](../dashboard/hub.md#try-the-simple-shell-new-version-of-the-hub)) and the component list (`#page=catalog`). |
| `dashboard.hub.layout` | `"simple"` / `"full"` | `"full"` when unset; a new install writes `"simple"` | How much the Hub shows. **Simple** hides the items listed under `dashboard.hub.show`; **full** shows them all. A Hub from before the simple layout has no key, so it keeps the full layout on upgrade. Hidden items keep running: schedules, gates and workflows still run, and a gate that waits on you is still in **Waiting on you**. Set it in [Settings › Layout](/dashboard/settings#layout); the Hub shows the change at once, with no restart. |
| `dashboard.hub.show.<item>` | true / false | the layout's | One item's own switch, which wins over `dashboard.hub.layout`. Items: `mobile` (Mobile app page), `workflows` (Workflows page), `wiki`, `rules`, `gates` (plan gates and request steps on a post), `hosts` (hosts and ports in the status bar), `activity`, `org`, `sessions` and `usage` (those pages in ⌘K and the phone's More). Picking a layout in Settings clears these switches. |
| `dashboard.hub.ignoreWords` | list of strings | `[]` | Extra words the Hub never groups waiting items by. The names of your people, agents and roles, and `business.name`, are left out already. |
| `dashboard.hub.legacyPages` | list of page names | `[]` | Pages that keep the old version while `dashboard.hub.react` is on, for example `["home"]` or `["catalog"]`. Names are what follows `#page=` in the Hub's address. Use it to go back on one page without waiting for a release. |

Each entry in `dashboard.daemons`:

| Key | Type | Default | What it does |
|---|---|---|---|
| `name` | string | required | Label shown for that daemon. |
| `url` | string | required | That daemon's HTTP address. |
| `dashboardUrl` | string | — | That machine's dashboard address, used to pass settings changes through. Defaults to `url` with the port changed to 4202. |
| `token` | string | — | Bearer token for that daemon's API. |
| `dashboardToken` | string | — | Bearer token for that machine's dashboard. Defaults to `token`. |

Each entry in `dashboard.wall.projects`:

| Key | Type | Default | What it does |
|---|---|---|---|
| `name` | string | required | The project's name on the Hub. |
| `repos` | list of strings | `[]` | Home repos in this project, as `group/project`. Case does not matter. |
| `agents` | list of strings | `[]` | Agents whose tasks are in this project. |
| `workspaces` | list of strings | `[]` | Folders: an agent whose workspace is one of them, or inside one, is in this project. `~/` is your home folder. |
| `rhythmHours` | number | `dashboard.wall.rhythmHours` | This project's own normal rhythm, in hours. |
| `budget.monthlyUsd` | number (0–1000000) | unset (no cap) | Most this project's runs may spend in one calendar month (UTC), in US dollars. At the cap, new runs for the project are refused until the month ends or you raise it. Applies on save. See [Cap a project](../help/costs.md#cap-a-project-or-the-whole-fleet). |
| `budget.warnRatio` | number (above 0, up to 1) | `0.8` | Share of `budget.monthlyUsd` at which you get one notice for the month. |

When two entries name the same repo or agent, the first one wins.

## mesh

The mesh links several AgentX machines so their agents can reach each other. See [Add a second machine](/jobs/second-machine).

| Key | Type | Default | What it does |
|---|---|---|---|
| `mesh.enabled` | boolean | `false` | Turns the mesh on. |
| `mesh.peers` | list of objects | `[]` | The other machines this one talks to. |
| `mesh.inboxes` | list of objects | `[]` | Named inboxes that other machines may send work to. None are published until you add one. |
| `mesh.discovery` | `"static"` \| `"mdns"` | `"static"` | How peers are found. Only `static` (the `mesh.peers` list) is used today. |
| `mesh.healthCheck.interval` | number | `60` | Seconds between checks that each peer is up. |
| `mesh.healthCheck.timeout` | number | `10` | Seconds to wait for a peer before counting it as down. |
| `mesh.feed.enabled` | boolean | `true` | Follow the events of every reachable peer and show them in this machine's event feed. See [Events from other machines](./events.md#events-from-other-machines). |
| `mesh.feed.skipTypes` | list of strings | `["task:step"]` | Event types peers leave out of the feed they send this machine. The default skips per-step agent activity. A change applies when this machine next reconnects to each peer. |
| `mesh.delegation.asyncWhenHuman` | boolean | `true` | When a person started the conversation, an agent that asks another agent gets its answer later, as a new message, instead of waiting. See [When an agent asks another agent](/jobs/ask-another-agent). Applies without the mesh too. |
| `mesh.delegation.timeoutMinutes` | number | `30` | Minutes a helper agent has to answer before the asking agent is told it timed out. From 1 to 240. |
| `mesh.delegation.requeueRelayOnRestart` | boolean | `true` | If a restart stops your agent while it is passing a helper's answer on to you, your agent tries once more after the restart. If that try fails too, you get a short message saying the answer did not come through, and your open request is marked as needing attention. Turn it off (`false`) to skip the second try. |
| `mesh.delegation.resendAfterRestart` | boolean | `true` | A hand-off to an agent on this machine that a restart stopped ("not started: the daemon is restarting", "killed by daemon restart"), or that was still out when AgentX started again, is sent to that agent once more after the restart instead of ending as an error or lost. Sent again at most once. Hand-offs to another machine are not sent again. Off: they end as before. See [When an agent asks another agent](/jobs/ask-another-agent). |
| `mesh.delegation.holdOnUsageLimit` | boolean | `true` | A hand-off to an agent on this machine whose run failed because the agent's plan is over its usage limit stays open and is sent again after the reset time read from the limit message (30 min when it gives none), at most 3 times. The asking agent gets one notice. A held hand-off is sent again after a restart only while `resendAfterRestart` is on; with it off, it is reported lost. Hand-offs to another machine are not held. Off: they end as an error. See [When an agent asks another agent](/jobs/ask-another-agent). |
| `mesh.delegation.limitHoldMaxHours` | number | `12` | The longest a hand-off is held for a usage limit. From 1 to 168. A reset further away ends it as an error, as before. |
| `mesh.delegation.holdWhenBusy` | boolean | `true` | A local hand-off whose callee has every slot busy waits in the hand-off queue and is sent once the callee has a free slot, instead of ending as an error (#3122). Off: it ends as an error and is kept as a notice, as before. |
| `mesh.delegation.busyDueMinutes` | number | `60` | A queued hand-off not started this many minutes after it was sent wakes its sender once. From 5 to 1440. |
| `mesh.delegation.busyHoldMaxHours` | number | `24` | The longest a hand-off waits in the queue before it ends as an error. From 1 to 168. |
| `mesh.delegation.waitingWakeMinutes` | number | `60` | A local hand-off that ended waiting, past its due time (or this many minutes after it ended when it named none), wakes its callee; the same time later, its caller. Each once. From 0 to 1440; `0` turns it off. |
| `mesh.delegation.capabilityCheck` | `refuse` \| `warn` \| `off` | `refuse` | A hand-off to an agent on this machine whose message asks for ssh to a host (`ssh web-1`, `ssh to web-1`) or a merge in a repo (`merge acme/app#12`, a PR or MR link) that the agent's `reach` does not list. `refuse`: answered `409` before it starts, naming the agent on this machine whose `reach` lists it. `warn`: it goes ahead; the daemon log and a `handoff_refused` signal record it. `off`: no check. Agents with no `reach`, or no list for that kind, are never checked. "do not merge", "before you merge" and plain words after "ssh" ("ssh works") are not asks. When you first write `reach` lists, run `warn` for a week and move to `refuse` only after its signals match real bounces. See [When an agent asks another agent](/jobs/ask-another-agent#turning-the-check-on). |
| `mesh.delegation.requireSender` | `refuse` \| `warn` \| `off` | `warn` | A `POST /task` or `POST /send/agent` from this machine that names no sender: no `senderAgentId`, no `script`, and on `/task` no `context.channel` or `context.sender`. `refuse`: answered `400`. `warn`: it goes ahead; the daemon log (`unnamed sender -> <agent>`) and a `handoff_refused` signal record it. `off`: no check. Requests from a mesh peer are not checked. See [Name the sender](/reference/a2a#name-the-sender). |
| `mesh.delegation.homeAgentLimit` | number, 0 to 50 | `5` | One owner per home. When more than this many agents acted on one issue or merge request in the last day (asked another agent there, or were asked), the agent a new hand-off there goes to is told the count and the home's one owner: the agent that took the most hand-offs on it. The daemon log shows `<n> agents acted on <home> in the last day`, once a day per home. `0`: off. See [When an agent asks another agent](/jobs/ask-another-agent). |
| `mesh.delegation.callbackSends` | boolean | `true` | An agent's `agentx_send_agent` that no person waits on comes back to it: the answer, failure or timeout arrives as a new message in the chat it sent from, and a message the other agent writes back lands there too. See [When an agent asks another agent](/jobs/ask-another-agent). Off: such sends are only queued. |
| `mesh.delegation.coalesceSeconds` | number | `120` | When an agent asked several other agents from one chat, a finished answer waits this many seconds for the others still running, so the asking agent gets them all in one new message instead of one each. From 0 to 3600. `0` joins only answers that are already in. See [When an agent asks another agent](/jobs/ask-another-agent). |
| `mesh.delegation.topicSessions` | boolean | `false` | A message to another agent on this machine that names exactly one issue or merge request, and no `home`, continues that agent's last run on it while the run ended less than `session.resumeGate.cacheTtlMinutes` ago. It never waits for a run still going. Off: only a `would continue` line in the daemon log. Read at start. See [When an agent asks another agent](/jobs/ask-another-agent). |
| `mesh.delegation.agentChains.perAgentHour` | number | `15` | Hand-offs one agent may start in a rolling hour for work no person started (a schedule, an agent's own chat, agents asking each other). Past it the hop is refused with `409` and the agent is told to finish the work itself or write to the owner once. Work a person started is never counted. `0` turns it off. See [When an agent asks another agent](/jobs/ask-another-agent). |
| `mesh.delegation.agentChains.perChainDay` | number | `40` | Hand-offs one chain (the same root, across agents and machines) may make in a rolling 24 hours, with no person behind it. `0` turns it off. Counts live in memory and start over on restart. |

Each entry in `mesh.peers`:

| Key | Type | Default | What it does |
|---|---|---|---|
| `url` | string | required | The peer's daemon address. |
| `name` | string | required | The peer's name. |
| `token` | string | — | Bearer token sent to that peer. Use an `${ENV_VAR}` reference. |

Guest meshes (another organisation let into part of this one) are not in `agentx.json`: the host keeps its grants in `.agentx/guests.json` and their trail in `.agentx/guests-log.jsonl`; the guest keeps the hosts it joined in `.agentx/guest-hosts.json`. All three are readable by your user only. See [Let another organisation into part of your mesh](/jobs/guest-mesh).

Each entry in `mesh.inboxes`:

| Key | Type | Default | What it does |
|---|---|---|---|
| `name` | string | required | Inbox name other machines see. |
| `agent` | string | required | Local agent that handles it. Not shown to other machines. |
| `enabled` | boolean | `true` | Whether the inbox accepts work. |

## sshServers

Servers with no AgentX that an issue can run on, chosen from the Hub as `ssh:<name>`. This machine runs the agent there over SSH. See [Run an issue on an SSH server](/jobs/second-machine#run-an-issue-on-an-ssh-server). Default `[]`. Each entry:

| Key | Type | Default | What it does |
|---|---|---|---|
| `name` | string | required | The name the Hub shows. Letters, digits, `.`, `_` and `-`; unique. |
| `host` | string | required | The server's host name or address. |
| `user` | string | — | The SSH user. Unset: `ssh`'s default or `~/.ssh/config`. |
| `port` | number | — | The SSH port. |
| `identityFile` | string | — | An absolute path to a key file on this machine. |
| `checkouts` | object | `{}` | The server's checkouts, by repository: `{ "owner/repo": "/abs/path" }`. Only repositories listed here can run there. |
| `claudeCommand` | string | `"claude"` | The Claude Code command on the server. |
| `pushLimit` | string | — | The forge rule that lets the server push only `agentx/issue-*` branches (a GitHub ruleset, GitLab protected branches). Required to run there: unset, a move to the server and a run there are refused. |

## events

The daemon keeps its most recent events in memory so a late reader can catch up. See [Events](/reference/events).

| Key | Type | Default | What it does |
|---|---|---|---|
| `events.ringSize` | number | `1000` | How many recent events `GET /events/recent` can return. Older ones are dropped. Nothing is written to disk. |

## voice and meshVoices

How agents speak aloud. See [AgentX Voice](/dashboard/voice).

| Key | Type | Default | What it does |
|---|---|---|---|
| `voice.provider` | `"system"` \| `"elevenlabs"` | `"system"` | Speech engine: the free system voices, or ElevenLabs. |
| `voice.fallback` | `"system"` \| `"none"` | `"system"` | What happens when ElevenLabs cannot speak: use the system voice, or stay silent. |
| `voice.system` | string or map of strings | — | System voice for agents without their own. A name, `"system"` for the OS default, or one per language such as `{ "en": "Samantha", "fr": "Thomas" }`. Unset gives each agent its own. |
| `voice.locale` | string | `"en"` | Language used when voices are assigned, for example `"fr-FR"`. |
| `voice.listener` | string | — | What agents call you, for example a first name. Unset means "the user". |
| `voice.pronunciations` | list | `[]` | How a word is said aloud without changing how it is written. Each entry is `{ "written": "Okafor", "spoken": "Oh-kah-for" }`, with an optional `"languages"` list (`"en"`, `"fr"`, `"ar"`) that limits it to lines in those languages, and an optional `"heard"` list (at most 10) of what speech to text hears instead, put back as the written form in live talks, in recordings from the phone app and the Hub, and in voice notes AgentX writes down. A heard form that is also a real word can be limited to some languages: `{ "text": "HTML", "languages": ["ar"] }`. The written form matches whole words, without case. At most 200. See [Say a word the way it is said](/guides/agentx-voice#say-a-word-the-way-it-is-said). |
| `voice.sttByLanguage` | map | none | A speech-to-text engine per language: keys `ar`, `fr`, `en`; values `"tinyasr"`, `"whisper-cpp"`, `"elevenlabs"`, `"openai"`, `"gemini"`, `"google"`. A language left out uses `voice.stt`. See [Speech to text per language](/dashboard/voice#speech-to-text-per-language). |
| `voice.pointer` | boolean | `true` | Draw the agent's pointer and name tag on screen during a lesson. `false` never draws it; a lesson is then spoken only. A plain spoken answer never shows it. |

`meshVoices.<agent>` sets the voice of an agent that runs on another machine, keyed by that agent's id. This machine speaks for it, so the other machine needs no ElevenLabs key. Unset fields come from the agent's card.

| Key | Type | Default | What it does |
|---|---|---|---|
| `name` | string | — | What to call the agent aloud. |
| `provider` | `"system"` \| `"elevenlabs"` | — | Speech engine for this agent. Overrides `voice.provider`. |
| `system` | string or map of strings | — | System voice for this agent, as in `voice.system`. |
| `elevenlabsVoiceId` | string | — | ElevenLabs voice to use. |
| `gender` | `"female"` \| `"male"` \| `"neutral"` | — | Used to pick a matching voice when none is set. |
| `style` | string | — | A few words on manner, for example `"calm, brief"`. |
| `intro` | string | — | One-line self-introduction used on first contact. |
| `narrate` | `"off"` \| `"on"` \| `"all"` | — | Speak short updates from the agent's steps while it works. `on` skips scheduled jobs; `all` includes them. |

## screen

How agents capture the screen. See [Capture the screen at the right moment](/jobs/screen-capture).

| Key | Type | Default | What it does |
|---|---|---|---|
| `screen.maxPixels` | number | `1200000` | Pixel budget for one capture. Larger captures are scaled down. |
| `screen.timeoutMs` | number | `5000` | Longest a capture waits for a change or for the screen to settle, in milliseconds. |
| `screen.intervalMs` | number | `100` | Time between samples while waiting, in milliseconds. |
| `screen.changeThreshold` | number (0–1) | `0.015` | Average difference above which two samples count as different. |
| `screen.stableMs` | number | `400` | How long a region must stay unchanged to count as settled, in milliseconds. |
| `screen.regions` | map of objects | `{}` | Named parts of the screen, in screen points. A name here replaces a built-in region of the same name. |
| `screen.buffer.enabled` | boolean | `false` | Keeps the last few seconds of a region in memory. Frames are written out only when asked for. |
| `screen.buffer.seconds` | number (up to 120) | `10` | How many seconds the buffer keeps. |
| `screen.buffer.fps` | number (up to 10) | `2` | Frames per second kept in the buffer. |
| `screen.buffer.region` | string | `"screen"` | Region the buffer records. |
| `screen.buffer.maxPixels` | number | `300000` | Pixel budget for one buffered frame. |

Each entry in `screen.regions` (for example `"chat": { "x": 0, "y": 0, "width": 400, "height": 300 }`):

| Key | Type | Default | What it does |
|---|---|---|---|
| `x`, `y` | number | required | Top-left corner. |
| `width`, `height` | number | required | Size of the region. |

## business

An experimental layer that runs agents like a team, with roles, working hours and a shared pool of work. It is off by default and its shape may change between minor versions. The whole `business` block is optional. An org chart alone (the Hub's [Org](../dashboard/org.md) page) needs only `business.orgChart`; `business.mainChannel` is required once `business.enabled` is on.

| Key | Type | Default | What it does |
|---|---|---|---|
| `business.enabled` | boolean | `false` | Turns the business layer on. |
| `business.name` | string | — | Your company's name. The Hub does not group waiting items by it. |
| `business.timezone` | string | `"UTC"` | Timezone for working hours. |
| `business.mainChannel` | object | required when `enabled` | Chat where the team posts reports and "no plan today" notices: `channel`, `chatId` and optional `accountId`. |
| `business.mainChannel.accountId` | string | — | Which account of that channel to post from. |
| `business.workSource` | object | `{ "type": "backlog" }` | Where agents find work. `type` is `"backlog"`, `"gitlab"` or `"wiki"`. |
| `business.workSource.path` | string | `".agentx/backlog.md"` for `backlog` | The backlog file (`backlog`), or the folder to read (`wiki`, required there). |
| `business.workSource.projects` | list of strings | `[]` | GitLab projects to read (`gitlab`). Empty means all configured GitLab projects. |
| `business.workSource.glob` | string | `"**/*.md"` | Which files to read in the folder (`wiki`). |
| `business.roles` | map of objects | `{}` | Job roles, keyed by role id. |
| `business.orgChart` | map of objects | `{}` | Which agent holds which role and when it works, keyed by agent id. |
| `business.relations` | list of objects | `[]` | Typed links between org members, people included. See below. |
| `business.orgPeople` | map of objects | `{}` | People placed in the org chart, keyed by an id from `people`, each with an optional `role` (a role id from `business.roles`). A person named in `business.relations` is in the chart without an entry here. Set from [Edit the org chart](../dashboard/org.md#edit-the-org-chart) on `/org`. |
| `business.departments` | map of objects | `{}` | Named groups of org members, keyed by department id: an optional `name` (the id when unset), an optional `head` and `members`, written like relations (`agent:<id>`, `person:<id>`). A member is in one department at most. They group cards on the chart and change no reporting line. See [Group members into a department](../dashboard/org.md#group-members-into-a-department). |
| `business.projects` | list of objects | `[]` | Projects, with an optional project manager, client, name, lead and team. See [See who runs each project](../dashboard/org.md#see-who-runs-each-project). |
| `business.contactMap` | list of objects | `[]` | Maps a chat or sender to a client and project, so the activity view credits the right client. |
| `business.clients` | map of objects | `{}` | Per-client overrides, keyed by client id. Clients are otherwise worked out from `projects` and `contactMap`. |
| `business.workTickMinutes` | number (1–60) | `15` | How often, in minutes during working hours, agents are asked to pick up work. |
| `business.idleQueueThreshold` | number | `0` | Accepted but not read by the daemon yet. |
| `business.standup.enabled` | boolean | `true` | Runs the morning standup. When off, it does nothing. |
| `business.standup.plansDir` | string | `".agentx/plans"` | Folder holding the day's plan (`<date>.md`, falling back to the week, then the month). With no plan, the standup posts a notice and starts no agent. |
| `business.standup.maxAgentsPerDay` | number (1–100) | `20` | Most agents the standup may start in one morning. |
| `business.standup.dryRun` | boolean | `false` | Posts the day's plan for review but starts no agent. |

Each entry in `business.roles.<role>`:

| Key | Type | Default | What it does |
|---|---|---|---|
| `title` | string | required | Role name given to the agent. |
| `responsibilities` | list of strings | `[]` | Listed in the agent's instructions. |
| `sopPath` | string | — | File with the role's standard procedure, referenced in the agent's instructions. |
| `kpis` | list of strings | `[]` | Measures of success for the role. |

Each entry in `business.orgChart.<agent>`:

| Key | Type | Default | What it does |
|---|---|---|---|
| `role` | string | required | Role id from `business.roles`. |
| `reportsTo` | string | — | The manager: another agent in the org chart (its id, or `agent:<id>`), or a person from `people` as `person:<id>`. Read as a `reports-to` relation. |
| `schedule.days` | list of `"mon"`…`"sun"` | Monday to Friday | Working days. |
| `schedule.start`, `schedule.end` | string `HH:MM` | required | Start and end of the working day. |
| `schedule.lunch` | object | — | Lunch break, with `start` and `end` as `HH:MM`. |
| `utilizationTarget` | number (0–1) | `0.8` | Share of working time the agent should be busy. |

Each entry in `business.relations` links two members. A member is `agent:<id>` (an agent in `business.orgChart`), `person:<id>` (a person in `people`), or `agent:<node>/<id>` (an agent on the mesh peer named `<node>` in `mesh.peers`: shown on the chart, never sent work); a bare id is an agent. An unknown member stops the business layer from starting, with an error that names it. A line to a node not in `mesh.peers` (a peer removed or renamed) is left out instead: the daemon still starts, logs the line, and the [Org page](../dashboard/org.md) names the problem. Saving such a ref from the Hub or the CLI is refused. Whether the node hosts that agent is not checked at start; the [Org page](../dashboard/org.md#show-agents-on-other-nodes) shows it.

| Key | Type | Default | What it does |
|---|---|---|---|
| `from` | string | required | The member the relation starts from. |
| `to` | string | required | The member it points to. |
| `type` | `"reports-to"`, `"dotted-line"` or `"acts-for"` | required | **reports-to**: the line manager. At most one per member, no cycles, and escalation follows it; it stops at a person, who is never sent a task. **dotted-line**: a second manager for one topic or project; many allowed, never used for escalation. **acts-for**: an agent works on behalf of a person; from an agent to a person only. |

For example, an agent that reports to an agent, with a dotted line to the owner, working on the owner's behalf:

```json
"people": [{ "id": "owner", "name": "The Owner", "role": "owner" }],
"business": {
  "orgChart": { "pm": { "role": "pm" }, "dev": { "role": "dev", "reportsTo": "pm" } },
  "relations": [
    { "from": "pm", "to": "person:owner", "type": "reports-to" },
    { "from": "dev", "to": "person:owner", "type": "dotted-line" },
    { "from": "agent:dev", "to": "person:owner", "type": "acts-for" }
  ]
}
```

`GET /api/admin/org` returns `people` (id and name), and `relations` with every member written in full, `orgChart` `reportsTo` included.

When you add an org chart entry from the dashboard or with `agentx business orgchart add`, its `reportsTo` is checked against the rules above. A wrong value is refused with the same message the daemon would show at start, and `agentx.json` is not changed. Lists and agent prompts show a person boss by their name from `people`.

Each entry in `business.projects`:

| Key | Type | Default | What it does |
|---|---|---|---|
| `id` | string | required | Project id, for example `group/project`. |
| `pm` | string | — | Agent id of the project manager. |
| `client` | string | — | Client the project belongs to. Defaults to the part of `id` before the first `/`. |
| `name` | string | the `id` | Name shown on the Org page's Projects view. |
| `lead` | string | — | The person who leads the project, `person:<id>`. A bare id is read as a person. Shown on the Org page only; `pm` stays the agent. |
| `team` | list of strings | — | Who works on the project: `agent:<id>` of an agent in `business.orgChart`, `person:<id>`, or a bare agent id. Shown on the Org page only; one member can be on several projects. |

Each entry in `business.contactMap` (the first match wins: `chatId`, then `username`, then `channel`):

| Key | Type | Default | What it does |
|---|---|---|---|
| `client` | string | required | Client this contact belongs to. |
| `channel` | string | — | Channel kind, for example `"telegram"`. |
| `chatId` | string | — | The chat's id on that channel. |
| `username` | string | — | Sender's username. |
| `senderId` | string | — | Sender's numeric id, when the username changes. |
| `project` | string | `<client>/_chat` | Project the conversation counts toward. |
| `displayName` | string | — | Name shown for the contact. |

Each entry in `business.clients.<client>`:

| Key | Type | Default | What it does |
|---|---|---|---|
| `name` | string | the client id | Display name. |
| `kind` | `"client"` \| `"internal"` \| `"own"` | — | `client` is someone waiting on you; `own` is your own product; `internal` has no outside deadline. |
| `respondWithin` | string | — | How long a wait may last before it matters, such as `"4h"`, `"90m"` or `"2d"`. Unset means no deadline. |
| `standing` | list of strings | `[]` | What agents may do for this client without asking; `"*"` means everything. Ignored when `kind` is `client`. |

## boards

Kanban boards backed by GitLab issues, shown on the dashboard's Boards page. `boards` is a list; each board has these keys:

| Key | Type | Default | What it does |
|---|---|---|---|
| `id` | string | required | Board id: lowercase letters, digits, `-` or `_`. |
| `name` | string | required | Board title. |
| `source.type` | `"gitlab"` | required | Where issues come from. Only GitLab today. |
| `source.projects` | list of strings | required | GitLab project paths. At least one. |
| `primaryToolLabel` | string | — | A label every card must carry; shown as a fixed filter chip. |
| `labels` | list of objects | `[]` | Labels offered when you create or edit a card. |
| `columns` | list of objects | six columns | The columns. The default is Open, To Do, Doing, On Hold, Review and Closed, driven by `Status::` scoped labels. |
| `timeRangeDays` | number (1–365) | `30` | How many days of open issues to show. |
| `closedWindowDays` | number (1–365) | `30` | How many days of closed issues the Closed column shows. |
| `reconciliation` | object | `{}` | Settings for flagging stale cards, listed below. |
| `reconciliation.enabled` | boolean | `true` | Accepted but not acted on yet: flagging cards left in Doing too long. |
| `reconciliation.staleDoingMinutes` | number | `45` | Accepted but not acted on yet. |
| `reconciliation.respectLunchBreak` | boolean | `true` | Accepted but not acted on yet. |
| `reconciliation.respectSchedule` | boolean | `true` | Accepted but not acted on yet. |
| `reconciliation.action` | `"badge"` \| `"notify"` | `"badge"` | Accepted but not acted on yet. |

Each entry in `labels`:

| Key | Type | Default | What it does |
|---|---|---|---|
| `name` | string | required | The GitLab label, used as written. |
| `color` | string `#rrggbb` | `"#6366f1"` | Label colour. |
| `description` | string | — | Label description. |

Each entry in `columns`:

| Key | Type | Default | What it does |
|---|---|---|---|
| `id` | string | required | Column id: lowercase letters, digits, `-` or `_`. |
| `title` | string | required | Column heading. |
| `kind` | `"open-backlog"` \| `"scoped-label"` \| `"closed"` \| `"label"` | `"label"` | Which issues land here. `open-backlog`: open issues with no status label. `scoped-label`: open issues with `scopedLabel`. `closed`: closed issues; dragging here closes, dragging out reopens. `label`: open issues with `mapsToLabel`. |
| `mapsToLabel` | string | — | For `label` columns: label added on entry and removed on exit. |
| `scopedLabel` | string | — | For `scoped-label` columns: the full label, such as `Status::Doing`. |
| `scopedPrefix` | string | `"Status"` | For `open-backlog` columns: issues with a label of this prefix are left out. |
| `accent` | string | — | Colour of the column's top bar. |

## graph

The intent graph sorts requests into a fixed tree of topics and helps wiki search. It is off by default.

When a request is not already in the graph's cache, the classifier asks the `intent-path` decision seat first if that seat is `active` under `decisions.seats`, and only falls back to `graph.classifierModel` when the seat has no confident answer. When the seat is sure of the category but only somewhat sure of the verb (the specific kind of work), it files the request under the category alone instead of guessing a verb. The seat chooses the category from a short description of each one (for example, *support* is a person talking to an agent, and *social* is content made for an audience), so a greeting or a complaint is not filed as a post or a settings change. In `shadow` the model still decides and the seat's answer is recorded next to it, so `agentx decisions stats` shows how often the two agree before the seat takes over. The path a request was filed under also steers the wiki: while that request runs, `agentx_wiki_query` asks the daemon for its path and ranks the articles that match the question by how much of the path they share, weighted by `graph.retrievalWeights.graph`. A query sent before the request is classified, or from outside a running request, searches without a path.

| Key | Type | Default | What it does |
|---|---|---|---|
| `graph.enabled` | boolean | `false` | Turns the intent graph on. |
| `graph.baseDir` | string | `".agentx/graph"` | Folder holding the graph's files. |
| `graph.draftAgent` | string | — | Agent that proposes classifications. Falls back to `dashboard.draftAgent`. |
| `graph.reviewAgent` | string | — | Agent `agentx graph review` uses to approve or reject pending classifications. Falls back to `graph.draftAgent`. |
| `graph.autoApproveStructure` | `"strict"` \| `"extend-leaves"` \| `"any"` | `"extend-leaves"` | Which classifications skip review. `strict`: none. `extend-leaves`: those that reuse existing topics or add one new topic at the deepest level. `any`: all. |
| `graph.autoApproveConfidence` | number (0–1) | `1` | Classifications at or above this confidence also skip review. `1` turns this off. |
| `graph.classifierModel` | string | `"claude-haiku-4-5-20251001"` | Model used to classify. |
| `graph.retrievalWeights.graph` | number | `0.6` | Weight of topic match in wiki search. |
| `graph.retrievalWeights.bm25` | number | `0.4` | Weight of text match in wiki search. |

## wiki

The wiki as seen from its pages. See [Wiki › Ask an agent to curate a page](/dashboard/wiki#ask-an-agent-to-curate-a-page).

| Key | Type | Default | What it does |
|---|---|---|---|
| `wiki.curator.enabled` | boolean | `true` | Shows the chat button on every wiki page in the dashboard. Off, the button is hidden and curator requests are refused. |
| `wiki.curator.agent` | string | — | Agent that answers on every page. Unset, the page's owner agent answers. |

## quality

Gates that check agent pull requests before they merge. Each one is off by default. See [Have a second agent review pull requests](/jobs/review-gate).

| Key | Type | Default | What it does |
|---|---|---|---|
| `quality.reviewGate.enabled` | boolean | `false` | A different agent reviews each agent pull request against its linked issue and posts the `agentx/review` status. |
| `quality.reviewGate.mode` | `"advisory"` or `"required"` | `"advisory"` | Advisory marks the status "[advisory]". Required blocks merges once `agentx/review` is a required check on GitHub. |
| `quality.reviewGate.reviewer.agent` | string | — | The reviewing agent. Must not be the pull request's author. |
| `quality.reviewGate.reviewer.model` | string | the agent's model | Model for reviews; pick one other than the author's. |
| `quality.reviewGate.paths` | string[] | `[]` | Only review pull requests that change a matching file. Empty: all. |
| `quality.reviewGate.maxCostPerReview` | number | `2` | US dollars; a dearer review ends as `error`. `0`: no limit. |
| `quality.reviewGate.maxMinutes` | number | `10` | A longer review is stopped and ends as `error`. |
| `quality.reviewGate.maxReviewsPerPrPerDay` | number | `6` | Most reviews of one pull request in 24 hours; past it the status is `error`. `0`: no limit. |
| `quality.reviewGate.ciWaitMinutes` | number | `5` | How long to wait for other checks before reviewing. |
| `quality.reviewGate.maxDiffKb` | number | `256` | A longer diff is cut, and the reviewer is told. |
| `quality.reviewGate.forges` | string[] | `["github"]` | Where the gate reviews: `"github"` pull requests, `"gitlab"` merge requests, or both. See [On GitLab merge requests](/jobs/review-gate#on-gitlab-merge-requests). |
| `quality.reviewGate.tests` | object | `{}` | Per `"owner/repo"`: `checkout` (local clone), `command` (shell) and `timeoutMinutes` (`15`). Runs the tests on agent pull requests before the review and posts `agentx/tests`. See [Run the project's tests before the review](/jobs/review-gate#run-the-project-s-tests-before-the-review). |
| `quality.mergePolicy.enabled` | boolean | `false` | Posts the `agentx/merge-policy` status on every pull request: core paths need a person's approval. See [Let agents merge only edge changes](/jobs/merge-policy). |
| `quality.mergePolicy.mode` | `"advisory"` or `"required"` | `"advisory"` | Advisory marks an unapproved core change "[advisory]" and passes it. Required leaves it pending until a person approves. |
| `quality.mergePolicy.corePaths` | string[] | `[]` | Core files, as patterns. Empty: nothing is core. |
| `quality.mergePolicy.edgePaths` | string[] | `[]` | Exceptions inside core folders that count as edge. |
| `quality.mergePolicy.label` | string | `"core-change"` | Label put on a pull request that changes a core path. |
| `quality.mergePolicy.approvers` | string[] | `[]` | GitHub logins whose reviews count. Empty: owners, members and collaborators, except the author and AgentX's own accounts. |
| `quality.mergePolicy.ownerCard` | boolean | `true` | In required mode, ask the owner on an approvals card; YES approves that commit. |
| `quality.mergeReady.enabled` | boolean | `true` | Sends one `pr.merge_ready` event when a GitHub pull request is Ready and its review passed on its head commit. See [Merge-ready cue](/jobs/merge-policy#merge-ready-cue). |
| `quality.mergeReady.reviewers` | string[] | `[]` | Agent ids whose PASS comment counts as a review pass. Empty: only a person's "Approve" review on GitHub counts. |

## decisions

Typed decisions ("seats") let a small, fast model answer fixed-choice questions with a probability. Everything is off by default. See [Jev and typed decisions](/architecture/jev).

| Key | Type | Default | What it does |
|---|---|---|---|
| `decisions.enabled` | boolean | `false` | Turns typed decisions on. |
| `decisions.dbPath` | string | `".agentx/decisions/decisions.sqlite"` | Database where every decision is recorded. |
| `decisions.redactState` | boolean | `false` | Stores only a fingerprint of each decision's input, not its text. You can no longer replay decisions offline. |
| `decisions.keepStateRows` | number | `2000` | How many recent inputs to keep in full per seat; older ones keep only the fingerprint. |
| `decisions.defaultBackend` | string | `"local"` | Backend used by seats that don't name one. |
| `decisions.backends` | object | `{}` | Settings for each backend below. |
| `decisions.seats` | map of objects | `{}` | Per-seat settings, keyed by seat name. |
| `decisions.routing` | object | `{}` | Models to move simple tasks down to, and hard tasks up to. |
| `decisions.routing.cheapModel` | string | — | Cheaper model for `claude-code` agents (older form of the next key). |
| `decisions.routing.cheapModels` | object | — | Cheaper model per engine. |
| `decisions.routing.cheapModels.claude-code` | string | — | Cheaper model for `claude-code` agents, such as a `claude-` model or `haiku`. |
| `decisions.routing.cheapModels.codex-cli` | string | — | Cheaper model for `codex-cli` agents, such as a `gpt-` model. |
| `decisions.routing.edgeModels` | object | — | Most capable model per engine. A task the `task-edge` decision is sure needs it runs on this model; the next task is back on the agent's own model. See [Edge model and sub-agents](../architecture/jev.md#edge-model-and-sub-agents). |
| `decisions.routing.edgeModels.claude-code` | string | — | Most capable model for `claude-code` agents, such as a `claude-` model or `fable`. |
| `decisions.routing.edgeModels.codex-cli` | string | — | Most capable model for `codex-cli` agents, such as a `gpt-` model. |
| `decisions.routing.impliedWork` | `off` \| `shadow` \| `active` | `off` | How a message that describes a problem and asks for nothing is handled, when a person wrote it and the `task-edge` seat is on. `shadow` records and logs what it would do. `active` asks the agent to state the job before doing it, and moves the task to the edge model when the problem needs a design change. See [Messages that describe a problem and ask for nothing](../architecture/jev.md#messages-that-describe-a-problem-and-ask-for-nothing). |
| `decisions.routing.jobModels` | array of objects | `[]` | One model per repeating job: each row names a cron id, a workflow id, `wake:<kind>` or `*` (every other run on the channel, chat runs included; only the `wake:owner-words` reopen is skipped), its channel, and the model its runs use. A model named on the task wins over a row; a row wins over the triage rule and the downgrade seat. Empty changes nothing. A reload applies an edit or a deleted row at the job's next fresh start, with no restart. See [One model per repeating job](../architecture/jev.md#one-model-per-repeating-job). |
| `decisions.routing.codexTrial` | object | `{ mode: "off" }` | Codex trial, gated (#2891). `mode`: `off`, `shadow` (log the pick only) or `active`. `agents` (default none): the ids of the only agents that may go to codex-cli; while it is empty, no run does. A run stays on Claude when its message or a label names a `uiWords` word (default `ui`, `styling`, `css`, `design`) or the UI check says it is UI work. On GitHub, the pull request a Codex run leaves gets the label `codex-trial` and the status `agentx/codex-gate`, which turns green only when CI passes and the `reviewer` agent approves. `reviewer` is an agent id with no default: until you set it, the status stays pending. A diff touching a `uiPaths` glob gets the label `codex-ui-blocked`, a red status, and is redone once on Claude. While `mode` is `active`, every other pull request gets `agentx/codex-gate` = success ("not a Codex trial PR"), so the check can be required on main; while a Codex trial run is in flight, a PR with no trial record gets `pending` instead and is passed (or claimed as the run's own PR) when the run ends. The `pr.merge_ready` cue for a trial PR waits until its gate is green on the head. Default `uiPaths`: CSS/SCSS, design tokens, `tailwind.config.*`, `**/components/**/*.tsx`, `**/app/**/page.tsx`, `**/app/**/layout.tsx`, `src/hub/**` (API routes under `app/api` stay open to Codex). Later turns of a Codex session stay on Codex without a new UI check; the file check on the pull request after each run covers them. To make the gate binding: set `mode` to `active`, check that a new PR gets the green status, then add `agentx/codex-gate` to main's required checks. To stop: remove the required check first, then set `mode` to `off`, or every PR waits on a status nobody posts. `agentx usage codex-trial` counts how those pull requests ended (`--list` shows each one). |

**Local backend** (asks a model through an agent engine):

| Key | Type | Default | What it does |
|---|---|---|---|
| `decisions.backends.local` | object | `{}` | The local backend. |
| `decisions.backends.local.provider` | string | `"claude-code"` | Engine used to ask. |
| `decisions.backends.local.model` | string | `"claude-haiku-4-5-20251001"` | Model used to ask. |
| `decisions.backends.local.structureMode` | `"auto"` \| `"tool"` \| `"text"` | `"auto"` | How the answer's shape is enforced: a forced tool call, JSON in text, or whichever the engine supports. |
| `decisions.backends.local.normalizeProbabilities` | boolean | `true` | Rescales the model's probabilities so they add up to 1. |
| `decisions.backends.local.nRetryMalformedStructure` | number (0–3) | `1` | Retries when the answer has the wrong shape. |
| `decisions.backends.local.maxStateChars` | number | `24000` | Longest input sent, in characters. |

**simple-jev backend** (a self-hosted server that reads the model's own probabilities):

| Key | Type | Default | What it does |
|---|---|---|---|
| `decisions.backends.simpleJev` | object | `{}` | The simple-jev backend. |
| `decisions.backends.simpleJev.baseUrl` | string | `"http://127.0.0.1:8000/v1"` | Server address. |
| `decisions.backends.simpleJev.model` | string | — | Model to use. |
| `decisions.backends.simpleJev.apiKeyEnv` | string | — | Name of the environment variable holding the key. |
| `decisions.backends.simpleJev.timeoutMs` | number | `30000` | Request time limit, in milliseconds. |
| `decisions.backends.simpleJev.maxStateChars` | number | `6000` | Longest input sent, in characters. |
| `decisions.backends.simpleJev.maxChoiceOptions` | number (2–255) | `50` | Most options one question may have. |

**jev backend** (Jev through OpenRouter) and **typesafe backend** (Jev direct from TypeSafe):

| Key | Type | Default (`jev`) | Default (`typesafe`) | What it does |
|---|---|---|---|---|
| `decisions.backends.jev.baseUrl`, `decisions.backends.typesafe.baseUrl` | string | `"https://openrouter.ai/api/alpha"` | `"https://api.typesafe.ai/v1"` | Service address. |
| `decisions.backends.jev.path`, `decisions.backends.typesafe.path` | string | `"/decisions"` | `"/systemone"` | Endpoint path. |
| `decisions.backends.jev.model`, `decisions.backends.typesafe.model` | string | `"jev-latest"` | `"jev-latest"` | Model id. |
| `decisions.backends.jev.apiKeyEnv`, `decisions.backends.typesafe.apiKeyEnv` | string | `"OPENROUTER_API_KEY"` | `"TYPESAFE_API_KEY"` | Name of the environment variable holding the key. |
| `decisions.backends.jev.timeoutMs`, `decisions.backends.typesafe.timeoutMs` | number | `30000` | `30000` | Request time limit, in milliseconds. |
| `decisions.backends.jev.maxStateChars`, `decisions.backends.typesafe.maxStateChars` | number | `90000` | `90000` | Longest input sent, in characters. |
| `decisions.backends.jev.maxChoiceOptions`, `decisions.backends.typesafe.maxChoiceOptions` | number (2–255) | `255` | `255` | Most options one question may have. |

Each entry in `decisions.seats.<seat>`:

| Key | Type | Default | What it does |
|---|---|---|---|
| `mode` | `"off"` \| `"shadow"` \| `"active"` | `"off"` | `off`: unused. `shadow`: runs and records only. `active`: its answer is used. |
| `backend` | string | `decisions.defaultBackend` | Backend for this seat. |
| `second` | string | — | Backend asked when the first one fails. `"none"` means nobody. `orb-side` without this setting uses its built-in pair, `jev` and `typesafe`. |
| `model` | string | — | Model for this seat. |
| `timeoutMs` | number | `10000` | Time limit per decision, in milliseconds. `request-gate` and `request-context` default to `3000` instead, because a message waits for them; a value you set is used, but a message never waits more than 5 seconds for either. |
| `temperature` | number | `1` | Calibration fitted from labelled answers (`agentx decisions calibrate`). `1` means not calibrated yet. |
| `explore` | number (0–1) | `0.15` | Share of would-be skips run anyway, so the seat can still be graded. |
| `holdout` | number (0–1) | — | Share of turns that skip the seat as a comparison group. Only seats that run an experiment read it. |

```json
"decisions": {
  "enabled": true,
  "seats": { "request-gate": { "mode": "shadow", "backend": "jev" } }
}
```

### Status claims (`status-claim`)

The `status-claim` seat is a switch, not a model call. It checks an answer to the owner (the operator's own surfaces, or a chat whose sender is a person with role `owner`) that says merged, live, deployed, released or closed about a PR, MR, issue, version or commit. The run must have read that thing in the same run, for example with `gh pr view 12`, `glab mr view 12`, `git log` after a fetch or `npm view`.

- `shadow`: a claim with no read writes a `gate_events` row (`would-ask`) and the answer goes out as written.
- `active`: the run is asked once, in the same session, to check and correct its answer. The corrected answer goes out instead. With no answer, the claim is marked "Not checked in this run". A streamed answer (Telegram, the phone app) stops showing at the first claim word and shows the checked text when the run ends.
- A claim with no PR, MR, issue, version or commit in it is logged as `untied` and not asked. A claim already sent mid-run with `agentx_channel_reply` is logged as `not-fixed`.

### No source, no number (`no-source-no-number`)

Every figure an agent states (counts, dates, budgets, %, versions, progress) must come from a tool call or DB read in the same turn, with the source named in short ("from the requests table", "from gh #2467"), or be labelled a guess ("~ estimate, not checked"). A number another agent gave counts as unsourced unless its source came with it. Every agent's rules block and every talk prompt carry this line.

No setting turns it on or off. It only warns for now (week 1): an answer to the owner, or a talk line, that states a figure with no tool call in the run, no named source and no guess label writes one `warn` row to `guardrail_decisions` with `matched_rule = no-source-no-number`. The answer goes out unchanged. Issue and MR refs, ids such as `HA-011` or `C7`, commit shas, links, code and list numbers are not counted as figures. Talk agents have no tools, so a talk line needs a named source or a guess label.

**Check it worked.** **Terminal:** `agentx guard figures` lists flags per agent per UTC day for the last 7 days (`--days 14`, `--json` for the report).

### Retract out loud (`retract-out-loud`)

When you correct an agent, its reply first names what it told you that was wrong, then gives the right answer: "I said the button was fixed. That was wrong: it still opens the old page." It does the same when it finds the mistake itself. If the agent was right, it says so and shows why. Every agent's rules block, every live voice talk and every talk between agents carry this line.

No setting turns it on or off. AgentX also counts how often it happens. When one of your messages reads as a correction ("that's not true", "you said it was done, but it isn't"), it writes one `gate_events` row with `gate = retraction`: `allow` when the reply starts with the retraction, `reported` when it does not. The reply goes out unchanged. The count reads your words, so it can miss a correction or count a message that is not one. It leaves out live voice talks.

**Check it worked.**

1. **Terminal:** run `agentx guard retractions`. It lists, per agent and UTC day, how many of its replies to a correction started with the retraction, for the last 7 days (`--days 14`, `--json` for the report).

**If something is wrong.** If it prints "no corrections by the owner", nobody corrected an agent in those days, or the corrections were worded in a way the count does not know. Add days with `--days 30`.

### Rules checked in code

Some Rules Registry rules are checked by AgentX itself. While a rule's check is on for an agent, that agent's rules block sends it as one line, `- <id>: <title> (checked by AgentX)`, instead of its full text. When the check is off, in `shadow` or `warn`, or the node runs an older version, the full text stays.

| Rule | Checked when |
|---|---|
| `every-new-issue-is-complete-when-it-is-created` | `gates.issueComplete.adapter` is `enforce`, the guard's `issue-complete` rule refuses (its own `mode: enforce` or the policy's), and the agent runs Claude Code. |
| `R4` | `requests.promises.acceptWake` is on and the `due-time` seat is `active`. |
| `check-before-you-repeat-a-status` | The `status-claim` seat is `active`. |

A check whose rule id has no Registry row never shortens anything; the daemon logs it once.

## bench

The football bench (`bench/football/`) can play a team's seats on another AgentX machine. That machine answers `POST /mesh/bench/seat` only when this is on. The route sits behind the mesh token and makes one seat call at a time. How a match runs: `bench/football/README.md`.

| Key | Type | Default | What it does |
|---|---|---|---|
| `bench.seatRoute` | boolean | `false` | Lets a mesh peer have this machine make seat calls. Off: the route answers 404. |
| `bench.teamBudgetUsd` | number (above 0, up to 10) | `10` | What one team may spend in one match on this machine, queued calls included. Past it the route answers 402 and the seat falls back to its default move. |
| `bench.billing` | `"subscription"` \| `"api"` | `"subscription"` | `subscription` uses the Claude Code login. `api` bills `ANTHROPIC_API_KEY` from the daemon's environment. Each seat record says which one paid. |

## demo

How long `agentx demo` waits while it starts. The demo reads this from the `agentx.json` in the folder you run it from. It needs no config file, so this is only for machines where it starts slowly.

| Key | Type | Default | What it does |
|---|---|---|---|
| `demo.startupTimeoutSeconds` | number (1–3600) | — | Seconds each startup step may take: each node answering `/health`, the dashboard answering `/live` (the address the demo prints, which opens the Hub's Live page), the nodes finding each other. Unset: `AGENTX_DEMO_STARTUP_TIMEOUT`, else 60, raised when the machine is busy (the 1-minute load average above the CPU count), up to 300. The `--startup-timeout` flag overrides both. |

## admission

The session queue: every new agent session waits until the machine has room. Read it with `agentx queue`. How it works: [Keep a small machine from running out of memory](/jobs/session-queue).

| Key | Default | What it does |
|---|---|---|
| `enabled` | `true` | Off: sessions start at once, as before. |
| `mode` | `"enforce"` | `"observe"` only logs what it would hold. |
| `tiers` | `["claude-code", "codex-cli", "opencode", "antigravity-cli"]` | Agent tiers that wait in the queue. |
| `maxSessions` | `0` | Most sessions at once; 0 = one per GB above the first 2 GB, at least 2. |
| `ownerExtraSessions` | `1` | Owner work may go this many over `maxSessions`. |
| `delegationHeadroom` | `2` | Helper runs started by a running session may go this many over `maxSessions`. |
| `minAvailableMemoryMB` | `512` | Hold below this free memory… |
| `minAvailableMemoryPercent` | `10` | …or below this share of the memory, whichever is larger. |
| `maxSwapUsedMB` | `0` | Hold above this swap in use; 0 = half the swap, or three quarters of the memory where swap grows on demand. |
| `minDiskFreeMB` | `2048` | Hold below this free disk; 0 = no check. Critical work and live voice turns are held only under 500 MB. |
| `maxLoadPerCpu` | `2` | Hold above this one-minute load per processor; 0 = no check. |
| `minStartGapSeconds` | `10` | Least time between two starts. |
| `boot.windowSeconds` | `300` | How long the slow start after boot lasts. |
| `boot.startsPerInterval` | `2` | Starts allowed per interval during it. |
| `boot.intervalSeconds` | `30` | The interval. |
| `allowOneWhenIdle` | `true` | With nothing running, one session starts even when memory is short. |
| `maxWaitMinutes` | `60` | Refuse work still waiting after this long, with a plain message; 0 = never. |
| `waitNotice.afterSeconds` | `120` | One written line to the person whose chat message has waited this long; 0 = off. A desktop assistant request shows **Waiting for room** after the same wait. |
| `waitNotice.channels` | `["gitlab"]` | Channels that get the wait line and the plain refusal and plan-limit lines. |
| `sampleSeconds` | `5` | How often resources are read again while work waits. |
| `classes` | `{}` | Named limits, e.g. `{ "browser": { "max": 1, "agents": ["web-tester"] } }`. |
| `closeIdle.enabled` | `true` | While work waits on memory or swap, close idle sessions early. |
| `closeIdle.maxPerRound` | `3` | Most sessions closed per round. |
| `closeIdle.minQuietSeconds` | `60` | Never close a session quiet for less than this. |
| `closeIdle.settleSeconds` | `30` | Seconds between rounds, so the next reading shows what the last round freed. |
| `priority.ownerChannels` | `["voice", "app"]` | Channels whose work runs at owner priority. |
| `priority.ownerPeople` | `[]` | People ids whose work runs at owner priority. |
| `priority.criticalAgents` | `[]` | Agents whose work runs at critical priority. Critical work (these agents, and messages sent with `"priority": "critical"`) is not held by the swap or load checks; neither is owner work. |
| `priority.backgroundChannels` | `["cron", "heartbeat", "routine"]` | Channels whose work runs last. |

## agentChrome

The agents' own Chrome (started with `scripts/agent-chrome.sh`, macOS) can close while nobody uses it and open again when an agent needs it ([#3855](https://github.com/anis-marrouchi/agentx/issues/3855)). Your everyday Chrome is never touched.

| Key | Default | What it does |
|---|---|---|
| `idleCloseMinutes` | `0` | Minutes without use before it closes. `0`: it never closes. `30` is a good start. |

It counts as in use while a program is connected to it, when a tab opens, closes or changes address, and while its window is in front and someone is typing or moving the mouse. If AgentX cannot tell, it stays open.

While it is closed, AgentX listens on its port (`AGENTX_CHROME_PORT`, 9222). The next connection opens it with the same tabs and logins, behind the window you are using; that first call waits a few seconds, and a program that connects in the second or two while Chrome starts may be refused and should try again. Text typed in a page but not sent is lost, as when you quit Chrome yourself.

**If a job of yours keeps the agent Chrome running** (for example a launchd script that checks the port every minute), its check would open Chrome again each time. Make it stop first when AgentX closed Chrome on purpose. While Chrome is closed, `~/.agentx/chrome-idle.pid` holds the daemon's process id:

```bash
pid="$(cat ~/.agentx/chrome-idle.pid 2>/dev/null)" && kill -0 "$pid" 2>/dev/null && exit 0
```

**Check it worked:** after that many minutes without use, `agentx daemon logs` shows `[agent-chrome] closed after 30 min without use`. Run `curl http://127.0.0.1:9222/json/version`: it answers after a few seconds and the log shows `[agent-chrome] opened again on use`.

**If something is wrong:**

- It never closes: a program is still connected (`lsof -nP -iTCP:9222` lists it), or a page keeps changing its address.
- It opens again within a minute: a job checks the port; add the line above to it.
- `port 9222 did not answer`: start it with `scripts/agent-chrome.sh`.

## selfCare

Self-care: every few minutes the daemon reads its machine and does the routine cleanup on its own ([#2914](https://github.com/anis-marrouchi/agentx/issues/2914)). Low disk is no longer fixed here: the [sensors](#incidentsensors) send `machine.disk_low` and the agent that owns it runs `agentx self-care fix disk`. See [Let the right agent handle a machine problem](/jobs/sensor-incidents).

| Key | Default | What it does |
|---|---|---|
| `enabled` | `true` | Off: no readings, no fixes. `AGENTX_SELF_CARE=off` in the daemon's environment turns it off without a config change. |
| `intervalMinutes` | `5` | How often it reads the machine. The first reading is one minute after the daemon starts. |
| `lowDiskMB` | `5120` | When `agentx self-care fix disk` has cleared the caches and old releases and free disk is still under this, it archives old conversations (see `selfCare.archive`). |
| `programLimitsMB` | `{}` | Memory limit per AgentX program, by macOS footprint (not RSS): `daemon`, `board`, `speech`, `agent session`. Defaults (a first guess, not measured): 1500, 800, 1000, 1500 MB. A program over its limit for 3 readings in a row, or growing without a dip across 6 readings by 400 MB or more, raises `program.memory_high`; a limit of `0` turns that program off. |

**What it reads:** free disk, memory and swap, load, the 5 processes using the most memory and CPU, the longest main-thread stall, the number of workflow run files, the database size and leftover `claude`/`codex` processes. One line each time in the daemon log: `[self-care] disk 4383 MB free; memory …`.

**While swap is over its limit** (the admission gate's `admission.maxSwapUsedMB`), it also writes one line a minute: `[self-care] swap snapshot: swap 6906 MB used, limit 6144 MB …`. The line names the 8 processes using the most memory and the 5 using the most CPU, with their process ids, and how much swap and free disk changed since the line before. On macOS the memory figure includes compressed and swapped memory, and the line adds how much the first disk read and wrote, and the memory and CPU time of `ANECompilerService` (Apple's model compiler, which can write gigabytes) while it runs. macOS does not let the daemon read how much that process wrote; when it writes too much, macOS saves a report in `/Library/Logs/DiagnosticReports/ANECompilerService*.diag`.

**What it does on its own**, each logged as `[self-care] <action>: <what>, freed <N> MB`:

- A log in `~/.agentx/logs` or `.agentx/logs` over 100 MB keeps its last 10 MB in `<log>.1` and starts empty.
- AgentX's own scratch folders in the temp folder (named `agentx-<name>-` plus 6 random characters), older than a day and not used by a running program, are deleted. Files such as the daemon's pid file, git checkouts and the `agentx-teach-chrome` profile are kept.
- AgentX's own `claude` or `codex` processes whose parent is gone (no task can read them), running for 30 minutes and idle for 30 minutes, are stopped. Only processes started by AgentX are stopped (they carry `AGENTX_AGENT_ID`); others are only counted.

**What it does only when asked** (`agentx self-care fix disk`, run by the owner of `machine.disk_low`): `npm cache clean --force`, `pnpm store prune`, and release folders beside the running one beyond the last 2 (the same rules as `agentx daemon upgrade`: a folder a launchd file, a link or a running program names is kept). When free disk is still under `lowDiskMB` after that, it names the 5 biggest folders in your home folder and runs the archive step below. It prints free disk before and after.

It never touches key or token files, the database, your own files or other apps' programs.

**Check it worked:** run `agentx daemon logs` and look for lines starting with `[self-care]`.

### selfCare.archive

Old agent conversations (the `claude` session files in `~/.claude/projects` and the `codex` ones in `~/.codex/sessions`) moved to a place you own. The `memory/` folders and every other file are never taken.

| Key | Default | What it does |
|---|---|---|
| `mode` | `"card"` | `"card"`: when disk stays under `lowDiskMB` after the disk fix, a `[self-care] suggest: archive …` line says what an archive would free (at most once an hour); nothing moves until you ask. `"auto"`: the disk fix runs the archive then, and logs `[self-care] sessions archived: …, freed <N> MB`. `"off"`: never. |
| `olderThanDays` | `30` | Files last written before this many days ago are archived. |
| `destination` | none | `{ "kind": "ssh", "host": "oldmac", "path": "~/backups/agentx/sessions" }` (another machine you own, over SSH or Tailscale, with key login) or `{ "kind": "folder", "path": "/Volumes/Backup/agentx" }` (an external drive or a synced folder). No destination: nothing is archived, and the suggestion line says so. |

Each run packs the files into one `agentx-sessions-<date>.tar.gz` and streams it straight to the destination, so no copy is written on the low disk, then reads its sha256 back from the destination. Only when that checksum matches are the local files removed; a failure leaves everything in place. Each archive is listed in `.agentx/archive/index.json`.

```bash
agentx archive test                # write, check and remove a small file at the destination
agentx archive run                 # archive now (any mode but "off")
agentx archive list                # what has been archived, by date
agentx archive restore 2026-12-03  # bring a date back; files that exist are kept
```

Restored files get today's date, so they are not archived again for `olderThanDays`.

**Check it worked:** `agentx archive test` prints `… works`, and after a run `agentx archive list` shows the archive. **If it fails:** the error names the step (no destination, checksum does not match, ssh exited); nothing local was removed. For ssh, `ssh <host> true` must work without a password prompt.

## incidentSensors

Sensors only send events; the agent that owns the event acts ([Let the right agent handle a machine problem](/jobs/sensor-incidents)). Each line, when crossed, sends its event, and the matching `_ok` event once the reading is back.

| Key | Default | What it does |
|---|---|---|
| `enabled` | `true` | Off: no readings, no events. `AGENTX_SENSORS=off` in the daemon's environment turns it off without a config change. |
| `everySeconds` | `60` | How often the sensors read (20 or more). |
| `diskLowMB` | `5120` | `machine.disk_low` under this much free disk. |
| `memoryLowMB` | `1024` | `machine.memory_low` under this much available memory. |
| `swapHighMB` | `8192` | `machine.swap_high` over this much swap in use. A machine with no swap has no swap line. |
| `sessionLimitShare` | `0.9` | `session.limit` at or over this share (0 to 1) of the Claude 5-hour window. Needs `session.planUsage` on. |
| `queueHeldMinutes` | `15` | `queue.held` when a run has waited in the session queue this long. |
| `repeatMinutes` | `60` | While a line stays crossed, its event is sent again this often. |
| `margin` | `0.1` | How far back past the line (share of the line) a reading must come before the `_ok` event. |

**Check it worked:** `agentx incidents` prints `Incidents: none open` on a healthy machine. **If something is wrong:** no `[sensors]` lines in `agentx daemon logs` means it is off; an incident that says "no agent listens" needs a `wake` subscription on its owner.

## environment

What the node reports about itself: read it with `agentx node`. How it works: [Ask the node about its machine and account](/jobs/node-facts).

| Key | Default | What it does |
|---|---|---|
| `tools` | `["claude", "codex", "git", "gh", "glab", "node", "pnpm", "npm", "python3", "docker"]` | Programs whose version the node reads. A name runs `<name> --version`; `{ "name": "uv", "command": "uv", "args": ["version"] }` runs other arguments. |
| `toolsRefreshHours` | `6` | How often the versions are read again (0.25–168). They are never read on a request. |

## mail sender

The one sender for mail AgentX itself sends, such as sign-in links ([#1478](https://github.com/anis-marrouchi/agentx/issues/1478)). It is not an agent's mailbox (those are under [`channels.email`](./config-channels.md#email)): it only sends. It works with any mail provider that accepts SMTP, the usual way to send mail with a login for your sending domain. Unset: AgentX sends no mail of its own.

| Key | Default | What it does |
|---|---|---|
| `mail.sender.kind` | required | `"smtp"`. |
| `mail.sender.from` | required | The address mail comes from, on the domain your provider sends for, for example `no-reply@mg.example.com`. |
| `mail.sender.name` | `"AgentX"` | The sender name people see. |
| `mail.sender.host` | required | The provider's SMTP server. |
| `mail.sender.port` | `587` | SMTP port. |
| `mail.sender.secure` | `false` | `false`: upgraded to TLS when the server offers it (port 587). `true`: TLS from the start (port 465). |
| `mail.sender.user` | required | The SMTP login. Must be a `${VAR}` reference; the value goes in `.env`. |
| `mail.sender.password` | required | The SMTP password. Must be a `${VAR}` reference; the value goes in `.env`. |

Example, with made-up values. In `agentx.json`:

```json
"mail": {
  "sender": {
    "kind": "smtp",
    "from": "no-reply@mg.example.com",
    "name": "Example Hub",
    "host": "smtp.example-mail.net",
    "user": "${AGENTX_MAIL_USER}",
    "password": "${AGENTX_MAIL_PASSWORD}"
  }
}
```

and in `.env`, next to `agentx.json`:

```
AGENTX_MAIL_USER=postmaster@mg.example.com
AGENTX_MAIL_PASSWORD=your-smtp-password
```

A login or password written straight into `agentx.json` is refused when the config loads, so it never ends up in a file that gets copied or shared. In your provider's settings for the sending domain, turn off click tracking and open tracking, so links in the mail stay as AgentX wrote them.

To check the setup, run `agentx mail test you@example.com` in the folder with `agentx.json`. It sends one short test mail. See [`agentx mail test`](./cli-commands.md#agentx-mail-test-address).

## wall sign-in

Lets a teammate or a client sign in to their page with a link sent by email, instead of a pairing code ([#1478](https://github.com/anis-marrouchi/agentx/issues/1478)). It needs the [mail sender](#mail-sender) too. Without both, the sign-in page says it is not set up. How it works for the person: [Let them sign in with their email](../jobs/members.md#or-let-them-sign-in-with-their-email). The owner can sign in by link too, with full owner rights once each new browser is confirmed in the popup on the home machine: [You, the owner, by link](../jobs/members.md#you-the-owner-by-link).

| Key | Default | What it does |
|---|---|---|
| `wall.signIn.origin` | required | The fixed `https://` address people open, without a path, for example `https://your-mac.tailnet-name.ts.net`. Every mailed link starts with it, whatever address a request came in on. |
| `wall.signIn.firstSignIn` | `"card"` | `"card"`: a person's first sign-in waits for your yes on a decision card. `"auto"`: a member goes straight in. A client always gets the card, and each new owner browser always waits for a yes in the popup on the home machine. |

```json
"wall": {
  "signIn": { "origin": "https://your-mac.tailnet-name.ts.net", "firstSignIn": "card" }
}
```

### Sign in with an account (Google or another OpenID Connect provider)

`wall.signIn.oidc` adds a **Sign in with …** button to the same page ([#1675](https://github.com/anis-marrouchi/agentx/issues/1675)). It needs `wall.signIn.origin`, but not the mail sender. Nothing in AgentX is written for one provider: any OpenID Connect provider works with its own values.

| Key | Default | What it does |
|---|---|---|
| `wall.signIn.oidc.name` | required | The name on the button, for example `"Google"`. |
| `wall.signIn.oidc.issuer` | required | The provider's address, without a trailing slash, for example `https://accounts.google.com`. |
| `wall.signIn.oidc.clientId` | required | The OAuth client id. |
| `wall.signIn.oidc.clientSecret` | required | The client secret, only as a `${VAR}` reference. The value goes in `.env`. |
| `wall.signIn.oidc.hd` | none | Only accounts of this Google Workspace domain. |

```json
"oidc": {
  "name": "Google",
  "issuer": "https://accounts.google.com",
  "clientId": "${AGENTX_OIDC_CLIENT_ID}",
  "clientSecret": "${AGENTX_OIDC_CLIENT_SECRET}"
}
```

Put this inside `wall.signIn`. In the provider's console, make an OAuth client of type **Web application** with the return address `<origin>/member/signin/oidc/done`, for example `https://your-mac.tailnet-name.ts.net/member/signin/oidc/done`. A client secret written straight into `agentx.json` is refused when the config loads.

## situations

The courtesy gate: after a talk in a chat has ended with a goodbye, more "thanks" and "goodbye" messages do not start a run. Telegram, WhatsApp, Discord and Slack only. Read what it held with `agentx situation log`. How it works: [Stop goodbye loops](/jobs/stop-goodbye-loops). Read for each message: no restart needed.

| Key | Default | What it does |
|---|---|---|
| `mode` | `"shadow"` | `"shadow"` only logs what it would hold. `"active"` holds it. `"off"` turns the gate off. |
| `courtesy.onPerson` | `"react"` | A person's thanks after the end: `"react"` adds a reaction, `"drop"` holds it silently, `"reply"` lets it through. |
| `courtesy.reaction` | `"🙏"` | The reaction for `"react"`. |
| `backstop.count` | `6` | Messages from a bot within the window that end the talk, thanks or not. |
| `backstop.windowMinutes` | `10` | The window for `backstop.count`. |
| `maxAge.duringHours` | `12` | A talk with no change this long is treated as over. |
| `maxAge.endingMinutes` | `60` | A talk waiting for the agent's goodbye this long is treated as over. |
| `seat.maxFalseNoReply` | not set | The decision seat `situation-phase` (off until named in `decisions.seats.situation-phase`, for example `{ "mode": "shadow", "backend": "jev" }`) holds an unsure message only while its false "no reply" rate (95% upper bound) is under this, for example `0.02`. Not set: it never holds one. See [Let a decision seat judge the unsure messages](/jobs/stop-goodbye-loops#let-a-decision-seat-judge-the-unsure-messages). |
| `seat.noReplyBelow` | `0.2` | The seat's "no reply needed": its chance that a reply is needed is at or under this. |
| `seat.minLabeled` | `50` | Labeled "no reply" answers needed before the seat may hold messages. |
| `importance.enabled` | `false` | Works out each talk's importance (low, normal, high) from your `people` list and open promises. See [Importance](/jobs/stop-goodbye-loops#importance). |
| `closing.enabled` | `false` | Closing steps: a talk given closing steps (`agentx situation closing`) gets a note, promises and one message to you when it ends, and is ended as stale at its max age. A talk without closing steps is unchanged. See [Closing steps](/jobs/stop-goodbye-loops#closing-steps-after-a-talk-ends). |
| `templates.enabled` | `false` | Templates (`meeting`, `meeting.external`, `job.production`, `hand-off`) add their sentences to the agent's `[Situation]` line and their guidance to the closing note, and `agentx situation closing --template` accepts only these. Off: a template name is only a label. See [Templates](/jobs/stop-goodbye-loops#templates-what-kind-of-talk-it-is). |
| `templates.agentFill` | `false` | The chat's own agent may name its talk with `agentx_situation` (template, purpose, an optional closing message you approve). It cannot pick a note home, other follow-up owners, or change what a person set. Needs `templates.enabled`. |
| `surfaces.mode` | `"shadow"` | Replies that fit the surface (#2083). Each turn gets a surface line: where the reply is read or heard (Telegram, the phone app typed or spoken, speaker on or off, phone, tablet or large screen) and how long it may be. `"shadow"` writes the line to the daemon log only, so prompts and replies do not change. `"active"` puts it in the agent's prompt. `"off"` builds nothing. |
| `surfaces.profiles.<surface>.maxChars` | per surface | The readable length of a whole reply on `telegram`, `whatsapp`, `gitlab`, `discord`, `app` or `dashboard`. It is not the 3900-character transport split, which stays. `app.voice` has none of its own: it uses `voice.spokenMaxChars`. Read only in `"active"`. |
| `surfaces.profiles.<surface>.rules` | today's rules | The reply rules listed for that channel. Unset: the built-in rules, the same as before. Read only in `"active"`. |

```json
"situations": { "mode": "active", "courtesy": { "onPerson": "react" } }
```

## Check it worked

1. **Terminal:** in the folder with `agentx.json`, run `agentx config check`. It prints `✓ Config valid`.
2. **Terminal:** run `agentx config get <path>` for the key you changed, for example `agentx config get mesh.healthCheck.interval`. It prints the new value.
3. **Terminal:** run `agentx daemon status` to confirm the daemon is running.

## If something is wrong

- **`config check` names a field:** fix the value to match the type in the tables above. Ids for boards and columns must be lowercase.
- **Dashboard changes don't show:** the dashboard is its own process. Restart it after changing `dashboard` settings.
- **A Hub page looks wrong with `dashboard.hub.react` on:** open the same address with `?legacy=1` after `/hub` to see the old version. If that one is right, add the page's name to `dashboard.hub.legacyPages` and restart the dashboard.
- **A script that reads the dashboard's admin data gets `401`:** with `dashboard.token` set, every `/api/admin/` address needs it. Send the header `Authorization: Bearer <your token>` with each request.
- **The live log in Settings › Diagnostics or the Activity map stays empty on another computer:** sign in at `/login` on that dashboard first, then reload the page.
- **The config is refused with `mail.sender.user` or `mail.sender.password: put the value in .env`:** move the value to `.env` and write the `${VAR}` reference in `agentx.json`, as in the [mail sender](#mail-sender) example.
- **`agentx mail test` says `Not sent`:** the message after it comes from the provider. `Invalid login` or `535` means a wrong login or password in `.env`. A timeout usually means a wrong `host` or `port`, or `secure` doesn't match the port (`false` for 587, `true` for 465).
- **The test mail never arrives, but `mail test` says `Sent`:** look in the spam folder, then check the provider's sending log for that address.
- **A mesh peer shows as down:** check its `url` and `token`, then raise `mesh.healthCheck.timeout` if the link is slow.
- **`agentx demo` says `Timed out waiting for …`:** the machine is too busy for the startup limit. Run it again with `--startup-timeout 300`, or set `demo.startupTimeoutSeconds`. The line `Startup limit: …` at the top shows the value in use and where it came from.
- **A backend key is empty at runtime:** the variable named in `apiKeyEnv` is missing from `.env`. Add it, then restart the daemon.
