# Start work from where it really stands

A piece of work often passes through several sessions and several agents. The next one can miss what the last one knew: a design you were shown and never answered, a branch that was never pushed, a version that is already live.

The **resume brief** closes that gap. When an agent is handed a piece of work, AgentX reads the issue's records first and puts a short summary at the top of the work: at most 12 lines, each with its date, who did it and a link.

It is on by default. There is nothing to set up if your GitLab or GitHub channel already works.

## When an agent gets one

- **A hand-off from another agent** that names an issue, a merge request or a pull request.
- **Work on an issue**, merge request or pull request that comes from GitLab or GitHub.

A chat with a person (Telegram, WhatsApp, the app, a call) never gets one.

An agent that goes on in the same session is not given the same brief twice. It gets a new one when the session moves to another issue. AgentX keeps this in memory only: after a daemon restart, a session that goes on gets the brief once more.

## What it says

| Line | What it tells the agent |
|---|---|
| Shown to the owner | The last comment that says something was shown, and the later comment that speaks of a decision. With no such comment: "Shown, no answer recorded." |
| Approved | The exact version you approved, with the date, your words and where you said them, and any refusal or newer version since. With no [recorded answer](/jobs/work-versions): "nothing recorded as approved". |
| Merged last for these issues | The newest merged change of the issues it read, one per repository, at most two. Other work may have been merged since. |
| Open | Merge or pull requests that are still open. |
| Local branches | Branches on this computer that look like the same work and are not merged. Name, repository and date only: AgentX does not read what is in them. |
| Who did the work | The last people or agents who made a change. |
| Not read | Every source that failed or did not answer in time, by name, and the part of a very long GitHub history that was left out. |

AgentX finds the "shown" and "decision" comments by their words, and copies them as they are. It knows the English words only ("shown", "approved" and the like), so a comment in another language is not found. It never turns a comment into an approval: only your own recorded answer is one. It also it skips open checklist boxes and table rows that say "not met".

## How it picks the project

1. The issue the hand-off names as its **home** (the issue the work belongs to) decides, whatever other projects the message mentions.
2. With no home, the one project the message names is used.
3. If the message names two projects, or the home is a link AgentX cannot read, AgentX does not guess. The agent is told: "Project unclear. Name the issue before changing anything."

Issues of the same project that the message names, such as `#7`, are read too, and so are the issues linked to the first one: at most 20 in all.

## Turn it off

1. **In a terminal**, in your install folder, run:

   ```bash
   agentx config set precedents.resume false
   ```

2. The next piece of work starts without a brief. Set it to `true` to turn it back on.

`precedents.enabled: false` turns it off too, together with the [precedent cards](/jobs/precedent-cards).

## Check it worked

1. Pick an issue that has a few comments and a merged change.
2. Hand it to an agent, with the issue's link in the message.
3. Ask the agent: "What does your resume brief say?" It answers with the lines above.

## If something is wrong

- **There is no brief:** the message named no issue, or the setting is off. Put the issue's link in the message.
- **"Project unclear":** name one issue as the home of the hand-off.
- **"Not back in time":** GitLab or GitHub was slow. AgentX waits at most 20 seconds, then starts the work with what it has.
- **"Not read" with 401 or 403:** the agent's token may not read that project. AgentX uses the agent's own GitLab token when it has one, else the shared one.
- **A local branch is missing:** AgentX looks only in checkouts it knows (the agents' workspaces and the folders of your project rules). In another repository than the issue's, the branch name must hold the issue number and the project's name, such as `7-your-app-landing`.
- **A showing or an answer is missing:** the comment did not say it in plain English words. Write "Shown to Sam" or "Sam approved the 11 December draft".
- **"Nothing recorded as approved", but you said yes:** your answer was not saved on a version. See [Record which version you approved](/jobs/work-versions).
