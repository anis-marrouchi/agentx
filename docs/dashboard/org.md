# Org: who reports to whom, and what each agent is doing

Your org chart lists who reports to whom: you and other people, and your agents. The [Hub](./hub.md)'s **Org** page draws it from the top down, with what each agent is doing now. Select **Org** in the Hub's nav to open it; [See the org chart](./hub.md#see-the-org-chart) explains each part.

![The Hub's Org page: the owner at the top, the assistant under them, then a writer and a project manager, with a support lead and an engineer under the project manager](/screenshots/wall/org.png)

The Hub only shows the chart. Changing the chart and pausing an agent are done on the org chart page at `/org`, kept as a tool page for these forms. Open it from the Hub's **Open the org chart** link. When an agent creates another agent, the new one does not start on its own. It waits in [Approvals](./approvals.md) until you say yes.

On desktop, the chart stays within the space between the navigation and the Assistant drawer. Scroll the chart sideways to see members beyond the visible area.

## Edit the org chart

On `/org`, you, the owner, decide who is in the chart, the role each one holds, each agent's working hours, and who reports to whom, people included. Each change is checked, saved to `agentx.json` (with a backup copy of the old file next to it), and used at once, with no restart. Anyone else sees the chart only: there is no **Edit org** button for them, and the dashboard refuses their changes. The same editor is open in **Settings → Business** on the Hub, so a change made in either place shows in both. There, the chart sits above the editor as a short tree: each member under their boss, with their role and their other lines.

1. **Browser:** open `/org`, or select **Open the org chart** on the Hub's **Agents** or **Org** page.
2. Select **Edit org** above the chart. The edit panel opens. To open `/org` with the panel already open, go to `/org#edit`.
3. To add someone, under **Add a member**, pick an agent or a person from the list. People come from the [People](./people.md) page.
4. Type a role, for example `Engineer`, or pick one from the suggestions. A role you type for the first time is created. Agents need a role; for people it is optional.
5. Select **Add**. The line at the top of the panel says what changed, ending with **Saved.** The new member gets a card in the chart at once, with their role. A person with no line yet sits at the top until you link them.
6. To link two members, under **Relations**, pick the member, the kind of relation, and the target.
7. Select **Add relation**. A box at the top of the panel says, in one line, what will change. Nothing is saved yet.
8. Read the line, then select **Save the move** to save it, or **Cancel** to leave the chart as it is. The **Escape** key also cancels.
   To make a new agent who reports to a member, select **Add agent here** next to that member; see [Add an agent under someone](./hub.md#add-an-agent-under-someone-in-the-org-chart).
9. To change a role, type the new one next to the member and select **Save role**. A role is saved at once, without the confirm box.
10. To take out a member or a line, select **Remove** next to it, then **Save the move** in the box. Removing a member removes their lines too, and the box names anyone who then reports to no one.
11. Select **Done editing** to close the panel. A change still waiting for **Save the move** is dropped.

To give a member a new boss, add a **Reports to** line to the new one. You don't need to remove the old line first. The box says what changes, for example: "Helper will report to Planner, not Reviewer. When Helper is stuck, it asks Planner first." If the new line is refused, the old line is put back and the message ends with **Nothing was changed.**

![Edit org on /org: the confirm box says what the move changes, with Save the move and Cancel, above the members and their roles, in the isolated demo](/screenshots/org/edit.png)

*Scripted demo data; your team's names will differ.*

On a phone, each field takes the full width, and the confirm box sits at the top of the panel with its buttons under the sentence.

![Edit org on a phone, in the isolated demo](/screenshots/org/edit-phone.png)

### Set an agent's working hours

Working hours say when an agent is on the clock: a start time, an end time, and the days of the week it works. The business features use them for the start and end of an agent's day. People have no working hours here.

1. **Browser:** open `/org` and select **Edit org**, or open **Settings → Business** on the Hub.
2. Under **Members**, find the agent. **Working hours of** followed by its name shows the hours it has now.
3. Change **Start** or **End**, for example `08:30` and `16:30`.
4. Tick the days the agent works, and untick the others.
5. Select **Save hours**. The line at the top of the panel says what was saved, for example **CX works Monday to Thursday, 08:30 to 16:30. Saved.** The hours are saved at once, without the confirm box.

To go back to the usual hours, empty **Start** or **End**, or untick every day, then select **Save hours**. An empty start becomes 09:00, an empty end 17:00, and no day ticked becomes Monday to Friday. A lunch break set from the terminal (`lunch` in `agentx.json`) is kept.

![Edit org: an agent's working hours with Start, End, the days of the week and Save hours, after a save, in the isolated demo](/screenshots/org/edit-hours.png)

![The same working hours on a phone, in the isolated demo](/screenshots/org/edit-hours-phone.png)

*Scripted demo data; your team's names will differ.*

A change that would break the chart is refused before anything is saved, with a sentence saying why, for example: "Helper cannot report to Planner: Planner already reports up to Helper." The kinds of relation and their rules are in [People and kinds of relation](#people-and-kinds-of-relation). What you set is kept under `business` in `agentx.json`; see the [configuration reference](../reference/config-operations.md#business).

## Draw your org chart

The chart comes from `business.orgChart` in `agentx.json`. Until you fill it in, every agent is listed under **Not in the org chart**. The easiest way to fill it in is [Edit org](#edit-the-org-chart) on `/org`. The steps below do the same for agents from the terminal.

1. **Terminal:** in the folder with `agentx.json`, give each agent a role, and a boss for every agent but the top one. `assistant`, `pm` and `dev` are examples; use your agents' IDs:

   ```sh
   agentx business orgchart add assistant --role "Chief of staff"
   agentx business orgchart add pm --role "Project manager" --reports-to assistant
   agentx business orgchart add dev --role Engineer --reports-to pm
   ```

2. **Browser:** open the dashboard. On the Hub, select **Org** in the nav (under **More** on a phone). With the simple layout, the default on a new install, Org is not in the menus: turn **Org page** on in [Settings › Layout](./settings.md#layout), or open `/hub#page=org`, which always works. In the simple shell, **Org** is under **More** and opens in the centre, at `/hub#page=home&pane=org`, with the same three views, the Show switch and the counts.

The role shows under the agent's name. On the `/org` page, the line under it is the first sentence of the role's first responsibility in `business.roles`, or else of the agent's instructions. An org chart needs nothing else: `business.enabled` can stay off.

## People and kinds of relation

A link between two members of the chart is a **relation**. A member is written `agent:<id>` for an agent in the org chart, or `person:<id>` for a person in `people`. There are three kinds:

| Kind | What it means | Rule |
|---|---|---|
| `reports-to` | The line manager. | One per member, and no loops. When an agent is stuck, the problem goes up this line between agents, and stops before a person. |
| `dotted-line` | A second manager for one topic or project. | As many as you like. Never used to pass a problem up. |
| `acts-for` | The agent works on behalf of this person. | From an agent to a person only. |

The `--reports-to` of `agentx business orgchart add` is a `reports-to` relation, so charts you already have keep working.

1. **Terminal:** check the person is in `people` with `agentx people list`. `sam` and `kim` are examples; use your own IDs.
2. **Terminal:** make a person the boss of your top agent:

   ```sh
   agentx business relation add agent:assistant reports-to person:sam
   ```

3. **Terminal:** add a second manager, or say whom an agent works for:

   ```sh
   agentx business relation add agent:dev dotted-line person:kim
   agentx business relation add agent:assistant acts-for person:sam
   ```

   A relation that names someone unknown, or breaks a rule above, is refused and nothing is saved.

4. **Terminal:** list every relation with `agentx business relation list`, and remove one with `agentx business relation remove <from> <type> <to>`.
5. **Terminal:** run `agentx daemon restart` if the business layer is on, so it reads the new chart.
6. **Browser:** on the Hub, select **Org**, then **Refresh**. A person sits in the chart with the agents that report to them under them. A **dotted-line** shows as **dotted line to** *name* on the card, and as a dashed arrow with **Show dotted lines**. An **acts-for** shows as **acts for** *name* on the agent's card.
7. **Browser:** on the `/org` page, a person's card has a **Person** tag, a round shape with a coloured left edge, and no Pause button. An agent's card has an **Agent** tag. A legend above the chart shows both; the agents that report to that person sit under it. Under an agent's job, its card lists **Dotted line to …** and **Acts for …**.

Only your own people get a card: a person whose role in `people` is `owner` or `member`. A `client` or `guest`, someone from another organisation or a supplier, never gets a card, even when a relation names them. The relation shows as a line on the other card instead, for example **works with Zahra (guest)**, with no arrow.

The relations are saved under `business.relations` in `agentx.json`; see the [configuration reference](../reference/config-operations.md#business).

## Group members into a department

A **department** puts members of the chart in one named group with a head, for example an Engineering team. You can have several, each headed by a person or an agent. It changes no reporting line and passes no problem up. Each member is in one department at most.

1. **Terminal:** open `agentx.json` and add the department under `business.departments`. Members and the head are written like relations. `engineering`, `pm-agent` and `saber` are examples; use your own IDs:

   ```json
   "departments": {
     "engineering": { "name": "Engineering", "head": "person:anis", "members": ["agent:pm-agent", "agent:devops-agent", "person:saber"] }
   }
   ```

2. **Browser:** on the Hub, select **Org**, then **Refresh**. The page opens on **Departments**: one dashed box per department with its name, the head's card on top marked **Head**, and the members' cards in a grid under it. Everyone in no department is in a last box, **Not in a department**. On a phone the boxes stack. The `/org` page opens the same way.
3. **Browser:** select **Chart** for the reporting chart. There the department's members sit side by side in one dashed band, titled **Engineering · head** *name*, and each card has an **Engineering** chip. On the `/org` page the members sit in one dashed box under their boss.

### A member who works in several departments

Each member has one home department: the one that lists them in `members`, or the one they head. To show that they also work in another department, add them to that department's `alsoMembers`. `devops-agent` is an example:

```json
"departments": {
  "engineering": { "name": "Engineering", "head": "person:anis", "members": ["agent:pm-agent", "agent:devops-agent"] },
  "sales": { "name": "Sales", "members": ["agent:sales-agent"], "alsoMembers": ["agent:devops-agent"] }
}
```

In the **Departments** view the Sales box ends with **Also works here**: an outlined card for each also-member, with a **Home: Engineering** chip. The **Chart** view and its bands only use the home department, so nobody is drawn twice. An also-member who has no home, or whose home is that same department, shows as **Problem in the org chart**.

A department that names someone unknown, a member in two departments, or a client or guest as head or member, shows above the chart as **Problem in the org chart**, for example "Department Engineering cannot list Zahra: Zahra is a guest, and only owners and members of the organisation can be in a department". The daemon still starts.

When you remove a member in **Edit org**, they also leave every department. If they were its head, the department stays without one. An edit that would leave a department naming someone unknown is refused with the same sentence.

## Show agents on other nodes

An agent that runs on another AgentX node of your mesh can sit in your chart too. Write it `agent:<node>/<id>`, where `<node>` is the peer's `name` in `mesh.peers` of this machine's `agentx.json`. It is shown on the chart, but this node never sends it work: a problem passed up `reports-to` stops before it, as it stops before a person. It is not counted among this node's agents.

1. **Terminal:** check the peer's name with `agentx mesh list`, or read `mesh.peers` in `agentx.json`. `clawd-server` and `seif` are examples; use your own names.
2. **Terminal:** place the agent with a relation, or name it in a department:

   ```sh
   agentx business relation add agent:clawd-server/seif reports-to person:anis
   ```

   ```json
   "departments": {
     "engineering": { "name": "Engineering", "head": "person:anis", "members": ["agent:pm-agent", "agent:clawd-server/seif"] }
   }
   ```

   A node that is not in `mesh.peers` is refused, and nothing is saved. Whether that node hosts the agent is not checked here: that check needs the network, and the chart shows it instead (step 4).
3. **Terminal:** run `agentx daemon restart` if the business layer is on.
4. **Browser:** on the Hub, select **Org**, then **Refresh**. The agent has a dashed card with a chip naming its node:
   - **on clawd-server**: the node answers and lists the agent.
   - **down: clawd-server**: the node does not answer now. The card is grey, with the name the node gave last.
   - **not seen: clawd-server**: the node has not listed this agent since the daemon started. The card is grey. Check the agent's ID on that node.

   The card has no status dot and no Pause button, and selecting it opens nothing: that node runs the agent. The counts beside the chart give **Other nodes** apart from **Agents**.
5. **Browser:** under the chart, **On other nodes, not placed yet** lists every agent your peers host that the chart does not place yet, by node. On `/org` the same list gives each one's `agent:<node>/<id>` to copy.

## Show only people or only agents

Next to the views, **Show** picks who is on the **Chart** and **Departments** views: **Everyone** (the default), **People** or **Agents**. Agents on other nodes count as agents. The **Projects** view has no switch.

1. **Browser:** on the Hub, select **Org**, then **People** next to **Show**. Only the people's cards stay. A person whose boss is an agent now sits under the nearest person above that agent, or at the top when there is none, so the chart keeps its shape with no gaps.
2. **Browser:** select **Departments**. Each box shows how many of its members are on screen, for example **1 of 4**. A head the switch hides is a line of text, **Head: COO (agent)**, in place of a card. A box with nobody left on screen says **No people here** (or **No agents here**).
3. **Browser:** the counts under the chart still count the whole org, whatever **Show** is set to.
4. **Browser:** the address keeps the choice, so you can bookmark it: `who=people` or `who=agents` in the Hub's address, `?who=people` or `?who=agents` on `/org`. **Everyone** leaves it out.

## See who runs each project

The **Projects** view shows each project with the people and agents on it: who manages it at the top, and the team under them. It sits next to the other views: pick **Departments** (shown when you have departments), **Chart** or **Projects** at the top of the Org page.

Each project can have three kinds of member:

- **PM**: the agent that manages the project. This is the `pm` you already set; it still decides which agent gets the project's work.
- **Lead**: optional, the person who leads the project, written `person:<id>`.
- **Team**: optional, everyone else who works on it, people or agents. One member can be on several projects.

![The Projects view on the Org page](/screenshots/org/projects-desktop.png)

1. **Terminal:** give a project a name, a lead and a team. `globex/site`, `pm-globex`, `dev-globex`, `sam` and `kim` are examples; use your own IDs:

   ```sh
   agentx business project add globex/site --pm pm-globex --name "Globex website" --lead person:sam --team dev-globex,person:kim
   ```

2. **Terminal:** to add or remove one team member later, run `agentx business project team add globex/site person:lee` or `agentx business project team remove globex/site person:lee`.
3. **Browser:** or, in **Settings**, open **Business**, then **Projects**. Click **Edit** on the project, fill in **Name**, **Lead** and **Team**, then click **Save project**. A blank field keeps what is saved. To remove a name, lead or team, tick its **Clear** box before you save.
4. **Browser:** on the Hub, select **Org**, then **Projects**. Each project is a dashed box with its client and name on top, the **Lead** and **PM** cards under them, then the team. On the `/org` page, click **Projects** next to **Chart**. The address ends with `?view=projects`, so you can bookmark it.

Members who are on no project are listed at the end under **Not in a project**. A project with only a PM still shows, with **No team yet.** On a phone the boxes sit one under the other.

![The Projects view on a phone](/screenshots/org/projects-phone.png)

The same fields in `agentx.json`, under `business.projects`:

```json
"projects": [
  { "id": "globex/site", "pm": "pm-globex", "name": "Globex website", "lead": "person:sam", "team": ["agent:dev-globex", "person:kim"] }
]
```

A team member or lead that is not in `business.orgChart` or `people` shows above the page as **Problem in the org chart** and gets no card. The daemon still starts. The command and the Settings form refuse it before saving.

## What each card shows on the `/org` page

| Status | What it means |
|---|---|
| **Idle** | The agent is loaded and runs nothing now. |
| **Working** | It is running a task (**Working on 2** when it runs more than one). |
| **Paused by the owner** | You paused it. It starts nothing until you resume it. |
| **Waits for your approval (created by …)** | Another agent created it. It starts nothing until you say yes in Approvals. |
| **Status unknown** | The daemon did not answer, so the page cannot tell working from idle. |

Each card has **Activity** (the agent's history), **Agent page**, and **Pause** or **Resume**. The page refreshes every 15 seconds.

## Pause or resume an agent

1. **Browser:** on the agent's card, click **Pause**. The card says **Paused by the owner**.
2. To start it again, click **Resume**.

From the terminal: `agentx agent pause <id>` and `agentx agent resume <id>`.

A paused agent refuses every new message, schedule and task, with a line saying it is paused. A run that had already started finishes. Pausing and resuming apply at once, with no restart.

## Approve an agent that another agent created

An agent that runs `agentx agent add`, `agentx team add` or `agentx team import` from its own terminal creates agents that wait for you:

1. You get an item in [Approvals](./approvals.md): **New agent "…", created by …**, with its workspace and its instructions.
2. Click **Yes** to let it run, or **No** to remove it, and the schedules that came with it, from `agentx.json`. Its folder is kept.
3. If it was added while the daemon was running, run `agentx daemon restart` after your yes, so the daemon loads it.

From the terminal: `agentx approvals approve agent:<id>` or `agentx approvals reject agent:<id>`. Only you can decide: an agent that runs these commands, or `agentx agent pause` and `resume`, is refused.

This is a guard, not a lock. An agent that edits `agentx.json` by hand is not caught by it. To keep agents from changing the configuration at all, limit what their tools may write; see [SECURITY.md](https://github.com/anis-marrouchi/agentx/blob/main/SECURITY.md).

## Change the org chart by chat

You can also ask an agent in chat, for example "CX reports to Sales now" or "add a support agent under CX". The agent does not change the chart itself: it sends the change to your [Approvals](./approvals.md) inbox as one card, and AgentX applies it when you say yes.

1. **Chat:** write the change to any agent, in your own words. Only you can ask this: a message from someone else, a schedule or another agent is answered with "Only the owner can change the org chart."
2. The agent reads the chart, matches the names you used to its members, and checks the change. If the change would break the chart, the agent tells you why in one sentence, for example "Lead cannot report to CX: CX already reports up to Lead." No card is made and nothing changes.
3. Otherwise the agent says the change is waiting for your yes. **Browser:** open **Waiting on you** on the Hub, or the Approvals page. The card is called **Change the org chart** (or **Add … to the org chart** for a new agent), and its question says what will change, for example "CX will report to Sales, not Lead. … Apply?" A new agent's card also names its role and its folder.
4. Select **Yes** to apply it, or **No** to drop it. If nobody answers before the card expires, nothing changes.
5. Within a minute of your yes, AgentX applies every change on the card together, or none of them, saves `agentx.json` with a backup, and the chart uses it at once. The agent tells you it is done. A new agent starts after the next `agentx daemon restart`.

One card holds up to five changes. If the chart changed between the card and your yes, AgentX checks the changes again first. If one no longer holds, nothing is saved and the agent tells you why.

## Check it worked

1. **Browser:** on the Hub, select **Org**. Each member of `business.orgChart` or `business.orgPeople`, and each owner or member a relation names, is a card one row under its boss, joined to it by a solid line. On `/org`, each agent is a card under its boss.
2. Click **Pause** on a card. It says **Paused by the owner**, and a message to that agent is answered with "is paused by the owner".
3. Click **Resume**. The card says **Idle** again.
4. Select **Projects**. Each project in `business.projects` is a box with its PM card, and its lead and team when you set them.
5. As the owner, select **Edit org**, then add a **Reports to** line from an agent to a new boss. The box says it will report to the new boss, not the old one. Select **Cancel**: the line at the top says **Cancelled. Nothing changed.** and the chart is as it was. Do it again and select **Save the move**: the line ends with **Saved.** and the card moves under its new boss.
6. Next to **Show**, select **People**, then **Agents**. Each time only that kind of card stays, and the address ends with `who=people` or `who=agents`. Select **Everyone** to see the whole org again.
7. As the owner, in **Edit org**, change an agent's **End** time and select **Save hours**. The line at the top ends with **Saved.**, and after a reload of the page the new time is still there. In `agentx.json`, `business.orgChart.<agent>.schedule` has the new time, and a backup copy (`agentx.json.bak.…`) sits next to the file.
8. **Chat:** ask an agent to put one agent under another. A card **Change the org chart** appears in **Waiting on you**, and `agentx.json` is unchanged. Select **Yes**. Within a minute the agent says it is done, and the Org page shows the agent under its new boss.
9. **Browser:** on the Hub, open **Settings → Business**. Above the editor, the chart shows as a tree with each member under their boss.

## If something is wrong

- **The Hub's Org page says "Something in the org chart does not hold":** a link names someone who is not in `people` or `business.orgChart`, a member has two bosses, or the bosses loop. The message names the member. Fix it in `agentx.json`.
- **Every agent is under "Not in the org chart":** `business.orgChart` is empty. Run `agentx business orgchart add` for each agent (see above).
- **An agent sits at the top although it has a boss:** its boss is not an agent or person here, or the two report to each other. Check with `agentx business relation list`.
- **A yellow box above the chart says "Problem in the org relations":** a relation names someone who is not in `people` or `business.orgChart`, or breaks a rule. `agentx business relation list` shows the same problem; fix it with `remove`. With the business layer on, the daemon starts without it until it is fixed, and its log says `[business] initialization failed:` with the same problem.
- **A person's agents do not escalate to them:** that is by design. A problem goes up `reports-to` only between agents, and stops before a person.
- **`… but "<node>" is not a peer in mesh.peers`:** an `agent:<node>/<id>` names a node this machine does not know. Use the peer's `name` exactly as `mesh.peers` writes it, or add the peer first. If you removed or renamed that peer, the daemon still starts: it leaves out each line that names the node, and its log says so (`Org relation … left out`). Fix the line or add the peer back.
- **An agent on another node stays grey:** its node does not answer, or does not list that ID. Check the node with `agentx mesh list`, and the agent's ID on that node.
- **An agent reports to an agent on another node, and its problems go nowhere:** that is by design for now. Escalation stops before an agent on another node.
- **A project's team is empty although you set one:** the members are not in `business.orgChart` or `people`. The line **Problem in the org chart** names the first one. Fix the ID, or add the member first.
- **The lead shows as a problem "a lead is a person":** `lead` takes a person, `person:<id>`. The agent that manages the project goes in `pm`.
- **Every card says "Status unknown":** the daemon is not running, or the dashboard cannot reach it. Run `agentx daemon status`.
- **`agentx business orgchart add` ran, but saving any setting now fails with `business.mainChannel: Required`:** you turned `business.enabled` on. The business layer needs a chat to post to; set `business.mainChannel`, or turn it off again.
- **A new agent still does nothing after your yes:** it was added while the daemon was running. Run `agentx daemon restart`.
- **No Edit org button on `/org`:** you opened the dashboard without the owner's key. On the dashboard's own computer, open it at `127.0.0.1`; from another machine, sign in with the dashboard key (`dashboard.token`).
- **Someone is missing from the chart or a department:** check **Show** next to the views. **People** or **Agents** hides the other kind; select **Everyone**. A link with `who=` in it opens with that setting.
- **A line or a removal is not saved:** select **Save the move** in the box at the top of the edit panel. **Cancel**, the **Escape** key, or **Done editing** drops the change.
- **"The end time (…) must be after the start time (…)":** an agent's working day must end after it starts, on the same day. Change **Start** or **End** and select **Save hours** again. Nothing was saved.
- **"… is not a time":** type the time as hours and minutes, for example `09:00`. Nothing was saved.
- **No working hours next to a member:** that member is a person. Only agents have working hours.
- **A person is missing from the Member list in Edit org:** add them on the [People](./people.md) page first, then reload `/org`.
- **"Only the owner can pause an agent":** the command ran inside an agent's terminal. Run it from your own terminal, or use the Org page.
- **The agent says "Only the owner can change the org chart.":** the message did not come from you as the owner. On a chat app, your account must be in `requests.from`, or listed in `people` with the role `owner`. A schedule, another agent or a forwarded task cannot propose changes.
- **You said yes, and the chart did not change:** the change no longer held when AgentX applied it, because the chart changed in between. The agent's reply says why; ask again. If the agent said nothing, check that the daemon is running (`agentx daemon status`): the change is applied by the daemon within a minute of your yes.
- **The agent used the wrong member:** say No on the card, then ask again with the name exactly as the Org page shows it.
