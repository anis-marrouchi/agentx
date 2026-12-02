# Connect Telegram

Telegram lets you message an agent from your phone or computer and get its reply in the same chat. You create a Telegram **bot** (an account that a program controls), paste its **token** (the bot's password) in Settings, and say who is allowed to talk to it. No file to edit.

You need:

- An agent. See [Your first agent](./first-agent.md).
- The AgentX daemon (the background service) running.
- The Telegram app, signed in.

Treat the bot token like a password. Never put it in an issue, a screenshot or a shared config example.

## Watch it first

The whole setup, played in a simulated Telegram and the real Hub: make the bot, add it in Settings, say who may use it, then message it and watch the agent answer. Press **Full screen** to see it large. Nothing leaves your browser, and the token in it is made up.

<ClientOnly>
  <DocDemo example="connect-telegram" />
</ClientOnly>

You can also play it on [Try AgentX](/try), with the other examples.

## 1. Create the bot

1. **Telegram app:** open a chat with **@BotFather**, Telegram's official bot for creating bots.
2. Send `/newbot`.
3. Send a display name for the bot, for example `Support Helper`.
4. Send a username for the bot. It must end in `bot`, for example `example_support_bot`.
5. Copy the token that BotFather sends back. It looks like `123456:ABC…`.

![The BotFather chat in Telegram after sending /newbot, asking for a name for the bot](/screenshots/telegram/botfather-newbot.png)

## 2. Add the bot in the dashboard

1. **Browser:** open the Hub and select **Settings**.
2. Select **Channels**. **Telegram** opens first.
3. Under **Accounts**, select **Add account**. The **Add a Telegram account** form opens.
4. Enter an **Account name**: a short label of your choice, such as `support`.
5. In **Agent**, choose the agent that should answer.
6. In **Bot token**, paste the token from BotFather. AgentX checks it with Telegram, saves it in this machine's `.env` file and never shows it again. The bot's `@username` is filled in for you.
7. Leave **Who may write** on **Only these people** for now. Select **Add account**.

AgentX saves the change and turns the Telegram connector on. If this is your first Telegram bot on this machine, the Telegram tab shows **Restart needed to start @your_bot**: select **Restart when idle**. Later bots and later changes are live at once.

::: info Running AgentX with Docker?
The token goes in the `.env` file AgentX reads inside the container. To keep it in the `.env` next to `docker-compose.yml` instead, add the line there yourself (`TG_SUPPORT_BOT_TOKEN=123456:ABC…`), open **Advanced** in the form and type that name in **Use a .env variable instead**. Then apply it with `docker compose up -d --force-recreate`.
:::

If you prefer a terminal, `agentx connect telegram` asks for the token and adds the bot for you.

![Settings › Channels with the Telegram tab open: the connector switch and one bot account](/screenshots/hub/settings-channels.png)

## 3. Allow people to talk to the bot

A new bot ignores everyone until you list who may use it. This stops strangers who find your bot from using your agent and your model account.

1. **Telegram app:** send your bot any message, such as `hello`. It doesn't answer yet.
2. **Browser:** on the account row, select **Edit**.
3. Under **Who may write**, **Recently blocked** lists who wrote to the bot, newest first. Select **Add** next to your name.
4. To add someone who hasn't written yet, select **Add @handle or id** and type their `@username` or their numeric Telegram id. A group's chat id (a negative number) lets the bot answer in that group.
5. Select **Save**. The change is live at once.

The account row then says how many people may write.

### Let anyone talk to the bot (a public bot)

For a bot that answers customers or the public:

1. **Browser:** on the account row, select **Edit**.
2. Under **Who may write**, select **Anyone**. The form warns that anyone on Telegram can wake the agent and spend its budget.
3. Select **Save, open to anyone**.

Anyone who finds the bot can then use its agent, and every reply costs your model account. Give a public bot an agent made for that job: no access to your private files, tools or other channels. When the daemon starts, `agentx daemon logs` shows a line `Telegram: public — anyone can message support`, so you can see which bots are open.

**Anyone** also lets the bot work in any group someone adds it to. There, the `"group": "mention-required"` setting is the only limit: the bot answers only when a message mentions it or uses one of the agent's trigger words. Keep that setting for a public bot. To keep the bot out of groups entirely, send `/setjoingroups` to @BotFather in Telegram and choose **Disable**.

### What the form writes in agentx.json

The form saves the token as `"token": "${TG_SUPPORT_BOT_TOKEN}"` (the value stays in `.env`) and **Who may write** as the account's `"allowFrom"`. A machine-wide list in `"channels"` › `"telegram"` › `"policy"` › `"allowFrom"` applies to accounts without their own list; the form shows it as **Machine list**. You only need the file for that machine-wide list.

The `"policy"` lines, for the machine-wide settings:

| Line | What it does | Allowed values |
|---|---|---|
| `"allowFrom"` | The list of who may talk to the bot. Messages from anyone else are dropped. If the list is missing, every message is dropped. | Any mix of a `@username`, a numeric Telegram user id (such as `"123456789"`), or a group's chat id (a negative number, such as `"-1001234567890"`). Put each one in quotes and separate them with commas. The single entry `"*"` lets everyone in: see [a public bot](#let-anyone-talk-to-the-bot-a-public-bot). |
| `"group"` | How the bot behaves in group chats. | `"mention-required"` (the default): it answers only messages that contain one of the agent's `@` names, such as `@helper` (the entries that start with `@` in the agent's `mentions` list). `"all"`: it also answers group messages without an `@` name. |
| `"dm"` | The rule for private, one-to-one chats. | `"pair"` (the default) or `"block"`. Setup writes `"pair"`; leave it as it is. Today this line changes nothing: who may write to the bot in private is decided by `"allowFrom"` alone. |

Every setting is listed in [Settings: channels › Telegram](./reference/config-channels.md#telegram).

## Check it worked

1. **Telegram app:** send your bot a short message, such as `hello`.
2. The bot replies in the same chat, within a minute.
3. **Browser:** select **Activity** in the Hub's nav (under **More** on a phone). It lists the conversation.
4. For a public bot: ask someone who is not on any list to message it. The bot answers them too.

## If something is wrong

- **The bot doesn't reply at all:** check that the daemon runs. **Terminal:** `agentx daemon status` must say `Status: running`. The dashboard alone doesn't receive Telegram messages.
- **The bot ignores you:** you are not in **Who may write**. Open the account with **Edit**: you are under **Recently blocked**; select **Add**, then **Save**. (`agentx daemon logs` shows the same as `dropped message from … not in allowlist`.)
- **A public bot still ignores strangers:** open the account with **Edit** and check that **Who may write** is on **Anyone**. A bot with its own list ignores the machine list.
- **"Telegram did not accept this token":** copy the token again from @BotFather (send `/mybots`, pick the bot, **API Token**) and paste it with **Replace**.
- **"Restart needed to start @your_bot" stays:** the daemon waits until no agent is working before it restarts. **Terminal:** `agentx daemon restart --when-idle` does the same.
- **The daemon complains about the token, or the bot never connects:** if you typed a name under **Advanced**, it must match the name in `.env` exactly. Or paste the token itself with **Replace**.
- **The bot answers in a private chat but not in a group:** start the message with the agent's `@` name, such as `@helper`, and add the group's chat id to `allowFrom`.
- **Still nothing:** run `agentx doctor`, then follow [It's not answering](./help/its-not-answering.md).
