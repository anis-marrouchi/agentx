# Chat from any dashboard page

Use **Ask an agent** to ask about what you are looking at without leaving the dashboard. It needs a running dashboard and daemon, plus an agent with a working model connection. See [core setup](../requirements.md#core-setup).

On the Hub, the chat is the centre column: pick an agent in the side menu and write to it (see [Chat on the Hub](#chat-on-the-hub)). On the classic dashboard pages, such as Monitor (`/monitor`), there are two ways in: the input bar at the bottom (**Ask an agent about this page…**), and the **Ask an agent** tab on the right edge, which opens the conversation panel directly.

![The Ask an agent input bar at the bottom of a dashboard page, and the tab on the right edge](/screenshots/monitor-only-you.png)

## Ask a question

1. **Browser:** open a classic dashboard page, such as `/monitor`.
2. Select the **Ask an agent** tab on the right edge. The conversation panel opens.
3. In the panel, pick an agent from the **Agent** list.
4. To send the question to another connected machine, pick it from the **Node** list. Otherwise leave **This node**.
5. Type your question in the bottom bar, for example "Summarize what needs my attention on this page."
6. Select **Ask**.
7. Read the reply in the panel. Type again to continue the conversation.

![The open Ask an agent panel on the Monitor page, with the Agent and Node lists, a question and the agent's reply](/screenshots/chat/panel.png)

Only the dashboard's owner can use it. On the machine that runs the dashboard it just works. On another computer, when `dashboard.token` is set, sign in at `/login` first. With no token set, it only works on the dashboard's own machine.

The question carries the page you're on and its tab. Some pages also send their current filters, counts or the rows in view. All of this goes to the agent's model provider with your question (see [Your data](../your-data.md)). The agent doesn't see a picture of the page and can't browse on its own. It works with its usual tools, so if you ask it to *do* something, it really does it.

## Chat on the Hub

The Hub opens on three columns: the side menu with your agents on the left, the chat in the centre, and the chat's files on the right. The box at the bottom, the model menu, the mic and **What I asked** are described in [Try the simple shell](./hub.md#try-the-simple-shell-new-version-of-the-hub).

![The Hub: the side menu with the agents, the chat with the agent in view, and the files on the right](/screenshots/hub-shell/simple.png)

*Demo data from an earlier version: your side menu now groups the agents, and the tabs above the files have other names.*

<!-- mirage#47 step 3: the narrated "Reading a chat" video goes here, with its poster and captions. -->

### Read a chat

1. **Browser:** open `/hub`. On the left, each agent is listed once, in the group of what it is doing: **Needs you**, **Working**, **Done today** or **Off today**. The last two start folded: select the group's name to open it. See [See every agent at a glance](./hub.md#see-every-agent-at-a-glance).
2. Select an agent. Its newest conversation opens in the centre. A **Working** agent opens its live run instead. If the top line says **read only**, that conversation was on another channel, such as Telegram: select **New Hub chat** at the bottom to write to the agent here.
3. Type in the box at the bottom and press **Enter**. Your message and the agent's answer make one **turn**.
4. While the agent works, it moves to **Working**, and its answer shows word by word under **Working…**. Once it takes a first step, that line counts its time and steps, such as **Working for 42s · 3 steps**. When the run ends, the saved answer takes its place, and the agent moves to **Done today**.
5. When the agent needs your answer, it moves to **Needs you**. Select its row: its question shows above the chat, with **Yes**, **No** and **Later**. The chat itself folds behind **Whole chat**. See [Answer an agent's questions](./hub.md#answer-an-agents-questions).

The files of the agent's run are on the right, under **Run artifacts**, and its full log is on the run's [Task page](./hub.md#open-a-requests-task-page).

**Check it worked:** open the group **Done today** or **Off today**, select an agent (then **New Hub chat**, if it shows) and send "What are you working on?". The agent moves to **Working**, words appear under **Working…**, and when the answer ends the agent shows under **Done today**.

**If something is wrong:** if the box says **Not sent:** and a reason, the machine did not take the message; fix what it names and send again. If the whole answer lands at once at the end, the browser could not open the run's live output; the answer still shows when the run ends.

### Chat on the old Hub

With `dashboard.hub.react` set to `false` (see [Configuration › Operations](../reference/config-operations.md)), the Hub keeps its older layout, with a **Chat** box in a side column:

1. **Browser:** open the Hub. On a computer, the **Chat** box is the first box of the side column. Under 1180 px wide, and on a phone, select the chat button in the Hub's header instead.
2. Type your question in the Chat box and select **Ask**, or press `/` to put the cursor there. The side column becomes the chat; the feed and the open post stay where they are. On a phone the chat opens full screen, with **←** back to the page.
3. Pick who answers in **To**. A node list shows only when there is more than one machine to pick.
4. Read the reply in the panel. Type again in **Message…** and select **Send**, or press Enter (Shift+Enter for a new line).

The panel follows the answer as it is written. Scroll up to read something earlier and it stops following; a round **↓** button (**Jump to latest**) shows just above the message box. Select it to go back to the newest text and follow again. Sending a message, or opening another conversation, also goes to the newest text.

Above each answer, one line says what the agent did: **Working…** until its first step, then **Working for 42s · 3 steps** with the step in hand, and **Worked for 1m 12s · 5 steps** once it is done, with **1 failed** in red when a step failed. Select the line to open one row per step (**Read table.tsx**, **Ran npm test**); select a row to see its input and its output or error. When the agent thinks aloud, a **Thinking…** line above it folds open to its thoughts while the answer is written; finished answers keep their steps for 90 days, not their thoughts.

Earlier turns of the conversation fold to one line each: what you asked and how many replies came back. Select a line to open that turn; it stays open while the answer streams. The newest turn is always open.

Under the message box, **Goes with it** says what the Hub sends with your message: the page, the status tab, the filters that are set, the open post or run, and up to ten headlines in view. Select it to see the exact fields.

The Hub and the classic pages share the open conversation: a question asked on `/monitor` continues on the Hub, and back. While the agent is answering, the panel says **is answering**. Once its run starts, the answer streams into the panel as the agent writes it. Beside **is answering**, **Stop** ends the run, and **Open the run** opens its Task page on the Hub with the full log. A conversation stays on the machine it started on, so its next messages go there too. When the panel is closed, the stream stops and the Hub checks every 10 seconds for the answer. Under the Chat box, the last conversation stays one tap away, with a blue dot while an answer is not opened yet (on the header's chat button too).

When an agent cannot answer, its reply shows in red with **Try again** and **Ask another agent**. When the machine does not take the message, it shows **Not sent** with the machine's own reason (for example a store error), or **This node does not answer just now** when the machine cannot be reached at all. Your text stays in the message box to send again. A message spoken with the mic that fails to send shows **Not sent:** and the reason under the message box.

Chat and **New post** stay separate: the chat asks a question and leaves no post; to give an agent a task that shows on the Hub, use [Post a task](./hub.md#post-a-task).

Anyone who is not the owner sees **Chat is for the owner**, with **Sign in** when `dashboard.token` is set. The rest of the Hub stays readable.

## UI answers in Hub chat

When you write to an agent in Hub chat (in the browser or in the desktop app, which opens the Hub), the agent can answer with visual blocks instead of plain text whenever the answer is data-shaped:

- **Key numbers** side by side, with a short change line under each one.
- **Bar and line charts** for comparisons and trends, with a chart-or-table switch in the top right corner so the raw numbers are one click away.
- **Tables** with a title, column headings and an optional summary line.
- **Comparison cards** for a short list of options, each with a title, note and fact line. A card can also show a picture and a button (see [Pick a card in a reply](#pick-a-card-in-a-reply)).
- **Usage meters** showing how much of a quota window is used and when it resets.
- **Forms** with fields to fill in; the form's button sends your answers to the agent (see [Answer a form in a reply](#answer-a-form-in-a-reply)).

A data-shaped answer is drawn by default. When the answer has key numbers, a comparison, a chart, a dashboard, a few options to pick from or a form, the agent puts it in a visual block without being asked. An explanation can bring a chart or a table too when a visual helps you understand it, whether the answer is short or long. Simple questions, code and short replies stay ordinary formatted text. A dashboard comes as one block: key numbers on top, then a chart and a table side by side on a wide screen, one under the other on a phone. Blocks appear as the answer streams in; if a finished block cannot be read, the Hub falls back to showing its code instead of dropping the answer.

The agent draws only numbers it got from you, from the conversation or from its tools. When you ask for an example, a demo or a mock-up, it may make the numbers up, and the answer then says they are made up.

Only written Hub and desktop chat turns receive the UI answer rule:

- **Spoken turns** (using the microphone button in Hub chat, the desktop orb or AgentX Voice) stay plain spoken text with no UI blocks.
- **Task pages** show an agent's replies as plain text, so a task thread started from another channel does not get the rule.
- **Other channels** (the phone app, Telegram, WhatsApp, GitLab and GitHub) keep their own format and do not receive UI blocks.

To turn UI answers off for one agent, set `richMessages` to `false` in [Settings: agents and runtime](../reference/config-agents.md). The agent is then not told about UI blocks and replies in plain text. To keep the blocks but not ask for a visual with explanations, set `visualAnswers` to `false` instead.

![An agent's UI answer in Hub chat: key numbers, a bar chart with its chart-or-table switch, and comparison cards](/screenshots/chat/ui-answers.png)

*Demo data; your answers will differ.*

![A dashboard answer in Hub chat: key numbers, then a bar chart and a table side by side](/screenshots/chat/openui-parts/finance-light-1440.png)

## Continue or start over

1. To reopen an earlier conversation, select **History** in the panel, then pick one.
2. To remove one, select **×** next to it in **History**. If the dashboard cannot remove it, **History** says **Not deleted. Try again.** and the conversation stays.
3. To start fresh, select **New**.
4. To close the panel, select **×** or press Escape. When another Hub window (a workflow or a settings confirmation) is open on top, Escape closes that window first and the panel stays open.

The browser remembers which conversation was open; the conversations themselves are stored by the dashboard. Drag the panel's left edge to resize it (or focus it and use the arrow keys). The small handle above the bottom bar hides and shows the bar.

The workflow editor has its own assistant, **Ask AI to build…**, which proposes workflows. See [Describe what you want](../automations/describe-it.md).

## Answer a form in a reply

When an agent's reply in Hub chat shows a form (for example trip dates and a city), fill in the fields and select its button. Your answers go to the agent as your next message in that chat, one line per field, and the form shows **Sent to the chat.** The button sends once: a second tap, or a tap while it is sending, sends nothing. If it shows **Not sent. Try again.**, select the button again.

A form is filled in only in Hub chat (in the browser or in the desktop app). While the reply is still being written, and anywhere else a form is shown, its fields are locked and it says **Answer in the chat for now.**

## Pick a card in a reply

When an agent's reply shows cards with a button (for example **Book** under each hotel), select the button on the one you want. The Hub sends `<button>: <card title>` to the agent as your next message, for example `Book: Hotel Lune`, and the card shows **Sent to the chat.** Each card's button sends once, like a form's. Every card has its own button, so selecting **Book** on two cards sends two messages; use that to ask about more than one option. While the reply is still being written, and outside Hub chat, the buttons are locked.

A card picture is shown only when its address starts with `https://`; otherwise the card shows no picture, and a picture that fails to load is hidden. The agent is told to use only picture addresses it was given or found with a tool. When a reply shows a picture, your browser loads it straight from the site that hosts it, which can see that the picture was requested (no page address is sent with it).

![Cards with a picture and a Book button in a Hub chat reply](/screenshots/chat/openui-parts/hotels-light-1440.png)

## Check it worked

1. **Browser:** open the panel. The **Agent** list shows your agents (not **Loading agents…**).
2. Ask a question about the page. A reply appears in the panel.
3. Select **History**. Your conversation is listed.
4. Ask a second question that needs a long answer. Your first question folds to one line. While the answer streams, scroll up: the **↓** button shows. Select it: the panel is back at the newest text and keeps following.
5. In Hub chat, ask something that makes the agent read a file. While it works, the line above the answer counts its steps; once done it says **Worked for …**. Select it: one row per step shows.
6. In Hub chat, ask a data-shaped question, for example "Compare weekly ad spend across four weeks with totals and a bar chart." The reply shows key numbers and a chart; select the table button in the chart's top right corner to switch to its table view and back.

## If something is wrong

- **The Agent list says agents unavailable:** the dashboard can't reach the daemon. **Terminal:** run `agentx daemon status`. See [It's not answering](../help/its-not-answering.md).
- **A question sent to another machine fails:** check the connection between the machines. See [Tailscale setup](../jobs/tailscale.md).
- **The chat says "That machine refused this dashboard's token":** the daemon on another machine needs a mesh token, and `dashboard.token` does not count. Give that machine's `dashboard.daemons` entry a token its daemon accepts, or leave the entry's token out and set `MESH_TOKEN` in the dashboard's environment, then restart the dashboard. A daemon on the dashboard's own machine needs no token, so run the dashboard beside its main daemon (`dashboard.daemonUrl`): with `dashboard.token` set, that token is the only one sent to it.
- **No reply, or an error about the model:** the agent's model connection isn't working. Try the agent with **Test drive** in [Settings](./settings.md).
- **The panel says "Sign in to ask an agent from this page", or History says "Sign in to see past conversations":** the dashboard did not recognise you as its owner. Select **Sign in**, enter the dashboard token, and you come back to the same page. With no `dashboard.token` set, open the dashboard on its own machine instead.
- **History says "Not deleted. Try again.":** the dashboard did not remove the conversation. Select **×** again; if it keeps failing, check the daemon. **Terminal:** run `agentx daemon status`.
- **The chat says "Not sent" with a reason:** the machine got the message but could not take it; the reason is the machine's own error. Fix what it names (for example a full disk or a locked store), then send again. **Terminal:** run `agentx daemon status` on that machine. If it says **This node does not answer just now**, the machine cannot be reached: see [It's not answering](../help/its-not-answering.md).
- **Stop says "Not stopped. Try again":** the machine running the answer did not take the stop. Select it again, or open the run with **Open the run** and stop it there.
- **The answer only shows when it is finished, with no text arriving as it is written:** the panel can't reach the run's stream, so it falls back to checking every few seconds. The answer still lands. A Hub served by the daemon itself, rather than the dashboard, has no stream.
- **An answer has no Worked for line:** the agent used no tools for it, or its run is older than 90 days, so its steps are no longer kept.
- **The ↓ button does not show when you scroll up:** the conversation is shorter than the panel, so there is nothing below to jump to. On a phone's Task page the whole page scrolls instead of the conversation pane, so the button does not show there.
- **An answer shows a raw `openui` code block instead of a chart or cards:** the agent wrote a block that did not match the Hub's parts (for example an unknown part name or missing argument), so the Hub fell back to showing the code. Ask the agent to try again, or read the values from the code block.
- **An agent never answers with charts or cards in Hub chat:** the agent draws a block for data-shaped answers and for explanations a visual helps with, so ask for a chart, comparison or dashboard directly. If it still never uses them, check that `richMessages` is not set to `false` for that agent in [Settings: agents and runtime](../reference/config-agents.md), and that you typed the message rather than using the microphone.
- **Costs:** every question uses the chosen agent's normal model and billing.
