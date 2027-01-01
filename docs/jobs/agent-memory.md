# Review what your agents learn

Agents get better over time because AgentX lets them remember. There are three kinds of memory, and each has a place where you stay in control:

- **Facts:** after every reply, AgentX notes useful facts from the conversation ("deploys happen on Tuesdays") and reminds the agent of them later. Each fact has a level (minor, normal or major) that decides [what is kept and who is reminded of it](#13-see-and-change-how-much-a-fact-matters).
- **Memories:** notes an agent writes for itself on purpose, such as a rule you gave it.
- **Lessons:** every night, AgentX suggests which memories are worth sharing with *all* agents, as articles in the shared wiki (a knowledge base every agent reads).

This page shows how to review each one. Everything here happens in a **terminal** on the machine that runs AgentX, in the folder that holds `agentx.json`.

## What AgentX never keeps

- **Passwords, tokens and keys.** If a conversation contains one, it isn't saved as a fact, even when someone asks.
- **Facts from public channels without your approval.** Anyone can write to a public web chat, so facts from there wait for you before any agent sees them. Facts from your own tools, your team's chats, GitLab and GitHub are used straight away.

## One rule for facts: check it or say it's unverified

Every agent follows the same rule before it tells you something as a fact, or acts on it:

- **Fresh and checked:** it uses the fact.
- **Out of date:** it checks the fact again at the source, such as the service's website, its API (the address programs use to talk to it) or a command, and records what it found.
- **Can't be checked:** it tells you the fact is unverified and asks you. It never states it as true.

### Which facts go out of date

AgentX sorts each fact by how quickly it can change:

- **Changes on its own:** a bill or a credit balance, an account (for example suspended, blocked or expired), an outage (something is down) and a deploy (which version is live). These are trusted for 2 days after they were last checked.
- **Lasting:** names, decisions, rules and places, such as "the deploy folder is /var/www/site". These don't expire.

When an agent is reminded of a fact that changes on its own and is more than 2 days old, the fact is marked `UNVERIFIED`, with a note telling the agent to check it or ask you.

### Where the checked facts are kept

The shared wiki (the knowledge base every agent reads) keeps a list of checked facts. Each one records:

- **what it says**, for example "vendor account · billing status: active";
- **where it was checked** (a website, a command, or "owner said");
- **when** it was checked, and **by whom** (an agent or a person);
- **how quickly it changes**, which sets how long it stays trusted.

An agent's own notes don't copy these facts. When a note says the same thing as a checked fact, the agent is shown the checked fact, with where and when it was checked, instead of the note.

### Summaries of long conversations

When a long conversation is restarted, the agent writes a short summary of it to carry on from. AgentX keeps the parts about the work in progress, and deletes them after 7 days. With the [nightly tidy](#12-tidy-an-agent-s-memory-each-night) on, decisions in the summary are saved as lasting facts first. Any claim in the summary about an outside service (a bill, an account, an outage or a deploy) is not kept as a fact. It's sent to you as a **fact proposal**, with where it came from, and it's marked `UNVERIFIED` when the conversation carries on.

### Your newest decisions come first

When an agent starts a fresh conversation, for example after a long one is restarted, it is also given the chat's recent messages and the summary above. Both can be hours old. An agent could read its own earlier reply ("this still needs your yes") and repeat it, after you had already changed the rule.

So a fresh conversation now starts with your newest decisions, ahead of the old messages and the summary:

- AgentX takes the wiki pages of type **decision** updated in the last 7 days, newest first, at most 6. If you turn on approvals (see below), it takes only the pages you have approved.
- From each page it takes the rule. When the page has later **Update** sections, the newest update comes first and the original rule is marked as older.
- The block says that these decisions win where the old messages or the summary say something else.
- The old messages carry a line saying that what they report (merged, live, approved, waiting) may be out of date, and must be checked before it is repeated.

To change what agents follow, record the decision on a wiki decision page. A decision told to one agent in one chat does not reach the others until it is on that page.

#### Approve each decision page (optional)

Because these pages win over everything else, you can make AgentX use only the decision pages you have approved. Agents, the nightly wiki update (called **absorb**, which turns chat messages into wiki pages) and copies from other machines can all write decision pages. Without approvals, a page written from a client's message could change what your agents follow.

Approvals are off by default: every recent decision page reaches new conversations. To turn them on, set this in `agentx.json` and restart the daemon:

```json
{ "wiki": { "decisionApprovals": { "required": true } } }
```

Once on, a decision page reaches new conversations only after you approve it. Approve the current pages first, or the block stays empty until you do.

Your approval covers the page's title and text as they are when you approve. If anyone changes the text afterwards, the page stops reaching new conversations until you approve it again. A change to the date alone does not need a new approval. The approval is kept under the page's file path, so renaming or moving the page also needs a new approval, even if its text is the same.

`agentx wiki decisions list` shows only the pages each agent can read, the same pages that reach its new conversations.

Run these commands from the AgentX folder (the one that holds `.agentx/wiki`), or add `--dir` with the path of the wiki. On the Mac that is `--dir ~/agentx/.agentx/wiki`. From any other folder the commands find no pages.

To approve a decision page:

1. **Terminal:** run `agentx wiki decisions list`. It shows each decision page updated in the last 7 days, with its agent and `approved`, `waiting for approval` or `changed since approval`.
2. **Terminal:** run `agentx wiki decisions show <agent> "<title>"` and read the page.
3. **Terminal:** run `agentx wiki decisions approve <agent> "<title>"`. It prints `✓ … approved`.

To take back an approval, run `agentx wiki decisions revoke <agent> "<title>"`.

Approve from your own terminal. The commands refuse to run inside an agent's work, so an agent cannot approve its own page.

#### Send each run the rules that fit it (optional)

If you keep your standing rules as one table on a wiki page, with the columns **Rule**, **Scope** and **Applies to**, AgentX can send each run only the rows that fit it. Off by default. To turn it on, set this in `agentx.json` and restart the daemon:

```json
{ "rules": { "enabled": true, "registryAgent": "ops-agent", "registryPage": "decisions/rules-registry.md" } }
```

- **`registryAgent`** is the id of the agent whose wiki holds the page. It has no default: until you set it, no rules are sent.
- **Scope** lists one or more terms, separated by `;`: `fleet`, `team`, `mesh:<machine name>`, `agent:<id>`, `project:<name>`, `run:workflow`, `run:schedule`, `run:daily` or `run:weekly`. A comma is an error, and the row is reported as not read.
- **Applies to** names the agents the row is for. Empty means every agent.
- A row reaches a run when one Scope term fits the run. Which terms count depends on Applies to:
  - **Empty:** every term counts, for every agent.
  - **Names the run's agent:** every term counts, and a `project:` term fits every run of that agent, whatever project the run is in.
  - **Names other agents of this machine only:** the row reaches none of this agent's runs.
  - **Filled, but names no agent of this machine** (for example "everyone", or a person or agent on another machine): only `fleet`, `mesh:` and `agent:` terms count; `project:` and `run:` terms are ignored. So `run:daily` with Applies to "everyone" reaches no run; leave Applies to empty instead.
- `run:daily` and `run:weekly` read the schedule of a scheduled job, or of the workflow the run belongs to. `team` fits no run yet.
- The rules page then leaves the newest-decisions block, so it is not sent twice. With approvals on, an unapproved rules page sends nothing.

### What the wiki block lists at the start

A fresh conversation starts with a short wiki block: what the wiki is, the command to ask it (`wiki query`), the command to find a page by words (`wiki search`), and the rule for checked facts. It lists how many pages of each type the wiki holds, not their titles. A full list of titles cost some agents 2,000 to 5,000 tokens at every start.

To list every title again, set this in `agentx.json` and restart the daemon:

```json
{ "wiki": { "startCatalog": "titles" } }
```

Do this if, in the week after the change, owners reopen more work or find more checks that do not match (`owner_reopened`, `owner_check_mismatch`). To compare start sizes before and after, run `pnpm exec tsx scripts/start-size.ts --path .agentx/db.sqlite` from the AgentX folder.

### When two facts disagree

A new value only replaces a checked fact when it was checked more recently, or when you confirm it. Otherwise the old value stays, and AgentX adds a question for you to `agentx wiki questions`. Earlier values are kept with the fact, so nothing is lost.

Only a person can confirm a fact, approve or reject a fact proposal, or answer or dismiss a disagreement. When an agent runs one of those commands, AgentX refuses it and the agent has to ask you. A fact recorded without a check time is shown as `UNCHECKED` in `agentx wiki facts list`, and agents see it as unverified until someone checks it.

Held facts and proposed lessons also appear in **Waiting on you** on the dashboard's Hub and in `agentx approvals list`, next to everything else waiting for you. See [Approvals](../dashboard/approvals.md).

## 1. Approve or reject facts from public channels

1. See which facts are waiting:
   ```sh
   agentx memory facts held
   ```
   Each one shows its agent, an ID, where it came from, and the fact itself.
2. Let one be used:
   ```sh
   agentx memory facts approve <id> --agent <agent>
   ```
   Or keep it out for good:
   ```sh
   agentx memory facts reject <id> --agent <agent>
   ```
3. For an overview of every agent's facts by source, run `agentx memory facts summary`.

## 2. Remove passwords stored before this protection

Older versions of AgentX could store a password or token as a fact. Those are no longer shown to agents, but they may still be on disk.

1. Count them:
   ```sh
   agentx memory facts scrub
   ```
2. Delete them:
   ```sh
   agentx memory facts scrub --apply
   ```

## 3. Check the facts proposed from summaries

Do this in a **terminal**.

1. See the claims waiting for you:
   ```sh
   agentx wiki facts proposals list
   ```
   Each one shows the claim, the agent that made it, and where it came from.
2. Check the claim yourself at its source, for example on the service's website.
3. If it's true, record it:
   ```sh
   agentx wiki facts proposals approve <id>
   ```
   If AgentX couldn't read the claim, or the value has changed, give the details, for example `--subject "vendor account" --attribute "billing status" --value "active" --source "vendor dashboard"`.
4. If it's wrong or you can't tell, drop it:
   ```sh
   agentx wiki facts proposals reject <id> --reason "account is active"
   ```

## 4. Answer a disagreement between facts

1. In a **terminal**, list the open questions:
   ```sh
   agentx wiki questions
   ```
   A disagreement reads like "the wiki says "active" (…), but an agent reports "past due" (…). Which is true?"
2. Check which value is true at the source.
3. Give the true value:
   ```sh
   agentx wiki answer <id> "active"
   ```
   Your answer replaces the fact, and the older value is kept with it.

`agentx wiki lint` also lists disagreements that are still open.

## 5. Record a fact you checked

Agents do this themselves after they check something. You can do it too, in a **terminal**:

1. Record the fact and where you checked it:
   ```sh
   agentx wiki facts set --subject "vendor account" --attribute "billing status" \
     --value "active" --source "vendor dashboard" --checked-at now --by operator
   ```
2. `--checked-at` says when you checked. Without it, a new value can't replace a different one that's already recorded.
3. If the wiki already holds a more recent value, or one a person confirmed, AgentX doesn't replace it and adds a question instead. To replace it anyway, because you know it's right, add `--confirm`.
4. See every checked fact, or only the ones past their time limit:
   ```sh
   agentx wiki facts list
   agentx wiki facts list --stale
   ```
   `agentx wiki facts show <id>` prints one fact with its earlier values.

## 6. Mark old unchecked facts as unverified (one time)

Facts saved before this version don't say where they came from. This one-time step marks those about bills, accounts, outages and deploys (for example "past due", "blocked", "down" or a credit balance) as unverified, so agents check them before using them.

1. In a **terminal**, see which facts would be marked:
   ```sh
   agentx memory facts flag-unsourced
   ```
2. Stop the daemon, so no agent saves a fact while the files are rewritten:
   ```sh
   agentx daemon stop
   ```
3. Mark them:
   ```sh
   agentx memory facts flag-unsourced --apply
   ```
   A copy of each changed file is saved first, in `.agentx/memory/_backup/`. Running it again changes nothing.
4. Start the daemon again:
   ```sh
   agentx daemon start --detach
   ```

## 7. Approve the lessons proposed for the shared wiki

Every night, `agentx wiki promote --commit` reads what agents have learned and suggests lessons for the shared wiki. Nothing is written to the wiki until you approve it.

1. See the suggestions:
   ```sh
   agentx wiki proposals list
   ```
   Each one says whether it's a new article or a change to an existing one, and which agents back it.
2. Read one, with the evidence behind it:
   ```sh
   agentx wiki proposals show <id>
   ```
   The evidence lists the memories it came from, who wrote each one and when, and, for problems that keep coming up, in how many separate sessions they appeared.
3. Add it to the wiki:
   ```sh
   agentx wiki proposals approve <id>
   ```
   If someone changed that article after the suggestion was made, AgentX stops so you don't overwrite their change. Read the article, then approve with `--force` if the suggestion should still win.
4. Or turn it down, with a note for later:
   ```sh
   agentx wiki proposals reject <id> --reason "too specific to one client"
   ```
   A rejected suggestion isn't offered again unless the memories behind it change.

To preview what tonight's run would look at, without asking the judge or writing anything, run `agentx wiki promote`.

### Turn failures that keep happening into lessons

Agents don't write down what went wrong, so a tool that fails in session after session never becomes a lesson on its own. With `--failures`, the nightly run also reads failed and timed-out tasks from the last 7 days (or the `--since` window). It groups them by what they have in common: the agent, the tool that failed, and the kind of error. A failure that happened in at least 3 separate sessions (conversations) is offered as a lesson; a failure seen only once is ignored.

1. In a terminal, preview what it would find:
   ```sh
   agentx wiki promote --failures
   ```
   It prints how many failed tasks it read and how many failures came up in 3 or more sessions.
2. To ask for more (or fewer) sessions before a failure counts, add `--min-sessions`:
   ```sh
   agentx wiki promote --failures --min-sessions 5
   ```
   The lowest value is 2: a failure inside one session is never treated as a pattern.
3. Add `--failures` to the nightly `wiki promote --commit` job (`agentx schedule list` shows it).
4. Review the lessons like any other, with `agentx wiki proposals show <id>`. For a failure, the evidence shows the failing tool, the kind of error, how many sessions and tasks hit it, and some example task ids. Open one with `agentx trace show <task-id>`. In **Waiting on you** these lessons start with "Recurring failure".

While a failure lesson waits for your review, the same failure isn't suggested a second time. A failure lesson you rejected isn't offered again until the failure reaches 4 sessions, then 8, then 16, and so on.

## 8. Undo a change to an agent's memory

Every time a memory is changed or deleted, the previous version is kept (the last 20 of each). Use the daemon's web address, on port 18800 by default:

1. List the saved versions of a memory:
   ```sh
   curl -s 'http://localhost:18800/api/memory/no-mock-db/versions?agent=ops-agent'
   ```
2. Put one back, using its `id` from the list:
   ```sh
   curl -s -X POST 'http://localhost:18800/api/memory/no-mock-db/restore?agent=ops-agent' \
     -H 'Content-Type: application/json' -d '{"version":"<id>"}'
   ```
   This works for deleted memories too. The version you replace is kept, so a restore can be undone the same way.

Each memory also records who wrote it: the agent and the task it was working on, or `unverified` when that couldn't be checked. An agent can only change its own memories.

## 9. See whether what agents learn helps

In this report, a *lesson* is anything the agent was reminded of for a task: a fact, a procedure (a step-by-step routine AgentX learned from repeated work) or the shared wiki's table of contents. Every task records which lessons reached the agent. Only their IDs are kept, never the text.

AgentX groups tasks that repeat, such as "send the weekly report", the same way it does when it learns procedures. For each lesson, it compares that task's runs from before the lesson was first used with the runs that got the lesson.

1. **Terminal:** run the report for the last 30 days:
   ```sh
   agentx trace lessons
   ```
   Each lesson shows two lines. `before` covers the runs without it and `after` covers the runs that got it. Each line gives the number of runs (`n`), how many succeeded, and the typical (median) tokens, turns and time. The `after` line shows the change, for example `tokens 9.1k (-26%)`.
2. **Terminal:** look further back, or at one agent:
   ```sh
   agentx trace lessons --since 90d --agent <agent>
   ```
3. **Terminal:** ask for more runs on each side before a lesson is shown (the default is 2):
   ```sh
   agentx trace lessons --min 5
   ```
4. **Terminal:** to use the numbers in a spreadsheet or script, add `--json`:
   ```sh
   agentx trace lessons --json
   ```
5. **Terminal:** to see which lessons one task got, run `agentx trace show <task-id>` and read the `lessons` line.

A few runs prove little. Treat a change as a hint until `n` is in the tens.

## 10. Check which notes say where and when they were checked

An agent's notes are the memories it writes for itself. A note can also carry two extra lines in its header (the lines between the `---` markers at the top of the file):

- `source:` where the note's content was checked, such as "billing app settings" or "owner said";
- `checked:` the date it was checked, written `YYYY-MM-DD`.

This check only reads the notes; it changes nothing.

1. **Terminal:** list an agent's notes:
   ```sh
   agentx memory check --agent <agent>
   ```
   Each note shows `✓` with its source and check date, or `✗` with what it lacks. The last line counts the notes that have both.
2. **Terminal:** to see only the notes that lack one of them, add `--missing`.
3. **Terminal:** a `claude-code` agent can also keep notes in its own folder, outside AgentX. To check that folder, name it:
   ```sh
   agentx memory check --agent <agent> --dir <notes folder>
   ```
   Notes written by other tools may put the two lines under a `metadata:` heading; they are read there too.

A note header with both lines looks like this:

```md
---
name: billing-cutoff
description: Invoices close on the 25th
type: project
source: billing app settings
checked: 2026-10-01
---
The billing run closes invoices on the 25th.
```

AgentX never guesses a source or a date from the text of a note. A note that says "checked on Monday" in a sentence still counts as missing both.

## 11. Leave an agent out of the wiki absorb

The wiki absorb (`agentx wiki absorb`) turns agents' saved conversations into wiki articles. You can leave one agent out, for example while you try building its part of the wiki from its own notes. Its conversations are still saved, so the absorb catches up when you turn it back on.

**Browser:**

1. Open the dashboard, go to **Settings**, and open the agent.
2. On the **Overview** page, under **Limits & safety**, set **Wiki absorb** to **Off**.
3. Click **Save**.

![The agent's Overview page with the Wiki absorb setting under Limits & safety](/screenshots/agent-memory/wiki-absorb.png)

The **Edit** dialog on an agent's card in **Settings** has the same switch, **Include in the wiki absorb**.

**Terminal** (instead of the browser):

1. Turn it off:
   ```sh
   agentx config set agents.<agent>.wiki.absorb.enabled false
   ```
2. Run the absorb as usual. It prints `absorb is off for this agent` next to that agent and moves on to the others.
3. To absorb that agent once anyway, name it: `agentx wiki absorb --agent <agent>`.
4. To turn it back on, run `agentx config set agents.<agent>.wiki.absorb.enabled true`.

## 12. Tidy an agent's memory each night

Over time an agent saves the same fact twice in different words, and keeps facts that went out of date. The nightly tidy cleans this up and keeps a record of every change, so you can put any change back.

Each night, for each agent, it:

- reads the agent's new task notes (the short summaries of work in progress, kept for 7 days) and saves what should outlast them: at most two facts for each project and day. An AI model writes these facts, so this needs `improve.enabled` and counts against `improve.dailyUsd`;
- merges facts that say the same thing, keeping the newest. A major fact is replaced only by a newer decision about the same project;
- drops task facts that have expired, and facts marked unverified more than 90 days ago (`improve.tidy.staleDays`);
- merges notes that say the same thing into one note. An AI model writes the merged text, so this needs `improve.enabled` and counts against `improve.dailyUsd`.

It never changes facts waiting in `agentx memory facts held`, the fix rules (notes named `loop_…`) or lines of the facts file it cannot read. It makes at most 20 changes per agent a night (`improve.tidy.maxChangesPerAgent`); task notes that reached their 7 days are dropped on top of that. An agent with a lot of notes may need several nights to get through them, oldest first.

It never reads notes that came from a public channel, and never merges away a fact whose level you set yourself.

1. **Terminal:** see what it would change, without changing anything:
   ```sh
   agentx memory tidy
   ```
2. **`agentx.json`:** to run it every night, turn it on, then restart the daemon:
   ```json
   { "improve": { "tidy": { "enabled": true } } }
   ```
   It runs as the last step of the nightly `agentx retro sweep --commit` job. To run it once now, add `--commit` to step 1.
3. **Terminal:** list the latest runs, then see one run's changes:
   ```sh
   agentx memory tidy list
   agentx memory tidy show <run>
   ```
4. **Terminal:** put a run's changes back, or only one of them with `--change <n>`:
   ```sh
   agentx memory tidy undo <run>
   ```
   Each change is put back once. A change whose kept fact or note was edited after the tidy is skipped, unless you add `--force`.
5. **Hub, Approvals:** each night's run that changed something waits there as one item, `Memory tidy for <agent>`, with every change listed (the first 20; `agentx memory tidy show <run>` has the rest). **Yes** keeps the changes. **No** puts the whole run back. If you do nothing, the changes stay and the item leaves the list after 7 days. From the terminal: `agentx approvals yes memory:<agent>/tidy-<run>`.

The number `memory-tidy-kept` (`agentx numbers show memory-tidy-kept`) says how much of the tidy's work you keep: of the changes made in the last 7 days, the share not undone. It gets one reading a night and aims for 90% or more. A low reading means the tidy merges or drops things you want back.

Each run's record is in `.agentx/memory/_tidy/` for 14 days. The facts file is copied to `.agentx/memory/_backup/` before each change.

## 13. See and change how much a fact matters

Every fact gets a level when it is saved. Fixed rules decide, not an AI model:

- **Major:** something you decided or approved, a promise to a client, an amount of money, a correction, or a surprise.
- **Minor:** a routine status ("the branch is merged") and every task note.
- **Normal:** everything else.

The level does two things:

- **What is kept.** An agent keeps 200 facts. When there are more, minor facts go first, then normal ones, the oldest first. A major fact is never dropped because of its age or a full list.
- **Who is reminded.** When an agent works on a project, it is offered that project's major facts, even when another agent learned them. Its own facts follow: the best match first, then the higher level, then the newer one. Facts about another project are left out. On public channels, and when AgentX cannot tell which project the work is about, an agent sees only its own facts.

All reminders together still fit in 2,400 characters. There is nothing to turn on.

The rules can be wrong. To change a level, in a **terminal**:

1. List an agent's facts:
   ```sh
   agentx memory facts list --agent <agent>
   ```
   Add `--level major` to see only the major ones, or `--all` to include task notes.
2. Open one to see its level, the reason, its project and where it came from:
   ```sh
   agentx memory facts show <id> --agent <agent>
   ```
3. Set the level:
   ```sh
   agentx memory facts level <id> major --agent <agent> --reason "we refer to this every month"
   ```
   Your choice stays: no later run changes it. An agent can set the level of its own facts, but not one you set.
4. Check how many facts are major, and how many are only task notes, for each agent:
   ```sh
   agentx memory facts summary --levels
   ```

A fact waiting in **Approvals** shows its level when you open it.

## Check it worked

1. `agentx memory facts scrub` reports `0 fact(s) contain credentials`.
2. `agentx memory facts held` lists nothing you haven't decided on.
3. After you approve a lesson, `agentx wiki proposals list --all` shows it as `approved`, and the article is in the shared wiki under `.agentx/wiki/`.
4. After a restore, the memory's `versions` list includes the version you replaced.
5. `agentx trace show <task-id>` for a recent task prints a `lessons` line.
6. `agentx wiki promote --failures` prints a line with the number of failed tasks it read and the number of failures that recur.
7. `agentx wiki facts list` shows each fact with where, when and by whom it was checked.
8. `agentx memory facts flag-unsourced` reports `0 fact(s)` after you have run it with `--apply`.
9. `agentx memory check --agent <agent>` ends with a line counting the notes that have both a source and a check date.
10. After you turn the wiki absorb off for an agent, `agentx wiki absorb --dry-run` prints `absorb is off for this agent` next to it.
11. Change a rule on a wiki decision page (and, with approvals on, approve it with `agentx wiki decisions approve`), then start a new conversation with an agent and ask what the rule is. It answers with the new rule, even when the old messages in that chat said otherwise.
12. `agentx wiki decisions list` shows `approved` next to that page. Edit the page again and it shows `changed since approval`.
13. After `agentx memory tidy --commit`, `agentx memory tidy list` shows the run, and `agentx memory tidy show <run>` lists each change.
14. After a nightly run that changed something, the Approvals page in the Hub shows `Memory tidy for <agent>`. Answer **No** and `agentx memory tidy show <run>` marks each change `undone`; the next night `agentx numbers show memory-tidy-kept` has a reading below 100%.
15. Start a new conversation with an agent and ask what its wiki block lists. It names page counts per type and the `wiki search` command, with no titles. With `"startCatalog": "titles"` it lists the titles.
16. After `agentx memory facts level <id> major --agent <agent>`, `agentx memory facts show <id> --agent <agent>` says `major` with `set by`.
17. After a nightly tidy with `improve.enabled` on, `agentx memory tidy show <run>` lists the facts it added from task notes, and `agentx memory facts list --agent <agent>` shows them.

## If something is wrong

- **Agents miss wiki pages they used to find since the start block lists counts only:** set `{ "wiki": { "startCatalog": "titles" } }` in `agentx.json` and restart the daemon. The titles come back at the next fresh conversation.

- **An agent repeats an old status or asks for an approval you removed:** check that your decision is on a wiki page of type `decision`, updated in the last 7 days, with the current rule in a **Rule** or **Update** section. With approvals on, also check that `agentx wiki decisions list` shows it as `approved`. A decision said in one chat only reaches other conversations from that page.
- **`agentx wiki decisions list` says there are no decision pages:** you ran it outside the AgentX folder. Run it from there, or add `--dir ~/agentx/.agentx/wiki` (the path on the Mac).
- **With approvals on, a decision page you approved stopped reaching new conversations:** someone changed its text after you approved it, so `agentx wiki decisions list` shows `changed since approval`. Read what changed, then approve it again. If the list shows it as `waiting for approval` instead, the page was renamed or moved: approve it under its new path.
- **`agentx wiki decisions approve` says it must run from a terminal:** you ran it inside an agent's work. Run it from your own terminal instead.
- **Another machine's wiki shows no agents or no articles, and `agentx wiki sync` finds nothing there:** update AgentX on that machine. Versions up to 0.120.0 took longer than the 5-second limit to list a large wiki (about 25 seconds for 30 agents and 10,000 entries), so the other machines gave up and showed it as empty.
- **`approve` says the article changed since this proposal:** someone edited it after the suggestion was made. Read both, then approve with `--force` or reject.
- **`approve` says the proposal is already approved or rejected:** it was decided earlier. Check `agentx wiki proposals list --all`.
- **`--failures` finds no recurring failures:** the same failure has to happen in several separate sessions. Retries inside one conversation count once. Lower `--min-sessions` or widen `--since` to look further.
- **No proposals ever appear:** check that the nightly `wiki promote --commit` job is switched on (`agentx schedule list`) and that agents have saved memories recently.
- **A fact you expected isn't used:** it may come from a public channel and be waiting in `agentx memory facts held`, or it contained a password or token and was never kept.
- **An agent isn't reminded of a major fact another agent holds:** open the fact with `agentx memory facts show`. It must name one project, the same one as the work. A fact that names two projects, or none, stays with the agent that learned it.
- **Too many facts are major:** see the share with `agentx memory facts summary --levels`, then lower the ones that don't matter with `agentx memory facts level <id> normal --agent <agent>`.
- **The tidy adds no facts from task notes:** turn on both `improve.enabled` and `improve.tidy.enabled`, and check that the nightly job is on (`agentx schedule list`). A night with nothing lasting in the notes adds nothing.
- **`restore` answers `no such version`:** list the versions again and copy the `id` exactly.
- **`agentx trace lessons` says no lesson has enough runs:** only tasks run since this version record their lessons, and a task has to repeat on both sides of a lesson. Wait for more runs, widen `--since`, or lower `--min`.
- **`agentx trace lessons` says `No db at`:** run it in the folder that holds `agentx.json`, or name that folder with `--cwd <folder>`. To read a database copied from another machine, add `--path <file>`.
- **A lesson you expected is missing from the report:** procedures and the wiki's table of contents are only given at the start of a fresh conversation, so runs that continue an earlier conversation don't count for them.
- **`agentx wiki facts set` says the value was not replaced:** the wiki holds a value checked more recently, or one a person confirmed, or you left out `--checked-at`. Answer the question it added with `agentx wiki answer`, or add `--confirm` if you know yours is right.
- **`approve` says it couldn't read a subject, attribute and value:** the claim wasn't a simple "X is Y" sentence. Approve it again with `--subject`, `--attribute` and `--value`.
- **An agent keeps calling a fact unverified:** the fact is past its time limit. Check it, then record it with `agentx wiki facts set --checked-at now`.
- **A command says only a person can do this:** it was run by an agent (inside an agent's session). Run it yourself in a terminal.
- **A command says the fact ledger is busy:** another `agentx` command is writing to it. Try again. If nothing else is running, delete the lock file named in the message.
- **A command says the fact ledger is unreadable:** the file `.agentx/wiki/_facts.json` is damaged, so AgentX writes nothing to it rather than replace it. The same applies to `.agentx/wiki/_questions.json`. Fix the file, or move it aside to start an empty list; agents keep working without it.
- **You want the old memory back after `flag-unsourced --apply`:** copy the file from `.agentx/memory/_backup/` over the agent's file in `.agentx/memory/`.
- **Wiki articles saved before version 0.115 are missing from an agent's answers:** older versions of the background service (the daemon) kept some articles in a separate `unified` folder. The service now reads only the `graph` folder, which the `agentx wiki` commands use.
  1. **Terminal:** run `agentx wiki prune` to list the articles that would move into `graph`.
  2. **Terminal:** run `agentx wiki prune --commit` to move them.
- **`agentx memory check` says a note has no `checked` even though the header has one:** the date must be written `YYYY-MM-DD` (a date and time such as `2026-10-01T09:00:00Z` works too). The check prints what it could not read under the note.
- **`agentx memory check` finds no notes:** without `--dir` it reads the AgentX store, `.agentx/agent-memory/<agent>/`, in the folder that holds `agentx.json`. Run it there, or name the notes folder with `--dir`.
- **`agentx wiki absorb` still skips an agent you turned back on:** check the agent in `agentx.json`. `wiki.absorb.enabled` must be `true` or left out.
- **`agentx memory tidy undo` skips a change and says the facts file is at its 200-fact cap:** the fact was dropped because the agent had more than 200 facts (minor ones go first). Put back, it would be dropped again at the next clean-up. Remove facts you no longer need first, or add `--force`.
- **A memory command says the memory facts of an agent are busy:** another `agentx` command, or the nightly tidy, is writing that agent's facts. Try again. If nothing else is running, delete the `.lock` file named in the message.
- **Memory changes are refused with `403`:** the request named a task from another agent. Each agent can only change its own memories.
