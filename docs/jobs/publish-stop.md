# Stop an unapproved version from going live

You approve one draft of a page. Days later an agent merges another one, and that is what your visitors see.

The **publish stop** checks the version before it goes live. On the projects you list, an agent's merge or push to the live branch, or a deploy command you name, is refused until you have said yes to that exact version. The refusal names one approval card. Answer **Yes** on it, and the same merge passes.

It is off until you list a project.

## What it does

The live branch is the project's default branch, usually `main`.

| What AgentX finds on record | What happens |
|---|---|
| You said yes to this version | It goes live. |
| You were shown a version and have not answered | Refused. You get one card, with the links to both versions. |
| You said yes to another version | Refused. You get one card, with the links to both versions. |
| You said no to this version | Refused, with your words. The agent has to change it. |
| Nothing was ever shown to you | It goes live. One line is written in the log. |
| The merge request, or the pushed commits, name no issue | Refused, with no card. The agent has to write the issue in the description, or add a commit whose message names it. |
| The records cannot be read | It goes live, and is logged as **unchecked**. A merge request you were already asked about stays refused. |

"On record" means the issues that the merge request names, and the issues linked to them. See [Record which version you approved](/jobs/work-versions).

Once you were asked about a merge request on a card, only your yes lets it pass. A no, or a card that ran out with no answer, keeps it refused, and a new version is asked on a new card. The agent cannot clear this by editing the merge request, for example by naming another issue.

A version gets one card, however often the agent tries. A new commit is a new version, so it is asked again.

## When the version changed a little after your yes

A small fix after your yes is also another version, so you are asked about it on a card. The agent is told to write what changed in a comment on the merge request, to help you answer. That comment never lets the merge pass: only your yes does.

Your yes can also be one you gave in a chat. The agent saves it with the `agentx_version` tool, and the words it saves must quote you. AgentX refuses words that are not in a message you really sent. See [Record which version you approved](/jobs/work-versions).

To list the differences, **in a terminal**, run:

```bash
agentx precedents compare drafts/landing.html https://example.com/
```

It compares headings, words, images, animations, prices and links. Each side is a file or a web address.

## Turn it on

1. **In a text editor:** open `agentx.json` in your install folder.
2. List the projects, as `group/project`. GitLab and GitHub both work:

   ```json
   {
     "precedents": {
       "publishStop": ["your-org/your-app"]
     }
   }
   ```

3. **In a terminal:** restart the daemon with `agentx daemon restart`.

Start with the one or two projects your visitors see. The GitLab or GitHub channel must be set up: AgentX uses its token to read the merge request and its issues.

## Check your deploy commands too

Some projects go live with a command that sends files, such as `rsync` or a hosting tool, without a merge or a push. Say which commands do that:

1. **In a text editor:** open `agentx.json` in your install folder.
2. Write the project with its deploy commands:

   ```json
   {
     "precedents": {
       "publishStop": [
         { "project": "your-org/your-app", "deploy": ["vercel --prod", "npm run deploy", "rsync"] }
       ]
     }
   }
   ```

3. **In a terminal:** restart the daemon with `agentx daemon restart`.

A command matches when it runs the same tool and has all the other words you wrote, in any order. So `vercel --prod` also covers `npx vercel --yes --prod`, and does not cover `vercel` alone.

Keep each entry short: only the tool and its words. Leave out what stands in front, such as `cd site &&`, `sudo` or `NODE_ENV=production`, and use no quotes. The entry `npm run deploy` also covers `cd site && NODE_ENV=production npm run deploy`. An entry that could never match is refused when AgentX reads the settings, and the message says what to write.

The table above applies to these commands. The version is the commit (the saved state in git) that the folder is on, with the content of the files it changed. When that commit came from a merge request, your yes on the merge request counts.

Two more things are refused, with no card:

- **A folder with changes that are not committed.** The agent is told to commit it first.
- **A deploy after other work in the same command**, such as `git pull && npm run deploy`. The check runs before the whole line, so it would look at the old files. The agent is told to run the deploy on its own. `cd`, `export`, `source .env` and an `echo` that writes no file may stay in front.

A deploy whose version cannot be worked out runs, and is logged as **unchecked**. For example, the folder is not a copy of a project on GitLab or GitHub, or the command runs on the server through `ssh`.

## When a stop was not needed

Answer **Yes** and write `for nothing` in the note. AgentX counts these. **In a terminal**, run:

```bash
agentx precedents counts
```

The line `Publishes stopped` says how many versions were stopped in the last 7 days, and how many you marked as for nothing.

## Turn it off

1. Take the project out of `precedents.publishStop`. An empty list turns the stop off everywhere.
2. **In a terminal:** run `agentx daemon restart`.

## Limits

It checks the merge and push commands an agent runs in its shell: `glab mr merge`, `gh pr merge`, the same through `glab api`, `gh api` or `curl`, `git push`, and the deploy commands you list. It does not stop:

- **a person** who clicks **Merge** on GitLab or GitHub, or who runs the command in their own terminal;
- a merge made through a connected tool instead of a command;
- built files that no longer match the commit. Git usually leaves the build folder out, so AgentX cannot see that it is old or was edited by hand;
- a deploy command that is not in your list, or that is inside a script you did not list;
- a listed command after `sudo` with options, such as `sudo -u www rsync`;
- a push, or a deploy that no merge request made, when you said no and the agent then makes a new commit that names another issue. Only a merge request is remembered;
- an earlier change that goes live in the same deploy. AgentX checks the change that the folder's last commit came from;
- a merge request that named the wrong issue from the start. AgentX reads the issue that is named, and nothing there was shown to you;
- a command whose project or merge request is worked out while it runs, for example in a loop. It is logged as **unchecked**;
- anything while the daemon is not running;
- a commit added after an automatic merge was set. The version is checked when the merge is set, not when it happens.

To close these gaps, protect the live branch on GitLab or GitHub too.

## Check it worked

1. Ask an agent to show you a draft for an issue of a listed project, and do not answer.
2. Ask it to merge the merge request that names this issue. It answers that the merge was stopped, and names a card.
3. Open **Waiting on you** on the [Hub](/dashboard/hub). The card starts with **Publish this version**. Answer **Yes**.
4. Ask the agent to merge again. It passes.

## If something is wrong

- **A merge was not stopped:** look in the daemon log for `publish stop`. The line gives the reason. With no line, the project is not in the list, or the merge request does not go to the live branch.
- **"No issue is named":** AgentX cannot tell which work the merge request or the push belongs to. Write the issue in the description of the merge request, for example `Closes #7`. For a push or a deploy, add a commit whose message names the issue. A commit that is already pushed does not need to be rewritten. A number in the branch name is not enough.
- **A deploy was not stopped:** look for `publish stop` in the daemon log. With no line, the command does not match your list, or the folder belongs to another project. With **unchecked**, the line says what could not be worked out.
- **"Would never match a command":** an entry in `deploy` has more than the tool and its words. Shorten it, for example to `npm run deploy`.
- **"Changes that are not committed" and the agent changed nothing:** a file made by a tool is in the folder. Commit it, or add it to `.gitignore`.
- **"Not read" with 401 or 403:** the agent's token may not read that project or that issue.
- **You said yes in a chat and it is still refused:** your yes was not saved on this version. Answer the card, or ask the agent to record your words.
- **"The approval card could not be raised":** the refusal gives the reason. The version stays unpublished until the card is raised or your words are recorded.
