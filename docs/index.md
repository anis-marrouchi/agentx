# Put the coding agent you already use on call: it answers in chat and on issues, runs on a schedule, and asks you before anything that matters, on a machine you own

<a href="https://www.producthunt.com/products/agentx-4?embed=true&amp;utm_source=badge-featured&amp;utm_medium=badge&amp;utm_campaign=badge-agentx-5" target="_blank" rel="noopener noreferrer"><img alt="AgentX - Put the coding agent you already use on call | Product Hunt" width="250" height="54" src="https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1258056&amp;theme=light&amp;t=1790073592268" /></a>

1. **Give each agent a job.** Answer clients, send the daily report, or work on an issue.
2. **It works in your team's tools.** WhatsApp, Telegram, GitLab, GitHub and schedules, on a machine you own.
3. **You check the result and decide.** The browser dashboard shows what was done and what still needs you.

**[Try it in your browser](./try.md).** Nothing to install, no account, no terminal.

## Start here

- **Not technical:** [try it in your browser](./try.md), then read [what AgentX is](./what-it-is.md). You don't install anything: a technical teammate installs AgentX once, and you then work in the browser dashboard.
- **A bit technical:** read [Before you start](./requirements.md). It lists what you need and how to check each part works, then takes you to the install.
- **Developer:** go to [Install](./install.md). One command: `npx agentix-cli start`.

The [desktop app](./guides/desktop-app.md) (an unsigned preview build) and the [phone app](./dashboard/mobile-app.md) (pairing over Tailscale) are **advanced**. Set them up after AgentX runs in the browser.

AgentX runs AI agents for a team. Connect a channel (a chat or work tool such as Telegram or GitLab), give an agent a job, and see what happened in the browser dashboard.

AgentX has two parts that run side by side:

- The **daemon** is the background service that receives messages, runs agents and runs schedules (work that starts at set times).
- The **dashboard** is the website you open in your browser to set things up and watch the work.

![The Hub in the demo: the nav on the left and every task as a post](/screenshots/wall/wall.png)

## Install, for those who use a terminal

- **Try it without a model account:** [see the demo](./see-it-first.md). It uses real AgentX daemons and scripted model replies, so it makes no paid model calls.
- **Know what leaves your machine:** [Your data](./your-data.md) lists what goes to the model provider and other services, and how to keep it at home.
- **Set up your own team:**
  1. [Install AgentX](./install.md) with one command, on macOS or Linux with Node.js 22.19 or newer, up to 26:

     ```sh
     npx agentix-cli start
     ```
  2. [Create your first agent](./first-agent.md).
  3. [Connect Telegram](./connect-telegram.md).

The dashboard opens on the [Hub](./dashboard/hub.md): every task as a post, with its thread. Its nav on the left (a menu from the top bar on a phone) starts with **Hub** and **Waiting on you**, then **Jobs**, **Live**, **Projects**, **Activity**, **Schedules**, **Workflows**, **Reviews**, **Failures**, **Agents**, **People**, **Org** and **Cost**. Start with **Waiting on you** to see what still needs a person. [The dashboard](./dashboard/index.md) says where each thing is.

New words, such as *node*, *mesh* or *schedule*, are explained in plain terms in the [glossary](reference/glossary.md).

## More ways to work with your agents

- [In-page chat](dashboard/chat.md): ask about the dashboard view you are looking at.
- [AgentX Voice](guides/agentx-voice.md): talk to any agent from anywhere on your Mac, and hear it answer in its own voice.
- [AgentX Voice reference](dashboard/voice.md): the full reference for AgentX Voice, with talks between agents, live lessons, narration and automations.
- [Terminal UI](dashboard/tui.md): use OpenCode as the conversation interface.
- [Tailscale setup](jobs/tailscale.md): connect machines privately.
- [Agent-to-agent communication](reference/a2a.md): send work to agents on other machines, or connect an outside tool that speaks A2A (an open standard for agents talking to each other).

## Learn one step at a time

1. **See it:** [follow the annotated workflow tour](tutorials/first-workflow.md).
2. **Try it:** [record a VS Code walkthrough](tutorials/record-vscode.md).
3. **Understand it:** [architecture](architecture/overview.md) and [Jev decisions](architecture/jev.md) (small yes-or-no and pick-one questions that AgentX can hand to a cheaper, faster model).
4. **Use it from a terminal:** [command reference](reference/cli.md).

## Check it worked

Once AgentX is installed:

1. **Terminal:** run `agentx daemon status`. It prints `Status: running` and lists your agents.
2. **Browser:** open the dashboard (by default `http://127.0.0.1:4202`). The Hub opens.
3. **Browser:** select **Agents** in the Hub's nav (under **More** on a phone). It lists your agents.

## If something is wrong

- **You don't have AgentX yet:** start with [Before you start](requirements.md), then [Install](install.md).
- **The dashboard opens but agents don't answer:** the daemon and the dashboard are separate. Check the daemon with `agentx daemon status`, then follow [It's not answering](help/its-not-answering.md).
- **A word on these pages is unclear:** look it up in the [glossary](reference/glossary.md).
