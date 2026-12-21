# Create your first agent

An agent is an AI model set up to do one job. This page creates one from the setup page, then checks that it answers. You need AgentX [installed](./install.md) and a model connection:

- **An API provider** (such as the Anthropic API) needs an API key.
- **A command-line tool** (Claude Code, Codex CLI or OpenCode) must be installed and signed in on the machine that runs AgentX. The setup page gives you the command to install or sign in to Claude Code.

Not sure which to get, or what it costs? See [Choose a model account](./help/costs.md#choose-a-model-account). In short: a Claude subscription works through Claude Code, and an API key needs billing set up with the provider first. No model yet? The scripted [demo](./see-it-first.md) lets you look around without one.

## Follow the setup page

The setup page takes you from nothing to a first answer in three steps, all in the browser. You don't edit any file by hand: AgentX writes `agentx.json` and `.env` for you.

1. **Terminal:** run `npx agentix-cli start` (or `agentx start` if you installed the `agentx` command). On a first run it opens the setup page in your browser. To open it yourself, go to `/setup` on your dashboard, for example `http://127.0.0.1:4202/setup`.
2. **Browser:** under **Connect your AI model account**, read what AgentX found on this computer. Under the message, each account it found has its own line, by name: **answered a test request**, **did not answer a test request**, **not signed in** (that account is never used or offered) or **found, not tested yet**.
   - **Sending it a short test request:** AgentX found an account (Claude Code, Codex CLI or an API key) and checks that it really answers. The seconds count up while it waits; this takes up to 90 seconds.
   - **The test request has not come back after … seconds:** the page stopped waiting after 150 seconds. Select **Check again**. If it happens again, sign in again with the command for your account in Terminal.
   - **… answered a test request. It is connected.** The step names the account, for example `Claude Code (signed in as you@example.com, max plan)`. Nothing to do, go on to the next step.
   - **… did not answer a test request:** the account isn't signed in, or its key is wrong. The step shows the sign-in command and the key field together.
   - **… the account could not be reached:** the request never got an answer, because this computer is offline or the account took too long. Check the internet connection, then select **Check again**.
   - **Setup can't test this kind of account; your first task will.** Your agent uses another kind of model than Claude Code, Codex CLI or an Anthropic key. Go on to the next step: the first task shows whether it answers.
   - **A command to run:** select **Copy**. **Terminal:** paste the command and press Return, then sign in when asked. **Browser:** select **Check again**.
   - **Or paste an Anthropic API key:** paste your key and select **Save key**. It's saved in the `.env` file next to `agentx.json`, on this computer only.
   - **Use … instead (it answered a test):** your agent's own engine isn't ready, but another account on this computer answered its own test request. Select it to switch the agent to that account. An account that isn't signed in is never offered.
3. Under **Create your first agent**, enter an **Agent name**, such as `Assistant`. Leave **Its folder** empty to keep the agent's files in the `agents` folder next to `agentx.json`, or type a folder, such as `~/Projects/assistant`.
4. Select **Create agent**. AgentX saves the agent and starts the daemon (the background service that runs agents), or restarts it so it loads the new agent. This can take up to 30 seconds. If an agent already exists, this step shows it instead and makes no second one.
5. Under **Give it a first task**, keep the suggested task or write your own, then select **Send**. The answer appears under it as the agent writes. This uses your model and may cost money.
   - Until the answer starts, a line under the task says why: **Not started yet: …** when the agent is still on earlier work, or **Working: …** with the step it is on.
   - After 2 minutes without a start, the page says you can leave it: the answer also lands in the Hub's chat. After 15 minutes it stops waiting; the task stays in the agent's queue.
6. Under **Done**, select **Open the chat in the Hub** to keep talking to the agent in the same conversation.

![The setup page on a new computer: step 1 found Claude Code signed in, step 2 asks for the agent's name and folder, step 3 waits](/screenshots/setup/steps.png)

Add more agents, Telegram, or the agent's instructions later in the Hub's **Settings**. The **Settings** link on the setup page opens **Settings › General**, with the list of agents.

## Try it out

1. **Browser:** open the Hub and select **Settings** at the bottom of the side menu. **General** opens first, with one card per agent.
2. Select your new agent's card.
3. Under **Test drive**, send a small question with an answer you can check. This uses your model and may cost money.

![Settings › General on the Hub: one card per agent, and the machines this Hub can reach](/screenshots/hub/settings-general.png)

Then [connect Telegram](./connect-telegram.md) if you want to talk to the agent from your phone.

## Check it worked

1. Step 3 of the setup page shows the agent's answer, and step 4 appears.
2. **Browser:** on the Hub, select **Agents** in the nav (under **More** on a phone). The agent is listed. While it works, the run shows on the Hub's **Live** page.
3. **Browser:** select **Activity** in the Hub's nav. It lists the finished run. See [Activity](./dashboard/activity.md).

## If something is wrong

Every step shows a red message saying what went wrong and what to do next. The common ones:

- **No AI model account was found on this computer:** run the command shown in Terminal and sign in, or paste an Anthropic API key. Then select **Check again**.
- **That does not look like an Anthropic API key:** copy the key again from the provider's console. Anthropic keys start with `sk-ant-`.
- **AgentX can't write to the folder:** choose a folder inside your home folder, or leave **Its folder** empty.
- **Port 18800 is used by another AgentX install** (or another program): stop the other one, or run this install on other ports: `agentx start --port 18810 --dashboard-port 4212`.
- **Your API account has no credits left:** add a payment method and buy credits in the provider's console. See [Choose a model account](./help/costs.md#choose-a-model-account).
- **The model account (Claude Code, Codex CLI or Anthropic API key) refused the request:** the account named isn't signed in, or the key is wrong. Step 1 opens again by itself: run the sign-in command it shows, or paste an Anthropic API key, then select **Try again**. In the Hub the same error says which command signs you in again (`claude`, or `codex login` for Codex).
- **AgentX's background service did not start** (or did not load your agent): the message names the log file, `.agentx/daemon.log`. **Terminal:** run `agentx daemon restart`, then select **Try again**. Then see [It's not answering](./help/its-not-answering.md).
- **Docker:** the daemon runs in its own container, so the setup page can't restart it. **Terminal:** run `docker compose restart daemon dashboard`, then select **Try again**.
