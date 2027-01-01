# CLI command reference

Every `agentx` command and flag, grouped by the first word of the command. The list comes from the command definitions in the source, so it matches this version of the docs. For the jobs you do most often, start with the shorter [CLI reference](./cli.md).

How to read it:

- Words in angle brackets, such as `<id>`, are values you must give. Words in square brackets, such as `[id]`, are optional.
- **Default** is the value used when you leave the flag out. A dash means the flag is off, or has no value, unless you give it. **required** means the command refuses to run without it.
- Commands marked **advanced** are hidden from `agentx --help` but work the same way.
- `-c, --config <path>` points a command at an `agentx.json` in another folder. Without it, commands read `agentx.json` in the current folder.

Your installed version may differ. `agentx <command> --help` always shows the flags of the version you have.

## start

`agentx start`: One command to a working agent: config, daemon, dashboard, and the chat in your browser. Creates `agentx.json` with one agent when the folder has none (an existing one is left as it is), starts the daemon and the dashboard in the background unless they already answer, and opens the agent's chat. On a first run in a terminal it asks whether to add a [ready-made team](../jobs/ready-made-teams.md) as well. Logs go to `.agentx/daemon.log` and `.agentx/board.log`. Safe to run again.

| Flag | Default | What it does |
|---|---|---|
| `--port <n>` | `18800` | Daemon port for a new install; an existing agentx.json keeps its own. |
| `--dashboard-port <n>` | `4202` | Dashboard port for a new install. |
| `--startup-timeout <seconds>` | `60` | Seconds the daemon and the dashboard each may take to answer. |
| `--team <name>` | — | Also add this ready-made team, on the same engine as the first agent. A team already added is left as it is. If one of its agents, schedules or folders is already taken, start stops before writing anything. |
| `--no-open` | — | Don't open the browser. |

## setup

`agentx setup`: Open the web setup wizard to create or extend your AgentX install.

| Flag | Default | What it does |
|---|---|---|
| `--port <n>` | — | Dashboard port (default: from agentx.json, else 4202). |
| `--no-open` | — | Don't try to open the browser. |

## init

`agentx init`: Initialize agentx configuration in the current directory.

It writes `agentx.json` with one agent, `assistant`, whose workspace is `agents/assistant` (as with `agentx start`), so `agentx team add` can put a team's agents next to it in `agents/`.

| Flag | Default | What it does |
|---|---|---|
| `--force` | — | Overwrite existing config. |

## connect

`agentx connect`: Connect a channel or mesh peer — no manual file editing required.

### `agentx connect telegram`

Pair a Telegram bot — persists token in .env, binds to an agent, auto-detects default chat.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | Agent to bind the bot to (skips the prompt). |
| `--account <name>` | — | Account label in channels.telegram.accounts (defaults to agent id). |
| `--skip-chat-capture` | — | Don't listen for the first message after pairing. |
| `-c, --config <path>` | — | Path to agentx.json. |

### `agentx connect whatsapp`

Pair WhatsApp via QR (prints in terminal), then writes channels.whatsapp config.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | Default agent for inbound messages. |
| `--session-dir <path>` | — | Session directory (default: .agentx/whatsapp-sessions). |
| `--skip-pair` | — | Skip QR pairing (use when session already exists). |
| `-c, --config <path>` | — | Path to agentx.json. |

### `agentx connect email`

Bind a mailbox to an agent: IMAP in, SMTP out. Tries both logins before saving, keeps the password in .env, and holds each reply for your approval. See [Answer customer email](../jobs/answer-email.md).

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | Agent that answers the mailbox (skips the prompt). |
| `--address <email>` | — | The address customers write to. |
| `--account <name>` | the agent id | Account label in channels.email.accounts. |
| `--imap-host <host>` | Gmail's, for a Gmail address | IMAP server. |
| `--imap-port <n>` | — | IMAP port (993: TLS; 143: STARTTLS). |
| `--smtp-host <host>` | Gmail's, for a Gmail address | SMTP server. |
| `--smtp-port <n>` | — | SMTP port (465: TLS; 587: STARTTLS). |
| `--user <login>` | the address | Login name, when it is not the address. |
| `--password-env <VAR>` | — | Read the password from this environment variable instead of asking. |
| `--allow-from <entries...>` | `*` | Who may write: addresses, `@domain`, or `*`. |
| `--auto` | — | Send replies as soon as the agent writes them, without your approval. |
| `--skip-check` | — | Don't try the IMAP and SMTP logins first. |
| `-c, --config <path>` | — | Path to agentx.json. |

### `agentx connect mesh`

Mesh invite + join — replaces manual MESH_TOKEN copy-paste.

### `agentx connect mesh invite`

Emit a single-use join link for another AgentX node.

| Flag | Default | What it does |
|---|---|---|
| `--url <url>` | — | This node's URL as peers should reach it (Tailscale IP etc.). |
| `-c, --config <path>` | — | Path to agentx.json. |

### `agentx connect mesh join <link>`

Accept an invite link from another AgentX node.

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |

## desktop

`agentx desktop`: Install and control the macOS desktop assistant.

### `agentx desktop install`

Build, install, and start voice and computer-use helpers at login.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | Pin this agent; without it, pick the agent from the menu-bar icon. |
| `--dry-run` | — | Show the installation plan without building or changing login items. |

### `agentx desktop start`

Start the installed desktop assistant.

No flags.

### `agentx desktop stop`

Stop the desktop assistant until started again or next login.

No flags.

### `agentx desktop status`

Show the desktop login service status.

No flags.

## app

`agentx app`: Pair phones with the AgentX [phone app](../dashboard/mobile-app.md) and manage paired devices. Run these from the folder that holds `agentx.json`.

### `agentx app pair`

Pair a phone — prints a QR code to scan and a one-time code to type in the installed app.

The pairing code has 8 characters (shown as `XXXX-XXXX`), works once and expires after 10 minutes. It pairs the same device as the QR code.

Refuses to run while `tailscale serve` shares the whole dashboard (for example after `tailscale serve --bg 4202`) rather than only `/app` and `/api/app`. Serving `/.well-known/assetlinks.json` for the Android app is fine, as long as it points to that same path, as in [Open it without an address bar](/dashboard/mobile-places#open-it-without-an-address-bar-optional).

| Flag | Default | What it does |
|---|---|---|
| `--name <name>` | `Phone` | Name for this phone (shown in `agentx app devices`). |
| `--url <origin>` | this machine's Tailscale name | Address the phone opens, e.g. `https://my-mac.tailnet-name.ts.net`. |
| `--live` | off | Turn live control on for this phone at once (see `agentx app live`). |
| `--ideas` | off | Let this phone use the Ideas inbox at once (see `agentx app ideas`). |

### `agentx app live <id> on|off`

Turn live control on or off for a paired phone. With it on, the phone can watch a running task, stop it and send it a message from **Activity** ([Fleet and Activity on your phone](../dashboard/mobile-fleet.md#stop-or-steer-a-running-task)). With it off, the phone still sees the list of running tasks. The id is the one `agentx app devices` shows.

No flags.

### `agentx app ideas <id> on|off`

Let a paired phone use your Ideas inbox (on), or take that away (off). With it on, the phone can read your ideas, add one, mark one done or dropped, and start one as work for an agent. With it off, the computer refuses the phone with `403` and names this command. The id is the one `agentx app devices` shows, where `ideas inbox` marks the phones that have it.

No flags.

### `agentx app devices`

List paired phones, with `live control on` next to the ones that have it. On the computer that sends notifications, it also lists the phones paired with other computers that turned notifications on here, with ids like `laptop:tok_…`.

No flags.

### `agentx app revoke <id>`

Unpair a phone immediately. The phone also stops getting notifications. With an id like `laptop:tok_…`, it only stops notifications from this computer; the phone stays paired with `laptop`.

No flags.

### `agentx app forget-computer <name>`

Stop notifications from this computer to every phone paired with computer `<name>`. While `<name>` is still in `mesh.peers`, its phones can turn notifications on again. Use the name as it appears in `mesh.peers` or in `agentx app devices`: spaces and punctuation are matched the same way, so `my mac` and `my-mac` both work. See [Notifications on your phone](../dashboard/mobile-alerts.md).

No flags.

### `agentx app push-keys`

Create the key pair that lets this computer send notifications to paired phones. It is saved in `channels.push.keysFile` (default `.agentx/push-keys.json`), readable only by you, and never in `agentx.json`. See [Notifications on your phone](../dashboard/mobile-alerts.md).

| Flag | Default | What it does |
|---|---|---|
| `--force` | — | Replace existing keys (every phone must turn notifications on again). |

### `agentx app pins`

List the pages pinned as buttons in the phone app, with their ids. Buttons set in `agentx.json` (`app.pins.pages`) are marked `(agentx.json)`; `agentx app unpin` can't remove them. See [Pinned pages](../dashboard/mobile-pins.md).

No flags.

### `agentx app pin <label> <url>`

Pin an `https://` page as a button named `<label>` in the phone app. The phone shows it the next time the app opens. See [Pinned pages](../dashboard/mobile-pins.md).

No flags.

### `agentx app unpin <id-or-label>`

Remove a pinned page, by its id or its name.

No flags.

## daemon

`agentx daemon`: Manage the agentx daemon — start, stop, status, logs.

### `agentx daemon start`

Start the daemon (default if no subcommand).

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |
| `-d, --detach` | — | Run in background (detached). |
| `--port <port>` | — | Override bind port. |

### `agentx daemon stop`

Stop the running daemon.

No flags.

### `agentx daemon restart`

Restart the daemon through launchd, systemd or a plain stop + start; --when-idle waits for running tasks first.

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |
| `--when-idle` | — | Wait until no task is running before restarting. |
| `--timeout <minutes>` | `30` | How long --when-idle waits. |
| `--abort-on-timeout` | — | With --when-idle: give up instead of restarting when the wait runs out. |
| `--interval <seconds>` | `5` | How often --when-idle checks. |
| `--reload-service` | — | Also re-read the service's settings file (launchd plist / systemd unit). |
| `--boot-timeout <minutes>` | `5` | How long the new daemon may take to answer. |
| `--keep-releases <n>` | `2` | Release folders kept beside the new one after an ok upgrade, live and rollback included (0 keeps all). |
| `--dry-run` | — | Show what would run, without restarting. |

### `agentx daemon upgrade <release-dir>`

Move this node (launchd) to a built release folder: holds new runs and waits for idle, switches the daemon and dashboard, rolls back on failure, then rebuilds the desktop app if the release changed it. See [move to a new release](../jobs/restart-safely.md#move-to-a-new-release-mac).

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |
| `--expect-version <version>` | — | Refuse unless the release reports this version. |
| `--timeout <minutes>` | `60` | How long to wait for running tasks to finish. |
| `--force` | — | Restart even if tasks are still running when --timeout runs out. |
| `--people-only` | — | (the default since #2227; kept so older commands work) wait only for the owner's and clients' runs |
| `--wait-all` | — | wait for every run to finish, the fleet's own included (the old full-idle wait) |
| `--boot-timeout <minutes>` | `5` | How long the new daemon may take to answer. |
| `--no-desktop-app` | — | Do not rebuild the installed desktop app (AgentX.app) when the release changes apps/desktop. |
| `--no-follow` | — | Start the upgrade and return without showing its log. |
| `--dry-run` | — | Show what would change, without changing anything. |

### `agentx daemon status`

Show daemon status, agents, crons, and mesh.

Uptime rounds down: 59 min 59 s shows as `59m`, not `1h`.

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |
| `--json` | — | Output as JSON. |

### `agentx daemon logs`

Tail daemon logs.

| Flag | Default | What it does |
|---|---|---|
| `-n, --lines <n>` | `50` | Number of lines. |
| `-f, --follow` | — | Follow log output. |

### `agentx daemon watch`

Stream live agent activity (SSE).

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |

### `agentx daemon send <agent> <message...>`

Send a task to an agent via the daemon API.

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |
| `--peer <peer>` | — | Send to a mesh peer's agent. |
| `--json` | — | Output raw JSON response. |

### `agentx daemon deploy <host>`

Deploy agentx to a remote server via rsync.

| Flag | Default | What it does |
|---|---|---|
| `-i, --identity <key>` | — | SSH identity file. |
| `-u, --user <user>` | `root` | SSH user. |
| `-p, --path <path>` | `~/agentx` | Remote agentx path. |
| `--restart` | — | Restart remote daemon after deploy. |
| `--skip-checks` | — | Skip build and test before deploy. |
| `--override-soak <reason>` | — | Deploy a release that has not passed its [canary soak](/jobs/canary-soak). The reason is logged. |
| `--dry-run` | — | Check the canary soak and print the plan without changing anything. |
| `-c, --config <path>` | — | Path to agentx.json. |

With `quality.canary.enabled` on, the deploy refuses a release that has not passed its soak and prints the minutes left or the failed check. `--dry-run` writes nothing. See [soak a release before deploying it](/jobs/canary-soak).

### `agentx daemon soak [sha]`

Show whether a release passed its canary soak on this daemon. Without `sha`, the release is this folder's current commit.

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |
| `--history` | — | List soak results per release and how many were blocked. |
| `--since <days>` | — | With `--history`: only the last N days. |
| `--json` | — | Print JSON. |

## doctor

`agentx doctor`: Pre-flight health check: Node, config, credentials, daemon.

| Flag | Default | What it does |
|---|---|---|
| `--no-running` | — | Skip the live daemon probe. |
| `--json` | — | Emit machine-readable JSON (stable shape for CI). |

## sessions

`agentx sessions`: Move a chat's session to another computer in your mesh, or bring it back. See [Move a chat to another computer](/jobs/move-a-session).

### sessions move

`agentx sessions move [options] <agent> <channel> <chatId>`: Move an idle chat's session, and its task worktree, to a mesh peer; its next runs happen there.

| Flag | Default | What it does |
|---|---|---|
| `--to <peer>` | — | Mesh peer to run the chat on. |
| `--here` | — | Run the chat on this computer again (turns made on the peer stay there). |
| `--force` | — | With `--here`: the peer is gone for good, do not ask it to give the chat back. |
| `-c, --config <path>` | — | Daemon config file. |

### sessions take

`agentx sessions take [options] <agent> <channel> <chatId>`: Run a chat here from the copy another computer staged, when that computer is asleep.

| Flag | Default | What it does |
|---|---|---|
| `--force` | — | Take it even though the other computer answers or ran it in the last 10 minutes. |
| `-c, --config <path>` | — | Daemon config file. |

## queue

`agentx queue`: Show the node's session queue: resources, running, waiting (why, and about when each starts), next in line, and one status line per agent. See [Keep a small machine from running out of memory](/jobs/session-queue).

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Daemon config file. |
| `--node <url>` | — | Daemon URL (defaults to dashboard.daemonUrl). |
| `--json` | — | Print the raw JSON. |

## incidents

`agentx incidents`: Show what the sensors raised: open incidents, who owns them, and the unhandled ones. See [Let the right agent handle a machine problem](/jobs/sensor-incidents).

| Flag | Default | What it does |
|---|---|---|
| `--closed <n>` | `0` | Also list the last n closed. |
| `--json` | — | Print the raw JSON. |
| `-c, --config <path>` | — | Daemon config file. |
| `--node <url>` | — | Daemon URL (defaults to dashboard.daemonUrl). |

`agentx incidents close <incident> [why...]`: Close an open incident by hand, by its name (for example `machine.disk_low`) or id.

## self-care

`agentx self-care fix disk`: Run the disk fix now: clear the npm and pnpm caches, delete release folders beyond the last 2, then archive old conversations if disk is still low. Prints free disk before and after. The owner of `machine.disk_low` runs it. Flags: `--json`, `-c, --config <path>`, `--node <url>`.

## heavy

`agentx heavy [options] -- <command...>`: Run heavy work (a build, an install, an encode, a browser, a dev server) once the node has room for it, then clean up. See [Let heavy work take turns](/jobs/session-queue#let-heavy-work-take-turns).

| Flag | Default | What it does |
|---|---|---|
| `--mem <MB>` | `1024` | Memory the work needs. |
| `--disk <MB>` | `0` | Disk the work needs. |
| `--label <text>` | the command | Short text for the queue view. |
| `--agent <id>` | `$AGENTX_AGENT_ID` | Agent running the work. |
| `-c, --config <path>` | — | Daemon config file. |
| `--node <url>` | — | Daemon URL (defaults to dashboard.daemonUrl). |

## background

`agentx background [options] -- <command...>`: Start a long command from an agent's run and return at once. The agent is woken once when the command ends, with its exit code, also when it died or AgentX restarted. See [Leave a long command running](/jobs/background-commands). Not on Windows.

| Flag | Default | What it does |
|---|---|---|
| `--label <text>` | the command | Short name for the command, shown in the wake. |
| `-c, --config <path>` | — | Daemon config file. |
| `--node <url>` | — | Daemon URL on this machine (defaults to dashboard.daemonUrl). |

## node

`agentx node`: Show what this node knows about itself: the machine, its programs, the Claude account's limits and the work running now, each with the time it was checked. See [Ask the node about its machine and account](/jobs/node-facts).

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Daemon config file. |
| `--node <url>` | — | Daemon URL (defaults to dashboard.daemonUrl). |
| `--json` | — | Print the raw JSON. |

## agent

`agentx agent`: Manage agents — add, list, remove, pause, resume.

### `agentx agent list`

List configured agents.

No flags.

### `agentx agent add`

Add a new agent interactively.

No flags.

### `agentx agent remove <id>`

Remove an agent from config (keeps workspace).

No flags.

### `agentx agent pause <id>`

Pause an agent: it starts no run until resumed (applies at once). Owner only: refused when run from an agent's terminal. See [Org](../dashboard/org.md).

No flags.

### `agentx agent resume <id>`

Resume a paused agent. An agent that another agent created is approved in Approvals instead.

No flags.

### `agentx agent capability <id>`

Set agent capability flags (intents, maxDelegationDepth, contextReferences, contextStrategy).

| Flag | Default | What it does |
|---|---|---|
| `--intents <csv>` | — | Comma-separated intent allow-list (set to '-' to clear). |
| `--max-delegation-depth <n>` | — | Max distinct upstream agents on the same subject before refusal (0 disables). |
| `--context-references <bool>` | — | Render the deterministic [Verified References] block (true\|false). |
| `--context-strategy <name>` | — | Per-agent override: layered \| planner. |
| `--max-execution-minutes <n>` | — | Wall-clock cap on a single Claude Code call (1–240). |
| `--hosts <csv>` | — | Hosts this agent can ssh to, checked before a hand-off ('*' any, '-' to stop checking). Sets `reach.hosts`. |
| `--merge <csv>` | — | Repos (owner/repo) this agent may merge in, checked before a hand-off ('*' any, '-' to stop checking). Sets `reach.merge`. |
| `--show` | — | Just print the current capability fields. |

### `agentx agent picture set <file>`

Set an agent's profile picture from a PNG, JPEG or WebP file of 1 MB at most. It is cut to a square and its metadata is dropped. Run by an agent from its own terminal, it sets that agent's own picture only, and the daemon checks the request comes from a task the agent is running. See [Give agents and people a picture](../jobs/profile-pictures.md).

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | the agent running the command | Which agent. Required when you run it yourself. An agent naming another agent is refused. |

### `agentx agent picture remove`

Remove an agent's picture: its initials show again. Same `--agent <id>` flag and rules as `set`.

### `agentx agent picture show`

Say whether an agent has a picture.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | the agent running the command | Which agent. |

### `agentx agent integrations`

Manage per-agent third-party credentials (telegram-bot, hubspot, gitlab-user, gmail, etc.).

### `agentx agent integrations list <agentId>`

List integrations declared on an agent.

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | Emit JSON. |

### `agentx agent integrations add <agentId>`

Declare a new integration on an agent.

| Flag | Default | What it does |
|---|---|---|
| `--kind <name>` | — | Service kind (e.g. telegram-bot, hubspot, gitlab-user, gmail). |
| `--label <text>` | — | Human-readable label (must be unique within (agent, kind)). |
| `--token-env <name>` | — | Env-var holding the secret (uppercase identifier). |
| `--auth <mode>` | — | Alternative to --token-env: 'keyring' for OS keyring. |
| `--session-dir <path>` | — | For whatsapp / mtproto: file-based session directory. |
| `--metadata <kvList>` | — | Comma-separated key=value pairs (e.g. 'username=alex,email=alex@example.com'). |
| `--no-prompt` | — | Fail instead of prompting for missing values. |

### `agentx agent integrations remove <agentId> <kindOrLabel>`

Remove an integration (matched by kind, label, or 'kind:label').

No flags.

### `agentx agent integrations test <agentId> [kindOrLabel]`

Validate env vars are set for one or all integrations on an agent.

No flags.

### `agentx agent integrations connect <agentId> <kind>`

Sign in to an outside API (OAuth) and store the token for an agent. See [Let agents read data from outside services](../integrations.md).

| Flag | Default | What it does |
|---|---|---|
| `--label <text>` | the kind | Which integration of this kind (created when missing). |
| `--client-id-env <name>` | `<KIND>_CLIENT_ID` | Env var with the app's client id. |
| `--client-secret-env <name>` | `<KIND>_CLIENT_SECRET` | Env var with the app's client secret. |
| `--with <names>` | — | Comma-separated optional permissions the provider offers (e.g. revenue). |
| `--reads <names>` | every read | Comma-separated reads this integration allows. |
| `--store <where>` | `keyring` when this machine has one, else `env` | Where the token is kept: the OS keyring or `.env`. |
| `--port <n>` | `19876` | Loopback port for the sign-in answer. |
| `--paste` | — | No loopback: paste the address the browser lands on. |
| `--redirect-uri <url>` | `http://localhost:<port>/callback` | With `--paste`: the return address registered in the app, when it cannot be localhost (for example an `https` page for a Meta app in Live mode). |
| `--no-browser` | — | Print the sign-in address instead of opening it. |

### `agentx agent integrations status <agentId>`

Show sign-in status of an agent's outside-API integrations: connected, expiry, missing permissions. Exits with 1 when one is not connected.

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | Emit JSON. |

### `agentx agent integrations disconnect <agentId> <kind>`

Forget the stored sign-in for an outside-API integration. The entry and its app settings stay.

| Flag | Default | What it does |
|---|---|---|
| `--label <text>` | — | Which integration of this kind. |

## channel

`agentx channel`: Manage channels — add telegram/whatsapp/gitlab, list.

### `agentx channel list`

List configured channels and bindings.

No flags.

### `agentx channel add`

Add a channel (telegram, whatsapp, or gitlab).

No flags.

## schedule

`agentx schedule [when]`: Schedule agents with natural-language cron: "every morning at 9" --agent helper --do "Post standup".

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | Agent to run. |
| `--do <prompt>` | — | Prompt to run at each tick (required unless --id exists). |
| `--id <name>` | — | Explicit cron id (default: auto-slug of &lt;when&gt;-&lt;agent&gt;). |
| `--notify <target>` | — | "me" (use notifications.destination) or "channel:chatId". Everything after the first colon is the chat id, colons included (`app:app:01ABC` → chat `app:01ABC`). Only telegram and whatsapp read a third part as the account: "telegram:chatId:accountId". |
| `--no-deliver` | — | Send only failures to `--notify`, not each run's answer. |
| `--only-exceptions` | — | The run decides: an answer of NOTHING_TO_REPORT sends nothing to `--notify`. |
| `--on-error <modes>` | — | Comma list of "log\|notify\|disable" (default: log; notify implies "notify"). |
| `--timezone <tz>` | this computer's | IANA timezone. |
| `--timeout <seconds>` | `600` | Max run time. |
| `--model <model>` | — | Override model. |
| `--disabled` | — | Create but leave disabled. |
| `--dry-run` | — | Print what would be written without writing. |

### `agentx schedule list`

List all scheduled jobs with human-readable descriptions.

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |

### `agentx schedule checks`

Count how scheduled runs ended their [situation check](../automations/situation-check.md), and your **no** answers to their cards before and after the checks began.

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |
| `--days <n>` | `30` | Days to count (1 to 365). |
| `--json` | — | Print as JSON. |

### `agentx schedule on <id>`

Enable a scheduled job.

No flags.

### `agentx schedule off <id>`

Disable a scheduled job.

No flags.

### `agentx schedule remove <id>`

Remove a scheduled job.

No flags.

### `agentx schedule approve <id>`

Approve an agent's pending create/delete request (enables or removes the job).

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |

### `agentx schedule reject <id>`

Reject an agent's pending create/delete request (drops the request).

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |

### `agentx schedule parse <when...>`

Preview a natural-language parse without writing anything.

| Flag | Default | What it does |
|---|---|---|
| `--timezone <tz>` | this computer's | IANA timezone a one-time date and time are read in. |

## team

`agentx team`: Ready-made teams — list, add one in one step, export and import. See [Start from a ready-made team](../jobs/ready-made-teams.md).

### `agentx team list`

List the teams you can add, and the teams installed here.

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |

### `agentx team add <name>`

Add a team: its agents, skills and schedules. `<name>` is a team from `team list` or a package file.

| Flag | Default | What it does |
|---|---|---|
| `--tier <tier>` | — | Runtime for every agent of the team (default: the package's, else claude-code). |
| `--timezone <tz>` | — | Time zone for schedules that do not set one (default: this machine's). |
| `--workspaces <dir>` | `agents` | Folder for the agents' workspaces, next to agentx.json. Refused when an agent's folder already exists or overlaps another agent's workspace. |
| `--force` | — | Use workspace folders that already exist; files in them are never overwritten. A folder that overlaps another agent's workspace is still refused. |
| `--dry-run` | — | Show what would be added, write nothing. |
| `-c, --config <path>` | — | Path to agentx.json. |

### `agentx team import <file>`

Add a team from a package file made by `team export`.

| Flag | Default | What it does |
|---|---|---|
| `--tier <tier>` | — | Runtime for every agent of the team (default: the package's, else claude-code). |
| `--timezone <tz>` | — | Time zone for schedules that do not set one (default: this machine's). |
| `--workspaces <dir>` | `agents` | Folder for the agents' workspaces, next to agentx.json. Refused when an agent's folder already exists or overlaps another agent's workspace. |
| `--force` | — | Use workspace folders that already exist; files in them are never overwritten. A folder that overlaps another agent's workspace is still refused. |
| `--dry-run` | — | Show what would be added, write nothing. |
| `-c, --config <path>` | — | Path to agentx.json. |

### `agentx team notify <name> [target]`

Send the answers of a team's schedules to you. `[target]` is `me` (the default: `notifications.destination`, the chat `agentx connect telegram` saves) or `channel:chatId[:accountId]`. Only the schedules the team marked as reporting to you change.

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |

### `agentx team export <name>`

Write a team to one file you can share: agents, prompts, skills, schedules, channel kinds. No channel settings; common token formats are checked.

| Flag | Default | What it does |
|---|---|---|
| `-o, --output <file>` | — | File to write; - prints it (default: &lt;name&gt;.team.json). |
| `--agents <ids...>` | — | Agents to export (default: the agents installed with this team). |
| `--title <text>` | — | Title shown in `team list`. |
| `--result <text>` | — | One line: the result this team delivers. |
| `--description <text>` | — | A few lines on how the team works. |
| `-c, --config <path>` | — | Path to agentx.json. |

## sales

`agentx sales`: The sales team's lead list, opt-outs and competitor watch. Run it in the sales agent's folder, or pass `--workspace`. See [Find and follow up sales leads](../jobs/sales.md).

### `agentx sales leads`

New leads (added today or yesterday) and quiet leads from `leads.md`, leaving out everyone in `opt-outs.md`.

| Flag | Default | What it does |
|---|---|---|
| `--workspace <dir>` | this folder | The sales agent's folder. |
| `--days <n>` | `7` | Days without contact before a lead is quiet. |
| `--quiet-only` | — | List only the quiet leads. |

### `agentx sales opt-out <name>`

Record that someone asked not to be contacted; they are left out of every list and draft.

| Flag | Default | What it does |
|---|---|---|
| `--company <company>` | — | Their company (unset: the person at every company). |
| `--reason <text>` | — | Why, in a few words. |
| `--workspace <dir>` | this folder | The sales agent's folder. |

### `agentx sales watch`

Check the pages in `competitors.md` and print only what changed since the last check.

| Flag | Default | What it does |
|---|---|---|
| `--workspace <dir>` | this folder | The sales agent's folder. |

### `agentx sales changes`

Competitor changes recorded by `sales watch`, for the brief.

| Flag | Default | What it does |
|---|---|---|
| `--since <duration>` | `24h` | How far back, like `24h` or `3d`. |
| `--workspace <dir>` | this folder | The sales agent's folder. |

### `agentx sales check <file>`

List the lines of an answer that state a fact without a source link. `-` reads standard input. Exits with 1 when a line has no source.

No flags.

## approvals

`agentx approvals`: One inbox for every decision waiting for you (cards, schedules, memory facts, wiki proposals, requests that are not finished).

### `agentx approvals list`

What is waiting, most urgent first.

| Flag | Default | What it does |
|---|---|---|
| `--all` | — | Include items you put off with `later`. |
| `--json` | — | Machine-readable output. |

### `agentx approvals approve <key>`

Say yes: enables the schedule, lets the fact be used, writes the wiki article, publishes the post, or tells the agent yes.

| Flag | Default | What it does |
|---|---|---|
| `--force` | — | Wiki: approve even if the article changed since the proposal. |
| `--note <text>` | — | Cards: a note passed to the agent with your answer. |
| `--choice <n>` | — | Cards with choices: which one, by number or label. |
| `--text <message>` | — | Cards with a suggested message, and posts (`content:<id>`): the text as you want it sent or published. |

### `agentx approvals reject <key>`

Say no: drops the request, keeps the fact out, declines the article, or tells the agent no.

| Flag | Default | What it does |
|---|---|---|
| `--note <text>` | — | Why; kept with cards and wiki proposals. |

### `agentx approvals later <key>`

Put an item off; it leaves the list and comes back later (a card still expires on time).

| Flag | Default | What it does |
|---|---|---|
| `--hours <n>` | — | How long (default: approvals.laterHours, 24). |

### `agentx approvals request`

Raise a decision card yourself, for example to test the inbox (agents use the agentx_approval tool).

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | required | The agent the card is from; it gets the result. |
| `--title <text>` | required | What it is, in one line. |
| `--ask <text>` | required | The yes/no question. |
| `--recommend <text>` | required | The advice and why, in one line. |
| `--if-silent <value>` | required | What applies if nobody answers: discard, keep, pause. A card never approves itself. |
| `--expires <when>` | — | ISO date or time, or like 12h / 3d (default: approvals.defaultExpiryDays). |
| `--source <link>` | — | Link to the draft, PR or issue. |

### `agentx approvals settings`

Show or change expiry, "later" and digest settings (approvals in agentx.json).

| Flag | Default | What it does |
|---|---|---|
| `--expiry-days <n>` | — | Days a card gets when it doesn't say. |
| `--max-expiry-days <n>` | — | Longest a card may wait. |
| `--later-hours <n>` | — | How long `later` hides an item. |
| `--notify-agent <on\|off>` | — | Tell the agent that raised a card its result. |
| `--forward-to <peer>` | — | Send this machine's cards to that mesh peer's inbox and popup; "none" to keep them here. |
| `--digest <on\|off>` | — | The daily message about what is waiting. |
| `--digest-time <HH:MM>` | — | When the digest goes out, 24-hour local time. |
| `--digest-timezone <zone>` | — | IANA timezone for --digest-time; "local" for this machine's. |
| `--digest-to <channel:chatId>` | — | Where the digest goes; "default" for notifications.destination. |

### `agentx approvals mirror-report`

The Reminders mirror's count: cards raised, Reminders created, cards missed, one line per day. See [Count what the mirror covered](../jobs/reminders-mirror.md#count-what-the-mirror-covered).

| Flag | Default | What it does |
|---|---|---|
| `--start <time>` | 24 hours ago, times `--days` | When the first day starts (ISO time). |
| `--days <n>` | `1` | How many 24-hour days. |
| `--json` | — | Machine-readable output. |

## coord

`agentx coord`: Coordination on request homes: who may read, post, claim or complete.

### `agentx coord explain <who> <home>`

Why an agent or a guest (`guest:<grantId>`) may or may not act on a request home (`group/project#12`), rule by rule. Asks the running daemon. Exits 2 when the action is not allowed. See [Guest meshes](../jobs/guest-mesh.md).

| Flag | Default | What it does |
|---|---|---|
| `--action <verb>` | `read` | `read`, `post`, `claim` or `complete`. |
| `--json` | — | Machine-readable output. |
| `--config <path>` | — | The agentx.json to read the daemon address from. |

## requests

`agentx requests`: What you asked agents for that is not finished, oldest first.

### `agentx requests list`

Open requests, oldest first.

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | Machine-readable output. |
| `--stalled` | — | Only the stalled ones (past their due time, or quiet too long), grouped by what they wait on: you, an agent, or an outside person. |
| `--project <key>` | — | Only the open requests of this project. `none` gives the ones with no project. |
| `--projects` | — | How many open requests each project has. |

### `agentx requests project <id> <project>`

Move a request to a project (its key, such as `group/project`), or to No project with `none`. This works on open and closed requests. See [Which project a request belongs to](../jobs/open-requests.md#which-project-a-request-belongs-to).

No flags.

### `agentx requests show <id>`

One request or job: who asked first, the chain, and the runs, delegations and cards linked to it.

No flags.

### `agentx requests done <id>`

Close a request as finished, with a link to the evidence or the reason.

| Flag | Default | What it does |
|---|---|---|
| `--evidence <link>` | — | Link to the proof: PR, issue, message, deploy. |
| `--reason <text>` | — | Close it by hand without a link, saying why ("checked by hand"). Also closes a request whose check cannot tell. The proof reads `closed by owner: <text>`. |

One of `--evidence` or `--reason` is required.

### `agentx requests drop <id>`

Drop a request you no longer want.

| Flag | Default | What it does |
|---|---|---|
| `--reason <text>` | — | Why it is dropped. |
| `--superseded-by <link>` | — | Newer work or a later instruction replaced it: the http or https link to that. Kept like a done's proof. Run from an agent's own run, the owner-words check reads it as a match unless the owner asked for the old version, and asks the owner once instead of reopening it a second time. |

### `agentx requests close-job <jobId>`

Close a job whose chat is gone, so no run can state it (#2318). Only the job's requester or assignee may: run from an agent's shell, the caller is that agent (`AGENTX_AGENT_ID`), otherwise `owner`. A job with a run on it, and a request you asked for (use `done` or `drop`), are refused. The job keeps who closed it, when, and the proof. See [Close a job whose chat is gone](../jobs/end-of-run-state.md#close-a-job-whose-chat-is-gone).

| Flag | Default | What it does |
|---|---|---|
| `--proof <text>` | required | What shows it is finished, or why it is dropped. |
| `--drop` | off | Close it as dropped, not done. |

### `agentx requests due <id> <time>`

Set or change the due time of an open request after the run that made it has ended. `<time>` is an ISO date such as `2030-01-31T17:00:00Z`, ahead of now. A wake stands behind it: the agent that owes it is woken at that time. When the request already had a wake for its old due time, that wake moves. An earlier wake stays. The command says which one happened. Nothing wakes at a due time you owe yourself.

A time from anyone but the one who owes the work is a guess. In your own terminal the time is yours (`owner`); inside an agent's run it is that agent's. When the one who owes the work has set a time, that time stays and the command says so. See [One due time, set by the one who does the work](../jobs/open-requests.md#one-due-time-set-by-the-one-who-does-the-work).

No flags.

### `agentx requests contract`

Measure what agents owe you when they deliver or go quiet: five numbers per agent and for this node. Read only. See [Measure what agents tell you](../jobs/open-requests.md#measure-what-agents-tell-you). It ends with a **Due times** table: each agent's correction factor (how long its work really took against its estimates), and, from the rows `requests.dueTimes` recorded, the middle gap between the due times the agent wrote and the ones AgentX would give. See [Due times the daemon gives](../jobs/open-requests.md#due-times-the-daemon-gives-the-queue). With `--json`, the same is under `dueTimes`.

| Flag | Default | What it does |
|---|---|---|
| `--since <span>` | `7d` | How far back, as 90m, 36h or 7d (up to 90d). |
| `--agent <id>` | — | Only this agent's turns and requests. |
| `--deliver-within <minutes>` | `10` | An output counts as delivered when you were told within this. |
| `--rhythm <hours>` | `2` | An open request with no change you can see for this long is quiet. |
| `--push-after <hours>` | `6` | Past this, a quiet request's status line would also be pushed. |
| `--dry-run` | — | Also list what the next steps would have written: inherited hops, outputs, status lines. |
| `--limit <n>` | `20` | Rows in each dry-run list. |
| `--json` | — | Machine-readable output. |

### `agentx requests learn`

Learn from finished work how long work takes: label work that has no labels, record finished work, measure which label says least about the time, and propose labels to merge or split. Nothing is merged or split until you accept it. See [How long work takes](../jobs/open-requests.md#how-long-work-takes-labels-and-estimates).

| Flag | Default | What it does |
|---|---|---|
| `--accept <key,...>` | — | Apply these proposals. The keys are in the list the command prints. |
| `--undo <agent>` | — | Take back the last merges and splits of this agent. |
| `--json` | — | Machine-readable output. |

### `agentx requests estimates`

How good the estimates are, per agent: the label combinations used, typical and slow times, the on-time rate, and how far off the estimates were against the same days before. Read only.

| Flag | Default | What it does |
|---|---|---|
| `--days <n>` | `7` | Days of finished work, 1 to 365. |
| `--agent <id>` | — | Only this agent. |
| `--json` | — | Machine-readable output. |

### `agentx requests flow`

The daily flow rate: how many of the requests asked each day are closed (done, declined or dropped), today first, then one line per day. A last line counts the open promises with a due time from the one who does the work, a guess, or none. Read only. See [How many requests get closed](../jobs/open-requests.md#how-many-requests-get-closed-the-flow-rate).

| Flag | Default | What it does |
|---|---|---|
| `--days <n>` | `7` | How many days, today last (1 to 90). The default is `requests.flow.days`. |
| `--json` | — | Machine-readable output. |

### `agentx requests settings`

Show or change the requests settings (requests in agentx.json).

| Flag | Default | What it does |
|---|---|---|
| `--enabled <on\|off>` | — | Record and follow your requests. |
| `--from <id,...>` | — | Who counts as you on channels other people can reach, as channel:id (your login on GitLab and GitHub, your sender id elsewhere); "none" to clear. |
| `--channels <name,...>` | — | Channels to record on; "all" for every channel a person writes on. |
| `--stale-hours <n>` | — | Hours without activity before an open request comes back to you. |
| `--retention-days <n>` | — | Days a closed request is kept. |
| `--headlines <on\|off>` | — | Write a headline for a request its agent did not describe (one small model call each). |
| `--checks <kind,...>` | — | Checks agents may use to close a request (url, issue, git-ancestor, reply, checks); "none" to turn them all off. |
| `--check-every <minutes>` | — | How often each open request's check runs. |
| `--auto-resend <on\|off>` | — | Send a request stopped by a usage limit or a restart back to its agent once, on its own. |
| `--resend-after <minutes>` | — | Minutes after it stopped before it is resent (a limit also waits for its reset). |
| `--resend-hold-hours <n>` | — | Hours your notice waits for the resend before you are told anyway. |
| `--flow-zone <zone>` | — | The time zone whose day the flow rate counts by, for example Europe/Paris. |

## attach

`agentx attach`: Wear an agentx agent identity in this Claude Code session.

### `agentx attach as <agent>`

Bind this Claude Code session to an agent identity.

| Flag | Default | What it does |
|---|---|---|
| `-m, --mode <mode>` | `notify` | Delivery mode: manual \| notify \| auto. |
| `--session <id>` | — | Claude Code session id (defaults to $CLAUDE_CODE_SESSION_ID). |
| `--url <url>` | `http://127.0.0.1:19900` | Daemon base url. |

### `agentx attach watch`

Watch this session: no identity, no messages, a short event digest on each prompt. See [Work from your Claude Code session](/jobs/claude-code-session#watch-without-answering).

| Flag | Default | What it does |
|---|---|---|
| `--kinds <list>` | — | Event kinds or types to include, comma separated (default: failures, completions, approvals waiting, peers down). |
| `--agents <list>` | — | Only events for these agents, comma separated. |
| `--match <text>` | — | Only events whose summary contains this text. |
| `--session <id>` | — | Claude Code session id (defaults to $CLAUDE_CODE_SESSION_ID). |
| `--url <url>` | `http://127.0.0.1:19900` | Daemon base url. |

### `agentx attach detach`

Stop wearing an identity or watching in this session (queued work falls back to spawned agents).

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | Release only this identity (default: all). |
| `--session <id>` | — | Claude Code session id (defaults to $CLAUDE_CODE_SESSION_ID). |
| `--url <url>` | `http://127.0.0.1:19900` | Daemon base url. |

### `agentx attach list`

Show every attached session on this machine. Sessions that answer for an agent are listed under **Identities**, watching sessions under **Watchers**.

| Flag | Default | What it does |
|---|---|---|
| `--url <url>` | `http://127.0.0.1:19900` | Daemon base url. |
| `--json` | — | Raw JSON output. |

### `agentx attach install`

Wire the attach hooks into ~/.claude/settings.json (one time, all sessions).

| Flag | Default | What it does |
|---|---|---|
| `--port <n>` | — | Daemon port the hooks should call (default: node.bind in agentx.json). |
| `--path <file>` | — | Settings file to patch (default: ~/.claude/settings.json). |
| `--no-guard` | — | Skip the PreToolUse guard hook (not recommended). |
| `--root <dir>` | — | Daemon folder the guard reads its rules from (default: the folder the daemon runs in). |
| `--codex` | — | Also add status-only hooks to ~/.codex/hooks.json, so Codex sessions show in the Hub. |
| `--gemini` | — | Also add status-only hooks to ~/.gemini/settings.json, so Gemini CLI sessions show in the Hub. |

### `agentx attach uninstall`

Remove the attach hooks from ~/.claude/settings.json, and the Codex and Gemini CLI status hooks if present.

| Flag | Default | What it does |
|---|---|---|
| `--path <file>` | — | Settings file to patch (default: ~/.claude/settings.json). |
| `--remove-guard` | — | Also remove the PreToolUse guard hook. |
| `--codex` | — | Remove only the Codex status hooks from ~/.codex/hooks.json; the Claude Code hooks stay. |
| `--gemini` | — | Remove only the Gemini CLI status hooks from ~/.gemini/settings.json; the Claude Code hooks stay. |

## monitor

`agentx monitor`: Register external CLI sessions and report ended runs to the briefing.

### `agentx monitor register`

Register an external CLI session with the daemon so its runs can be reviewed.

| Flag | Default | What it does |
|---|---|---|
| `--session <id>` | required | Native session ID. |
| `--runtime <name>` | required | Claude, codex, gemini, opencode, or another CLI. |
| `--label <label>` | required | Human-readable task label. |
| `--url <url>` | `http://127.0.0.1:19900` | Daemon URL. |

### `agentx monitor ended`

Report one finished run of a registered session; sends the last 90 KB of its transcript for review.

| Flag | Default | What it does |
|---|---|---|
| `--session <id>` | required | Registered session ID. |
| `--run <id>` | required | Stable unique turn ID; reuse this ID when retrying delivery. |
| `--transcript <file>` | required | Local transcript file; only the last 90 KB is submitted. |
| `--url <url>` | `http://127.0.0.1:19900` | Daemon URL. |

A missing or empty transcript file stops with `Transcript file not found: <path>` or `Transcript file is empty: <path>`. Bad input prints one line per field, for example `label: must not be empty`. Both exit with code 1.

## tui

`agentx tui`: Open the AgentX console in OpenCode.

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Daemon config file. |
| `--node <url>` | — | Daemon URL (defaults to dashboard.daemonUrl from config). |
| `--token <token>` | — | Daemon mesh bearer token for remote nodes. |
| `--agent <id>` | — | AgentX agent to use as the OpenCode model. |
| `--legacy` | — | Open the built-in Ink terminal UI. |
| `--poll <ms>` | `3000` | Legacy UI snapshot poll interval in ms. |

## guard

`agentx guard`: Destructive-action guardrails — policy, checks, audit.

The guard checks each agent's Bash, Write and Edit calls, and its Read and Grep calls. Read and Grep change nothing, so when the guard cannot answer they still run, and the guard waits at most 5 seconds for them.

A policy in `warn` mode only records what it would block. A rule can carry its own `mode: enforce`: that rule blocks even while the rest of the policy warns. `enforce` is the only mode a rule can carry, so a rule can never weaken a policy that enforces. The policy's `mode: off` still turns every rule off.

A policy file with an invalid rule is skipped whole, with a line on the guard's error output. So a rule with any other `mode` (for example `mode: warn`) also turns off the other rules in the same file. Run `agentx guard policy` after editing a policy file to check that its rules are listed.

A rule can match the files a call reads or writes with `match.file_access_regex`. The guard works them out from the command: the files given to tools that read or copy content (`cat`, `cp`, `tar`, `curl -d @file`, code run with `node -e` or `python -c`...) and the files after `<` or `>`. It removes quotes, follows `cd`, expands `*` and `?`, and follows symlinks. A command that only names a file, such as `git commit -m` or `grep -rn operator.key src`, reads nothing. For `tar`, the files are read from the folder given with `-C`, and the archive named with `-f` is not read. For `cp`, `scp` and `rsync`, the destination is checked but its folder is not searched. Listing folders for `*` patterns and for copied folders stops after about 100 ms; the guard then judges the files it found so far.

The built-in rule `operator-key-read` uses both: it keeps agents from reading or changing `.agentx/operator.key`, the secret that proves a call is yours (see [Closing steps](/jobs/stop-goodbye-loops#closing-steps-after-a-talk-ends)). It is a second lock, not a wall: a shell has more ways to read a file than any list, for example `grep -r` over a whole folder.

To check it worked: **Terminal:** `agentx guard test "cat .agentx/operator.key"` shows `deny` with the rule `operator-key-read`.

An issue-create rule can require an estimate, a checklist, and a milestone for GitLab MCP and literal `glab issue create` commands. Add this rule to `.agentx/guardrails/policy.yaml` under `rules`:

```yaml
- id: issue-complete
  check: issue-complete
  match: {}
  action: deny
  mode: enforce
```

**Check it worked.** Start a new agent session and try creating an issue through GitLab MCP with one required field missing. The guard names the missing field before GitLab receives the create request.

**If something is wrong.** Run `agentx guard policy` to check that AgentX loaded the rule. If the tool reports that the guard did not answer, check that the daemon is running before retrying.

### `agentx guard check`

PreToolUse hook entrypoint: read a tool-call payload on stdin, emit a Claude Code decision.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | Agent id this workspace belongs to. |
| `--root <dir>` | — | AgentX install root (holds .agentx/guardrails + .agentx/db.sqlite). |
| `--env <name>` | — | Environment scope (e.g. production). |

### `agentx guard test <command>`

Dry-run a command through the policy engine and print the verdict.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | Evaluate as this agent. |
| `--env <name>` | — | Environment scope. |
| `--tool <name>` | `Bash` | Tool name. |
| `--cwd <dir>` | current folder | Workspace cwd for $VAR/.env resolution. |
| `--root <dir>` | — | AgentX install root (policy source). |
| `--enforce` | — | Evaluate as if mode=enforce (show what WOULD block). |
| `--json` | — | Emit JSON. |

### `agentx guard log`

Read the guardrail decision audit trail (newest first).

| Flag | Default | What it does |
|---|---|---|
| `--root <dir>` | — | AgentX install root (holds .agentx/db.sqlite). |
| `--verdict <v>` | — | Filter by verdict (deny\|escalate\|warn\|allow). |
| `--agent <id>` | — | Filter by agent. |
| `--task <id>` | — | Filter by task id. |
| `-n, --limit <n>` | `30` | Max rows. |
| `--json` | — | Emit JSON. |

### `agentx guard figures`

Count replies and talk lines that stated a figure with no source or guess label (rule `no-source-no-number`), per agent per UTC day.

| Flag | Default | What it does |
|---|---|---|
| `--root <dir>` | — | AgentX install root (holds .agentx/db.sqlite). |
| `--days <n>` | `7` | Days back, today included. |
| `--json` | — | Emit JSON. |

### `agentx guard retractions`

Count the owner's corrections, and the replies that started with the retraction (rule `retract-out-loud`), per agent per UTC day.

| Flag | Default | What it does |
|---|---|---|
| `--root <dir>` | — | AgentX install root (holds .agentx/db.sqlite). |
| `--days <n>` | `7` | Days back, today included. |
| `--json` | — | Emit JSON. |

### `agentx guard init`

Scaffold .agentx/guardrails/ with a starter policy + protected-resource example.

| Flag | Default | What it does |
|---|---|---|
| `--root <dir>` | current folder | Where to create .agentx/guardrails/. |
| `--force` | — | Overwrite existing files. |

### `agentx guard reload`

Signal the daemon to reload (note: guard policy is read live per tool call already).

| Flag | Default | What it does |
|---|---|---|
| `--url <url>` | `http://localhost:19900` | Daemon base url. |

### `agentx guard policy`

Print the resolved (merged) policy for an agent.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | Agent id. |
| `--root <dir>` | — | AgentX install root. |

## point

`agentx point <request>`: Point at the on-screen control matching a description (does not click).

| Flag | Default | What it does |
|---|---|---|
| `--max <n>` | `100` | Candidates to consider. |
| `--json` | — | Emit the decision as JSON instead of pointing. |
| `--min-present <p>` | `0.5` | Refuse below this P(control exists). |
| `--mark <kind>` | `box` | How the character marks it: box, circle, underline, none. |
| `--hold <seconds>` | — | How long the character stays there (8 by default). |
| `--text <words>` | — | What the character's bubble says there (no bubble without it). |
| `--expression <name>` | — | The state the character shows there: idle, notices, listening, working, speaking, understood, dozing, calling, asking. |

## express

`agentx express <name>`: Have the character show one of its states for a few seconds: idle, notices, listening, working, speaking, understood, dozing, calling, asking.

| Flag | Default | What it does |
|---|---|---|
| `--hold <seconds>` | — | How long it shows it (8 by default). |

## look

`agentx look <question>`: Look at the screen with a vision model — for state the tree and OCR cannot see.

| Flag | Default | What it does |
|---|---|---|
| `--verify` | — | Treat the argument as a claim and judge it (exit 3 refuted, 4 unknown). |
| `--menubar` | — | Capture the menu bar instead of the focused window. |
| `--screen` | — | Capture the whole screen instead of the focused window. |
| `--rect <x,y,w,h>` | — | Capture an explicit region. |
| `--settle` | — | Wait for the region to stop moving before capturing it. |
| `--model <id>` | — | Vision model to use. |
| `--json` | — | Emit the result as JSON. |

## screen

`agentx screen`: Capture the screen at the right moment: after an action, a change, or once it settles.

### `agentx screen capture [command...]`

Capture a region, optionally waiting for it to change or settle, or around a command.

| Flag | Default | What it does |
|---|---|---|
| `--region <name\|x,y,w,h>` | `window` | Window, screen, menubar, notifications, a name from screen.regions, or x,y,w,h. |
| `--until-changed` | — | Wait for the region to change first. |
| `--until-stable` | — | Wait for the region to stop changing. |
| `--max-pixels <n>` | — | Pixel budget for this capture (default screen.maxPixels). |
| `--out <path>` | — | Where to write the PNG. |
| `-c, --config <path>` | — | Agentx.json to read screen settings from. |
| `--json` | — | Print the result as JSON. |

### `agentx screen recent`

Frames from the daemon's in-memory screen buffer (screen.buffer must be on).

| Flag | Default | What it does |
|---|---|---|
| `--seconds <n>` | — | How far back (default screen.buffer.seconds). |
| `--url <url>` | `http://127.0.0.1:19900` | Daemon URL. |
| `--json` | — | Print the result as JSON. |

### `agentx screen config`

Show or change screen capture settings (agentx.json `screen`).

| Flag | Default | What it does |
|---|---|---|
| `--max-pixels <n>` | — | Pixel budget for a captured frame. |
| `--timeout <ms>` | — | Longest a capture waits. |
| `--interval <ms>` | — | Time between samples while waiting. |
| `--threshold <0-1>` | — | Difference that counts as a change. |
| `--stable-ms <ms>` | — | How long a region must hold still to be stable. After an agent scrolls, at least 600 ms is used. |
| `--region <name=x,y,w,h>` | — | Add or change a named region. |
| `--remove-region <name>` | — | Remove a named region. |
| `--buffer <state>` | — | On \| off: keep recent frames in memory. |
| `--buffer-seconds <n>` | — | How many seconds the buffer keeps. |
| `--buffer-fps <n>` | — | Samples per second. |
| `--buffer-region <name\|x,y,w,h>` | — | Region the buffer watches. |
| `--buffer-max-pixels <n>` | — | Pixel budget per buffered frame. |
| `-c, --config <path>` | — | Agentx.json to read and change (default: ./agentx.json). |

## paste

`agentx paste`: Reshape the clipboard to fit where it is being pasted.

| Flag | Default | What it does |
|---|---|---|
| `--apply` | — | Write the result back to the clipboard. |
| `--paste` | — | Apply, then press cmd-V into the focused control. |
| `--as <id>` | — | Force a transform (asIs, unwrap, bullets, quote, codeFence, prettyJson, cleanUrl, slug, collapseSpace). |
| `--min <p>` | `0.45` | Minimum P(worth changing) before transforming. |
| `--undo` | — | Restore the clipboard as it was before the last apply. |
| `--json` | — | Emit the decision as JSON. |

## notify

`agentx notify [message]`: Tell the operator something, holding it if they are in Focus.

| Flag | Default | What it does |
|---|---|---|
| `--from <who>` | `agentx` | Who is speaking. |
| `--title <text>` | `AgentX` | Notification title. |
| `--todo <text>` | — | What the owner should do about it, shown as a To do line after the message (default: nothing, FYI). |
| `--priority <n>` | `4` | 1 (min) to 5 (max). Used by ntfy only. |
| `--urgent` | — | Deliver even during Focus. |
| `--channel <name>` | `notifications.channel`, else `push` when it is on, else `ntfy` | Delivery channel. |
| `--chat-id <id>` | `default` | Channel address. |
| `--no-sound` | — | Do not play a sound on this machine. |
| `--no-banner` | — | Do not show a banner on this machine. |
| `-c, --config <path>` | — | Agentx.json to read local settings from (default: ./agentx.json). |
| `--proof` | — | Capture the banner as it shows and print the frame's path. |
| `--status` | — | Show Focus state and anything being held. |
| `--flush` | — | Deliver everything held, as one message. |
| `--json` | — | Emit the result as JSON. |

## decide

`agentx decide`: Ask a typed question about some state and get a calibrated answer back.

| Flag | Default | What it does |
|---|---|---|
| `--file <path>` | — | Spec JSON file (default: stdin). |
| `--backend <name>` | `typesafe` | Decision backend. |
| `--seat <name>` | `adhoc` | Seat name the answers are recorded under. |
| `--no-record` | — | Answer without writing a row. |
| `--timeout <ms>` | `20000` | Abandon the call after this long. |

## teach

`agentx teach [lesson]`: Walk through something on screen, speaking and pointing as it goes.

| Flag | Default | What it does |
|---|---|---|
| `--voice <voice>` | — | System voice name, "system" for the OS default, or ElevenLabs voice id (overrides the agent's). |
| `--agent <id>` | — | Speak in this agent's voice (default: AGENTX_VOICE_AGENT or node.defaultAgent). |
| `--no-speak` | — | Point only, print the narration. |
| `--no-hud` | — | Skip the on-screen callout. |
| `--record` | — | Record the screen (screencapture) around the lesson. |
| `--record-dir <path>` | — | Where to write the recording. |
| `--live <goal>` | — | No lesson: the agent reads the screen and teaches this, step by step. |
| `--mode <mode>` | — | With --live: teach (you do each step), watch (you drive, it coaches) act (it does it, if allowed) or draw (plans a tldraw offline illustration in one model turn and draws it). |
| `--app <name>` | — | With --live: open this app first. |
| `-c, --config <path>` | — | With --live: agentx.json to read the agent from. |
| `--steps <n>` | — | With --live: most steps before it stops (default 12). |
| `--model <id>` | — | With --mode draw: the planning model (default claude-sonnet-5). |
| `--out <dir>` | — | With --mode draw: where the .tldraw file and the picture go (default ~/Documents). |

## talk

`agentx talk <agentA> <agentB> <topic...>`: Two agents, local or on a mesh peer, talk a topic through out loud; type to cut in, "stop" to end.

| Flag | Default | What it does |
|---|---|---|
| `--context <text>` | — | A few lines of context both agents should know. |
| `--turns <n>` | — | Most lines before they wrap up (default 10). |
| `--local` | — | Run the talk in this process instead of the daemon. |
| `-c, --config <path>` | — | Agentx.json for --local (default: the usual lookup). |

## narrate

`agentx narrate <target> <state>`: Switch spoken task narration on or off for an agent or one task.

| Flag | Default | What it does |
|---|---|---|
| `--task` | — | The target is a task id. |

## voice

`agentx voice`: List installed system voices and pick each agent's voice.

### `agentx voice list`

Installed system voices, best first, and which agent uses which.

| Flag | Default | What it does |
|---|---|---|
| `--all` | — | Every language, not only the configured one. |
| `-c, --config <path>` | — | Agentx.json to read. |

### `agentx voice set <agent> [voice]`

Pick an agent's voice: a system voice name, a Siri voice as siri:&lt;name&gt;, "system" for the OS default, or an ElevenLabs id with --provider elevenlabs.

| Flag | Default | What it does |
|---|---|---|
| `--provider <provider>` | — | System or elevenlabs. |
| `--lang <lang>` | — | Use this voice for lines in one language only: en, fr, ar. |
| `--gender <gender>` | — | Female, male or neutral; an assigned voice matches it. |
| `-c, --config <path>` | — | Agentx.json to change. |

### `agentx voice pronounce [written] [spoken]`

How a word is said aloud without changing how it is written: list the pairs, or set one ("Okafor" "Oh-kah-for").

| Flag | Default | What it does |
|---|---|---|
| `--lang <langs>` | — | Only lines in these languages, comma-separated: en, fr, ar. |
| `--heard <words>` | — | What speech to text hears instead, comma-separated: put back as &lt;written&gt; in live talks and recordings; ar:HTML only in Arabic text. |
| `--remove` | — | Take the pair for &lt;written&gt; away. |
| `-c, --config <path>` | — | Agentx.json to read or change. |

## usage

`agentx usage`: Token usage analysis and reporting.

### `agentx usage today`

Show today's token usage.

No flags.

### `agentx usage plan`

Show the Claude plan windows as Claude Code last reported them, and any hold on fresh sessions.

| Flag | Default | What it does |
|---|---|---|
| `--lift` | — | Lift the hold on fresh sessions now, without waiting for the reset time. |
| `--json` | — | Raw JSON output. |

### `agentx usage report`

Run full session analysis (parses Claude Code JSONL files).

| Flag | Default | What it does |
|---|---|---|
| `--days <n>` | `7` | Analyze last N days. |

### `agentx usage channels`

Cost per channel over a fixed range of days, next to a saved baseline.

| Flag | Default | What it does |
|---|---|---|
| `--from <date>` | — | First day, YYYY-MM-DD. Required. |
| `--to <date>` | — | Last day, YYYY-MM-DD. Required. |
| `--save <file>` | — | Write this range's figures to a JSON file. |
| `--baseline <file>` | — | A file written by --save, shown beside this range. |
| `--json` | — | Raw JSON output. |

It reads the daemon's `.agentx/usage` from any folder: `AGENTX_ROOT` when set, else the current folder when it holds `agentx.json`, else the folder the daemon last started in (`~/.agentx/daemon-root`). It never creates the folder. If that folder is missing, it stops with an error naming the path (exit 1). If the folder has no file for the range, it prints a warning on stderr (so `--json` output stays parseable), exits 1, and does not write `--save`.

### `agentx usage surfaces`

Which CLI commands and dashboard pages are actually used.

| Flag | Default | What it does |
|---|---|---|
| `--days <n>` | `30` | Window in days. |
| `--kind <kind>` | — | Cli \| page (default: both). |
| `--unused` | — | List registered surfaces with ZERO recorded use instead. |
| `--json` | — | Raw JSON output. |

### `agentx usage codex-trial`

How the pull requests written by the Codex trial ended.

| Flag | Default | What it does |
|---|---|---|
| `--list` | — | Show each pull request. |
| `--json` | — | Raw JSON output. |

### `agentx usage side-calls`

Tokens of the daemon's small model calls (classifier, checks, headlines), per day and site.

| Flag | Default | What it does |
|---|---|---|
| `--days <n>` | `1` | How many days back. |
| `--json` | — | Print the rows as JSON. |

## serve

`agentx serve`: Run agentx as an MCP server for AI editors (Claude Code, Cursor, Windsurf, etc.).

| Flag | Default | What it does |
|---|---|---|
| `--stdio` | `true` | Use stdio transport (default). |
| `--tools <set>` | `full` | Which tools to offer: `read` (looks only; sends, starts and changes nothing) or `full`. A tool outside the set is refused. |
| `-c, --cwd <cwd>` | current folder | Working directory. |

Every call to the node carries `Authorization: Bearer <token>`, taken from `AGENTX_TOKEN`, then `MESH_TOKEN`, then `dashboard.token`. Without `AGENTX_DAEMON_URL` or `node.bind`, the node is `http://localhost:18800`. Setup for each editor: [Use AgentX from your code editor](/jobs/connect-an-editor).

## token

`agentx token`: Scoped API tokens for external access (mesh peers, integrations).

### `agentx token create`

Mint a new token — prints the secret once, store it somewhere safe.

| Flag | Default | What it does |
|---|---|---|
| `--name <name>` | required | Human-readable label (e.g. 'Slack integration'). |
| `--scope <scopes>` | `dashboard:read` | Comma-separated scopes (default: dashboard:read). |
| `--expires <days>` | — | Expire after N days (default: no expiry). |

### `agentx token list`

Show all issued tokens (secrets not included).

No flags.

### `agentx token revoke <id>`

Immediately invalidate a token.

No flags.

## config

`agentx config`: Validate and inspect configuration.

### `agentx config check`

Validate agentx.json and check all workspaces.

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |

### `agentx config show`

Print the resolved configuration.

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |

### `agentx config get <path>`

Read a config value by dot-path (e.g. agents.helper.model).

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |
| `--raw` | — | Show ${VAR} tokens instead of env-expanded values. |
| `--json` | — | Output as JSON (for scripting). |

### `agentx config set <path> <value>`

Write a config value by dot-path; validates against schema and hot-reloads the daemon.

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |
| `--string` | — | Treat the value as a literal string (skip JSON parsing). |
| `--dry-run` | — | Validate and diff without writing. |

### `agentx config unset <path>`

Remove a config value by dot-path (validates + hot-reloads).

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |
| `--dry-run` | — | Validate without writing. |

### `agentx config governance`

Show resolved governance flags (read-only; flags read once at startup).

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Path to agentx.json. |
| `--json` | — | Emit JSON. |

## completion

`agentx completion`: Generate a shell completion script for agentx.

| Flag | Default | What it does |
|---|---|---|
| `-s, --shell <shell>` | `zsh` | Shell to generate completion for: zsh\|bash\|fish. |
| `-i, --install` | — | Install the completion script to a default path for the shell. |
| `-o, --output <path>` | — | Write the script to this path (overrides default install path). |
| `-y, --yes` | — | Skip confirmation prompts (non-interactive). |

## contribute

`agentx contribute`: Help you file a clear AgentX issue — check the model, find duplicates, build a pre-filled form link. See [Contribute to AgentX](../guides/contribute.md).

### `agentx contribute check-model <model>`

Check whether a model is on the recommended list (contrib/models.json).

| Flag | Default | What it does |
|---|---|---|
| `--models <pathOrUrl>` | the list on GitHub | Model list to read. |

### `agentx contribute search <words...>`

List open issues that match, most-voted first — check for duplicates before drafting.

### `agentx contribute draft <file>`

Turn a draft JSON file ({category, title, fields}) into a pre-filled issue form link; '-' reads stdin.

| Flag | Default | What it does |
|---|---|---|
| `--model <model>` | **required** | The model that wrote the draft. |
| `--models <pathOrUrl>` | the list on GitHub | Model list to read. |

## wiki (advanced)

`agentx wiki`: Wiki knowledge base management. **Advanced.**

### `agentx wiki status`

Show wiki status per agent. For each agent it counts the raw entries an article cites, the entries absorb has read but did not cite, and the entries still waiting (unabsorbed). When entries are waiting, the last line gives the total and tells you to run `agentx wiki absorb`.

It also counts what happened to each finished task in the last 7 days, from `_capture-runs.jsonl` in the wiki folder: **captured**, **skipped** with the top reasons (for example `response too short` or `machine channel: cron`), and **failed to write**. The daemon's log has one line for each skip and each failed write. The file holds no message text and keeps its newest half past 1 MB.

**Check it worked:** run one task, then `agentx wiki status`. The **Tasks, last 7 days** line has grown by one.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--mode <mode>` | `graph` | Graph (default, canonical) \| unified \| flat (legacy, back-compat). |

### `agentx wiki lint`

Check wiki for issues per agent.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--mode <mode>` | `graph` | Graph (default, canonical) \| unified \| flat (legacy, back-compat). |
| `--agent <id>` | — | Lint a specific agent's wiki. |

### `agentx wiki absorb`

Compile unabsorbed entries into typed per-agent wiki articles.

When a run succeeds, every entry it read is recorded in `agents/<id>/_absorbed.json` under the wiki directory, including entries no article cites, so the next run moves on to new entries. When a run fails, nothing is recorded and the same entries are offered again.

Before it writes, absorb looks for the articles the entries are already about, using the same search as `agentx wiki query` (a word match against the catalog, the wiki-rerank seat when it is on, then one hop along each article's links). It gives the model those articles in full and asks it to update them rather than write new ones. The run prints them on an `Existing:` line.

Absorb then protects those articles in two ways:

- **No duplicates.** A new article whose title matches an existing one is written over the existing article. The run prints `~ <new path> → <existing path>`.
- **No lost facts.** An update that leaves out a commit hash, a web link, a `[[wikilink]]` or a number (a count, an amount, a date) from the old article is refused. The run prints `! refused <path>` and the facts that were missing. The old article stays as it was, and the entries behind it stay queued for the next run.

When an update is saved, the article keeps its creation date, its access setting and the entries it already cited.

Without `--agent`, absorb only compiles the agents in this node's `agentx.json`. It also skips an agent whose `wiki.absorb.enabled` is `false` (it prints `absorb is off for this agent`). Naming the agent with `--agent` absorbs it anyway. An agent that runs on another node is absorbed there, and its articles reach this node through `agentx wiki sync --articles`. Absorb skips an agent whose articles were copied that way.

Absorb, `wiki query`, `wiki lint` and the patch commands call the `claude` CLI (absorb uses Sonnet unless `--model` or `AGENTX_WIKI_ABSORB_MODEL` names another model). They look for it on your PATH and also in `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`, so they work from the daemon and from the `agentx_wiki_query` tool without a login shell's PATH.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--mode <mode>` | `graph` | Graph (default, canonical) \| unified \| flat (legacy, back-compat). |
| `--agent <id>` | — | Absorb only this agent. |
| `--dry-run` | — | Preview without running. |
| `--no-facts` | — | Skip the system-of-record lookups. |
| `--max <n>` | `10` | Max entries per agent. |
| `--since <date>` | — | Only entries dated on or after YYYY-MM-DD. |
| `--until <date>` | — | Only entries dated on or before YYYY-MM-DD. |
| `--model <model>` | `AGENTX_WIKI_ABSORB_MODEL`, else `sonnet` | The model that compiles the articles. |
| `--run-label <label>` | — | A name for this run in the run log, so `agentx wiki absorb-runs` can compare runs. |
| `--no-notes` | — | Do not read the wiki notes inbox, even for the agent set as `wikiNotes.absorbAgent`. |

When wiki notes are on and `wikiNotes.absorbAgent` names the agent being absorbed, absorb also reads the waiting [wiki notes](/jobs/wiki-notes). It runs even with no new entries when notes are waiting. The model answers each note as patched, rejected or deferred. A patch is a short find-and-replace in an existing article that absorb showed the model in full: absorb applies it, and refuses one whose edits together replace most of a page, remove a contact, role or organisation value, or delete a number, link or commit. A note's edits are saved all together or not at all. A note whose patch is refused, or that the model did not answer, is deferred. While notes are in the prompt, absorb saves only articles that cite an entry from this run, so a note never creates or rewrites a page. Each outcome is recorded on the note with a reason and the run id (`absorb/<agent>/<time>`). If a schedule answered the note while absorb was running, that answer stands. When the run fails, its notes stay waiting. A dry run lists the notes in the order a real run would take them.

When any model call in the run fails (the `claude` CLI cannot be run, it reports an error, or its answer cannot be read), absorb prints how many failed and exits with code 1. Their entries stay queued for the next run. A schedule that runs absorb as a command (`crons.<id>.command`) therefore records the run as failed and follows its `onError` setting.

Every run that is not a dry run adds lines to `_absorb-runs.jsonl` in the wiki directory: one per model call (agent, entries, articles written and refused, time before and during the call, cost and tokens as the `claude` CLI reports them, and prompt size split into entries, catalog, articles shown in full, facts and notes; with notes, how many it was given, patched and recorded) and one for the whole run, with how many of its calls failed. The file holds no entry or article text.

### `agentx wiki absorb-eval`

Score what absorb wrote against the entries each article cites. It picks a fixed sample of articles and checks each one:

- **Citations:** does the article cite entries, and does each cited entry exist and share words with the article?
- **Ungrounded facts:** commit hashes, links and numbers in the article that no cited entry and no earlier version of the article contains. These are likely made up or taken from the wrong entry.
- **Lost facts:** commit hashes and links in a cited entry that no article citing that entry contains.
- **Uncited entries:** entries absorb read in the window that no article cites, and how many of them carry a commit hash or link that no article has. Absorb does not offer those entries again.
- **Likely duplicates:** articles of the same type with nearly the same title, or with most of their sources in common.

With `--judge`, a model also reads each sampled article next to its entries and lists claims the entries don't support, claims they contradict, entries about a different subject (a wrong merge) and facts left out. That is one model call per article.

The same `--seed` and window always pick the same articles. `--sample <file>` saves the picked articles the first time and reuses them after, so you can score the same articles again after a change.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--mode <mode>` | `graph` | Graph \| unified \| flat. |
| `--agent <id>` | — | Only this agent's articles. |
| `--since <date>` | — | Only articles last updated on or after YYYY-MM-DD. |
| `--changed-after <time>` | — | Only articles whose file changed after this time, for example `2026-10-07T20:05:00Z`. Use it to score one absorb run. |
| `--n <n>` | `40` | Articles in the sample. |
| `--seed <seed>` | `absorb-eval` | Sample seed. |
| `--sample <file>` | — | Reuse the sample saved in this file, or save it there the first time. |
| `--judge` | — | Also have a model check each article's claims. |
| `--judge-model <model>` | `sonnet` | Model for `--judge`. |
| `--out <file>` | — | Write the scorecard as Markdown to this file. |
| `--json` | — | Print the scorecard and every article's checks as JSON. |

### `agentx wiki absorb-runs`

Show time, cost and throughput of absorb runs from `_absorb-runs.jsonl`, one row per run label: model calls (and how many failed), entries compiled, articles written and refused (and how many entries behind a refused update left the queue anyway because another article cites them), total time, typical and slowest call time, time spent finding articles and looking up facts before the calls, entries per minute, cost and cost per entry.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--label <label>` | — | Only this run label. Runs without a label are listed as `(none)`. |
| `--json` | — | Print the summary as JSON. |

### `agentx wiki promote`

Promote per-agent memories into shared, authoritative wiki articles.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory (default .agentx/wiki). |
| `--memory-dir <path>` | — | The .agentx dir holding agent-memory/ (default .agentx). |
| `--since <duration>` | `7d` | Memory window, e.g. 24h, 7d. |
| `--agent <id>` | — | Only this agent's memories. |
| `--types <list>` | `project,reference,feedback` | Comma-separated memory types. |
| `--max <n>` | `20` | Max candidate memories per run. |
| `--via <agentId>` | — | Route the LLM call through an agent — uses the agent's own session, no API key. |
| `--model <model>` | — | Direct Anthropic API — needs ANTHROPIC_API_KEY. |
| `--daemon <url>` | `http://127.0.0.1:18800` | Daemon API base URL for --via. |
| `--reviews` | — | Also promote findings from session-monitor reviews. |
| `--review-kinds <list>` | `decisions,warnings,friction,context` | Which review kinds. |
| `--commit` | — | Judge and write proposals for review (default: dry-run). |
| `--budget <tokens>` | `60000` | Max estimated tokens for the judge prompt. |

### `agentx wiki proposals`

Review lessons proposed for the shared wiki (list, show, approve, reject).

### `agentx wiki proposals list`

List proposals (pending by default).

| Flag | Default | What it does |
|---|---|---|
| `--all` | — | Include approved and rejected. |
| `--dir <path>` | — | Wiki directory (default .agentx/wiki). |

### `agentx wiki proposals show <id>`

The proposed article and the evidence behind it.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory (default .agentx/wiki). |

### `agentx wiki proposals approve <id>`

Write the proposed article into the shared wiki.

| Flag | Default | What it does |
|---|---|---|
| `--force` | — | Approve even if the article changed since the proposal. |
| `--dir <path>` | — | Wiki directory (default .agentx/wiki). |

### `agentx wiki proposals reject <id>`

Decline a proposal; its sources aren't judged again until they change.

| Flag | Default | What it does |
|---|---|---|
| `--reason <text>` | — | Why, kept with the decision. |
| `--dir <path>` | — | Wiki directory (default .agentx/wiki). |

### `agentx wiki decisions`

Approve the decision pages agents follow ahead of older chat history (list, show, approve, revoke). With `wiki.decisionApprovals.required` on (off by default), only approved decision pages reach a new conversation; see [Agent memory](../jobs/agent-memory.md#approve-each-decision-page-optional). Run from the AgentX folder, or pass `--dir` with the wiki path (on the Mac, `--dir ~/Developer/noqta/agentx/.agentx/wiki`).

### `agentx wiki decisions list`

Decision pages updated in the last 7 days, and whether each is approved.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | One agent only. |
| `--all` | — | Every decision page, whatever its date. |
| `--dir <path>` | — | Wiki directory. |

### `agentx wiki decisions show <agent> <titleOrPath>`

Print a decision page and whether it is approved.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |

### `agentx wiki decisions approve <agent> <titleOrPath>`

Approve a decision page as it stands now; any later edit needs a new approval. Refused inside an agent's run.

| Flag | Default | What it does |
|---|---|---|
| `--note <text>` | — | Why, kept with the approval. |
| `--dir <path>` | — | Wiki directory. |

### `agentx wiki decisions revoke <agent> <titleOrPath>`

Take back an approval; with approvals required, the page stops reaching new conversations. Refused inside an agent's run.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |

### `agentx wiki notes`

Notes agents leave for the wiki observe/sweep run: add, list, handle, config. See [Let agents leave notes for the wiki run](/jobs/wiki-notes).

### `agentx wiki notes add`

Leave a note for the wiki observe/sweep run. It goes through this node's daemon, which keeps it when the inbox agent is here and forwards it over the mesh otherwise.

| Flag | Default | What it does |
|---|---|---|
| `--change <text>` | required | What changed, up to 1,000 characters. |
| `--source <text>` | required | Where you saw it: a system, URL, command, or "owner said". |
| `--date <YYYY-MM-DD>` | today | When it changed or when you saw it. |
| `--from <agent>` | the agent running it (`AGENTX_AGENT_ID`) | Your agent id. |
| `--daemon <url>` | `AGENTX_DAEMON_URL`, else `node.bind` in `agentx.json` | This node's daemon. |
| `--dir <path>` | — | Write straight into this wiki directory instead of going through the daemon. Needs `--to`. |
| `--to <agent>` | — | Inbox agent, with `--dir`. |
| `--json` | — | Print JSON. |

### `agentx wiki notes list`

Notes in this node's inbox.

| Flag | Default | What it does |
|---|---|---|
| `--status <status>` | `waiting` | waiting (open and deferred) \| open \| patched \| rejected \| deferred \| expired \| all. |
| `--dir <path>` | — | Wiki directory (default .agentx/wiki). |
| `--json` | — | Print JSON instead of a list. |

### `agentx wiki notes handle <id>`

Record what the run did with a note. A deferred note is given to the next run again, until it has been deferred `wikiNotes.maxDeferrals` times; then it expires. A note a run was given and did not record counts as deferred when the next run starts.

| Flag | Default | What it does |
|---|---|---|
| `--outcome <outcome>` | required | patched \| rejected \| deferred. |
| `--reason <text>` | required | What you patched, why you rejected it, or why it waits. |
| `--run <id>` | — | The run that used it. |
| `--by <agent>` | `operator`, or the agent running it (`AGENTX_AGENT_ID`) | Who handled it. |
| `--dir <path>` | — | Wiki directory (default .agentx/wiki). |

### `agentx wiki notes config`

Show or set the inbox agent, and the schedules and absorb pass that read it (`wikiNotes` in `agentx.json`). With no flag, it prints the current settings.

| Flag | Default | What it does |
|---|---|---|
| `--inbox <agent>` | — | Agent that runs the wiki observe/sweep schedule. `""` clears it. |
| `--cron <ids>` | — | Comma-separated schedule ids that read the inbox. `""` for none. |
| `--absorb <agent>` | — | Agent whose `agentx wiki absorb` pass reads and answers the notes. Must run on this node, the node that keeps the inbox. `""` clears it. |
| `--max <n>` | — | Most notes one run is given (1-100). |
| `--max-deferrals <n>` | — | Times a note may be deferred before it expires (1-20). |
| `--enable` | — | Turn wiki notes on. |
| `--disable` | — | Turn wiki notes off. |
| `--json` | — | Print JSON. |

### `agentx wiki facts`

Facts with a source and a check date: list, show, set, proposals. See [One rule for facts](/jobs/agent-memory#one-rule-for-facts-check-it-or-say-it-s-unverified).

### `agentx wiki facts list`

Every recorded fact, with where and when it was checked.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory (default .agentx/wiki). |
| `--stale` | — | Only facts past their time limit, or never checked (`UNCHECKED`). |
| `--json` | — | Print JSON instead of a list. |

### `agentx wiki facts show <id>`

One fact, with its earlier values.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory (default .agentx/wiki). |

### `agentx wiki facts set`

Record a fact you checked. A different value replaces the current one only with a newer `--checked-at` (and never one a person confirmed), or with `--confirm`; otherwise a question is added to `agentx wiki questions`.

| Flag | Default | What it does |
|---|---|---|
| `--subject <text>` | required | What the fact is about, e.g. "vendor account". |
| `--attribute <text>` | required | Which property, e.g. "billing status". |
| `--value <text>` | required | The value you found. |
| `--source <text>` | required | Where you checked: a system, URL, command, or "owner said". |
| `--by <id>` | `operator`, or the agent running it (`AGENTX_AGENT_ID`) | Who checked it. |
| `--checked-at <iso>` | — | When you checked it: an ISO date, or `now`. Without it the value can't replace a different one already recorded. |
| `--class <class>` | from the wording | billing \| account \| outage \| deploy \| work-state \| stable. |
| `--ttl-days <n>` | from the class | Days it stays trusted. |
| `--confirm` | — | A person confirms this value: replace a newer-dated one. Refused when run by an agent. |
| `--dir <path>` | — | Wiki directory (default .agentx/wiki). |

### `agentx wiki facts proposals`

Claims from conversation summaries, waiting for a check (list, approve, reject).

### `agentx wiki facts proposals list`

Claims waiting for a check (pending by default).

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory (default .agentx/wiki). |
| `--all` | — | Include approved and rejected. |
| `--json` | — | Print JSON instead of a list. |

### `agentx wiki facts proposals approve <id>`

Confirm a claim and record it as a fact. Only a person can approve or reject; both are refused when run by an agent.

| Flag | Default | What it does |
|---|---|---|
| `--subject <text>` | from the claim | Correct the subject. |
| `--attribute <text>` | from the claim | Correct the attribute. |
| `--value <text>` | from the claim | Correct the value. |
| `--source <text>` | the claim's | Where you checked it. |
| `--by <id>` | `operator` | Who confirms it. |
| `--dir <path>` | — | Wiki directory (default .agentx/wiki). |

### `agentx wiki facts proposals reject <id>`

Drop a claim; it is not recorded.

| Flag | Default | What it does |
|---|---|---|
| `--reason <text>` | — | Why, kept with the decision. |
| `--by <id>` | `operator` | Who rejects it. |
| `--dir <path>` | — | Wiki directory (default .agentx/wiki). |

### `agentx wiki ab-test`

Side-by-side comparison: BM25 preload (old) vs agentic query (new) on real task-history messages.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--agent <id>` | — | Which agent to test against (required). |
| `--history <path>` | `.agentx/task-history` | Task-history root. |
| `--n <n>` | `10` | Number of messages to sample (newest first). |
| `--out <path>` | — | Markdown output file (default: stdout). |
| `--selector-model <m>` | `haiku` | Agentic selector model. |
| `--synth-model <m>` | `sonnet` | Agentic synthesis model. |

### `agentx wiki interview`

Interactive interview session — Q&A with an LLM synthesizer, produces one typed wiki article.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--agent <id>` | — | Which agent's wiki to write to (required). |
| `--topic <text>` | — | What to interview about (e.g. 'Globex deployment procedure'). |
| `--type <t>` | — | Article type hint (person\|project\|place\|concept\|event\|decision\|pattern). |
| `--model <m>` | `sonnet` | Synthesis model. |
| `--no-commit` | — | Show the draft but don't write. |
| `--answers <path>` | — | Non-interactive: one answer per line (same order as questions); last line = save\|edit\|scrap. |

### `agentx wiki quiz`

Reverse interview — ask the wiki questions and patch cited articles with corrections, additions, or links.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--agent <id>` | — | Which agent's wiki to quiz (required). |
| `--selector-model <m>` | `haiku` | Candidate-selection model. |
| `--synth-model <m>` | `sonnet` | Answer synthesis model. |
| `--patch-model <m>` | `sonnet` | Article patch model. |
| `--rounds <n>` | `20` | Stop after N rounds. |
| `--script <path>` | — | Non-interactive: question line + /verdict line per entry, entries separated by blank lines. |
| `--no-commit` | — | Show proposed patches but don't write. |
| `--out <path>` | — | Write a session transcript as markdown. |

### `agentx wiki edit <agent> <titleOrPath>`

Open an article in $EDITOR (resolves by title or path), rebuild catalog on exit.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--editor <cmd>` | — | Override $EDITOR for this run. |

### `agentx wiki patch <agent> <titleOrPath> <instruction>`

LLM-patch an article from a free-form instruction; shows diff + confirms before writing.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--patch-model <m>` | `sonnet` | Patch model. |
| `--yes` | — | Skip confirmation and write immediately. |
| `--no-commit` | — | Show the patched body but don't write. |
| `--allow-fact-loss` | — | Save even when the patch shrinks the article or drops a phone number, email, role, link or number it had. |

Before saving, the patch is checked: it is refused, with the reason, when the article gets much shorter, when the result contains the model's own commentary, when a heading appears twice, when it drops a phone number, email, role, "main contact" note, link or number, or when the article changed while the patch was being made. The article's existing related links are kept. See [`wiki patch` refuses to lose facts](/jobs/wiki-contributions#wiki-patch-refuses-to-lose-facts).

### `agentx wiki contribute`

Queue sourced wiki patches from an agent's work since its last run: its chat messages, and its tasks with the tool calls it ran. Each patch adds a fact, corrects a value or creates a short page, and names its source and check date. Nothing is written to the wiki until `agentx wiki contributions merge`. See [Let agents keep the wiki up to date](/jobs/wiki-contributions).

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--agent <id>` | — | Contribute for this agent. |
| `--all` | — | Every agent with `wiki.contribute.enabled` in `agentx.json`. |
| `--since <time>` | the last 24 hours | First run only: read work from this date or time. Later runs start where the last one stopped. |
| `--max-patches <n>` | the agent's `maxPatches`, else `30` | Patches per agent per run. |
| `--max-cost <usd>` | the agent's `maxCostUsd`, else `wiki.contributions.maxCostUsd`, else `0.5` | Model spend per agent per run, in dollars. Each call is also capped at what is left. |
| `--max-items <n>` | `60` | Chat messages and tasks read per agent per run. |
| `--model <model>` | the agent's `model`, else `wiki.contributions.model`, else `AGENTX_WIKI_CONTRIBUTE_MODEL`, else `sonnet` | Model for the contribution call. |
| `--db <path>` | `.agentx/db.sqlite` | Trace database with the agents' tasks. Without it, only chat messages are read. |
| `--dry-run` | — | Show the patches without queueing them or moving the agent's starting point. |
| `--work <file>` | — | Read these work items (a JSON array of `{id, at, kind, title, text}`) instead of the agent's chat and tasks. Keeps no starting point. Needs `--agent`. |
| `--hold` | — | With `--work`: hold each patch for a person (the curator queue, reason `curator: waits for the approver`) instead of queueing it for the merge. A change already held, approved or rejected, or on a page the agent cannot read, is skipped. |
| `--json` | — | Print the batches as JSON. |

### `agentx wiki contribute enable <agent>`

Turn on an agent's daily wiki contribution (`agents.<id>.wiki.contribute.enabled`). The daily jobs `wiki-contribute` and `wiki-contribute-merge` are then added to the schedule.

| Flag | Default | What it does |
|---|---|---|
| `--max-cost <usd>` | — | Model spend per run, in dollars. |
| `--max-patches <n>` | — | Patches per run. |
| `-c, --config <path>` | — | Path to `agentx.json`. |

### `agentx wiki contribute disable <agent>`

Turn off an agent's daily wiki contribution. Takes the same flags as `enable`.

### `agentx wiki contributions`

The daily merge of agents' wiki patches (list, merge, held, approve, reject). On its own it runs `list`.

### `agentx wiki contributions list`

Patches waiting for the merge, and what the last merge did.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--json` | — | Print as JSON. |

### `agentx wiki contributions merge`

Apply every queued patch. Facts go through the fact ledger, so the newest check wins and the older value stays in its history and on the page as "previously". A patch older than the wiki's value raises a question instead. Several new pages for the same subject become one page, and a new page whose title closely matches an existing one is held as a possible duplicate. A patch that removes a fact, or a change that would lose one, is held. Subjects with more than one page are listed.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--dry-run` | — | Show what would change without writing. |
| `--json` | — | Print the report as JSON. |

### `agentx wiki contributions held`

Patches the merge held for a person, with the reason and the facts the change would lose.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--all` | — | Include approved and rejected. |
| `--json` | — | Print as JSON. |

### `agentx wiki contributions refresh`

Re-read the pages of waiting curator changes. Each one gets the page's new fingerprint and the changed lines; a change that no longer applies (the old text is gone, the page already says it, or the page is gone) is marked rejected.

| Flag | Default | What it does |
|---|---|---|
| `--reason <prefix>` | — | Required. Only held changes whose reason starts with this; the curator's is `curator:`. |
| `--dir <path>` | — | Wiki directory. |
| `--json` | — | Print as JSON. |

### `agentx wiki contributions approve <id>`

Apply a held patch as it is. The page's previous version is kept in its history. A curator change (reason `curator:`) is applied only with `--card` naming the popup-only card the owner answered yes in the popup. The card is read from the AgentX home that owns the wiki (`<home>/.agentx/wiki` beside `agentx.json`), never from the current folder. It must have been raised by a workflow step of the agent that proposed the change, and must show the change as `<held id>@<page fingerprint>` (in its ask, context, draft or source): the change is written only onto that page. The decider is recorded as `<who> (popup, card <id>)`.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--card <id>` | — | Curator changes: the popup-only card the owner answered. |
| `--fingerprint <fp>` | the fingerprint saved by the last `refresh`; for a curator change, the one its card shows | Write only onto the page as it was when shown. |

### `agentx wiki contributions reject <id>`

Drop a held patch. A curator change needs `--card`, as for `approve`, answered no.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--card <id>` | — | Curator changes: the popup-only card the owner answered. |

### `agentx wiki curate <agent> <titleOrPath> <instruction>`

Ask the page curator to research and edit one page, as the chat button on the page does. Needs the daemon. Prints the reply, the changed lines and the sources. See [Wiki › Ask an agent to curate a page](../dashboard/wiki.md#ask-an-agent-to-curate-a-page).

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--timeout <minutes>` | `30` | Stop waiting after this long. The change is still written when the agent finishes. |

### `agentx wiki versions <agent> <titleOrPath>`

List the saved earlier versions of one page, newest first.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |

### `agentx wiki restore <agent> <titleOrPath> [version]`

Put a page back to an earlier version. Without a version, the newest is used. The current text is kept as a version first.

If another job is saving the same page at that moment, the command stops with `the page was busy; run again` and changes nothing. Run it again.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |

### `agentx wiki curator`

Show or change the page curator: the chat button on wiki pages (`wiki.curator` in `agentx.json`).

| Flag | Default | What it does |
|---|---|---|
| `--on` | — | Show the button on wiki pages. |
| `--off` | — | Hide the button and refuse curator requests. |
| `--agent <id>` | — | Let this agent answer on every page. |
| `--owner` | — | Let each page's owner agent answer (the default). |

### `agentx wiki prune`

Collapse legacy flat/unified mode dirs into graph/ (dedup by title; losers archived).

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--agent <id>` | — | Prune only this agent's wiki. |
| `--commit` | — | Execute moves + archives (default: dry-run). |

### `agentx wiki migrate`

Backfill type + related on legacy articles (one-shot).

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--agent <id>` | — | Migrate only this agent's articles. |
| `--commit` | — | Write changes (default: dry-run, reports what would change). |
| `--batch <n>` | `10` | Articles per LLM call. |
| `--max <n>` | — | Cap articles this run (for spot-checks). |
| `--model <m>` | `sonnet` | Classifier model. |

### `agentx wiki entries`

List raw entries.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--agent <id>` | — | Filter by agent. |

### `agentx wiki ontology`

The wiki's pillars, types, typed relations, event importance and page lenses. See [Wiki](../dashboard/wiki.md).

| Command | What it does |
|---|---|
| `agentx wiki ontology init` | Write the defaults to `ontology.yaml` in the wiki folder, to edit. Refuses to overwrite. |
| `agentx wiki ontology check` | Report problems in `ontology.yaml`. Exits 1 when there are any. |
| `agentx wiki ontology show` | Pages per pillar and type. `--json` prints JSON. |

Each takes `--dir <path>` (default `.agentx/wiki`).

### `agentx wiki enrich [entities...]`

Write a full overview, sourced typed facts and History links on entity pages: people, organizations, projects, places and assets. With no titles, it does every entity of `--types` that changed since the last run. One model call per entity. See [Bring entity pages up to a full story](/jobs/wiki-enrich).

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | `.agentx/wiki` | Wiki directory. |
| `--types <list>` | `person,organization,project,place,device,server,app,domain,account` | Entity types to do. |
| `--max <n>` | `10` | Most entities per run (a whole number, 1 or more). |
| `--max-cost <usd>` | `1` | Stop before the next call once the run has spent this much. |
| `--model <m>` | `sonnet` | Model. |
| `--force` | — | Redo entities whose sources did not change. |
| `--dry-run` | — | Show what would be written; write nothing. |
| `--create <title>` | — | First create a page for a thing other pages only name. Needs `--as <type>` and `--owner <agent>`. |
| `--json` | — | Print the run as JSON. |

### `agentx wiki events`

Give each event page an importance level (minor, normal or major) and the pages it is about, so it shows in their History. The rules under `importance.rules` in `ontology.yaml` decide first, with no model call. The other events go to a model in batches. Events that already have a level are skipped. See [Sort wiki events by importance](/jobs/wiki-events).

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | `.agentx/wiki` | Wiki directory. |
| `--about <titles...>` | — | Only events linked to or naming these pages. Prints each page's History before and after. |
| `--max <n>` | `200` | Most events per run (a whole number, 1 or more). |
| `--batch <n>` | `20` | Events per model call. |
| `--max-cost <usd>` | `1` | Stop before the next call once the run has spent this much. |
| `--model <m>` | `haiku` | Model. |
| `--rules-only` | — | Use only the importance rules; make no model call. |
| `--force` | — | Redo events whose level this job set earlier. A level you set yourself is never redone. |
| `--dry-run` | — | Show what would be written; write nothing. |
| `--json` | — | Print the run as JSON. |

| Subcommand | What it does |
|---|---|
| `agentx wiki events set <title> <level>` | Set an event's level yourself. No later run changes it. |
| `agentx wiki events proposed` | List events a run suggests as major, waiting for you. `--json` prints JSON. |

### `agentx wiki rules [pages...]`

Write one obligation page per rule the wiki states, with what to do, who, the deadline, the penalty, the source and the source's date. A later source that leaves a field out keeps the earlier value. Facts are written as proposed. Links the page of each person or organization that must follow it. With no titles, it reads legal sources, obligation pages, and pages that use a rule word, that changed since the last run. One model call per source page. See [Keep each rule on one page](/jobs/wiki-rules).

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | `.agentx/wiki` | Wiki directory. |
| `--words <list>` | rule words in English, French and Arabic | Comma-separated words that mark a page as stating rules. |
| `--max <n>` | `10` | Most source pages per run (a whole number, 1 or more). |
| `--max-cost <usd>` | `1` | Stop before the next call once the run has spent this much. |
| `--model <m>` | `sonnet` | Model. |
| `--force` | — | Read again pages that did not change. |
| `--dry-run` | — | Show what would be written; write nothing. |
| `--json` | — | Print the run as JSON. |

### `agentx wiki serve`

Start a local web server to browse the wiki by pillar and type, and each agent's pages under `/agents` (local + mesh).

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--mode <mode>` | `graph` | Graph (default, canonical) \| unified \| flat (legacy, back-compat). |
| `--agent <id>` | — | Serve only this agent's wiki. |
| `--port <n>` | `4200` | Port number. |
| `--peer <urls...>` | — | Mesh peer URLs to federate. |

### `agentx wiki grade`

Grade absorbed articles with the article-quality seat.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--mode <mode>` | `graph` | Graph \| unified \| flat. |
| `--agent <id>` | — | Grade only this agent's wiki. |
| `--limit <n>` | `20` | Articles to grade. |
| `--min <n>` | `3` | Only show articles scoring below this. |
| `--fields` | — | Also check the required fields for each article's type. |
| `--type <t>` | — | Grade only articles of this type (person, place, project, …). |
| `--json` | — | Print JSON instead of a table. |

### `agentx wiki query <question>`

Answer a question from the wiki. Once at least 80% of the agent's own pages have a summary (`agentx wiki summarize`), it picks up to 3 pages from their one-line summaries, reads the live state of what they name from the sources in `wiki.query.live.sources`, and answers from both; the lines it read are printed under **Read live at the source**. Until then it picks from page titles and walks the links between pages. See [Get wiki answers checked at the source](/jobs/wiki-live-answers).

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | `.agentx/wiki` | Wiki directory. A node's folder also works: the query then reads the `.agentx/wiki` inside it. |
| `--agent <id>` | the calling agent (`AGENTX_AGENT_ID`), else the first one with a catalog | Which agent's wiki to search first. |
| `--method <m>` | `wiki.query.method` (`auto`) | How pages are picked: `auto`, `summaries` or `catalog`. |
| `--no-live` | — | Skip the live read of the summaries method. |
| `--linked <n>` | `wiki.query.linkedPages` (`0`) | Also open up to `n` pages that the picked pages link to (summaries method). |
| `--no-notes` | — | Leave the agent's own notes out when `wiki.query.notes.enabled` is on. |
| `--selector-model <m>` | `haiku` | Model that picks the pages. Overrides `wiki.query.navigatorModel`. |
| `--synth-model <m>` | `sonnet` | Model that writes the answer. Overrides `wiki.query.answerModel`. |
| `--max-candidates <n>` | `3` | Candidates from selector (catalog method). |
| `--max-hops <n>` | `2` | Wikilink hops from candidates (catalog method). |
| `--max-articles <n>` | `8` | Cap on total articles walked (catalog method). |
| `--json` | — | Emit full result as JSON (for A/B harnesses). |
| `--trace` | — | Print the method, the live reads asked and answered, and the time of each step. |
| `--own-only` | — | Search only the agent's own articles, not the shared wiki. |

Besides the agent's own articles, the query reads other agents' articles the agent may see (public, or shared with it) and the shared lessons. Their paths show as `@<agent>/<path>`. The answer names the agent and date of the page it used and prefers the newer page when two disagree. The agent's own pages are walked first and other agents' pages take at most half of `--max-articles` (slots the agent's own pages leave empty go to them); each picked page also opens up to 3 of the newest pages that link to it by its title or an alias. `wiki.query.shared: false` in `agentx.json` turns this off for every query. The half-of-`--max-articles` rule and the linking pages belong to the catalog method; the summaries method shows the picking model `wiki.query.sharedCandidates` of other agents' pages beside the agent's own. With `wiki.query.notes.enabled`, the summaries method also searches the agent's own notes; a note it used is cited with the type `note` and a `note:` path. See [Search the agent's own notes](/jobs/wiki-live-answers#search-the-agent-s-own-notes).

A query only reads. When `--dir` holds no wiki (for example an agent's own workspace folder, or an empty wiki left there with an `agents/` folder and no catalog), the command tries the `.agentx/wiki` inside it, then prints `No wiki at …`, exits with code 1 and creates nothing there. The `agentx_wiki_query` tool does the same with a `wiki_dir` that holds no wiki, and marks a query that could not run (status `error` or `no-catalog`) as a tool error.

When the query cannot run, the command exits with code 1: the model call failed (status `error`) or no agent has a catalog yet (status `no-catalog`). A question the wiki has no page for (status `no-candidates`) is not a failure and exits 0. Each query adds one line to `_query-runs.jsonl` in the wiki directory: the time, the agent, the status, how the pages were picked, where the query came from and how long it took. Queries an agent makes with the `agentx_wiki_query` tool are written to the same file, marked `tool`; queries from this command are marked `cli`. A query that stops with an unexpected error is written with status `error`. The file holds no question, answer or error text. Once it passes 1 MB, the oldest lines are removed so that about 500 KB of the newest remain. `agentx wiki query-runs` counts them.

### `agentx wiki query-runs`

Count the queries recorded in `_query-runs.jsonl`: how many ran, how many failed (status `error` or `no-catalog`), how many ended in each status, how many came from this command (`cli`) and how many from the agents' `agentx_wiki_query` tool (`tool`), and the typical (p50) and slowest (p95) time of the queries that ran (a `no-catalog` query never ran, so it is left out of the times). Only the newest queries are kept (about 500 KB of lines, once the file passes 1 MB), so a count over a long period may start later than you asked for.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--since <date>` | — | Only queries on or after this date or time, for example `2026-10-09` or `2026-10-09T08:00:00Z`. |
| `--by <group>` | — | Also list the queries and failures per `agent` or per `day` (UTC). |
| `--json` | — | Print the counts as JSON. The JSON always has the counts per agent (`byAgent`) and per day (`byDay`). |

### `agentx wiki summarize`

Write the one-line page summaries `agentx wiki query` picks pages from. Only pages with no summary, or whose text changed since it was written, are summarised; the line of a page that is gone is removed. The lines are saved in `_summaries.json` beside each agent's pages, and no page is edited. See [Get wiki answers checked at the source](/jobs/wiki-live-answers).

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | `.agentx/wiki` | Wiki directory. |
| `--agent <id>` | the calling agent (`AGENTX_AGENT_ID`) | Summarise this agent's pages. |
| `--all` | — | Summarise every agent's pages and the shared pages. |
| `--model <m>` | `wiki.summaries.model` (`haiku`) | Model. |
| `--batch <n>` | `wiki.summaries.batchSize` (`20`) | Pages per model call. |
| `--workers <n>` | `4` | Model calls running at once. |
| `--limit <n>` | `0` | Most pages to summarise per agent in this run. `0` is all. |
| `--dry-run` | — | Show how many pages are due; call no model, write nothing. |
| `--json` | — | Print the run as JSON. |

### `agentx wiki score`

Score the wiki's answers to a question set, or compare two saved scores. A question file is a JSON array or one JSON object per line: `{"id": "q1", "question": "…", "expect": ["fact", "…"]}`. Each answer scores the share of its expected facts it contains (case and spacing ignored; a fact of five or more digits also matches on its digits; `"a|b"` accepts either spelling). A report also records the settings of the run, and how long each question took and what it cost (cost for the summaries method only). `--compare` prints the time and cost per question of both runs and the settings that differ, and warns when more than one setting differs or the question sets differ. See [Measure the difference](/jobs/wiki-contributions#measure-the-difference).

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--questions <file>` | — | The question set. Required unless `--compare`. |
| `--agent <id>` | the calling agent | Ask as this agent. |
| `--own-only` | — | Search only the agent's own articles. |
| `--out <file>` | — | Save the report as JSON. |
| `--compare <files...>` | — | Compare two saved reports: `before.json after.json`. |
| `--method <m>` | `wiki.query.method` (`auto`) | How pages are picked: `auto`, `summaries` or `catalog`. |
| `--no-live` | — | Skip the live read of the summaries method. |
| `--linked <n>` | `wiki.query.linkedPages` (`0`) | Also open up to `n` pages that the picked pages link to (summaries method). |
| `--no-notes` | — | Leave the agent's own notes out, to measure what they add. |
| `--selector-model <m>` | `haiku` | Candidate-selection model. |
| `--synth-model <m>` | `sonnet` | Synthesis model. |
| `--json` | — | Print the report as JSON. |

### `agentx wiki search <query>`

Search wiki articles.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--mode <mode>` | `graph` | Graph (default, canonical) \| unified \| flat (legacy, back-compat). |
| `--agent <id>` | — | Search specific agent's wiki. |

### `agentx wiki backfill-graphpath`

Populate graphPath on existing articles by looking up source-entry classifications.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--agent <id>` | — | Backfill only this agent. |
| `--dry-run` | — | Preview without writing. |

### `agentx wiki sync`

Pull raw entries from mesh peers into local wiki. With `--articles`, copy the articles of the agents that run on each peer instead, so this node can query them.

Copied articles are read-only on this node: `wiki absorb` skips the agent, and `wiki patch`, `wiki edit`, `wiki interview` and `wiki quiz` refuse to change it. Change them on the node that runs the agent, then sync again. Agents listed in this node's `agentx.json` are never copied over. An article whose last-updated date matches the local copy is not downloaded again, and a copied article the peer no longer has is deleted. A dry run does not count those deletions.

The command sends the peer's token from `mesh.peers` in `agentx.json`. Peers ask for it on their `/wiki/*` routes; a request from the same machine needs no token.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--peer <url>` | — | Sync from a specific peer URL (e.g., `http://peer.example.com:19900`). |
| `--articles` | — | Copy the articles of agents this node does not run, instead of raw entries. |
| `--dry-run` | — | Show what would be synced without writing. |

To copy a peer's articles:

1. In a terminal on this node, go to the folder that holds `agentx.json`.
2. Preview the copy: `agentx wiki sync --articles --dry-run`. Each peer agent is listed with how many articles it would copy.
3. Run it: `agentx wiki sync --articles`.
4. Query a copied agent: `agentx wiki query "your question" --agent <peer-agent-id>`.

### `agentx wiki compare`

Compare all wiki compilation modes for an agent.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--agent <id>` | required | Agent to compare. |

### `agentx wiki export [output]`

Export the entire wiki tree to a .tar.gz.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory to archive (default: .agentx/wiki). |
| `--include-raw` | — | Also include raw entries (.agentx/wiki/raw/) — bigger archive. |

### `agentx wiki gaps`

What each article still needs, most load-bearing first.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--mode <mode>` | `graph` | Graph \| unified \| flat. |
| `--agent <id>` | — | Only this agent's wiki. |
| `--type <t>` | — | Only articles of this type. |
| `--max-tier <tier>` | `pillar` | Stop at this layer: foundation\|pillar\|walls\|openings\|furniture. |
| `--limit <n>` | `40` | Articles to check. |
| `--auto` | — | Only gaps a system of record can close without asking anyone. |
| `--ask` | — | Queue the gaps that need a person onto the questions list. |
| `--notify` | — | Push the load-bearing ones to notifications.destination. |
| `--notify-tier <tier>` | `pillar` | Tier at or above which to push. |
| `--unclear` | — | Include fields the grader was unsure about. |
| `--json` | — | Print JSON instead of a table. |

### `agentx wiki backfill`

Write resolved identifiers into articles that are missing them.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--mode <mode>` | `graph` | Graph \| unified \| flat. |
| `--agent <id>` | — | Only this agent's wiki. |
| `--limit <n>` | `40` | Articles to consider. |
| `--apply` | — | Write the changes (default: show them only). |
| `--json` | — | Print JSON instead of a table. |

### `agentx wiki questions`

Gaps waiting on a person.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--status <s>` | `open` | Open \| answered \| dismissed. |
| `--json` | — | Print JSON instead of a table. |

### `agentx wiki answer <id> [value]`

Answer a queued question; writes it into the article. For a disagreement between facts, the value is the true one and replaces the fact.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--mode <mode>` | `graph` | Graph \| unified \| flat. |
| `--dismiss` | — | Close the question without answering it. |

### `agentx wiki triage-backtest`

Grade the entry-triage gate against what absorb actually kept.

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Wiki directory. |
| `--n <n>` | `200` | Entries to sample (half positive, half negative). |
| `--min-worth <n>` | — | P(useful in six months) required to keep. |
| `--min-durability <n>` | — | Expected durability required to keep. |
| `--min-type <n>` | — | Type confidence required to keep. |
| `--sweep` | — | Search thresholds for the most filtering that still keeps ~all positives. |
| `--min-recall <n>` | `0.95` | Recall floor for --sweep. |
| `--save <file>` | — | Write the graded outcomes so sweeps can be re-run for free. |
| `--load <file>` | — | Re-sweep saved outcomes without paying for the calls again. |
| `--json` | — | Print JSON instead of a table. |

### `agentx wiki import <archive>`

Restore a wiki archive (created with `agentx wiki export`).

| Flag | Default | What it does |
|---|---|---|
| `--dir <path>` | — | Where to restore (default: .agentx/wiki). |
| `--force` | — | Overwrite existing wiki without prompting. |

## graph (advanced)

`agentx graph`: Intent knowledge graph — review, inspect, manage. **Advanced.**

### `agentx graph review`

Triage pending classifications via the configured review agent (the agent uses `wiki query` for context before deciding).

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | Override the review agent (defaults to graph.reviewAgent or graph.draftAgent). |
| `--max <n>` | `20` | Cap reviews this run. |
| `--dry-run` | — | Show the agent's decision but don't apply approvals/rejections. |
| `--daemon-url <url>` | — | Daemon URL (default: `http://localhost:18800`). |

### `agentx graph migrate`

Remap past classifications from v1 (scope/location/org/unit/activity) to v2 (category/verb) via keyword heuristics. No LLM calls. Idempotent.

| Flag | Default | What it does |
|---|---|---|
| `--dry-run` | — | Report what would change, don't write. |

### `agentx graph pull`

Pull schema + nodes + approved classifications from a peer's graph.

| Flag | Default | What it does |
|---|---|---|
| `--from <url>` | required | Peer daemon URL (e.g. `http://peer.example.com:19900`). |
| `--token <t>` | — | Bearer token for the peer (if it requires auth). |
| `--limit <n>` | `500` | Max approved classifications to pull. |
| `--dry-run` | — | Show what would change, don't write. |

### `agentx graph label`

Human verdicts on classifications — the labels calibration needs.

### `agentx graph label next`

What to check next, spread across the confidence range.

| Flag | Default | What it does |
|---|---|---|
| `--n <n>` | `10` | How many. |
| `--strategy <s>` | `stratified` | Stratified \| uncertain. |
| `--json` | — | Print JSON instead of a table. |

### `agentx graph label mark <hash> <verdict>`

Record a verdict: correct \| wrong \| unsure.

| Flag | Default | What it does |
|---|---|---|
| `--path <p>` | — | For `wrong`: the path it should have been, slash-separated. |
| `--note <t>` | — | Why, when it is worth remembering. |
| `--by <who>` | `operator` | Reviewer. |

### `agentx graph label stats`

How many labels so far, and what they say.

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | Print JSON instead of a table. |

## mail (advanced)

`agentx mail`: The mail AgentX sends itself, such as sign-in links. **Advanced.**

### `agentx mail test <address>`

Send one test mail to `<address>` through [`mail.sender`](./config-operations.md#mail-sender), to check the setup. It prints the sender's name, address and server, never the login or password.

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Config path. |

## memory (advanced)

`agentx memory`: Audit + edit agent-memory (per-agent experiential notes). **Advanced.**

### `agentx memory add`

Add a memory for an agent.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | required | Agent id. |
| `--type <type>` | required | One of: user, feedback, project, reference. |
| `--name <slug>` | required | Short slug, unique per agent (e.g. deep-backend). |
| `--description <line>` | required | One-line hook shown in MEMORY.md. |
| `--body <text>` | — | Memory body (markdown); repeat --body or use --file. |
| `--file <path>` | — | Read body from a file (use '-' for stdin). |

### `agentx memory list`

List memories for an agent.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | required | Agent id. |
| `--type <type>` | — | Filter by memory type. |

### `agentx memory show <name>`

Print the full body of a memory.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | required | Agent id. |

### `agentx memory remove <name>`

Remove a memory.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | required | Agent id. |

### `agentx memory check`

List an agent's notes and whether each has a `source` and a `checked` date in its header. Read only. See [Check which notes say where and when they were checked](/jobs/agent-memory#_10-check-which-notes-say-where-and-when-they-were-checked).

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | required | Agent id. |
| `--dir <path>` | the AgentX store, `.agentx/agent-memory/<id>/` | Read notes from this folder instead, such as the one a `claude-code` agent keeps. |
| `--missing` | — | List only notes missing a source or a check date. |
| `--json` | — | Print the result as JSON. |

### `agentx memory index`

Print the MEMORY.md index content an agent sees in its prompt.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | required | Agent id. |

### `agentx memory facts`

Review facts extracted from conversations (list, show, level, held, approve, reject, scrub).

### `agentx memory facts summary`

Count facts per agent by source trust and review state.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | One agent (default: all). |
| `--levels` | — | How many are short-lived task notes, and how many of the rest are major. |

### `agentx memory facts list`

List an agent's stored facts, newest first, without its task notes.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | required | Agent id. |
| `--level <level>` | — | Only this level: minor, normal, major. |
| `--all` | — | Task notes too. |
| `--limit <n>` | `20` | How many. |

### `agentx memory facts show <id>`

Open one fact: its text, level and why, project and source.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | required | Agent id. |

### `agentx memory facts level <id> <level>`

Set how much a fact matters (minor, normal, major); later runs keep your choice. See [how much a fact matters](../jobs/agent-memory.md#13-see-and-change-how-much-a-fact-matters).

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | required | Agent id. |
| `--reason <text>` | — | Why, in a few words. |

### `agentx memory facts held`

List facts waiting for review before they are used.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | One agent (default: all). |

### `agentx memory facts approve <id>`

Let a held fact be used in prompts.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | required | Agent id. |

### `agentx memory facts reject <id>`

Keep a held fact out of prompts for good.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | required | Agent id. |

### `agentx memory facts scrub`

Find stored facts that contain credentials; --apply deletes them.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | One agent (default: all). |
| `--apply` | — | Delete them (default: count only). |

### `agentx memory facts flag-unsourced`

Mark facts about billing, accounts, outages or deploys that name no source as unverified; --apply writes (with a backup in `.agentx/memory/_backup/`); stop the daemon first. Running it again changes nothing.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | One agent (default: all). |
| `--apply` | — | Flag them (default: list only). |

### `agentx memory tidy [action] [run]`

Merge duplicate facts and notes, drop expired and stale facts (preview unless --commit). With an action: `list` shows the latest runs, `show <run>` lists one run's changes, `undo <run>` puts them back. See [Tidy an agent's memory](../jobs/agent-memory.md#12-tidy-an-agent-s-memory-each-night).

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | One agent (default: all). |
| `--commit` | — | Make the changes (default: list what would change). |
| `--change <n>` | — | Undo only this change of the run. |
| `--force` | — | Undo even a change whose kept fact or note changed since, or an over-cap drop. |

## procedure (advanced)

`agentx procedure`: Procedures (SOPs) — extract from activity, review drafts, match, schedule. **Advanced.**

### `agentx procedure extract`

Mine recurring user activity into procedure drafts (dry-run by default).

| Flag | Default | What it does |
|---|---|---|
| `--path <path>` | `.agentx/db.sqlite` | SQLite db path. |
| `--since <duration>` | `7d` | Activity window, e.g. 24h, 7d, or ms epoch. |
| `--agent <id>` | — | Only mine one agent's activity. |
| `--min-occurrences <n>` | `3` | Recurrences before a pattern becomes a draft. |
| `--max <n>` | `5` | Max clusters distilled per run. |
| `--via <agentId>` | — | Route the LLM call through a running agent — uses the agent's own session. |
| `--model <model>` | — | Direct Anthropic API model — needs ANTHROPIC_API_KEY. |
| `--daemon <url>` | `http://127.0.0.1:18800` | Daemon API base URL for --via. |
| `--commit` | — | Write drafts and persist recurrence counts. |

### `agentx procedure watch`

Set the extraction cadence: registers the cron + config the daemon runs on.

| Flag | Default | What it does |
|---|---|---|
| `--hourly` | — | Extract every hour. |
| `--daily` | — | Extract daily at 03:00. |
| `--cron <expr>` | — | Custom 5-field cron expression. |
| `--on-task` | — | Also count patterns live after each completed task. |
| `--off` | — | Disable scheduled extraction. |
| `--via <agentId>` | — | Agent that runs the extraction (LLM distillation goes through its session). |
| `--min-occurrences <n>` | `3` | Recurrences before a pattern becomes a draft. |
| `--timezone <tz>` | this computer's | IANA timezone (default: this machine's). |
| `-c, --config <path>` | — | Path to agentx.json. |
| `--dry-run` | — | Print what would be written without writing. |

### `agentx procedure list`

List procedures with their trigger line.

| Flag | Default | What it does |
|---|---|---|
| `--drafts` | — | List unreviewed drafts instead. |
| `--all` | — | List active procedures and drafts. |

### `agentx procedure add`

Add a new procedure (non-interactive; pass all fields as flags).

| Flag | Default | What it does |
|---|---|---|
| `--id <id>` | required | Procedure id (lower-kebab, e.g. deploy-peer). |
| `--title <t>` | required | Human-readable title. |
| `--trigger <t>` | required | When this procedure applies (one sentence). |
| `--input <i...>` | — | Required input (repeatable). |
| `--expected <t>` | — | Expected output / success criterion. |
| `--kpi <k...>` | — | KPI (repeatable). |
| `--owner <id>` | — | Owning agent or person. |
| `--tag <t...>` | — | Tag (repeatable). |
| `--related <r...>` | — | Related procedure id or wiki article title (repeatable). |
| `--steps <md>` | — | Markdown body — usually numbered steps. |

### `agentx procedure show <id>`

Show a single procedure (active or draft).

No flags.

### `agentx procedure promote <id>`

Promote a draft into the active procedure set.

No flags.

### `agentx procedure reject <id>`

Reject a draft (kept under _drafts/_rejected/ so it is never re-mined).

No flags.

### `agentx procedure deprecate <id>`

Retire an active procedure (kept, but never surfaced to agents).

No flags.

### `agentx procedure match <text>`

Find active procedures matching a task description.

| Flag | Default | What it does |
|---|---|---|
| `--limit <n>` | `3` | Max matches. |
| `--min-score <s>` | `0.2` | Minimum score 0..1. |

## references (advanced)

`agentx references`: Manage the deterministic references registry — facts cited by skills and resolved into agent context. **Advanced.**

### `agentx references init <namespace>`

Scaffold .agentx/references/&lt;namespace&gt;/ from the example template (operator-private).

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `--force` | — | Overwrite existing files. |

### `agentx references discover <namespace>`

Scan installed skills and write detected facts to .agentx/references/&lt;namespace&gt;/.

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Where to scan for skills. |
| `--references-cwd <cwd>` | — | Where to WRITE the YAML files (defaults to --cwd; useful when skills live under ~/.claude and references live in the agentx repo). |
| `--from <skills>` | — | Comma-separated skill name/tag substrings to filter by (default: namespace itself). |
| `--gitlab-host <url>` | — | Validate project URLs against this host (e.g. `https://gitlab.example.com`). |
| `--write` | — | Write the YAML files (default: dry-run preview). |
| `--force` | — | Overwrite existing files when --write is set. |

### `agentx references list`

List every loaded reference (debug).

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `--json` | — | Emit JSON. |

## rag (advanced)

`agentx rag`: Manage per-agent lexical (BM25) RAG indexes. **Advanced.**

### `agentx rag add <agentId> <globs...>`

Build or refresh an agent's lexical index from one or more globs.

| Flag | Default | What it does |
|---|---|---|
| `-v, --verbose` | — | Log each indexed file. |

### `agentx rag list`

List every agent's index, sizes, paths.

| Flag | Default | What it does |
|---|---|---|
| `-c, --cwd <path>` | current folder | Search root. |

### `agentx rag search <agentId> <query>`

Query an agent's index — useful for debugging recall before the agent calls rag.lexical.

| Flag | Default | What it does |
|---|---|---|
| `-k, --k <n>` | `5` | Top-k results. |
| `--json` | — | Emit JSON. |

### `agentx rag clear <agentId>`

Delete an agent's index.

No flags.

## workflow (advanced)

`agentx workflow`: Workflow definitions — list, show, validate, manage runs. **Advanced.**

### `agentx workflow list`

List all workflows with their trigger + state count.

No flags.

### `agentx workflow show <id>`

Show a single workflow's full definition.

| Flag | Default | What it does |
|---|---|---|
| `--format <fmt>` | `json` | Output format: json (default) or yaml. |

### `agentx workflow validate [file]`

Validate all workflows in .agentx/workflows (or a single file).

No flags.

### `agentx workflow init <id>`

Scaffold a new workflow YAML from a template (linear by default).

| Flag | Default | What it does |
|---|---|---|
| `--template <name>` | `linear` | Which template to use (linear \| branching \| extract \| retry \| release-follow-up). `release-follow-up` puts a release live, checks it and tells the client after your approval: [use the release template](../jobs/follow-up-workflows.md#use-the-release-template). |
| `--agent <id>` | `default` | Fill the agent placeholder with this agent id. |
| `--reviewer <id>` | `alice` | Fill the reviewer placeholder for human-in-the-loop templates. |
| `--title <text>` | `` | Workflow title. |
| `--json` | — | Scaffold as .json instead of .yaml. |
| `--force` | — | Overwrite an existing workflow with the same id. |

### `agentx workflow templates`

List the available workflow templates for `init`.

No flags.

### `agentx workflow add <file>`

Import a YAML/JSON workflow file into .agentx/workflows and hot-reload.

| Flag | Default | What it does |
|---|---|---|
| `--daemon <url>` | `http://127.0.0.1:18800` | Daemon API base URL. |
| `--no-reload` | — | Skip the POST /reload after writing. |

### `agentx workflow runs [id]`

List recent runs (optionally filtered to a single workflow).

| Flag | Default | What it does |
|---|---|---|
| `--limit <n>` | `20` | Max runs to show. |
| `--node <id>` | — | Home-node id for this daemon (defaults to WF_NODE_ID env or "local"). |

### `agentx workflow pilot-report <live> <pilot>`

Compare a live workflow with a pilot workflow that ran beside it on the same input: cost per run, how often the pilot handed the case back, and failures. Reads the trace database and the run files; changes nothing. Each trace is priced at the model it ran on, or at its agent's `model` in `agentx.json` for older traces; the report counts the traces priced at Sonnet rates because no model was known or the model is not in the price table, and names those models. Pilot runs still in progress are left out. Guide: [Try a cheaper workflow beside a live one](../jobs/workflow-pilot.md).

| Flag | Default | What it does |
|---|---|---|
| `--since <when>` | — | Only runs started after this: an ISO date, or a duration like `7d`. |
| `--db <path>` | `.agentx/db.sqlite` | Trace database. |
| `--node <id>` | — | Home-node id for this daemon (defaults to WF_NODE_ID env or "local"). |
| `--pairs` | — | List each pair with its run and trace ids. |
| `--json` | — | Print the report as JSON. |

### `agentx workflow run <id-or-file>`

Manually trigger a workflow by id, or load + register + run a YAML/JSON file.

| Flag | Default | What it does |
|---|---|---|
| `--input <json>` | — | JSON object merged into the trigger event payload. |
| `--force` | — | Fire even if the trigger isn't `trigger.manual` (uses a synthesized event). |
| `--watch` | — | Tail per-step traces while the run executes. |
| `--daemon <url>` | `http://127.0.0.1:18800` | Daemon API base URL. |
| `--follow` | — | Follow it to the end: reminders, nudges and one summary for you when it ends. See [Let a workflow follow a request](../jobs/follow-up-workflows.md). |
| `--title <text>` | — | With `--follow`: what this run is for, in a few words. |
| `--tag <kind:name...>` | — | With `--follow`: what it concerns, e.g. `client:example-co employee:sam`. Repeatable. |

### `agentx workflow trace <id>`

Pretty-print a task's execution trace (taskId or runId).

| Flag | Default | What it does |
|---|---|---|
| `--daemon <url>` | `http://127.0.0.1:18800` | Daemon API base URL. |
| `--json` | — | Raw JSON output. |

### `agentx workflow pause <runId>`

Pause an active run.

| Flag | Default | What it does |
|---|---|---|
| `--node <id>` | — | Home-node id. |

### `agentx workflow resume <runId>`

Resume a stopped run through the daemon, so the run moves and not only its status changes:

- A run paused with `agentx workflow pause`, or left running with steps pending and nothing walking it, is walked again from its pending steps.
- A run waiting on a sub-workflow step whose child run completed moves on. If the child failed or was canceled, the step runs again and starts a new child. If the child is still going, the child is resumed the same way.
- A run waiting on something else (a timer, a reply, an agent's step) is refused, with what it waits for. A run that a pause signal stopped at an agent's step is refused too: resume it with `agentx signal resume <taskId>`, which brings back the agent's resume plan.

Without a running daemon it refuses and says why.

When the daemon starts, it also picks up runs a stop left behind, by one rule: it moves a run on by itself only when nothing can be repeated or lost; the rest it holds, paused and logged, for this command.

- A run left running with steps pending is walked again only when every pending step is one that changes nothing outside the run (a trigger, `transform`, `classify`, `branch`, `gateway.parallel`, `rule`, `action.readLabel`, `signal.wait`, `timer.boundary`, `checkpoint`, `end`). If a pending step may already have acted (an `agent` step, a send, `action.run`, `action.callHTTP`, a merge or deploy, a sub-workflow), the run is set to paused and logged with the command to resume it. The step then runs again only when you resume the run: at least once, never by itself.
- A run waiting on a child run that completed moves on. A run waiting on a child that failed or was canceled is never failed by the restart: it stays paused and is logged, and resuming it runs the step again with a new child.

The dashboard's resume (`POST /api/workflows/runs/<id>/status` with `running`) goes the same way. Off this host, `POST /workflow-runs/<id>/resume` needs the mesh token.

| Flag | Default | What it does |
|---|---|---|
| `--daemon <url>` | `http://127.0.0.1:18800` | Daemon API base URL. |

### `agentx workflow cancel <runId>`

Cancel an active run. When the daemon runs, it cancels the run there: a followed run's reminders and nudges stop and you get its summary. Without a running daemon, it marks the run canceled on disk.

| Flag | Default | What it does |
|---|---|---|
| `--node <id>` | — | Home-node id. |
| `--daemon <url>` | `http://127.0.0.1:18800` | Daemon API base URL. |

### `agentx workflow progress`

Follow-up runs still going, grouped by who or what they concern (their tags). Reads the runs on this computer.

| Flag | Default | What it does |
|---|---|---|
| `--tag <kind:name>` | — | Only this tag, e.g. `client:example-co`. |
| `--json` | — | Machine-readable output. |

### `agentx workflow follow-up`

Show or change how follow-up workflows run: reminders, approvals, which agents may start them. With no flags it shows the settings. See [Let a workflow follow a request](../jobs/follow-up-workflows.md#change-the-settings).

| Flag | Default | What it does |
|---|---|---|
| `--enabled <on\|off>` | — | Agents may start follow-up workflows. |
| `--stall-minutes <n>` | — | Minutes without progress before an agent step gets a reminder. |
| `--max-nudges <n>` | — | Reminders before the step counts as blocked and you are told (0 to 20). |
| `--approval <start\|step>` | — | Approve messages to people all at once when a run starts, or each before it is sent. |
| `--agent <id>` | — | With `--agent-enabled`: the agent to turn it on or off for. |
| `--agent-enabled <on\|off>` | — | Turn follow-up workflows on or off for `--agent`. |

### `agentx workflow required`

Show or change whether every task runs through a workflow (`workflows.required`). With no flags it shows the settings. Turning it on also turns the workflow engine on. See [Run every task through a workflow](../jobs/every-task-a-workflow.md).

| Flag | Default | What it does |
|---|---|---|
| `--enabled <on\|off>` | — | Every task of every agent runs inside a workflow run. |
| `--exempt-questions <on\|off>` | — | A plain question that changed nothing leaves no run (the setting's default is `on`). |
| `--retention-days <n>` | — | Remove task runs that ended more than `n` days ago (the setting's default is `30`; `0` keeps them all). |
| `--agent <id>` | — | With `--agent-required`: the agent to set it for. |
| `--agent-required <on\|off\|default>` | — | On or off for `--agent` whatever `--enabled` says; `default` follows `--enabled` again. |

### `agentx workflow records`

One line of JSON per workflow run, newest first: the steps taken, how long each took and where it failed. For analysis across runs. Reads the runs on this computer. See [Read the records](../jobs/every-task-a-workflow.md#read-the-records).

| Flag | Default | What it does |
|---|---|---|
| `--workflow <id>` | — | Only runs of this workflow. `task` is the runs that wrapped a task. |
| `--agent <id>` | — | Only runs of this agent. |
| `--days <n>` | — | Only runs started in the last `n` days. |
| `--limit <n>` | `500` | At most this many runs. |

## webhook (advanced)

`agentx webhook`: Manage webhook entries (gitlab, github, sentry, stripe, vercel, custom). **Advanced.**

### `agentx webhook list`

List webhook entries.

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | Emit JSON. |

### `agentx webhook add [id]`

Register a new webhook entry.

| Flag | Default | What it does |
|---|---|---|
| `--source <source>` | — | One of: gitlab, github, sentry, stripe, vercel, odoo, hubspot, discord, slack, custom. |
| `--agent <agentId>` | — | Agent that receives the webhook. |
| `--secret-env <name>` | — | Env var holding the signing secret (recommended). |
| `--description <text>` | — | Free-text description. |
| `--node <peer>` | — | Forward to a mesh peer (skips local agent check; validates against mesh.peers). |
| `--no-prompt` | — | Fail instead of prompting for missing values. |

### `agentx webhook remove <id>`

Delete a webhook entry.

| Flag | Default | What it does |
|---|---|---|
| `--yes` | — | Skip confirmation. |

### `agentx webhook enable <id>`

Enable a webhook entry.

No flags.

### `agentx webhook disable <id>`

Disable a webhook entry.

No flags.

### `agentx webhook triggers`

Manage event-type → workflow mappings on a webhook.

### `agentx webhook triggers set <id> <eventType> <workflowId>`

Map an event-type to a workflow id.

No flags.

### `agentx webhook triggers remove <id> <eventType>`

Remove an event-type → workflow mapping.

No flags.

### `agentx webhook triggers default <id> <workflowId>`

Set the default workflow when no event-type matches (use '-' to clear).

No flags.

### `agentx webhook sources`

List known webhook source types.

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | Emit JSON. |

## board (advanced)

`agentx board`: Kanban board dashboard — visual work view over configured sources. **Advanced.**

### `agentx board serve`

Start the dashboard server (live view always; boards if configured).

| Flag | Default | What it does |
|---|---|---|
| `--port <n>` | — | Override dashboard.port. |
| `--bind <host>` | — | Override dashboard.bind (e.g. 0.0.0.0). |

### `agentx board list`

List configured boards.

No flags.

### `agentx board add <id>`

Add a GitLab board to agentx.json.

| Flag | Default | What it does |
|---|---|---|
| `--name <name>` | required | Human-readable board name. |
| `--projects <paths>` | required | Comma-separated GitLab project paths (e.g. 'globex/system,globex/website'). |
| `--label <label>` | — | Primary tool label ANDed into every query (e.g. 'Tool::Claude'). |
| `--days <n>` | `30` | Open-window time range in days. |
| `--closed-days <n>` | `30` | Closed-window in days. |

### `agentx board edit <id>`

Edit board fields without re-creating it.

| Flag | Default | What it does |
|---|---|---|
| `--name <name>` | — | Rename. |
| `--projects <paths>` | — | Comma-separated GitLab project paths (replaces the list). |
| `--label <label>` | — | Primary tool label (set to '-' to clear). |
| `--days <n>` | — | Open-window time range in days. |
| `--closed-days <n>` | — | Closed-window in days. |

### `agentx board column`

Manage a board's columns (add / remove / edit / list).

### `agentx board column list <boardId>`

List columns on a board, in order.

No flags.

### `agentx board column add <boardId> <columnId>`

Add a column to a board.

| Flag | Default | What it does |
|---|---|---|
| `--title <title>` | required | Column title. |
| `--kind <kind>` | `scoped-label` | Open-backlog \| scoped-label \| closed \| label. |
| `--scoped <label>` | — | For kind=scoped-label, the full label (e.g. 'Status::Doing'). |
| `--label <label>` | — | For kind=label, the label name to add/remove. |
| `--scoped-prefix <prefix>` | `Status` | For kind=open-backlog/scoped-label. |
| `--accent <color>` | — | Hex/CSS color for the column accent bar. |

### `agentx board column remove <boardId> <columnId>`

Remove a column from a board.

No flags.

### `agentx board remove <id>`

Remove a board from agentx.json.

No flags.

## backlog (advanced)

`agentx backlog`: Manage the local backlog used by business workSource=backlog. **Advanced.**

### `agentx backlog list`

List backlog items.

| Flag | Default | What it does |
|---|---|---|
| `--status <status>` | — | Filter by status (todo\|doing\|blocked\|done). |
| `--assignee <agent>` | — | Filter by assignee. |
| `--source <type>` | — | Filter by source.type (gitlab\|github\|manual). |
| `-c, --config <path>` | — | Config path. |

### `agentx backlog claim <id> <agent>`

Assign an item to an agent and set status=doing.

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Config path. |

### `agentx backlog done <id>`

Mark an item as done; closes the upstream issue if linked.

| Flag | Default | What it does |
|---|---|---|
| `--note <text>` | — | Comment to post upstream. |
| `--close` | — | Also close the upstream issue (default: only labels change). |
| `-c, --config <path>` | — | Config path. |

### `agentx backlog remove <id>`

Remove an item from the local backlog (does NOT touch upstream).

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Config path. |

### `agentx backlog import`

Import open issues from gitlab/github into the backlog (interactive).

| Flag | Default | What it does |
|---|---|---|
| `--source <type>` | — | Source type (gitlab\|github). |
| `--project <id>` | — | Project id (group/repo for gitlab, owner/repo for github). |
| `--assignee <agent>` | — | Assign all imported items to this agentId. |
| `-c, --config <path>` | — | Config path. |

## business (advanced)

`agentx business`: Manage the business layer in agentx.json — orgChart, projects, contactMap. **Advanced.**

### `agentx business show`

Print the current business config (orgChart, projects, contactMap).

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | Machine-readable JSON. |

### `agentx business orgchart`

Manage business.orgChart — agentId → { role, reportsTo, schedule }.

### `agentx business orgchart list`

List orgChart entries.

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | JSON output. |

### `agentx business orgchart add <agentId>`

Add or update an orgChart entry for an agent.

| Flag | Default | What it does |
|---|---|---|
| `--role <role>` | required | Role title (e.g. 'PM', 'Coder', 'DevOps'). |
| `--reports-to <member>` | — | The manager: an agent id, or a person from `people` written as `person:<id>`. An id that is not in the org chart or in `people` is refused, and nothing is saved. |
| `--start <hh:mm>` | `09:00` | Schedule start. |
| `--end <hh:mm>` | `17:00` | Schedule end. |
| `--days <csv>` | `mon,tue,wed,thu,fri` | Working days (mon,tue,wed,thu,fri). |
| `--utilization <0..1>` | `0.8` | Target utilization. |

### `agentx business orgchart remove <agentId>`

Remove an orgChart entry.

No flags.

### `agentx business relation`

Manage business.relations — typed links between people and agents (reports-to, dotted-line, acts-for). See [Org › People and kinds of relation](../dashboard/org.md#people-and-kinds-of-relation).

### `agentx business relation list`

List every relation, orgChart reportsTo included, and any problem with them.

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | JSON output. |

### `agentx business relation add <from> <type> <to>`

Link two members, e.g. `agentx business relation add agent:pm reports-to person:sam`. A member is `agent:<id>` or `person:<id>`; a bare id is an agent. Refused, and nothing saved, when a member is unknown or the link breaks a rule.

No flags.

### `agentx business relation remove <from> <type> <to>`

Remove one relation from business.relations. Alias: `rm`. A reportsTo in orgChart is changed with `agentx business orgchart add`.

No flags.

### `agentx business project`

Manage business.projects — id, pm, client, name, lead, team. See [Org › See who runs each project](../dashboard/org.md#see-who-runs-each-project).

### `agentx business project list`

List projects.

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | JSON output. |

### `agentx business project add <id>`

Add or update a project entry.

| Flag | Default | What it does |
|---|---|---|
| `--pm <agentId>` | — | PM agent responsible for this project (drives PM gate). |
| `--client <name>` | — | Client this project belongs to (drives activity-graph attribution). |
| `--name <name>` | the id | Display name on the Org page. |
| `--lead <personId>` | — | The person who leads it, `person:<id>`. A bare id is read as a person. |
| `--team <members>` | — | Who works on it, comma separated: `agent:<id>` of an org-chart agent, `person:<id>` or a bare agent id. Replaces the team; `--team ""` clears it. |

Refused, and nothing saved, when the lead or a team member you give is unknown. A member saved earlier and since removed does not block other changes; the Org page reports it.

### `agentx business project remove <id>`

Remove a project entry.

No flags.

### `agentx business project team add <id> <member>`

Put one member on the project's team: `agent:<id>` of an org-chart agent, `person:<id>` or a bare agent id. Refused when the member is unknown.

No flags.

### `agentx business project team remove <id> <member>`

Take one member off the project's team. Alias: `rm`.

No flags.

### `agentx business contact`

Manage business.contactMap — chatId/username/senderId → client/project.

### `agentx business contact list`

List contact map entries.

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | JSON output. |

### `agentx business contact add`

Add a contactMap entry.

| Flag | Default | What it does |
|---|---|---|
| `--client <name>` | required | Client this contact belongs to. |
| `--channel <name>` | — | Telegram \| whatsapp \| slack \| discord. |
| `--chat-id <id>` | — | Native chat id (e.g. -100…, JID). |
| `--username <handle>` | — | Sender username/handle. |
| `--sender-id <id>` | — | Numeric sender id (when username is unstable). |
| `--project <id>` | — | Project this traffic should attribute to. |
| `--display-name <name>` | — | Display-name override for the initiator pill. |

### `agentx business contact remove`

Remove a contactMap entry by matching field(s).

| Flag | Default | What it does |
|---|---|---|
| `--channel <name>` | — | Only remove entries on this channel. |
| `--chat-id <id>` | — | Only remove entries with this chat id. |
| `--username <handle>` | — | Only remove entries with this username. |
| `--sender-id <id>` | — | Only remove entries with this sender id. |

## numbers (advanced)

`agentx numbers`: tracked numbers, each with an owner, a target, tags and a history of readings. Without a subcommand, lists them with their status and newest reading. **Advanced.** See [Track numbers over time](/jobs/numbers).

| Flag | Default | What it does |
|---|---|---|
| `--tag <tags>` | — | Only numbers with every tag (comma-separated, such as `channel:video,product:shop`). |
| `--archived` | — | Numbers no longer tracked too. |

### `agentx numbers review`

The numbers that need a look: missed twice, missed or no reading, worst first. Under a number that missed twice, the card it raised, or why none was. See [See the numbers that need a look](/jobs/numbers#see-the-numbers-that-need-a-look).

| Flag | Default | What it does |
|---|---|---|
| `--tag <tags>` | — | Only numbers with every tag (comma-separated). |

### `agentx numbers template [name]`

Add a sample set of numbers, recorded by hand: `client-journey` or `content-distribution`. Without a name, lists the templates. A number whose id is taken is left as it is. See [Start from a template](/jobs/numbers#start-from-a-template).

| Flag | Default | What it does |
|---|---|---|
| `--owner <agent>` | — | The agent that owns the new numbers. |

### `agentx numbers show <id>`

One number and its readings, newest first.

| Flag | Default | What it does |
|---|---|---|
| `--limit <n>` | `20` | Readings shown. |

### `agentx numbers add <id>`

Make a number, or change one: the options given replace the old ones. A number set up in `agentx.json` is changed there.

| Flag | Default | What it does |
|---|---|---|
| `--name <name>` | required for a new number | What it counts, in a few plain words. |
| `--owner <agent>` | — | The agent that owns it. |
| `--unit <unit>` | — | `views`, `clients`, `%`… |
| `--target <n>` | — | The value it should reach. |
| `--direction <up\|down>` | `up` | `up`: higher is better. `down`: lower is better. |
| `--rhythm <rhythm>` | `weekly` | `daily`, `weekly` or `monthly`. |
| `--tags <tags>` | — | Comma-separated, such as `channel:video,product:shop`. |
| `--source <json>` | manual | Where readings come from, as JSON: `count` or `http-json`. A `command` source is only set in `agentx.json`. |

### `agentx numbers record <id> <value>`

Keep a reading for a window. Recording the same window again replaces it.

| Flag | Default | What it does |
|---|---|---|
| `--from <day>` | the last whole period | First day of the window (`YYYY-MM-DD`). |
| `--to <day>` | `--from` | Last day of the window, included. |
| `--note <text>` | — | Where the value was read. |

### `agentx numbers archive <id>`

Stop tracking a number. Its readings stay.

No flags.

## plan (advanced)

`agentx plan`: Set / read / list day-week-month plans that drive the standup-tick. **Advanced.**

### `agentx plan set <tier>`

Write a plan for today \| week \| month (priorities-as-bullets).

| Flag | Default | What it does |
|---|---|---|
| `-p, --priority <text...>` | — | Bullet line — repeat for multiple priorities. |
| `-m, --markdown <md>` | — | Raw markdown body (overrides --priority). |
| `-f, --file <path>` | — | Read markdown from a file. |

### `agentx plan show [tier]`

Print the plan that the next standup will use (default: resolve day→week→month).

No flags.

### `agentx plan list`

Recent plans across all tiers.

| Flag | Default | What it does |
|---|---|---|
| `-n, --limit <n>` | `20` | Max rows. |

### `agentx plan clear <tier>`

Remove the plan for today \| week \| month.

No flags.

## ledger (advanced)

`agentx ledger`: Inspect the intent ledger (.agentx/intent/ledger.sqlite). **Advanced.**

### `agentx ledger stats`

Overview: events by source, decisions, divergences, in-flight count.

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `--path <path>` | `.agentx/intent/ledger.sqlite` | Ledger path relative to cwd. |
| `--since <duration>` | — | Limit to events newer than (e.g. 1h, 24h, 7d). |
| `--json` | — | Emit JSON. |

### `agentx ledger divergences`

Recent divergence rows (newest first).

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `--path <path>` | `.agentx/intent/ledger.sqlite` | Ledger path relative to cwd. |
| `-s, --source <name>` | — | Filter by source (telegram, gitlab, workflow, cron, mesh, github). |
| `--since <duration>` | — | Limit to divergences newer than (e.g. 1h, 24h). |
| `-n, --limit <n>` | `50` | Max rows. |
| `--json` | — | Emit JSON. |

### `agentx ledger active`

Currently in-flight dispatched decisions (no resolution yet).

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `--path <path>` | `.agentx/intent/ledger.sqlite` | Ledger path relative to cwd. |
| `-s, --source <name>` | — | Filter by source. |
| `-n, --limit <n>` | `50` | Max rows. |
| `--json` | — | Emit JSON. |

### `agentx ledger events`

Recent events (newest first).

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `--path <path>` | `.agentx/intent/ledger.sqlite` | Ledger path relative to cwd. |
| `-s, --source <name>` | — | Filter by source. |
| `-p, --project <name>` | — | Filter by project. |
| `--since <duration>` | — | Limit to newer than (e.g. 1h, 24h). |
| `-n, --limit <n>` | `30` | Max rows. |
| `--json` | — | Emit JSON. |

### `agentx ledger lineage <eventOrSubject>`

Walk the dispatch chain on the same (project, subject) and print every decision + resolution.

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `--path <path>` | `.agentx/intent/ledger.sqlite` | Ledger path relative to cwd. |
| `--by-subject` | — | Treat the argument as `<project>:<subject>` instead of an event id. |
| `--json` | — | Emit JSON. |

### `agentx ledger replay`

Replay the source ledger onto a fresh tmp ledger; report divergences.

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `--path <path>` | `.agentx/intent/ledger.sqlite` | Ledger path relative to cwd. |
| `--since <duration>` | — | Limit to events newer than (e.g. 1h, 24h, 7d). |
| `-s, --source <name>` | — | Filter to one source. |
| `-n, --limit <n>` | — | Max events to replay (defaults to all). |
| `--json` | — | Emit JSON. |

## routing (advanced)

`agentx routing`: Check the job → model rows (`decisions.routing.jobModels`). **Advanced.**

### `agentx routing check`

Per row: the share of fresh runs that used the row's model, dollars and median tokens per run before and after `since`, failures, and redos (a run on another model in the same chat within an hour). Redos above 10% read `turn off`; a line under it (`redoKinds` in JSON) lists each redo's wake kind and model, so a normal follow-up can be told from a real redo. Read only. See [One model per repeating job](../architecture/jev.md#one-model-per-repeating-job).

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current directory | Working directory with `agentx.json` and `.agentx/db.sqlite`. |
| `--days <n>` | `7` | Span for a row with no `since`. |
| `--json` | — | Emit JSON. |

## decisions (advanced)

`agentx decisions`: Inspect the typed-decision shadow store (.agentx/decisions/decisions.sqlite). **Advanced.**

### `agentx decisions stats`

Per-seat call counts, failure rate, repair rate and latency.

| Flag | Default | What it does |
|---|---|---|
| `--path <file>` | `.agentx/decisions/decisions.sqlite` | Store path. |
| `--since <window>` | — | E.g. 7d, 12h, or an ISO date. |
| `--json` | — | Raw JSON. |

### `agentx decisions calls`

Recent calls.

| Flag | Default | What it does |
|---|---|---|
| `--path <file>` | `.agentx/decisions/decisions.sqlite` | Store path. |
| `--seat <seat>` | — | Only calls from this seat. |
| `--since <window>` | — | Only calls newer than this: `7d`, `12h`, `30m` or a date. |
| `--limit <n>` | `20` | Default 20. |
| `--json` | — | Print JSON instead of a table. |

### `agentx decisions answers <callId>`

Every answer on one call, with its incumbent and label.

| Flag | Default | What it does |
|---|---|---|
| `--path <file>` | `.agentx/decisions/decisions.sqlite` | Store path. |
| `--json` | — | Print JSON instead of a table. |

### `agentx decisions label <callId> <question> <value>`

Attach ground truth to one answer (append-only; newest wins).

| Flag | Default | What it does |
|---|---|---|
| `--path <file>` | `.agentx/decisions/decisions.sqlite` | Store path. |
| `--kind <kind>` | `human` | Human \| outcome \| replay. |
| `--by <who>` | — | Who gave the label. |
| `--note <text>` | — | A note stored with the label. |

### `agentx decisions unlabeled`

Lowest-confidence unlabeled answers first — the most informative to label.

| Flag | Default | What it does |
|---|---|---|
| `--path <file>` | `.agentx/decisions/decisions.sqlite` | Store path. |
| `--seat <seat>` | — | Only answers from this seat. |
| `--limit <n>` | `20` | Default 20. |
| `--json` | — | Print JSON instead of a table. |

### `agentx decisions backfill-labels`

Derive ground truth from what actually happened (monitor-prefilter seat).

| Flag | Default | What it does |
|---|---|---|
| `--path <file>` | `.agentx/decisions/decisions.sqlite` | Store path. |
| `--db <file>` | `.agentx/db.sqlite` | Observability db holding session_reviews. |

### `agentx decisions calibrate`

Is this seat's confidence worth anything? reliability, ECE, Brier, temperature.

| Flag | Default | What it does |
|---|---|---|
| `--path <file>` | `.agentx/decisions/decisions.sqlite` | Store path. |
| `--seat <seat>` | required | The seat to grade. |
| `--question <name>` | — | Only this question. |
| `--backend <name>` | — | Grade one backend in isolation. |
| `--model <id>` | — | Only rows from this model. |
| `--structure-mode <mode>` | — | Never pool verbalized and logprob rows. |
| `--since <window>` | — | Only rows newer than this: `7d`, `12h`, `30m` or a date. |
| `--explored` | — | Only rows the policy wanted to skip — the unbiased skip-region sample. |
| `--min-n <n>` | `100` | Refuse to report below this many labeled rows. |
| `--bins <n>` | `10` | Default 10. |
| `--json` | — | Print JSON instead of a table. |

### `agentx decisions recalibrate`

Is one global temperature enough, or does calibration differ by group?

| Flag | Default | What it does |
|---|---|---|
| `--path <file>` | `.agentx/decisions/decisions.sqlite` | Store path. |
| `--seat <seat>` | required | The seat to compare. |
| `--question <name>` | — | Only this question. |
| `--since <window>` | — | Only rows newer than this: `7d`, `12h`, `30m` or a date. |
| `--by <names>` | `agent,question` | Comma-separated covariates. |
| `--folds <n>` | `5` | Cross-validation folds. |
| `--min-n <n>` | `100` | Default 100. |
| `--json` | — | Print JSON instead of a table. |

### `agentx decisions coverage`

Accuracy at each threshold against the traffic it keeps — read this to pick one.

| Flag | Default | What it does |
|---|---|---|
| `--path <file>` | `.agentx/decisions/decisions.sqlite` | Store path. |
| `--seat <seat>` | required | The seat to read. |
| `--question <name>` | — | Only this question. |
| `--since <window>` | — | Only rows newer than this: `7d`, `12h`, `30m` or a date. |
| `--explored` | — | Only rows the policy wanted to skip. |
| `--steps <n>` | `20` | Default 20. |
| `--json` | — | Print JSON instead of a table. |

### `agentx decisions consistency`

Does the question hold still? resample one recorded state N times.

| Flag | Default | What it does |
|---|---|---|
| `--path <file>` | `.agentx/decisions/decisions.sqlite` | Store path. |
| `--seat <seat>` | required | The seat whose recorded state is resampled. |
| `--backend <name>` | — | Default: the backend that recorded the row. |
| `--model <id>` | — | Model to resample with. |
| `--call <id>` | — | A specific call id; default is the newest with stored state. |
| `-n, --samples <n>` | `15` | Default 15. |
| `--json` | — | Print JSON instead of a table. |

### `agentx decisions backends`

Registered decision backends and what they claim.

No flags.

### `agentx decisions ask`

One-off smoke test against a backend (does not record).

| Flag | Default | What it does |
|---|---|---|
| `--state <text>` | required | The state to evaluate. |
| `--backend <name>` | `mock` | Default mock. |
| `--model <id>` | — | Model to ask. |
| `--choice <labels>` | — | Comma-separated options for a choice question. |
| `--noul <question>` | — | A yes/no question. |

## precedents (advanced)

`agentx precedents`: Decisions already taken (merged pull requests, closed requests, founding rules) and what new briefs are shown. See [Show agents what was already decided](../jobs/precedent-cards.md). **Advanced.**

### `agentx precedents list`

The newest cards.

| Flag | Default | What it does |
|---|---|---|
| `-n, --limit <n>` | `10` | How many. |

### `agentx precedents replay <ref>`

Show the block a brief would be given, without starting a run (ref: `owner/repo#12`).

| Flag | Default | What it does |
|---|---|---|
| `--text <text>` | — | The brief's words, instead of reading the issue from GitHub. |
| `--before <date>` | — | Use only the cards written before this date (YYYY-MM-DD or ISO time), as when the issue was opened. |

### `agentx precedents counts`

The weekly counts (approximate), with how many [publishes were stopped](../jobs/publish-stop.md).

| Flag | Default | What it does |
|---|---|---|
| `--since <date>` | 7 days ago | From this date (YYYY-MM-DD). |
| `--until <date>` | now | Up to this date, not included (YYYY-MM-DD). |
| `--json` | — | As JSON. |

### `agentx precedents compare <approved> <other>`

List what differs between two versions of a page: headings, words, images, animations, prices, links. Each is a file or a web address.

### `agentx precedents export`

Write merged pull request and rule cards to `docs/precedents/` in a repo checkout (request cards stay in the daemon).

| Flag | Default | What it does |
|---|---|---|
| `--dir <dir>` | `docs/precedents` | The folder to write. |

### `agentx precedents sweep`

Write the cards the daemon missed now, as its daily sweep does (reads GitHub with `GITHUB_TOKEN`).

## trace (advanced)

`agentx trace`: Inspect per-task execution traces (.agentx/db.sqlite). **Advanced.**

### `agentx trace list`

List recent traces (newest first).

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `--path <path>` | `.agentx/db.sqlite` | Db path relative to cwd. |
| `--agent <id>` | — | Filter by agentId. |
| `--channel <name>` | — | Filter by channel (telegram\|whatsapp\|gitlab\|...). |
| `--chat <id>` | — | Filter by chatId. |
| `--workflow <runId>` | — | Filter by workflowRunId. |
| `--status <s>` | — | Filter by status (in-flight\|ok\|error\|timeout). |
| `--since <duration>` | — | Limit to traces newer than (e.g. 1h, 24h, 7d). |
| `--limit <n>` | `50` | Max rows. |
| `--json` | — | Emit JSON. |

### `agentx trace show <taskId>`

Show one trace with its full ordered step log. For a new Claude Code conversation, a `start` line shows how many tokens its first call read (`startTokens` in `--json`); see [The size of a start](../jobs/failure-signals.md#the-size-of-a-start).

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `--path <path>` | `.agentx/db.sqlite` | Db path relative to cwd. |
| `--json` | — | Emit JSON. |

### `agentx trace flow [taskId]`

Draw one run as a flow: what woke it, what filled the prompt of its first model call, each model call with its tokens, time and cost, the tools each call used, and the reply. It ends with checks that the calls add up to what AgentX recorded for the run. With `--check`, count how many of the newest runs add up exactly. Reads the trace database and the agents' Claude Code logs; changes nothing. Guide: [See where a run spends its tokens](../jobs/run-flow.md).

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory; holds `agentx.json`, which names each agent's workspace. |
| `--path <path>` | `.agentx/db.sqlite` | Db path relative to cwd. |
| `--json` | — | Emit JSON (with `--check`, the report). |
| `--sources` | — | Under each box, say where its numbers come from. A cost shown as `~$` is an estimate. |
| `--check` | — | Check the newest runs instead of drawing one. Exits 1 when any run does not add up. |
| `--since <since>` | `7d` | With `--check`: from when (`24h`, `7d`, or an ms epoch). |
| `--limit <n>` | `100` | With `--check`: how many runs, newest first. Each run reads a log, so keep it small on a busy machine. |
| `--agent <id>` | — | With `--check`: one agent's runs only. |

### `agentx trace replay <taskId>`

Re-run a recorded task against the current agent config.

| Flag | Default | What it does |
|---|---|---|
| `--cwd <dir>` | current folder | Project root. |
| `--path <p>` | `.agentx/db.sqlite` | Sqlite db path (relative to --cwd). |
| `--daemon <url>` | `http://127.0.0.1:18800` | Daemon API base URL. |
| `--diff` | — | Show original input + output vs new output side-by-side. |
| `--no-fresh` | — | Do NOT freshSession (default is fresh — required for clean replay). |

## review-gate (advanced)

`agentx review-gate`: The pre-merge review gate: a different agent checks each agent pull request against its linked issue. **Advanced.** Asks the running daemon. See [Have a second agent review pull requests](../jobs/review-gate.md).

### `agentx review-gate list`

Recent reviews: how many passed, failed or ended in error, what they cost, and the time from a push to its status.

| Flag | Default | What it does |
|---|---|---|
| `--days <n>` | `7` | How many days back. |
| `--replays` | — | Include reviews run by `replay`. |
| `-c, --config <path>` | `agentx.json` | Daemon config file. |
| `--node <url>` | `dashboard.daemonUrl` | Daemon URL. |
| `--token <token>` | `dashboard.token` | Bearer token. |

### `agentx review-gate replay <repo> <prs...>`

Review past pull requests at their latest commit without posting anything on GitHub or GitLab, and print how many the reviewer flagged. Spends model budget like a real review. Takes the same `--config`, `--node` and `--token` flags.

| Flag | Default | What it does |
|---|---|---|
| `--gitlab` | — | `<repo>` is a GitLab project (`group/project`, subgroups allowed) and the numbers are merge requests. |

## cloud-sessions (advanced)

`agentx cloud-sessions`: The Claude cloud sessions this computer started, which keep a GitHub issue from running locally while they are open. **Advanced.** Reads and writes `.agentx/cloud-sessions.json` in the current folder; the running daemon picks up a change without a restart. See [Send coding tasks to Claude cloud sessions](../jobs/cloud-sessions.md#while-a-session-is-open).

### `agentx cloud-sessions list`

The sessions still open for their issue, newest first: the issue, the session id, the agent and when it started.

| Flag | Default | What it does |
|---|---|---|
| `--all` | — | Also list sessions whose open time (`openHours`) is over. |
| `--file <path>` | `.agentx/cloud-sessions.json` | Session file. |
| `-c, --config <path>` | `agentx.json` | Daemon config file, read for each agent's `openHours`. |

### `agentx cloud-sessions close <refs...>`

Forget the session for each issue, written `owner/repo#number`, so the next comment on it runs normally. Takes the same `--file` and `--config` flags.

## improve

### `agentx improve signals`

Count the failure and cost signals: requests you reopened, closes that did not do what you asked, refused or failed hand-offs, repeats, and token waste. No AI model is used. See [See what keeps going wrong](../jobs/failure-signals.md).

| Flag | Default | What it does |
|---|---|---|
| `--since <when>` | `24h` | How far back: `24h`, `7d`, `30m` or a date. |
| `--kind <kind>` | — | List the lines of one kind instead of the counts. |
| `--json` | — | Print as JSON. |

### `agentx improve kinds`

List every signal kind with its weight in the ranking and what it means. The five cost kinds (`job_cost_high`, `start_no_cache_reuse`, `context_rewrite`, `model_switch`, `start_over_budget`) end with `(cost)`. No flags. See [What is counted for cost](../jobs/failure-signals.md#what-is-counted-for-cost).

### `agentx improve rank`

Rank the problems that keep coming back, worst first: signals of the same kind, from the same agent, saying the same thing, seen in at least 3 separate requests, hand-offs or runs. The nightly `agentx retro sweep` runs it too. Without `--commit` nothing is saved and no AI model is used. See [Rank what keeps coming back](../jobs/failure-signals.md#rank-what-keeps-coming-back).

| Flag | Default | What it does |
|---|---|---|
| `--since <when>` | `24h` | How far back: `24h`, `7d`, `30m` or a date. |
| `--commit` | — | Save the day's ranking. When `improve.enabled` is on, also runs the one small AI call a day that merges problems worded differently. |
| `--json` | — | Print as JSON. |

### `agentx improve held`

For each fix picked on a self-improvement card, compare the problem's count in the 7 days after the pick with the 7 days before: `held`, `did not hold`, or `waiting`. A cost problem holds only when tokens per run went down and your reopens did not go up. No AI model is used. See [Check that a picked fix held](../jobs/failure-signals.md#check-that-a-picked-fix-held).

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | Print as JSON. |

### `agentx improve rules`

List the fix rules the nightly pass wrote into each agent's memory: at most 3 per agent. Each rule shows the day it was added, its problem key, the problem's count before and after, your reopens before and after, its verdict (`held`, `did not hold` or `waiting`) and the sentence. The last retirements follow, with their reason. No AI model is used. See [Give each agent up to 3 fix rules](../jobs/failure-signals.md#give-each-agent-up-to-3-fix-rules).

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | One agent only. |
| `--json` | — | Print as JSON. |

## retro (advanced)

`agentx retro <taskId>`: Turn one run that struggled into fix choices on a decision card. **Advanced.** Refused when `approvals.forwardTo` is set: retro cards stay on the machine that raised them. See [Stop a mistake from coming back](../jobs/retro.md).

| Flag | Default | What it does |
|---|---|---|
| `--model <model>` | `AGENTX_RETRO_MODEL`, else `AGENTX_MONITOR_MODEL`, else `opus` | The reviewer model. |
| `--dry-run` | — | Show the card without raising it. |
| `--force` | — | Raise a card even when the run shows no struggle, or one about the same failure is open. |
| `--path <db>` | `.agentx/db.sqlite` | Trace database. |

### `agentx retro sweep`

Rank the day's struggled runs and raise retro cards for the worst, at most `--max` in any 24 hours. Only previews unless `--commit` is given. Refused with `--commit` when `approvals.forwardTo` is set.

| Flag | Default | What it does |
|---|---|---|
| `--since <window>` | `24h` | How far back to read, in hours or days (`24h`, `2d`). |
| `--max <n>` | `3` | Retro cards allowed in any 24 hours, counting ones raised by hand. |
| `--commit` | — | Ask the reviewer and raise the cards (default: rank only). |
| `--model <model>` | `AGENTX_RETRO_MODEL`, else `AGENTX_MONITOR_MODEL`, else `opus` | The reviewer model. |
| `--path <db>` | `.agentx/db.sqlite` | Trace database. |

### `agentx retro checks`

List the guard rules a retro added (tagged `retro:<taskId>`), how often each fired in the last 30 days, and how the agent's runs did before and after it. With `--commit`, raise a keep / loosen / remove card for each rule that fired often on runs that went well, at most once every 30 days per rule. Refused with `--commit` when `approvals.forwardTo` is set.

| Flag | Default | What it does |
|---|---|---|
| `--min-fires <n>` | `5` | Fires on runs that went well, in the last 30 days, before a rule is reviewed. |
| `--max <n>` | `3` | Review cards raised in one pass. |
| `--commit` | — | Raise the review cards (default: list only). |
| `--path <db>` | `.agentx/db.sqlite` | Trace database. |

## process (advanced)

`agentx process`: Inspect / rotate warm claude processes (persistentProcess agents, live talks). **Advanced.**

### `agentx process list`

List every live persistent claude process.

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Daemon config file. |
| `--node <url>` | — | Daemon URL (defaults to dashboard.daemonUrl). |
| `--token <token>` | — | Bearer token (defaults to dashboard.token). |
| `--json` | — | Emit JSON. |

### `agentx process kill <agentId> <channel> <chatId>`

Force-kill one persistent process (the next dispatch will spawn fresh).

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Daemon config file. |
| `--node <url>` | — | Daemon URL (defaults to dashboard.daemonUrl). |
| `--token <token>` | — | Bearer token (defaults to dashboard.token). |
| `-r, --reason <reason>` | `operator-cli` | Kill reason (recorded on the dead-process snapshot). |

## signal (advanced)

`agentx signal`: Pause a running agent task with a resume plan, and resume it later. **Advanced.** See [Pause a task and resume it later](/jobs/pause-and-resume).

Every subcommand takes these flags:

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Daemon config file. |
| `--node <url>` | — | Daemon URL (defaults to dashboard.daemonUrl). |
| `--token <token>` | — | Bearer token (defaults to dashboard.token). |
| `--peer <name>` | — | Send to this mesh machine instead. |

### `agentx signal stop [taskId]`

Stop a running task; the agent writes a resume plan.

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | With `--channel` and `--chat`: the agent's only task on that chat. |
| `--channel <channel>` | — | The task's channel. |
| `--chat <chatId>` | — | The task's chat id. |
| `--all` | — | Stop every running task on this machine. Each writes its plan and resumes from it the next time AgentX starts. See [Stop everything before a restart](/jobs/pause-and-resume#stop-everything-before-a-restart). |
| `--mesh` | — | With `--all`: on every connected mesh machine too. After the restart you get one report for all of them, from this machine. |
| `--no-wait` | — | With `--all`: answer at once instead of waiting for the plans. |
| `-r, --reason <reason>` | — | Why: shown to the agent and on the Hub's Sessions page. |

### `agentx signal list`

Stopped tasks and their resume plans.

| Flag | Default | What it does |
|---|---|---|
| `--all` | — | Include tasks already resumed. |
| `--agent <id>` | — | Only this agent's. |

### `agentx signal show <id>`

One stopped task with its whole resume plan. For a step of a workflow run, it also names the step and the run. For a task that had started background builders, it lists them and the WIP branch each folder's unsaved work was saved on. See [Background builders](/jobs/pause-and-resume#background-builders).

### `agentx signal resume <id>`

Resume a stopped task from its plan, in the same chat. A step of a workflow run runs again inside its run, which then goes on to its next steps.

| Flag | Default | What it does |
|---|---|---|
| `-r, --reason <reason>` | — | Why: recorded on the resume event. |

### `agentx signal drop <id>`

Forget a stopped task and its resume plan, when it won't be resumed. It can no longer be resumed afterwards. Refused while the agent is still writing its plan or while the task is being resumed. The same people and agents that may resume a task may drop it.

## situation (advanced)

`agentx situation`: See and undo what the courtesy gate held after a talk ended. **Advanced.** See [Stop goodbye loops](/jobs/stop-goodbye-loops).

Every subcommand takes these flags:

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Daemon config file. |
| `--node <url>` | — | Daemon URL (defaults to dashboard.daemonUrl). |
| `--token <token>` | — | Bearer token (defaults to dashboard.token). |

### `agentx situation log`

Messages the gate held (active mode) or would have held (shadow mode), newest first.

| Flag | Default | What it does |
|---|---|---|
| `-n, --limit <n>` | `50` | How many rows. |
| `--dropped` | — | Only messages really held. |
| `--would-drop` | — | Only shadow-mode rows. |
| `--json` | — | Print JSON. |

### `agentx situation release <id>`

Send a held message on to the agent, once, and open the talk again. Only a held row (not a shadow-mode row) can be released, and only once.

### `agentx situation list`

List each chat's situation and phase (**during**, **ending**, **ended**), newest change first, with why the phase moved and which agent answers the chat.

| Flag | Default | Meaning |
|---|---|---|
| `-a, --agent <id>` | — | Only chats this agent answers. |
| `-p, --phase <phase>` | — | Only `during`, `ending` or `ended`. |
| `-n, --limit <n>` | `50` | How many rows. |
| `--json` | — | Print JSON. |

### `agentx situation end <id>`

End a talk by hand. More thanks and goodbyes in that chat are held, as after a goodbye. A real message still reaches the agent and opens the talk again. `<id>` is the first column of `situation list`.

### `agentx situation not-this <id>`

Say a talk is not ending: it goes back to **during**, and thanks or goodbyes no longer end it, until the talk is ended another way.

### `agentx situation clear <id>`

Forget a chat's record. Its next message starts a new one.

### `agentx situation closing [id]`

Give a talk closing steps: when it ends, its agent drafts one note (read only) that is posted at its home, each follow-up becomes an open promise with an owner, and you get one message. Needs `situations.closing.enabled` (otherwise it answers HTTP 409). See [Closing steps](/jobs/stop-goodbye-loops#closing-steps-after-a-talk-ends).

Only you may set closing steps. Run the command from the AgentX folder (or give `--config`): it sends the daemon your operator key, read from `.agentx/operator.key`. The key is sent only to a daemon on this machine (loopback, or this machine's own address such as its Tailscale IP). Without it, the daemon answers HTTP 403. With `--node` on another machine, the command needs a mesh token (`--token`) instead.

| Flag | Default | Meaning |
|---|---|---|
| `--purpose <text>` | — | What the talk is, for example "the job interview with a candidate". Required. |
| `--home <link>` | — | Where the note goes: a GitHub or GitLab issue, pull request or merge request link. Use one in a private repository: the note is posted there as a comment. Required. |
| `--agent <id>` | the chat's agent | The agent that drafts the note and owns the follow-ups. Must be an agent of this node. |
| `--agents <ids>` | none | Other agents of this node that may own a follow-up, comma-separated. A follow-up named to anyone else is kept by the talk's agent. |
| `--message <text>` | — | A closing message to the other side. You are always asked before it is sent. |
| `--template <id>` | `meeting` | The kind of talk. With `situations.templates.enabled`, one of `agentx situation templates` (for example `meeting.external`); otherwise only a label. |
| `--channel <name>`, `--chat <id>` | — | For a talk with no record yet, instead of `[id]`. `--chat` is also needed with `--message` on WhatsApp (the id ending in `@g.us`). |
| `--account <id>` | — | The channel account, when it has several. |
| `--clear` | — | Remove the closing steps. |

### `agentx situation templates`

List the situation templates: what each adds to the agent's `[Situation]` line in each phase, what its closing note must hold, and whether the chat's agent may pick it. Read from this AgentX version; no daemon is needed. See [Templates](/jobs/stop-goodbye-loops#templates-what-kind-of-talk-it-is).

| Flag | Default | Meaning |
|---|---|---|
| `--json` | — | Print JSON. |

### `agentx situation learned`

List the learned templates, newest first: each draft the weekly run `situation-learn` made, the talks it came from (a count), its sentences, your yes or no, and whether it is **in use**. The first lines say whether this week's card is open and whether learning is paused. Works only on the machine itself. See [Learn templates from ended talks](/jobs/learned-templates).

| Flag | Default | Meaning |
|---|---|---|
| `--json` | — | Print JSON. |

### `agentx situation learned answer <id> <yes|no>`

Your answer to one draft on this week's card. `yes`: the template may be used on the talks you name it on. `no`: it is never used, and its sentences are not drafted again. Once every draft of the card is answered, the card closes. Owner only: run it in the AgentX folder on the daemon's machine; it sends your operator key. The other way to answer is the Mac popup. See [Answer the weekly card](/jobs/learned-templates#answer-the-weekly-card).

### `agentx situation learned resume`

Start learning again after it paused itself (two weekly cards in a row got no answer). The next weekly run drafts again. Owner only: it sends your operator key.

### `agentx situation learned reset`

Start over when the sealed record of learned templates cannot be trusted (`agentx situation learned` says it was changed outside AgentX, or an older copy was put back). Drops every draft and decision. Owner only: it sends your operator key. Refused while the record is sound.

### `agentx situation learned retire <id>`

Take back a learned template (or drop a draft): it is no longer used. Owner only: run it in the AgentX folder on the daemon's machine; it sends your operator key.

### `agentx situation seat`

Show the decision seat `situation-phase`: its mode, whether it holds messages now, and its calibration report: how many unsure messages it said need no reply, how many of those a person labeled, the false "no reply" rate with its 95% upper bound, your limit (`situations.seat.maxFalseNoReply`) and whether it is ready for active. See [Let a decision seat judge the unsure messages](/jobs/stop-goodbye-loops#let-a-decision-seat-judge-the-unsure-messages).

| Flag | Default | Meaning |
|---|---|---|
| `--json` | — | Print JSON. |

### `agentx situation sources`

List the signal sources on this machine: the owner's Focus, call and widget hold, calls, and who left a WhatsApp or Telegram group. Shows what each answers now (**unknown** with a reason when it cannot tell), and which sources are not loaded here and why (for example, macOS Focus on a Linux machine). The per-request sources (`open-apps`, `browser-tabs`, `news`) are listed as "per request" and never read for this list.

| Flag | Default | Meaning |
|---|---|---|
| `--json` | — | Print JSON. |

### `agentx situation reads`

List each read of a per-request source (`open-apps`, `browser-tabs`, `news`), newest first: when, which source, which agent, how it went and for which request (the consent card's id). Never what was read. Works only on the machine itself. See [Let an agent see your open apps for one request](/jobs/screen-for-a-request).

| Flag | Default | Meaning |
|---|---|---|
| `--request <id>` | — | Only the reads for this request. |
| `--limit <n>` | `50` | How many rows. |
| `--json` | — | Print JSON. |

## watch (advanced)

`agentx watch`: Stream live daemon events — workflow runs, user tasks, signals, mesh health. **Advanced.**

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Daemon config file. |
| `-t, --type <kinds>` | — | Comma-separated event kinds (run,task,signal,mesh,channel,status). |
| `-w, --workflow <id>` | — | Only events for this workflow id. |
| `-a, --actor <id>` | — | Only task events involving this actor id. |
| `-r, --run <id>` | — | Only events for this run id. |
| `--channel <name>` | — | Only channel events on this channel (telegram/whatsapp/…). |
| `--node <url>` | — | Daemon URL (defaults to dashboard.daemonUrl from config). |
| `--token <token>` | — | Bearer token (defaults to dashboard.token from config). |

## events (advanced)

`agentx events`: Recent events on this node, or those matching one agent's subscriptions. **Advanced.** See [Let agents follow events](/automations/event-subscriptions).

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Daemon config file. |
| `-a, --agent <id>` | — | Only events matching this agent's subscriptions. |
| `-s, --since <id\|iso>` | — | Only events after this event id or ISO time. |
| `-k, --kind <kind>` | — | Only this event kind (without --agent). |
| `-n, --limit <n>` | `50` (with --agent: `20`, max `50`) | Most events to show. |
| `--json` | — | Emit JSON. |
| `--node <url>` | — | Daemon URL (defaults to dashboard.daemonUrl from config). |
| `--token <token>` | — | Bearer token (defaults to dashboard.token from config). |

### `agentx events emit <name>`

Send a named event, such as `render:ready`, that wakes the agents subscribed to it. See [Send your own named events](/automations/event-subscriptions#send-your-own-named-events). Takes `--node`, `--token` and `--json` from `agentx events`.

| Flag | Default | What it does |
|---|---|---|
| `--summary <text>` | the name | One short line on what happened. |
| `--ref <ref>` | — | Pointer to the details: an issue, a path, a run ID. |
| `--by <name>` | the running agent | Who sent it: an agent ID, or a person's name. |
| `--expires-in <duration>` | — | How long the event stays worth acting on, such as `90s`, `5m` or `2h` (at most 7 days). A woken task that has not started by then is dropped. |

## db (advanced)

`agentx db`: Explore the operational SQLite store at .agentx/db.sqlite. **Advanced.**

### `agentx db tasks`

Recent task_history rows (one per agent task).

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `-a, --agent <id>` | — | Filter by agent id. |
| `-d, --day <YYYY-MM-DD>` | — | Filter by start day (UTC). |
| `-s, --status <status>` | — | Ok \| error. |
| `-n, --limit <n>` | `20` | Max rows. |
| `--json` | — | Emit JSON. |

### `agentx db rotations`

Session rotation events (stale \| tier-2 \| max-turns \| continuity \| cost \| model).

A rotation ends a conversation's agent session and starts a new one, carrying a short note and the recent messages over. The reason says why:

- `stale`: nobody wrote for longer than `session.staleMinutes`.
- `tier-2` and `max-turns`: the session grew too large or ran too many turns.
- `continuity`: the message started a new subject.
- `cost`: starting fresh was cheaper than picking the session up (`session.resumeGate`).
- `model`: the turn needed another model than the one the session runs on. A session keeps one model; see [One model per session](config-agents.md#one-model-per-session).

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `-a, --agent <id>` | — | Filter by agent id. |
| `-r, --reason <r>` | — | Stale \| tier-2 \| max-turns \| continuity \| cost \| model. |
| `-n, --limit <n>` | `20` | Max rows. |
| `--summary` | — | Group by agent + reason. |
| `--json` | — | Emit JSON. |

### `agentx db usage`

Token usage rolled up per (agent, model, day). The token columns count every call of a run, including the side calls on the cheaper tier (tier 2), so a day's total matches what the account was billed.

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `-a, --agent <id>` | — | Filter by agent id. |
| `-d, --day <YYYY-MM-DD>` | — | Filter by day (UTC). |
| `--json` | — | Emit JSON. |

### `agentx db routes`

Inbound routing decisions captured by the pipeline trace.

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `-c, --channel <ch>` | — | Filter by channel (telegram, gitlab, github, ...). |
| `-k, --kind <k>` | — | Match \| drop. |
| `-n, --limit <n>` | `20` | Max rows. |
| `--summary` | — | Group by channel + kind + deciding stage. |
| `--json` | — | Emit JSON. |

### `agentx db errors`

Failed tasks (status='error') with their error message.

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `-a, --agent <id>` | — | Filter by agent id. |
| `-n, --limit <n>` | `20` | Max rows. |
| `--json` | — | Emit JSON. |

### `agentx db tables`

List tables + row counts.

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `--json` | — | Emit JSON. |

### `agentx db query <sql>`

Run an arbitrary read-only SQL query (escape hatch).

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `--json` | — | Emit JSON. |

### `agentx db vacuum`

Shrink `.agentx/db.sqlite` and the decisions database. It first deletes decision rows whose `decision_calls` row is gone, then switches each file to `auto_vacuum = INCREMENTAL`, so the daemon's startup prune keeps the file small from then on. It prints each file's size before and after. When no daemon is running, it vacuums straight away. When a daemon holds the files, it saves a request instead, and the daemon vacuums at its next start, before it opens any database. The sizes then appear in the daemon log. A VACUUM run beside the daemon would hold the write lock long enough to fail the daemon's writes. A file is skipped when the disk has less free space than the file, because VACUUM writes a full copy.

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Working directory. |
| `--decisions <path>` | `.agentx/decisions/decisions.sqlite` | Decisions database (`decisions.dbPath`). |

## quality (advanced)

`agentx quality`: Engineering quality from merged PRs: fix share, regressions, lead time, CI and model cost, and the weekly report on the epic issue. **Advanced.** See [Measure code quality](../guides/quality-report.md) and [Post a weekly quality report](../jobs/quality-report.md).

### `agentx quality report`

Per-week and per-area report of merged PRs on the base branch (reads GitHub through gh).

| Flag | Default | What it does |
|---|---|---|
| `--since <date>` | — | First merge day, YYYY-MM-DD (default: 20 days before --until). |
| `--until <date>` | — | Last merge day, YYYY-MM-DD (default: today, UTC). |
| `--repo <owner/name>` | — | GitHub repository (default: the origin of this checkout). |
| `--base <branch>` | `main` | Branch the PRs merged into. |
| `--scope <scope>` | `agent` | Which PRs the week and area rows count: agent \| all. |
| `--no-ci` | — | Skip CI minutes (saves one GitHub call per CI run). |
| `--db <path>` | `.agentx/db.sqlite` | AgentX trace store to read model cost from. |
| `--public` | — | Show cost only as % change vs --compare, never as an amount. |
| `--save-baseline <name>` | — | Store this report locally as a baseline. |
| `--compare <name>` | — | Show changes against a stored baseline. |
| `--format <format>` | `text` | Output: text \| markdown (for a GitHub comment) \| json. |
| `--json` | — | Same as --format json (schema agentx.quality-report/v1). |

### `agentx quality weekly`

Post (or preview) the weekly report for a week; edits that week's comment if it exists.

| Flag | Default | What it does |
|---|---|---|
| `--week <week>` | last week | ISO week, e.g. `2026-W42`. |
| `--backfill` | — | Post every week that has no comment yet, from the week the first gate in `qualityReport.gates` went on up to last week, oldest first. Cannot be used with `--week`. |
| `--dry-run` | — | Print the comment instead of posting it. |
| `-c, --config <path>` | — | Config file. |

### `agentx quality verdict`

Post the keep / tune / switch-off verdict per gate on the epic, citing the latest weekly report.

| Flag | Default | What it does |
|---|---|---|
| `-g, --gate <id=verdict[:reason]>` | required | One per gate in `qualityReport.gates`, e.g. `review=keep:"fixes down"`. Repeat it for each gate. |
| `--dry-run` | — | Print the comment instead of posting it. |
| `-c, --config <path>` | — | Config file. |

## mesh (advanced)

`agentx mesh`: Manage mesh peers — add, list, remove. **Advanced.**

### `agentx mesh list`

List mesh peers.

No flags.

### `agentx mesh add`

Add a mesh peer (another agentx server).

No flags.

### `agentx mesh remove <name>`

Remove a mesh peer.

No flags.

### `agentx mesh health`

Tune mesh peer health checks (interval + timeout, in seconds).

| Flag | Default | What it does |
|---|---|---|
| `--interval <s>` | — | Seconds between health probes (default 60). |
| `--timeout <s>` | — | Per-probe timeout in seconds (default 10). |
| `--show` | — | Just print the current values. |

### `agentx mesh announce <text...>`

Send a short note to every machine in the mesh (shown in event feeds). See [Announcements](./events.md#announcements).

| Flag | Default | What it does |
|---|---|---|
| `--by <name>` | — | Who the note is from (an agent id or a person's name). |
| `--node <url>` | — | Daemon to publish on (default: dashboard.daemonUrl, else this machine on port 18800). |
| `--token <token>` | — | Mesh token, needed only when --node is another machine (default: MESH_TOKEN). |

## a2a (advanced)

`agentx a2a`: Start an A2A (Agent-to-Agent) protocol server for external agent integration. **Advanced.**

| Flag | Default | What it does |
|---|---|---|
| `--port <port>` | `3171` | Server port. |
| `--host <host>` | `0.0.0.0` | Server host. |
| `-p, --provider <provider>` | `claude-code` | AI provider. |
| `-m, --model <model>` | — | Model to use. |
| `--api-key <key>` | — | API key for the provider. |
| `-c, --cwd <cwd>` | current folder | Working directory. |
| `--no-cors` | — | Disable CORS headers. |

## skill (advanced)

`agentx skill`: Manage skills — add to agent(s), list. **Advanced.**

### `agentx mesh guests invite`

Open a grant to a guest mesh and print the one-time code it joins with. See [Let another organisation into part of your mesh](/jobs/guest-mesh).

| Flag | Description |
|---|---|
| `--name <name>` | What you call it, e.g. "Support session for company X" (required) |
| `--guest <name>` | The other organisation's name (required) |
| `--agent <id>` | The agent of this node that works for them (required) |
| `--folders <list>` | Folders that agent may touch for them, comma-separated |
| `--skills <list>` | Skills it may use for them, comma-separated |
| `--commands <list>` | Commands it may run for them, comma-separated |
| `--level <level>` | `report` (read only), `propose` (no merge, deploy or delete) or `act` (default: `propose`) |
| `--days <n>` | How long the grant lasts, 1 to 365 (default: `7`) |
| `--url <origin>` | The address the guest reaches this node on (default: `dashboard.daemonUrl`) |

### `agentx mesh guests [list]`

Every grant: state, guest, agent, level, end date, usage. `--json` for machine-readable output.

### `agentx mesh guests show <id>`

One grant, what it opens and what the guest did.

### `agentx mesh guests pause <id>` / `resume <id>` / `end <id>`

Stop the guest at once (running turns are cancelled), let it work again, or end the grant for good. These go through the running daemon.

### `agentx mesh guests set <id>`

Widen or narrow a grant while it is in use.

| Flag | Description |
|---|---|
| `--folders <list>` | Folders, comma-separated (`none` clears) |
| `--skills <list>` | Skills, comma-separated (`none` clears) |
| `--commands <list>` | Commands, comma-separated (`none` clears) |
| `--homes <list>` | Request homes the guest may coordinate on (`group/project#12`), comma-separated (`none` clears). See [work on a request](/jobs/guest-mesh#guest-work-on-a-request) |
| `--level <level>` | `report`, `propose` or `act` |
| `--days <n>` | New length, counted from now |

### `agentx mesh join <url>`

Join another organisation's mesh as a guest, with the code its owner sent you.

| Flag | Description |
|---|---|
| `--code <code>` | The one-time code from the host (required) |
| `--name <name>` | What you call the host, e.g. `company-x` (required) |

### `agentx mesh hosts`

The meshes this node has joined as a guest, and where each grant stands.

### `agentx mesh ask <host> <message...>`

Ask the host's agent something, inside the grant.

### `agentx mesh leave <host>`

Forget a host you joined as a guest.

### `agentx skill add <skillPath>`

Add a skill to agent(s).

| Flag | Default | What it does |
|---|---|---|
| `-a, --agent <agents...>` | — | Target agent ID(s). |
| `--all` | — | Add to all agents. |

### `agentx skill list`

List skills per agent.

No flags.

### `agentx skill sync <name>`

Redeploy a skill's SKILL.md from source to agent workspaces (by default, only those that already have it).

| Flag | Default | What it does |
|---|---|---|
| `--source <path>` | — | Explicit source path (defaults to src/&lt;name&gt;/SKILL.md or skills/&lt;name&gt;/SKILL.md). |
| `--agent <id>` | — | Restrict to a single agent's workspace. |
| `--all-workspaces` | — | Also seed into workspaces that don't have the skill yet. |
| `--dry-run` | — | Report what would change, don't write. |

### `agentx skill audit`

Lint installed skills against the references registry; exits non-zero on FAILING.

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Where to load skills from. |
| `--references-cwd <cwd>` | — | Where to load references and recipes from (defaults to --cwd; useful when references live in the agentx repo and skills live under ~/.claude). |
| `--json` | — | Emit JSON instead of a human report. |
| `--workspace <id>` | — | Audit a single agent workspace by id (skills + references; overrides --cwd). |
| `--all-workspaces` | — | Audit every agent workspace in agentx.json; references default to the current cwd. |

### `agentx skill suggest <task>`

Rank an agent's skills against a task (suggests, never loads).

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | — | Whose skills to rank. |
| `--min <p>` | `0.6` | Minimum P(any skill applies). |
| `--json` | — | Emit the ranking as JSON. |

## plugin (advanced)

`agentx plugin`: Manage agentx plugins. **Advanced.**

### `agentx plugin list`

List plugins configured in agentx.json.

No flags.

### `agentx plugin init <name>`

Scaffold a new plugin package (npm-publishable, with manifest + setup hook).

| Flag | Default | What it does |
|---|---|---|
| `--cwd <cwd>` | current folder | Directory to create the package under. |
| `--description <text>` | — | Short package description. |
| `--force` | — | Overwrite an existing directory. |

### `agentx plugin doctor`

Dynamic-import each configured plugin and report status.

No flags.

## hook (advanced)

`agentx hook`: Manage hooks — add to agent workspace. **Advanced.**

### `agentx hook add <agent>`

Add a hook to an agent's workspace settings.

No flags.

## actions (advanced)

`agentx actions`: Manage the action registry — reusable shell/http invocations. **Advanced.**

### `agentx actions list`

List registered actions.

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | JSON output. |

### `agentx actions show <id>`

Show an action's full definition.

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | JSON output. |

### `agentx actions add <id>`

Add (or replace) an action non-interactively.

| Flag | Default | What it does |
|---|---|---|
| `--title <text>` | required | The action's title. |
| `--kind <kind>` | required | Shell \| http. |
| `--description <text>` | — | A longer description of the action. |
| `--command <text>` | — | [shell] templated shell command. |
| `--cwd <path>` | — | [shell] working directory. |
| `--url <url>` | — | [http] URL. |
| `--method <m>` | `POST` | [http] GET\|POST\|PUT\|PATCH\|DELETE. |
| `--headers <json>` | — | [http] headers as JSON object. |
| `--body <text>` | — | [http] body template. |
| `--inputs <csv>` | — | Comma-separated list of name:type[!] (e.g. amount:number!,note:string). |
| `--timeout <ms>` | `30000` | Timeout in ms (default 30000). |

### `agentx actions remove <id>`

Delete an action.

No flags.

### `agentx actions run <id>`

Invoke an action and print its output.

| Flag | Default | What it does |
|---|---|---|
| `--input <kv...>` | — | Input as key=value (repeat for each). |
| `--json` | — | JSON output (full ActionRunResult). |

### `agentx actions builtin [name]`

List registered built-in actions, or run one with --input.

| Flag | Default | What it does |
|---|---|---|
| `--input <json>` | — | JSON input matching the action's inputSchema. |
| `--daemon <url>` | `http://127.0.0.1:18800` | Daemon API base URL. |
| `--json` | — | Raw JSON output (omit chrome). |
| `--schema` | — | Show the action's input/output schema instead of running it. |

## people (advanced)

`agentx people`: The humans who talk to your agents: one person per human, whatever channel they use. **Advanced.**

### `agentx people list`

Everyone, with their channel identities.

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | Machine-readable output. |

### `agentx people add <id>`

Add a person.

| Flag | Default | What it does |
|---|---|---|
| `--name <name>` | required | Their name. |
| `--role <role>` | `member` | owner \| member \| client \| guest. A client is someone you do work for; their page is "Your project". |
| `--identity <channel:id>` | — | A login, a Telegram id or a WhatsApp number (repeatable). |
| `--agent <id>` | — | An agent this person may reach; repeat for several. None: every agent. Not for an owner. |

### `agentx people allow <id> <agents...>`

Limit a person to these agents (ids, space-separated). `all` lifts the limit. A message to any other agent is answered with a note and no run starts. An owner cannot be limited. An id that is not an agent on this machine is saved with a warning: keep it only if the agent runs on another node.

No flags.

### `agentx people deny <id> <level> <names...>`

Stop a person's work using these tools or skills. `<level>` is `tools` or `skills`. Names match without case; `*` is a wildcard (quote it). `none` lifts the limit for that level. Every tool call of their runs is checked and a denied one is blocked. An owner cannot be limited. Example: `agentx people deny sara tools Bash "mcp__mail__*"`.

No flags.

### `agentx people link <id> <identity>`

Add a channel identity to a person, written channel:id (gitlab:sara, whatsapp:21620123456).

No flags.

### `agentx people unlink <id> <identity>`

Take a channel identity away from a person.

No flags.

### `agentx people say <id> [spoken...]`

How the person's name is said aloud, for example "Shiv-awn Oh-kah-for"; the written name stays. `none` clears it. With no spoken form, shows the current one.

No flags.

### `agentx people remove <id>`

Remove a person. Their past runs keep the id; new messages from them are unknown; every machine of theirs stops at once.

No flags.

### `agentx people invite <id>`

A one-time code that pairs one of this person's machines with their own page (`/member`): **My work** for a teammate, **Your project** for a client. The output names the page the person gets and ends with a message to forward to them as it is. Refuses to run while `tailscale serve` publishes the whole dashboard. See [Invite a teammate to their work page](/jobs/members) and [Give a client a page of their own](/jobs/clients).

| Flag | Description |
|---|---|
| `--url <origin>` | Address the person opens, e.g. `https://my-mac.tailnet-name.ts.net` (default: this computer's Tailscale name) |

The output ends with a block marked **Message to forward**, between two dashed lines: the person's page named for their role, the address, the code, that it works once for 10 minutes, the two steps on their side (accept the Tailscale share, open the address in Edge or Chrome), and what happens next. It names no command to run on your computer. For a client, the message says nothing about agents.

```text
  Message to forward (copy everything between the two lines; the rest of this output is for you)
----------------------------------------------------------------
Hi Sara B,

I use AgentX to give our AI agents their jobs. It has a page for you, "My work": what you asked the agents for, and where each request stands.

To open it:
1. Accept the Tailscale share I sent you. Tailscale is a small program that connects your computer to mine, privately.
2. Open https://my-mac.tailnet-name.ts.net/member in Edge or Chrome, give your computer a name and type this code: 7KQ4-M2XH
   The code works once, for 10 minutes. If it has stopped working, tell me and I will send you a new one.

I then approve your machine, and the page opens by itself.
----------------------------------------------------------------
```

### `agentx people devices [id]`

The machines paired to people's own pages (My work, Your project): state, where from, first and last use. With an id, one person's machines.

| Flag | Description |
|---|---|
| `--json` | Machine-readable output |

### `agentx people revoke-device <tokenId>`

End one machine's access at once. The id is in `agentx people devices`.

No flags.

### `agentx people picture set <id> <file>`

Set a person's profile picture from a PNG, JPEG or WebP file of 1 MB at most. The owner only: refused when run from an agent's terminal. See [Give agents and people a picture](../jobs/profile-pictures.md).

No flags.

### `agentx people picture remove <id>`

Remove a person's picture: their initials show again. The owner only.

No flags.

### `agentx people show <id>`

One person and what they asked for, on every channel.

| Flag | Default | What it does |
|---|---|---|
| `--limit <n>` | `20` | How many runs to list. |
| `--json` | — | Machine-readable output. |

## cron (advanced)

`agentx cron`: Manage cron jobs — add, list, enable, disable. **Advanced.**

### `agentx cron list`

List cron jobs.

No flags.

### `agentx cron add`

Add a cron job.

No flags.

### `agentx cron enable <id>`

Enable a cron job.

No flags.

### `agentx cron disable <id>`

Disable a cron job.

No flags.

## migrate (advanced)

`agentx migrate`: Import configuration from OpenClaw or other tools. **Advanced.**

### `agentx migrate openclaw [configPath]`

Import agents, channels, and crons from OpenClaw config.

| Flag | Default | What it does |
|---|---|---|
| `--dry-run` | — | Show what would be imported without writing. |

## retention (advanced)

`agentx retention`: Prune old workspace state (sessions, drift, router traces, pattern store). **Advanced.**

### `agentx retention show`

Show how much each retention target currently weighs.

No flags.

### `agentx retention prune`

Delete files older than --days from each retention target.

| Flag | Default | What it does |
|---|---|---|
| `--days <n>` | `30` | Max age in days; everything older is deleted. |
| `--dry-run` | — | List candidates, don't delete. |
| `--target <name>` | — | Limit to one target dir (e.g. .agentx/sessions). |

## archive (advanced)

`agentx archive`: Old agent conversations, archived to the place set in [`selfCare.archive`](./config-operations.md#selfcarearchive). **Advanced.**

### `agentx archive list`

The archives in the index, oldest first.

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | JSON output. |

### `agentx archive run`

Archive conversations older than `selfCare.archive.olderThanDays` now.

No flags.

### `agentx archive restore <date>`

Bring back the archives of a date (YYYY-MM-DD); files that exist are kept.

No flags.

### `agentx archive test`

Write, check and remove a small file at the destination.

No flags.

## notifications (advanced)

`agentx notifications`: Manage notifications routing — destination, event toggles, long-task threshold. **Advanced.**

### `agentx notifications show`

Print current notifications config.

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | JSON output. |

### `agentx notifications route`

Set the destination channel/chatId for notifications.

| Flag | Default | What it does |
|---|---|---|
| `--channel <name>` | required | Telegram \| whatsapp \| slack \| discord. |
| `--chat-id <id>` | required | Native chat id (e.g. -100…, JID, channel id). |
| `--account-id <id>` | — | Channel account id when the channel is multi-account (telegram with multiple bots). |
| `--clear` | — | Clear the destination instead of setting it. |

### `agentx notifications event <name> <state>`

Toggle an event: name in {taskComplete, taskError, taskQueued}; state in {on, off}.

No flags.

### `agentx notifications threshold <seconds>`

Set the long-task threshold in seconds (0 disables long-task pings).

No flags.

### `agentx notifications local`

Set what `agentx notify` does on this Mac: banner, sound, sound name, volume, banner icon.

| Flag | Default | What it does |
|---|---|---|
| `--banner <state>` | — | On \| off. |
| `--sound <state>` | — | On \| off. |
| `--sound-name <name>` | — | A macOS system sound, e.g. Glass, Ping, Tink. |
| `--volume <n>` | — | 0 to 1. |
| `--icon <path>` | — | Image for the banner icon (.png, .jpg, .icns); "" for the AgentX logo. |

### `agentx notifications channel <name>`

Set the channel `agentx notify` uses when `--channel` is not given: `push`, `ntfy`, `telegram`… Unset: `push` when phone app notifications are on, otherwise `ntfy`.

No flags.

### `agentx notifications push`

Set up notifications on the phone app: on/off, contact, or relay to the node that hosts the app.

| Flag | Default | What it does |
|---|---|---|
| `--subject <contact>` | — | Contact for the push services: `mailto:you@example.com` or an `https://` URL. |
| `--relay-to <peer>` | — | Mesh peer that hosts the phone app (on every other node); "" makes this node the host. |
| `--enable` | — | Turn the channel on. |
| `--disable` | — | Turn the channel off. |

### `agentx notifications ntfy`

Set up phone push through ntfy: server, topic, token, on/off.

| Flag | Default | What it does |
|---|---|---|
| `--server <url>` | — | Ntfy server (default `https://ntfy.sh`). |
| `--topic <topic>` | — | Topic to publish to; a secret on ntfy.sh — "${NTFY_TOPIC}" reads it from .env. |
| `--token <token>` | — | Access token for a protected topic; "${NTFY_TOKEN}" reads it from .env; "" removes it. |
| `--enable` | — | Turn the channel on. |
| `--disable` | — | Turn the channel off. |

## whatsapp (advanced)

`agentx whatsapp`: List WhatsApp chats/contacts and ingest them into the wiki as a data source. **Advanced.**

### `agentx whatsapp list-chats`

List chats observed by the WhatsApp socket (cached, no live fetch).

| Flag | Default | What it does |
|---|---|---|
| `--format <format>` | `table` | Output format: table \| json. |
| `--group` | — | Groups only. |
| `--dm` | — | DMs only. |

### `agentx whatsapp list-contacts`

List contacts observed by the WhatsApp socket (cached, no live fetch).

| Flag | Default | What it does |
|---|---|---|
| `--format <format>` | `table` | Output format: table \| json. |

### `agentx whatsapp ingest-all`

Run a full ingest sweep against the configured allowlist (writes raw wiki entries).

| Flag | Default | What it does |
|---|---|---|
| `--dry-run` | — | Compute entries without writing them — review before enabling. |
| `--agent <id>` | — | Owner agent for the entries (defaults to channels.whatsapp.defaultAgent). |
| `--force` | — | Bypass the channels.whatsapp.ingest.enabled guard. |

### `agentx whatsapp ingest-contact <jid>`

Ingest one contact (skips scope allowlist for this JID only).

| Flag | Default | What it does |
|---|---|---|
| `--dry-run` | — | Compute entries without writing them. |
| `--agent <id>` | — | Owner agent for the entries. |

### `agentx whatsapp ingest-chat <jid>`

Ingest one chat (DM or group) including message window if `--messages` is set.

| Flag | Default | What it does |
|---|---|---|
| `--dry-run` | — | Compute entries without writing them. |
| `--messages` | — | Include the bounded message window for this chat (overrides config mode). |
| `--agent <id>` | — | Owner agent for the entries. |

### `agentx whatsapp status`

Show WhatsApp channel + ingest status.

No flags.

### `agentx whatsapp triage status`

Show WhatsApp triage settings, watch rules, and whether the webhook secret is set in this shell. See [Watch a WhatsApp chat](../jobs/watch-whatsapp.md).

No flags.

### `agentx whatsapp triage on`

Turn WhatsApp triage on.

No flags.

### `agentx whatsapp triage off`

Turn WhatsApp triage off.

No flags.

### `agentx whatsapp triage log`

The latest triage results: chat, class, summary, and the draft's approval key.

| Flag | Default | What it does |
|---|---|---|
| `--limit <n>` | `20` | How many. |

### `agentx whatsapp triage rule add <id>`

Watch a chat (or people) and send its messages to an agent.

| Flag | Default | What it does |
|---|---|---|
| `--agent <agent>` | required | The agent that triages. |
| `--chat <jid>` | — | A chat to watch: phone number, contact JID or group JID (repeatable). |
| `--sender <jid>` | — | Only messages from this person (repeatable). |
| `--prompt <text>` | — | Extra instructions for the agent. |
| `--quiet <range>` | — | No notifications in this window, e.g. 22:00-07:00. |
| `--auto-ack` | — | Send short acknowledgements without asking (also needs allowAutoAck). |

### `agentx whatsapp triage rule remove <id>`

Delete a watch rule.

No flags.

### `agentx whatsapp triage rule enable <id>`

Enable a watch rule.

No flags.

### `agentx whatsapp triage rule disable <id>`

Disable a watch rule.

No flags.

## content (advanced)

`agentx content`: Posts drafted in your voice: drafts waiting for approval, voice samples, the content calendar. **Advanced.** See [Draft posts in your voice](../jobs/content.md). You approve or reject a draft with `agentx approvals approve|reject content:<id>`.

### `agentx content drafts`

Drafts and what happened to them, newest last (default: the ones waiting). Also runs as plain `agentx content`.

| Flag | Default | What it does |
|---|---|---|
| `--all` | — | Include posted, ready, rejected and failed drafts. |
| `--json` | — | Machine-readable output. |

### `agentx content show <id>`

One draft in full, with the voice samples it followed. `<id>` may keep its `content:` prefix.

No flags.

### `agentx content voice`

The past posts an agent learns your voice from (`voice/` in its workspace).

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | required | The content agent, such as `content`. |
| `--topic <words>` | — | Show the samples closest to a topic. |

### `agentx content calendar`

An agent's content calendar (`calendar.md` in its workspace).

| Flag | Default | What it does |
|---|---|---|
| `--agent <id>` | required | The content agent, such as `content`. |
| `--days <n>` | `14` | How many days ahead. |

## mirage (advanced)

`agentx mirage typing`: See who types changes in a Mirage Studio (a public page where visitors type a change to a video), and turn typing off for one visitor. **Advanced.** It reads the Studio's admin API. Set two things first:

- `MIRAGE_URL`: the Studio's address, such as `https://studio.example.com`.
- `MIRAGE_ADMIN_TOKEN`: the same admin token the Studio server has. Without it the Studio refuses every call.

A fingerprint is a short code the Studio page makes from the visitor's browser. It is easy to fake, so treat it as one more way to stop a visitor, not as proof of who they are. The Studio clears addresses, fingerprints and typed text after 30 days.

### `agentx mirage typing log`

The typed asks, newest first: time, how it ended (`done`, `empty`, `failed`, `limited`, `blocked`, `pending`), address, fingerprint, scene and the text.

| Flag | Default | What it does |
|---|---|---|
| `--since <ISO>` | — | Only asks after this time, such as `2026-01-01T10:00:00Z`. |
| `--limit <n>` | `50` | How many asks. |
| `-f, --follow` | — | Keep printing new asks as they come, every 5 seconds. |
| `--json` | — | Print the raw JSON. |

### `agentx mirage typing blocks`

Who may not type changes.

| Flag | Default | What it does |
|---|---|---|
| `--json` | — | Print the raw JSON. |

### `agentx mirage typing block`

Turn typing off for one address, user or fingerprint. Give exactly one of the first three flags.

| Flag | Default | What it does |
|---|---|---|
| `--ip <address>` | — | The visitor's address, such as `203.0.113.7`. |
| `--user <id>` | — | A signed-in user. |
| `--fp <fingerprint>` | — | The browser fingerprint, from `typing log`. |
| `--reason <text>` | — | Why, kept with the block. |

### `agentx mirage typing unblock`

Turn typing back on. Takes the same `--ip`, `--user` or `--fp` as `block`.

**Check it worked:** `agentx mirage typing blocks` lists the block; the visitor's Studio page shows typing as off after a reload.

**If something is wrong:** "refused the admin token" means `MIRAGE_ADMIN_TOKEN` differs from the Studio server's. "Set MIRAGE_URL" means the address is missing.

## demo (advanced)

`agentx demo`: Zero-key demo: three daemons, a real A2A mesh, a scripted scenario. **Advanced.**

| Flag | Default | What it does |
|---|---|---|
| `--base-port <port>` | `18921` | First of three consecutive loopback ports. |
| `--once` | — | Play the scenario once and exit (default: keep daemons up until Ctrl-C). |
| `--keep` | — | Keep the .agentx-demo directory on exit. |
| `--no-open` | — | Don't open the dashboard in a browser. |
| `--reuse` | — | Resume an existing .agentx-demo instead of starting fresh (implies --keep). |
| `--bind <host>` | `127.0.0.1` | Dashboard bind address. |
| `--startup-timeout <seconds>` | — | Seconds each startup step may take. Unset: `AGENTX_DEMO_STARTUP_TIMEOUT`, then [`demo.startupTimeoutSeconds`](./config-operations.md#demo), else 60 (longer when the machine is busy, up to 300). |
| `--dashboard-token <token>` | — | Set this demo's `dashboard.token`. It switches on the dashboard's `/api/*` token gate, so pages need the token. `pnpm docs:demo` sets one so the screenshots can open the portfolio. It is only written when the demo starts fresh: with `--reuse`, the demo keeps the token already in its config. |

## exec (advanced)

`agentx exec [message]`: Run one task through an agent and exit — for scripts and benchmarks. **Advanced.**

| Flag | Default | What it does |
|---|---|---|
| `-a, --agent <id>` | required | Agent id from the config. |
| `-c, --config <path>` | — | Config file (default: ./agentx.json). |
| `-m, --model <model>` | — | Override the agent's model for this task. |
| `--timeout <minutes>` | — | Upper bound on the task's run time. |
| `--setup-workspace` | — | Write the managed workspace files first, as daemon boot does. |
| `--json` | — | Print one JSON result object instead of the reply text: the reply, any error, the token counts, the number of turns, the cost the Claude Code CLI reported for the run (`costUsd`, when the engine reports one), the billed model and the duration. |
| `--channel <name>` | `exec` | Channel name the task runs under, as a channel adapter would set it. Decides the session profile, see [Lean sessions](./config-agents.md#lean-sessions). |
| `--chat-id <id>` | a fresh one | Chat id for the session, so repeated runs share a history. |
| `--profile <full\|lean>` | — | Session profile for this run's channel, overriding `session.profileByChannel`. |

## bench (advanced)

### `agentx bench freeze <label>`

Freeze a window's runs as a named baseline that later benchmarks compare against. Runs are grouped by agent, trigger and fresh or resumed. For each group it records the run count and the median and p90 of the call-1 prompt, input-side tokens (input + cache read + cache write), output, turns and time. For each group with enough runs it freezes a fixed list of cases, spread from the smallest run to the largest. A run becomes a case only if its calls add up exactly to its run row (the check of [`agentx trace flow`](#agentx-trace-flow-taskid)); otherwise the nearest run is tried. Reads the trace database and the agents' Claude Code logs and changes neither. Writes `<out>/<label>/baseline.json` and `cases.json` once: a frozen label is never overwritten without `--force`. The cases point at real runs, so the folder stays on the machine. **Advanced.**

| Flag | Default | What it does |
|---|---|---|
| `--since <date>` | required | Window start, a UTC date (`2026-12-02`) or ISO time. Included. |
| `--until <date>` | required | Window end. Not included. |
| `--per-group <n>` | `5` | Cases per group. |
| `--min-runs <n>` | `20` | Runs a group needs to get cases. Smaller groups are described but get "not enough cases". |
| `--cwd <cwd>` | current folder | Working directory; holds `agentx.json`, which names each agent's workspace. |
| `--path <path>` | `.agentx/db.sqlite` | Db path relative to cwd. |
| `--out <dir>` | `.agentx/bench` | Where baselines are kept, relative to cwd. |
| `--force` | — | Overwrite a label that is already frozen. |
| `--summary` | — | Print a summary you can post publicly (markdown): tokens, calls and time per group. It has no spend and no run ids. |

## chat (advanced)

`agentx chat [agent]`: [deprecated — see agentx attach] interactive chat with a daemon-registered agent. **Advanced.**

| Flag | Default | What it does |
|---|---|---|
| `-c, --config <path>` | — | Daemon config file. |
| `--node <url>` | — | Daemon URL (defaults to dashboard.daemonUrl from config). |
| `--token <token>` | — | Bearer token (defaults to dashboard.token from config). |
| `--channel <name>` | `chat-cli` | Logical channel name passed in context. |
| `--chat-id <id>` | — | Resume an existing chatId (otherwise a fresh one is generated). |

## Check it worked

1. **Terminal:** run `agentx --version`. It prints the installed version.
2. **Terminal:** run `agentx <command> --help` for a command on this page, for example `agentx daemon logs --help`. The flags it lists match the table above.

## If something is wrong

- **`unknown option`:** your installed version is older or newer than these docs. Use the flags that `agentx <command> --help` shows.
- **`claude: command not found` from a wiki command:** the `claude` CLI isn't installed in any of the folders listed under `agentx wiki absorb`. Install it, or add its folder to the daemon's PATH.
- **`wiki absorb` keeps printing `! refused <path>`:** the model's update left out facts the article already had, so the same entries come back each run. Check the facts listed under the message. If one is really wrong, correct it in the article with `agentx wiki edit`, then run absorb again.
- **`wiki absorb` prints `note <id> deferred: patch refused: …`:** the model's patch broke a rule (it replaced most of a page, removed a contact or role value, or quoted text the article does not have). The note comes back on the next run. Read the reason with `agentx wiki notes list --status all`.
- **`wiki absorb-runs` prints `no absorb runs recorded yet`:** no absorb has run since the run log was added, or `--dir` points at another wiki. Run `agentx wiki absorb` once, then try again.
- **A schedule running `wiki absorb` as a command shows as failed:** absorb exits with code 1 when a model call fails. Run `agentx wiki absorb --dry-run` to check the setup, then `agentx wiki absorb-runs` to see how many calls failed. The entries stay queued, so the next good run catches up.
- **`wiki query` prints `No wiki at …`:** `--dir` points at a folder with no wiki in it, often an agent's workspace. Give it the wiki folder (`<node folder>/.agentx/wiki`), or the node's folder, or run the command from the node's folder without `--dir`.
- **`wiki query-runs` prints `no queries recorded yet`:** no query has run against this wiki since the query log was added, or `--dir` points at another wiki. Run `agentx wiki query "a question"` once, then try again.
- **`wiki absorb-eval` prints `no articles … to score`:** nothing changed in the window you gave. Widen `--since` or `--changed-after`, or leave both out to sample every article.
- **`unknown command`:** check the spelling and the command group. Advanced commands don't appear in `agentx --help`, but they still run.
- **`error: required option … not specified`:** the flag is marked **required** above. Add it and run the command again.
- **A command can't find your agents or settings:** run it from the folder that holds `agentx.json`, or pass `--config <path>` where the command offers it.
