# Let another organisation into part of your mesh

**This page is for two organisations that both run AgentX.** The guest's operator joins from their own machine, with a terminal. The work runs the other way round from a client's project: the guest asks, and your agent works on **your** machine and **your** files, never on the guest's. For a person who only asks your agents for things on a chat channel, give them [their own work page](./members.md) instead, or a client [a project page of their own](./clients.md); for a machine of your own, [add a second machine](./second-machine.md); for your own phone, the [phone app](../dashboard/mobile-app.md). Never pair a guest with a mesh invite or the phone app: both open everything of yours. The five ways side by side: [Who gets which way in](./keep-it-safe.md#who-gets-which-way-in).

Two companies with some common ground: one is willing to give the other access to one of its machines, for a service, for assistance, for a project. This page shows how a **host** opens part of its mesh to a **guest** mesh, keeps control of it while it is in use, and how the guest uses it.

The rule that keeps it safe: **the guest asks, the host's own agent acts.** The guest never gets a shell, a session or an agent of its own on your machine. Its messages run as turns of one agent of yours, inside what you opened, under your rules and in your log. The guest sees only the answers to its own requests.

## What a grant is

A grant is one named opening, for example *Support session for Company X*. It holds:

| Part | What it means |
|---|---|
| guest | The other organisation's name. |
| agent | The agent of yours that works for them. |
| folders, skills, commands | What that agent may touch for them. Empty means none named: the agent is told to stay away unless your own instructions already allow it. |
| level | How much freedom the agent has on the guest's turns: `report` reads and answers only; `propose` may prepare changes and open a merge request but never merge, deploy or delete; `act` works freely inside the grant. `report` and `propose` are enforced on the run, the same way as for [schedules and workflows](../reference/config.md#routine-autonomy). |
| until | The grant ends on its date and does not renew by itself. Default 7 days. |

Nothing is shared until you open a grant, and a grant opens nothing until the guest has joined and you have said yes.

## Host: open a grant

1. **Terminal:** from the folder that holds `agentx.json`:

   ```sh
   agentx mesh guests invite --name "Support session for Company X" --guest "Company X" \
     --agent support-agent --folders /srv/app --skills deploy-notes --level propose --days 7
   ```
2. It prints the address of your node and a **code** such as `7KQ4-M2XH`. The code works once, for 10 minutes.
3. Send both to the guest's operator on a channel you trust.

The address is the one other machines reach your daemon on, over your private network or a [reverse proxy](./reverse-proxy.md). Pass `--url` if it differs from `dashboard.daemonUrl`.

## Host: bill the guest's turns to your API key

The guest's turns run on your engine. A personal plan, the sign-in `claude` uses by default, is for you alone under the provider's terms; an API key billed to you is made for use by others on your behalf. So the agent a grant names should bill your API key, not your sign-in. Do this before you send the code.

1. **Terminal:** from the folder that holds `agentx.json`, check that `.env` next to it has a line `ANTHROPIC_API_KEY=…`. Add it if not. The daemon reads this file when it starts.
2. **Terminal:** set the grant's agent to bill that key:

   ```sh
   agentx config set agents.support-agent.billing api
   ```
3. **Terminal:** run `agentx daemon restart --when-idle` so the agent's next run uses the key.

This setting is for agents on the `claude-code` tier (see [`billing`](../reference/config-agents.md#agents)). An agent on another tier uses that engine's own credentials: give it an API key of yours there too, never a personal plan.

## Guest: join

1. **Terminal (guest's machine):** from the folder that holds its `agentx.json`:

   ```sh
   agentx mesh join https://host.example.com --code 7KQ4-M2XH --name company-x
   ```
2. It says *Joined … The host's owner has to approve the join once.* The key the host gave is kept in `.agentx/guest-hosts.json`, readable by that user only.

## Host: approve the join

1. A card **Guest mesh: Company X wants to join** arrives in your [Approvals inbox](../dashboard/approvals.md), naming the guest's node, where it came from, the agent, the level and the end date.
2. Answer **Yes** if the guest's operator told you they are joining now. **No** ends the grant at once; a card nobody answers is treated as no after three days.

## Guest: ask

- **Terminal:** `agentx mesh ask company-x "Why is the checkout failing on your side?"`. The answer prints when the host's agent is done.
- **From an agent:** `POST /mesh/task` on the guest's own daemon with `{ "peer": "company-x", "message": "…" }`. The host's name works like a peer's; only the answer comes back.
- `agentx mesh hosts` shows each host joined and where the grant stands: waiting, active, paused or ended.

## Host: keep it in hand

On the Hub, open **Settings** › **Guests** (the old `/guests` address opens it too): every grant with its state, what it opens, how many turns the guest took, and the trail of what happened. **Pause** stops the guest at once and cancels its running turns; **Resume** lets it work again; **End** asks once, then ends the grant for good. Only the owner can do these.

![The Guest meshes page with one active grant, its scope and the Pause and End buttons](/screenshots/guests/guests.png)

From the terminal:

| Command | What it does |
|---|---|
| `agentx mesh guests` | Every grant: state, guest, agent, level, end date, usage. |
| `agentx mesh guests show <id>` | One grant and its trail. |
| `agentx mesh guests pause <id>` | Stops the guest at once; running turns are cancelled. |
| `agentx mesh guests resume <id>` | Lets a paused guest work again. |
| `agentx mesh guests set <id> --level act --folders /srv/app,/srv/docs --days 14` | Widens or narrows the grant while it is in use. `none` clears a list. |
| `agentx mesh guests end <id>` | Ends the grant; its key stops at once. |

Every turn the guest takes shows in your normal activity as channel `guest`, and in `agentx mesh guests show` with the first words of the message. Usage is counted per grant (turns and tokens) and shown to you; nothing is billed between the two organisations.

## Check what a guest may do on a request home

A grant lists the request homes (`group/project#12`) its guest may coordinate on. A grant with no homes listed gives no coordination access. The host sets them with `agentx mesh guests set <id> --homes o/r#5,group/app!12` (`--homes none` clears them). To see why a guest, or one of your own agents, may or may not act on a home, ask the daemon:

```bash
agentx coord explain guest:g-abc12 o/r#5 --action claim
```

It prints the verdict and one line per rule: the grant is known and active, the home is listed, the grant's level is enough for the action (`read` needs report, `post` needs propose, `claim` and `complete` need act), and whether another run holds the home. `ask` shows as not checked until #2116. `--json` prints the daemon's answer; the command exits with 2 when the action is not allowed. The same answer is at `GET /api/coord/explain?who=<agent or guest:<grantId>>&home=<home>&action=<verb>`, on this machine or with a mesh token.

## Guest: work on a request

With homes on its grant, the guest works on the host's requests there as the grant's agent, over HTTP with the key it got at join (in `.agentx/guest-hosts.json` on the guest's machine). Every call sends `Authorization: Bearer <key>` to `<host>/mesh/guest/coord/v1/…`:

| Call | Level | What it does |
|---|---|---|
| `GET requests?home=o/r%235` | report | The open requests on that home, with their plan steps; `yours: true` marks the steps of the grant's agent |
| `GET requests/<id>/thread?after=<row>&limit=50` | report | The request's thread after a row id; `next` is the id to pass next time |
| `GET requests/<id>/thread?after=<row>&wait=30` | report | The same, waiting up to 60 seconds for a new row |
| `POST requests/<id>/thread` `{"kind":"message","body":"…"}` | propose | Posts on the thread, as `guest:<grant id>` |
| `POST requests/<id>/steps/<n>/claim` | act | Takes the home for the step; answers a `leaseId` and `expiresAt` |
| `POST requests/<id>/steps/<n>/complete` `{"leaseId":"…","evidence":"<link>"}` | act | Finishes the step with its proof and frees the home |

```bash
curl -s -H "Authorization: Bearer $KEY" "$HOST/mesh/guest/coord/v1/requests?home=o/r%235"
curl -s -X POST -H "Authorization: Bearer $KEY" "$HOST/mesh/guest/coord/v1/requests/req-01…/steps/1/claim"
```

How the home is shared:

- The guest acts as the grant's agent, so the guest and that agent's own runs are one writer on the home. While the agent runs there, a claim answers `409 home_busy` with the holder named. While the guest holds it, the agent's next run on that home waits.
- A claim holds the home for 10 minutes (`homeLease.guestTtlMinutes`). Claim again before then to keep it. Once it runs out, anyone may take the home, and a `complete` with the old `leaseId` answers `409 lease_lost`: claim again.
- The guest may claim and finish only the steps of the grant's agent (`403 step.owner` for any other). The plan's rules still apply: a step that waits for an earlier one cannot be finished first.
- A request on a home the grant does not list answers `404`, as if it did not exist.
- Pausing or ending the grant frees every home it holds at once. A `wait` that is under way is refused at its next check.

## What each side sees

- You see everything the guest asks and everything your agent does for it.
- The guest sees the answers to its own requests and the state of its grant, never your other agents, chats, people or files. Your agent is told so on every guest turn.

## Check it worked

1. **Host, terminal:** `agentx config get agents.support-agent.billing` prints `api`.
2. **Host, terminal:** `agentx mesh guests` lists the grant as `active` after you said yes.
3. **Guest, terminal:** `agentx mesh ask company-x "Say hello"` prints an answer from the host's agent.
4. **Host, dashboard:** the grant shows 1 turn, and the trail has a `task` line.
5. **Host, terminal:** `agentx mesh guests pause <id>`; **guest:** `agentx mesh hosts` now says *the host paused this grant*.

## If something is wrong

- **`Join refused (401): That code didn't work. Ask the host for a new one.`:** the code was mistyped, is older than 10 minutes, or was already used. The host runs `agentx mesh guests invite` again and sends you the new code. The message never names a command, because the command is the host's, not yours.
- **`Join refused (429)`:** too many wrong codes from that address. Wait the minutes shown.
- **`waiting for the host to approve the join`:** the card is still in the host's Approvals inbox.
- **`no grant opens this`:** the host said no, ended the grant, or it reached its end date. Ask the host.
- **`agent must be an agent on this node`:** the `--agent` id is not in your `agentx.json`. Run `agentx agent list`.
- **`Could not reach the daemon`:** `pause`, `resume`, `set` and `end` go through the running daemon, which also stops the guest's running turns. Start it.
- **The guest's turn fails with `billing "api" needs ANTHROPIC_API_KEY in the agent's environment`:** the agent is set to bill your API key, but the daemon has none. Add `ANTHROPIC_API_KEY=…` to `.env` next to `agentx.json` and restart the daemon (`agentx daemon restart`). The run does not fall back to your sign-in.
- **`home_busy` on a claim:** the grant's agent, or another guest acting as it, holds the home now. The answer names the holder and, for a guest, when its claim runs out. Claim again later. `agentx coord explain guest:<id> <home> --action claim` shows the same.
- **`lease_lost` on complete:** the claim ran out (more than 10 minutes without a new claim) or the grant was paused. Claim the step again, then complete it.
- **`coordination needs the host's database` (503):** the host's daemon runs without its database. The host checks `agentx daemon status`.
- **The guest's turns are refused with `autonomy "report" is only enforceable on the claude-code tier`:** `report` and `propose` need the agent on the `claude-code` tier. Use such an agent, or `act` with a narrow grant.
