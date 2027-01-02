# Settings — connect the team

Settings is where you manage agents, the apps they answer from, schedules and access. It is a page of the [Hub](./hub.md#change-settings), for the owner only. Everything here is saved to `agentx.json`, the AgentX settings file on your machine. When you save, the running daemon (the AgentX background service) picks up the change on its own. Saving does not start a stopped daemon.

![Settings on the Hub: the grouped sections on the left and one card per agent, in the isolated demo](/screenshots/wall/settings.png)

*The demo's agent is local and uses scripted replies.*

The sections are listed on the left in four groups:

| Section | What it's for |
|---|---|
| **Agents** | Your agents: select one to change it or give it a **Test drive** |
| **Channels** | The chat apps and developer tools agents answer from (Telegram, WhatsApp, Email, Slack, Discord, GitLab, GitHub, Calls) |
| **Schedules** | Jobs an agent runs on a timer, and the wiki notes inbox. See [Send a daily report](../jobs/daily-report.md) |
| **Webhooks** | Addresses other services call when something happens there |
| **Mesh** | Other AgentX machines this one shares work with. See [Add a second machine](../jobs/second-machine.md) |
| **Boards** | The task boards over your GitLab projects |
| **Actions** | Reusable commands and web calls that workflows can run |
| **Inbox** | How the inbox reaches you (notifications), and approvals. See [Notifications](../jobs/notifications.md) |
| **Requests** | Open requests and plans |
| **Guests**, **People** | Who else may use your agents, and the people they work with. Both open pages of their own |
| **Tokens** | Access tokens: passwords for scripts and other machines that talk to AgentX |
| **Health** | Agents online, channels, and what needs you |
| **Screen capture** | How agents see the screen |
| **Advanced** | The whole settings file, to read or edit directly |
| **Layout** | Simple or full, and what the Hub shows. See [Layout](#layout) |

A **Business** section (org chart, projects, and which chat belongs to which client) appears only when the business features are switched on (`business.enabled` in `agentx.json`).

The **Org chart** part of Business is the same editor as [Edit org](./org.md#edit-the-org-chart) on `/org`: pick a member, a relation and a target from lists, then select **Save the move**. There are no agent ids to type. An org chart change applies at once. Projects, clients and the contact map apply when the daemon next starts.

![Settings → Business: the org chart editor asks before a new dotted line is saved, in the isolated demo](/screenshots/settings/business-org.png)

![The same editor on a phone, in the isolated demo](/screenshots/settings/business-org-phone.png)

*Scripted demo data; your team's names will differ.*

To check it worked, open `/org`: it shows the same chart, with the change. If a change is refused, the editor's status line says why, and nothing is saved. Each agent's working hours (start, end and days) are set here too, with **Save hours**; see [Set an agent's working hours](./org.md#set-an-agent-s-working-hours).

`/admin`, the old Settings address, opens this page. `/hub#page=settings&section=` followed by a section's name, such as `/hub#page=settings&section=channels`, opens that section directly.

### The new Settings

When the Hub is drawn in React, **Settings** in the side menu, in ⌘K Pages and in the top bar opens the new Settings (`/hub#page=settings-preview`). It has one menu, its own, and **Back to app** at the top returns you to the Hub. The Hub's side menu is hidden while it is open.

Old addresses still work: `/hub#page=settings&section=<name>` opens the matching pane of the new Settings. For example, `section=channels` opens **Channels**, `section=tokens` opens **General › Tokens**, and `section=agents&agent=coder` opens the Agent pane on @coder. One difference: org-setup's **Add agent here** now opens **General › Add agent** without the manager filled in.

The old page stays for viewers the new Settings is not drawn for (the legacy Hub), and for the few panes the new Settings links to with `old=1`.

## Add an agent

1. **Browser:** in **Settings**, open **General** and select **Add agent**.
2. Type the agent id and its name.
3. Optional: under **Picture**, select **Choose** and pick a PNG, JPEG or WebP file of up to 1 MB. It is cut to a square.
4. Under **Computer**, pick the machine it runs on. The list shows this computer and each linked machine the dashboard has a token for (see [Mesh](#mesh)). The agent and its workspace are made on that machine.
5. Fill in the wake words, the AI engine and, if you want, a model, then select **Add agent**.
6. On the machine you picked, run `agentx daemon restart --when-idle`. The agent starts after the restart.

If the picture is refused after the agent is made, the agent stays and the dialog says why. Set the picture again on the agent's profile, from the Hub of the machine it runs on.

## Try an agent

1. **Browser:** open the Hub and select **Settings**. **Agents** opens first.
2. Select the agent's card.
3. Under **Test drive**, type a small task with an answer you can check, and select **Send**.
4. Read the reply under it. Test drives use the agent's real model, so they may cost money.

## Connect a chat app

![Settings › Channels with the Telegram connection](/screenshots/settings-channels.png)

1. **Browser:** in **Settings**, select **Channels**.
2. Select the app at the top, such as **Telegram**.
3. Follow that app's form. For Telegram, see [Connect Telegram](../connect-telegram.md): the form asks for the *name* of the setting that holds the bot token, and the token itself goes in the `.env` file next to `agentx.json`, never in the dashboard.

A set-up connection does not mean it is live: it shows **on** only when the channel is switched on.

## Create an access token

![Settings › Tokens with the Make a token form](/screenshots/settings-tokens.png)

1. **Browser:** in **Settings**, select **Tokens**.
2. Under **Make a token**, type a **Name** that says who it's for.
3. Tick the **Scopes** it needs. Pick the fewest that work.
4. Optionally set **Expires after (days)**.
5. Select **Make token**.
6. Copy the token straight away with **Copy**. It's shown only once.

Keep tokens out of screenshots, chats and support requests. See [Keep it safe](../jobs/keep-it-safe.md).

## Review schedules

![Settings › Schedules with the demo's schedules and the Add a schedule form](/screenshots/settings-crons.png)

1. **Browser:** in **Settings**, select **Schedules**.
2. For each schedule, check its time, the agent it runs as, and what it does.
3. Read the owner's verdict line under each schedule. Below the list, check the sensors (last reading and wakes) and any host job past its `until`. See [sensors](../reference/config-automation.md#sensors) and [allowed host jobs](../reference/config-automation.md#allowedhostjobs).

## Webhooks

A webhook is an address you give to another service, such as GitHub, GitLab, Sentry or Stripe. When something happens there (a pull request opens, an error fires, an invoice is paid), that service sends a message to the address. AgentX turns it into a readable summary and hands it to the agent you picked.

Each webhook you add is listed with:

- a status: **receiving**, **off**, or **signing secret missing** (no secret is set, so anyone who knows the address can post to it);
- its source and the agent it goes to;
- the address, in the form `POST <daemon address>/webhook/<agent>/<source>`, with a **Copy** button;
- **Turn off** / **Turn on** and **Delete** buttons;
- a folded **Routing: event triggers and the default workflow** section.

The form fields map to one entry in `webhooks` in `agentx.json` ([reference](../reference/config-automation.md#webhooks)):

| Field | Setting | What it means |
|---|---|---|
| **Name** | `id` | A short name for this entry. Lowercase letters, digits, `-` and `_` only. |
| **Source** | `source` | The service that will call. GitLab, GitHub, Sentry, Stripe, Vercel, Odoo and HubSpot are fully supported. Discord, Slack and Custom are received but don't start workflow hooks. |
| **Agent** | `agentId` | The agent that gets the message. |
| **Signing secret, as an environment variable name** | `secretEnv` | The *name* of a variable in `.env` that holds the shared secret, for example `EXAMPLE_WEBHOOK_SECRET`. When set, calls without the right signature are refused. |
| **Description** | `description` | A note for yourself. |

In **Routing**, you can send an event type to a workflow instead of the agent. An event type is the kind of event the service reports, such as `issues.opened` for GitHub. Each pair you add is saved under `triggers`. The default workflow (`defaultWorkflow`) runs for events that no trigger matches. With neither set, the agent gets every event.

### Add a webhook

1. **Terminal:** add the shared secret to the `.env` file next to `agentx.json`, for example `EXAMPLE_WEBHOOK_SECRET=<a long random value>`.
2. **Browser:** in **Settings**, select **Webhooks**.
3. Under **Add a webhook**, type a **Name**, such as `example-github`.
4. Pick the **Source** and the **Agent**.
5. In **Signing secret, as an environment variable name**, type the variable name from step 1, such as `EXAMPLE_WEBHOOK_SECRET`.
6. Select **Add webhook**. The new webhook appears in the list.
7. On it, select **Copy** to copy the address.
8. **Browser:** in the other service's webhook settings, paste the address and the same secret value, then save there.

![Settings › Webhooks with one receiving webhook and the Add a webhook form](/screenshots/settings/webhooks.png)

To route events to workflows:

1. **Browser:** on the webhook, open **Routing: event triggers and the default workflow**.
2. Type an event type and a workflow id, then select **Add trigger**.
3. Optional: type a default workflow and select **Save default**.

![The opened Routing section of a webhook, with one event type sent to a workflow](/screenshots/settings/webhook-routing.png)

The address must be reachable from the other service. A daemon that only listens on `127.0.0.1` can't be called from the internet.

## Mesh

The mesh links this AgentX to AgentX on other machines, so agents on one machine can hand work to agents on another. You only need it if you run AgentX in more than one place. For the full walk-through, see [Add a second machine](../jobs/second-machine.md).

The top card says whether the mesh is **on** or **off**, how many peers this machine is linked to, and has the **Mesh on** switch (`mesh.enabled`). Below it, **Peers** lists each peer (another AgentX machine) with its address, a **Remove** button, and a status: **token set** when a token is saved for it, **no token** when not.

| Field | Setting | What it means |
|---|---|---|
| **Peer name** | `mesh.peers[].name` | A label for the other machine. |
| **Address** | `mesh.peers[].url` | The other machine's daemon address, starting with `http://` or `https://`, for example `http://peer.example.com:18800`. |
| **Token, as an environment variable name** | `mesh.peers[].token` | The *name* of a variable in `.env` that holds the token this machine sends to the peer. Use a token with the `mesh:peer` scope, made on the peer's **Tokens** section. |
| **Every (seconds)** | `mesh.healthCheck.interval` | How often this machine checks each peer is alive, 5 to 3600. Default 60. |
| **Gives up after (seconds)** | `mesh.healthCheck.timeout` | How long to wait for an answer, 1 to 60. Default 10. |

See the [mesh settings reference](../reference/config-operations.md#mesh) for every field.

### Add a mesh peer

1. **Browser:** on the other machine's dashboard, open **Settings** › **Tokens** and make a token with the `mesh:peer` scope. Copy it.
2. **Terminal:** on this machine, add it to the `.env` file next to `agentx.json`, for example `PEER_TOKEN=<the token>`.
3. **Browser:** on this machine, in **Settings**, select **Mesh**.
4. Open **Add a peer** and type a **Peer name**.
5. Type the other machine's **Address**.
6. In **Token, as an environment variable name**, type the variable name from step 2, such as `PEER_TOKEN`.
7. Select **Add peer**. Adding a peer also switches the mesh on.

![Settings › Mesh with the mesh on, two peers and the Add a peer form](/screenshots/settings/mesh.png)

To change how often peers are checked:

1. **Browser:** under **Health check**, change **Every (seconds)** or **Gives up after (seconds)**.
2. Select **Save**.

![The Health check card on Settings › Mesh, with its two fields](/screenshots/settings/mesh-cadence.png)

## Voice

**Settings › Voice** (under **Connections**) sets how the orb talks with you:

- **Talk engine:** **Classic, turn by turn** (you speak, then the agent answers) **Qwen Live, full duplex** (it listens while it speaks, and keeps talking while an agent works), **Gemini Live, full duplex** (Google's Live Duplex 1, opt-in; see below), **Captions only** (your words become actions on the screen, with no spoken reply; see **Caption mode** below), or **Agent voice, hands-free** (your agent answers, each sentence spoken in its ElevenLabs voice as soon as it is written; it was called Claude voice before [#3583](https://github.com/anis-marrouchi/agentx/issues/3583), and its saved id is still `claude`). Saved as `voice.live.engine`.
- **Speaking voice:** **Mac voices** or **ElevenLabs**, for classic answers, narration and calls. Saved as `voice.provider`.
- **Phone Chat:** **Hold to talk** or **Live conversation**, for the microphone in the phone app's Chat. The phone's own **More › Settings** has the same choice. Saved as `voice.phone.mode`.
- **Qwen Live:** the **API key**, the **Workspace** (the first part of your Model Studio endpoint address, such as `llm-…` or `ws-…`; copy it as it is) and the **Region**. **Model** is under **Advanced**.

**Test the connection** opens a Qwen Live session with the saved settings, then closes it, and says **Connected** or why it failed.

Each live talk's audio seconds are kept in `~/.agentx/voice-live-usage.jsonl` for 90 days. Saving a new engine, key or region ends any live talk that is open; the next one uses the new settings.

The key goes to this machine's `.env` as `QWEN_LIVE_API_KEY`, and `agentx.json` refers to it as `"${QWEN_LIVE_API_KEY}"`. The page only shows whether a key is set. To change it, select **Replace**. A key typed straight into `agentx.json` is refused when the daemon loads.

With **Qwen Live** picked, the desktop orb talks in full duplex:

1. Press the orb (or the talk key) once to start a live talk. You do not need to hold it: talk any time, and cut in while it speaks.
   - **Start talking at the ready sound.** The orb listens from your press, while the talk is still connecting ("Listening. Still connecting…"). What you say is kept in the orb and is sent, from your first word, as soon as the talk is open. Nothing from before the press is recorded.
   - **Changed your mind?** Press again, or press Escape on the orb, while it connects: the talk does not open and what you said is dropped.
   - **The talk does not open.** If you held the orb, what you said goes on turn by turn. After a quick tap nothing is kept, and the orb says why.
2. Ask a real question or for something to be done. The voice hands it to the agent at once, says a short line such as "Let me check", and tells you the agent's answer from its first sentence on, while the agent finishes. If you are talking when an answer comes in, the voice waits until you stop.
   - **A late answer is named first** (Qwen Live and Gemini Live, [#3346](https://github.com/anis-marrouchi/agentx/issues/3346)). If you have moved on to something else by the time the answer comes in, the voice first gives a short name for what it answers, such as "About the deploy:", and then tells it. The log shows `answer is late (exchange … asked it, now …)`.
   - **An urgent answer goes first.** The agent can mark an answer urgent by starting it with `URGENT: <why>`, but only when waiting would cause harm or a yes is needed before a deadline. That answer waits for you to stop talking, but not for the voice to finish what it is saying, and it goes ahead of anything else waiting to be said. The log shows `answer is urgent (…): it goes first, after the person`.
   - On these two engines, an answer cannot be replaced or cancelled by a later turn as it can with Agent voice. To drop work that is still running, say "stop".
3. Press the orb again to end the talk.

The live voice speaks as the agent picked on the orb: it starts from that agent's persona (the first paragraph of its system prompt) and the last turns of its newest Hub chat, so it carries on what you were talking about. What you say and what it answers are added to that chat, and the next talk remembers them.

During a live talk, with either engine, the line under the orb says whether it is listening or speaking and what you can do: talk to cut in, or press the orb to end. With Agent voice, the pill also shows the words being said, each line as its audio starts, with that hint in small grey text under them. Short lines such as "Let me check" are not shown, so the pill keeps saying what the agent is doing while a tool runs. If you cut in, lines not yet said are dropped. Qwen Live shows only the hint. **Mute** (or the **M** key on the orb) mutes your microphone: the talk goes on, but the voice hears silence, so echo and room noise don't reach it and nothing cuts in. The line then says "Muted". Press **Unmute** to talk again, or **End** to end the talk.

If you leave a talk open while the agent is still working on something you asked, and say nothing for two minutes (muted counts as saying nothing), the agent ends the talk itself. The orb says "I'm closing the talk and carrying on with the work. You'll get the answer in the chat." and closes. The work is not stopped: when it is done, its answer is added to the agent's Hub chat and sent to you as a notification. Pressing **End** yourself still stops the work, as before. With no work running, an open talk stays open. The daemon's log says `[voice-live] … owner quiet … the agent ends the talk, the work goes on`, and the talk's usage row has the reason `agent_ended` ([#3076](https://github.com/anis-marrouchi/agentx/issues/3076)).

If Qwen Live cannot start or drops, the orb says why and goes back to talking turn by turn.

**What Qwen Live receives.** During a talk, these go to Alibaba Cloud in the **Region** you picked (Singapore or Beijing):

- the sound from your microphone, unless you muted it;
- the first paragraph of the agent's instructions, and up to 10 recent turns of its Hub chat;
- the results it reads out to you: the agent's answers, and the result of each screen command. These are text, and can mention what is on your screen.
- the speaking style, the opener of a call, and the messages relayed from a call during the talk. These are text too.

**No picture of your screen is sent to Qwen Live.** **Share my screen with Gemini** works with Gemini Live only.

**Gemini Live** ([#3449](https://github.com/anis-marrouchi/agentx/issues/3449)) is opt-in: pick it in **Talk engine**, then paste a Google AI Studio key under **Service keys** (saved to `.env` as `GEMINI_API_KEY`). Until the key is saved, the orb talks turn by turn. With the key saved, the orb opens a Gemini Live talk and the pill names it, for example **Nadia · Gemini Live** ([#3463](https://github.com/anis-marrouchi/agentx/issues/3463)). A desktop app built before this change talks live with Gemini too, but its pill says **Claude voice**; update the app to see **Gemini Live**. It talks the same way as Qwen Live, with these differences:

- The model is **Live Duplex 1** (`gemini-live-duplex-1`); **Live 1** (`gemini-live-1`) is under **Engine model**. The voice is `Fola`.
- A task the voice hands to the agent comes back as one whole answer, not sentence by sentence. Words that come later (more of a result, a call to relay) wait until the voice asks for news.
- Its voice runs 2–3 seconds ahead of what you hear, so the orb drops what it has queued as soon as you start speaking.
- Google bills each minute of the talk ($0.09 a minute on the paid tier). The free tier allows one talk at a time and five a day.

**Caption mode** ([#3668](https://github.com/anis-marrouchi/agentx/issues/3668)) has no talking model. Pick **Captions only** in **Talk engine** (saved as `voice.live.engine: "caption"`), then choose who writes your words down in **Hears with**, and which Claude model plans the actions in **Talk model** (see [Live talk settings](#live-talk-settings)). To leave it, pick another engine. Press the orb to start, as with the other live engines. Each thing you say is written down by the speech-to-text job (**This computer** needs no key). If it is a short command such as "scroll down", it runs at once. Otherwise it goes straight to the screen actions (read the screen, act, read again), with no chat turn. Nothing is spoken back: the agent's own reply is shown as captions, one short line of at most eight words after the other, each up long enough to read ([#3822](https://github.com/anis-marrouchi/agentx/issues/3822)). Your own words are never shown. The captions are white, size 22, on a dark card at the bottom of the screen, so they read on light and dark screens. Say "bigger" or "smaller" at any time, also while the agent works or waits for your yes. "Looking at the screen…" is up until the first line comes, and the last line fades after 30 seconds. The agent's bubble stays empty; its card keeps the name, **×** and **Skip**. An answer is at most about three lines: for a long one, use a talking engine. If something fails, the panel says so ("Could not …") for 30 seconds. Send, delete, pay and post still wait for your yes: the question is shown whole and stays while it waits, and your next spoken words answer it. It acts on a short pause: after 400 ms of quiet (600 ms after longer speech), once your words are written down. To be ready sooner, it starts writing them down 200 ms before that; if you go on talking, it writes them down again, and a cloud speech-to-text service bills that short extra audio. It waits the full 2 seconds when the sentence is still open ("open the", "write to Sam and"), when you are dictating ("type hello"), and for anything that sends, deletes, pays, posts or confirms, including your yes. "Stop" never waits. If you go on talking after it has started, the new words go to the work under way. For a longer pause every time, set `voice.live.turnPauseMs`: once it is in `agentx.json`, at any value, caption mode waits that long for everything but "stop". The pill says **Caption mode**; a desktop app built before this change treats it as the classic engine, so update the app. The daemon's log has one line per turn, timed from your last sound, so the wait for quiet is included, for example `[voice-caption] live-1a2b act "open the settings": heard 410 ms, first caption 2050 ms, first action 2310 ms, done 5120 ms (goal reached)`.

![Settings › Voice with Captions only picked: Hears with and Talk model are shown, Speaks with is gone](/screenshots/voice/settings-captions-only-light.png)

![The same pane in dark mode](/screenshots/voice/settings-captions-only-dark.png)

![Caption mode at work: the agent's reply as one short white line at the bottom of the screen; the card by the agent's cursor has only its name](/screenshots/voice/caption-panel-step.png)

![Caption mode asking before it sends: the question stays up until you answer](/screenshots/voice/caption-panel-question.png)

`pnpm bench:voice:gemini` measures the time from the end of a spoken question to Gemini's first word, and with `--cut`, how long its audio keeps coming after you cut in. `--out <dir>` saves each answer as a WAV file. `pnpm bench:voice:late` runs one real talk whose answer comes 30 seconds late (`--wait` changes that) and prints when it was ready, delivered and spoken; `--no-call` tests the spoken reminder.

`pnpm voice:gate` is the spoken speed test, a step of every release ([#3597](https://github.com/anis-marrouchi/agentx/issues/3597)). It speaks each short command of the checklist (stop, scroll, keys, copy and paste, window, open, type, click) into a real Agent voice talk and times it from the end of speech to the action done. A command that goes to the agent instead, does nothing, or misses its target in 2 of 3 runs fails the release. A known gap with a fix date is shown as `gap` and fails only after that date. Speech to text and the action itself are simulated, so it runs without a microphone or screen: `--stt-ms 4000` shows what you feel with a slower speech to text, `--only copy` runs one command, `--json` gives one line per command.

`npx tsx bench/voice-qwen-live.ts` speaks short screen commands to the real Qwen Live, and with `--engine gemini` to the real Gemini Live, so you can compare them. For each command it prints how it was understood, what was done, and how long after the end of the speech. Nothing on your screen is touched. It needs that engine's key, and uses about a minute and a half of a live talk.

`pnpm voice:bench` compares the three talk engines, Agent voice, Gemini and Qwen, on seven scenarios: simple key, type, click, scroll, minimize, three commands in a row, and five quick "press left" ([#3612](https://github.com/anis-marrouchi/agentx/issues/3612)). For each line it gives the time from the last word to the action's start and end, against the bar (300 ms, 1 s for click). `--soak 200` adds one long talk of 200 commands per engine. It compares the first 50 and the last 50, and checks that the queue is empty at the end and that the talk did not grow. Speech to text and actions are simulated the same way (`--stt-ms`), so it runs anywhere. `--audio` and `--hold` use real recorded speech and the real Whisper worker; Whisper needs ffmpeg, so run those on a machine where it is allowed.

Each agent speaks with its own live voice: a man's voice (`daniel`), or a woman's (`hannah`) when the agent's `voice.gender` is `female`. To pick another, set `voice.qwen` on the agent in `agentx.json`, such as `"qwen": "eric_v3.1"`. Other men's voices are `david_v3.1` and `andy_v3.1`. These are for the 3.1 model. The 4.0 realtime preview has its own voices (`zhixia`, `yunshu`, `xiaoman`, `wanfeng`, `qingyou`, `poxiao`, `maiya`, `wulong`, `xuesong`); with any other name it speaks with its default voice. If Qwen does not accept the name, the talk does not start, and the daemon's error log lists the voices Qwen accepts.

A task the voice hands to the agent runs as the agent's own turn in its voice chat, with its tools and memory, the same way as with Agent voice. The conversation comes first: the task starts at once, beside the agent's other runs and the talk's earlier tasks, and does not count towards the agent's limit ([more](./voice.md#ask-while-the-agent-is-busy)). The daemon's error log shows the wait for each answer:

- `[voice-live] … voice answered …ms after the last words heard`: the time to the voice's first sound after you stop talking.
- `[voice-live] … task … answered in …ms; handed over …ms after the last words, held …ms before it started, …, first text …ms, first part sent …ms`: how long the voice took to hand the task over, how long low memory or a full disk held it, and when the agent's first words and the first part reached the voice.
- `[voice-live] … task … voiced …ms after its part was sent`: the time from that part to the voice saying it. It is written only when the voice's own words carry the part's key words, such as a version number, not when the voice only says "still checking" ([#3620](https://github.com/anis-marrouchi/agentx/issues/3620)).
- `[voice-live] … task …: the voice started …ms after its part was sent`: the voice made a sound after the part came; it does not yet show the part was said.
- `[voice-live] … task …: the voice said nothing …ms after its part was sent: … part(s) sent again`: Qwen Live got the part and stayed silent, so AgentX sent it once more.
- `[voice-live] … task … never voiced: sent …ms before the end (…)`: the talk ended and the voice never said that part. The reason is in brackets: you spoke first, it was sent twice, the voice said nothing, or the voice spoke in other words. The line that a task still waits for its agent is not an answer: it is not logged this way, not sent again when the voice stays silent, and dropped when the answer comes first.
- `[voice-live] … Qwen Live reports its replies`: logged once in a talk, when Qwen first says it started a reply.
- `[voice-live] … task … failed and the voice said "…": the failure is sent again`: the task failed and Qwen Live said something else, such as that it was done. AgentX asks it once more to tell you it did not work.
- `[voice-live] … task … not run: task … already took the same words`: the voice handed over something that was already running, so it runs once ([#3740](https://github.com/anis-marrouchi/agentx/issues/3740)).

With **Agent voice** picked, the orb talks hands-free with the agent itself:

1. Press the orb once to start. Talk any time; 2 seconds of quiet ends what you said, so a short pause to think does not. If your words end on a word such as "and", "so" or "the", a cut word, "..." or a comma, the voice waits 2 seconds more, and anything you say then is answered together with them. To change the pause, or to have short commands done sooner, see [Live talk settings](#live-talk-settings).
2. ElevenLabs writes down what you said, and the orb's agent answers as a normal run, with its own identity and voice rules. Each sentence is said in the agent's ElevenLabs voice as soon as it is written.
3. Start speaking while it talks to cut in: the voice stops and the agent's run is stopped. The agent's process stays open, so your next words get an answer as fast as the first. Anything you say while the agent is still thinking is added to your question. Words you say once it has started answering, without speaking over the voice (for example while it runs a step), are answered right after that answer ends: no answer is dropped.
   While the agent runs a step and the voice is quiet, the voice says a short human line, such as **Wait, let me have a look at it** or **One moment, I'm checking that**, so the wait is not silent. What the agent is doing, such as **Checking GitHub**, is shown on the orb, never spoken: no tool, command, path or id is said. The voice waits while you speak, never says the same line twice in a row, and says at most one such line every 1.5 seconds. Each one leaves a `said a filler line … ms after the call` line in the log.
   Voices further away in the room, such as children talking, are not taken as you. After your first words, the voice learns how loud you speak, and a new turn or a cut-in has to reach half of that. What is written down as only a noise tag, such as `(children talking)`, or only a sound such as "Hmm" is dropped without a reply. When the talk ends, a `room:` line in the log gives the room level, your level, how many far voices were kept out and how many turns were dropped. It has no audio and no words.
4. Press the orb again to end the talk.

Voice turns run at low effort, so the agent starts speaking after a short think instead of a long one.

**A lighter model to talk.** Under **Talk engine**, **Engine model** picks the model the spoken turn runs on: **The agent's own model** (the default, as before), **Sonnet 5.5 to talk** or **Haiku 5.5 to talk**. Saved as `voice.jobs.live.model`. With a lighter model, the voice answers short questions itself, quickly. When a question needs real work (looking things up, reading files, running commands, sending), it says a short line such as "Sure, I'm on it" and hands the work to the agent's own model, which runs it in the background in its own chat (`voice-work:<agent>`) with its tools and memory. You can keep talking meanwhile. When the work is done, its answer is written to the chat at once and held for a pause in the talk ([#3346](https://github.com/anis-marrouchi/agentx/issues/3346)). It is not said over you or in the middle of another answer. At the pause it is said after a short name for what you asked, such as "About the deploy:" (or "About what you asked earlier:" when the talk model gave no name). A turn that runs while the answer is held is told it. If that turn gives the answer itself, the answer is not said again (`told hand-over … is not said again` in the log). Cut in on the name and the answer waits for the next pause; cut in after some of it was said and it is not said again, and the next turn is told where it was cut. Several answers held at once are all said at the same pause, oldest first, each after its own name; if you start talking during them, the ones not yet said wait for the next pause. If you ask for the same thing again in a new way, the new turn ends with `REPLACES: <n>` and the old answer is not said once the new one is in (it stays in the chat); if the new work fails, the old answer is said after all. Say you no longer want it ("never mind") and the turn ends with `CANCELS: <n>`: the answer is not said, only written to the chat. The agent's model can mark an answer urgent by starting it with `URGENT: <why>` (only when waiting would cause harm or a yes is needed before a deadline): it is said right after the sentence being said, then the current answer carries on; it is never said over you. Work still running after 15 minutes is stopped and said as failed, after its name (`stopped at the cap` in the log). When the talk ends, any answer that was not said in full is also sent to you as a notification; when a guest leaves, theirs are not said and stay in the chat (`the guest left (it is in the chat)` in the log). Held answers are kept in memory only, so a daemon restart loses the ones not said yet (they are still in the chat). The log shows `late result held for a pause` and `late result said after … ms held`, as well as `handed work to the agent's model` and `handed-over work done after … ms`, and the turn's timings line shows `handed work over`.

So that it answers fast, the lighter model has no tools of its own except the screen tool (`agentx_computer`), for a quick show, scroll or click. Anything else it hands over. Its talk starts again from the last few lines once a turn reaches 40,000 tokens, so a turn never reads the whole long talk again ([#3410](https://github.com/anis-marrouchi/agentx/issues/3410)). The timings line shows `read … tokens` for each turn. The log shows `session profile for voice: talk only` when it starts and `talk rotation` when it starts again.

**Steps of handed-over work.** While the agent works, the voice (Agent voice and Gemini Live) says each step as it starts, in plain words such as "Reading a web page", and says when a step did not work ([#3476](https://github.com/anis-marrouchi/agentx/issues/3476)). On Agent voice, a finished step is said only when it is a screen action with a short, safe result, such as "Clicked New game" or "Pressed left". Any other finished step stays quiet, and no path, command, id, link or typed text is ever said. In the agent's own words a path becomes "a file" and a link "a link". The log line `work step … done "…" (result 16 chars)` gives the length of the result, never its words.

**Gemini Live hears what each step did and found.** On Gemini Live, each step also says what it acted on and what came back ([#3565](https://github.com/anis-marrouchi/agentx/issues/3565)). For example, "Running a command: Merge PR 12", then "Running a command (Merge PR 12) returned: Merged pull request 12". What it acted on is the command's own short description, a file's name, a search, a site's name or a PR number. What came back is the first lines of the result, or a count such as "40 lines" or "3 results". Before Gemini gets them, keys and tokens are replaced by `[redacted]`, a path becomes "a file" and a link "a link". The voice uses these words to answer you; it does not read every step out. Each update starts with the time it reached the voice, such as `[14:05:09]`. The log gives only their lengths, as `(detail 13 chars)` and `(found 40 chars)`.

**Ask the voice what it received.** On Gemini Live, ask "what is it doing now?" or "what did you receive, and when?". The voice reads back the updates it got in this talk, oldest first, each with its time, and answers only from them. If nothing came in yet, it says so. When the handed-over work finishes, its answer goes to the voice at once. If you are speaking, it waits until the voice has answered you. The voice's request stays open while the work runs, so the answer reaches it the moment it is ready, however long the work takes ([#3476](https://github.com/anis-marrouchi/agentx/issues/3476)). If the voice has no open request and does not ask for news itself, AgentX plays it a short spoken reminder, "Call task news now", which only Gemini hears. If Gemini still does not ask for news within 6 seconds after the cue grace window (timed from the oldest waiting answer, not reset when newer answers arrive), AgentX speaks the newest finished answer directly, in the same voice as Gemini—stopping immediately if you cut in, say "stop", or end the talk—and saves older waiting answers to the chat ([#3779](https://github.com/anis-marrouchi/agentx/issues/3779)). Until that answer has finished playing, Gemini is silent and gets no new results, so you hear one voice at a time ([#3783](https://github.com/anis-marrouchi/agentx/issues/3783)). A sentence Gemini began meanwhile is dropped, and it is told that you already heard the answer. If Gemini's speech service gives no sound within 4 seconds, the voice picked for **Text to speech** tells the answer, or this computer's voice when that one has no key. When several finished answers wait together, the newest request's result is delivered first and older results are merged and kept in the chat. Once a run has answered, any stale "still working" line from the voice is cut immediately. Answers still waiting also go along with the next request of the voice that gets its answer. You do not hear the reminder, and it never counts as your words. Hand-overs on macOS also carry the front app, window title, and active browser tab from when you spoke (private browser windows and excluded apps are never read).

**See when an answer was ready, passed on and spoken.** The log has one line for each: `task … answer ready (… chars), queued for Gemini`, then `task … delivered to Gemini … ms after its answer was ready`, then `task … voiced … ms after its part was sent`. Only the answer's own words count as voiced, not "one moment" or "still checking". A reminder shows as `an answer waited … ms with no task_news call: cue 1 sent`, a missed-cue fallback shows as `delivered by missed-cue fallback … ms after oldest ready`, one told in another voice as `Gemini's own voice could not tell the answer, another voice does`, and a cut stale line shows as `cut stale "still working" after work already answered`. Answers passed on with another request show as `2 waiting update(s) went along on the hand_over answer`. An answer that never got out shows as `never delivered to Gemini` or `never voiced` when the talk ends.

**Talk to the work while it runs.** On Gemini Live, you can ask the running work a question or change what it should do, for example "tell it to skip the deploy". The voice passes your words to the work, which reads them after its current step. The voice then hears "The run read your message", and the work's answer comes with its next steps. If the work ends before it reads them, the voice hears that too, and you can hand the request over again. This works when the agent runs on Claude Code and messages during a run are on (`session.midTurnMessages`, on by default). The log shows `told the run (… chars)` and `message offered to the run in voice:voice-work:<agent>`.

**Your other runs during a talk.** On Gemini Live, when another of your agents' runs ends during the talk, the voice hears one short line, such as "Reviewer finished the scheduled job nightly-check in 42 s." or "Reviewer failed a workflow step after 2 min: …". Voice talks and runs stopped by a cut-in are left out. When one of your requests is done, dropped, blocked, waiting or stalled, the voice hears that too, such as 'Reviewer's request "Check the nightly report" is blocked.' A request moving to working is left out: the run's own steps say that. The log shows `other run news (… chars)` for both.

**Agent voice hears steps and other runs too.** Agent voice now gets the same step words as Gemini Live ([#3572](https://github.com/anis-marrouchi/agentx/issues/3572)). It says each step with what it acts on, such as "Running a command: Run the tests.", when that is plain words. When it is a command, a path or a search pattern, it says the step's label alone ("Searching files."). It does not read out what a step found. Instead, your next turn carries the work's last 4 steps, each with its time since the hand-over and what it acted on and found, so "what is it doing now?" gets the real answer. The same lines as above about your other runs and requests are kept, the last 5, and handed to your next turn once. The log shows `other run news (… chars)`.

**Agent voice can talk to the running work.** While work you handed over is still running, a question or a change for it, such as "and check staging too", is passed to that work instead of being handed over again ([#3572](https://github.com/anis-marrouchi/agentx/issues/3572)). The lighter model ends its answer with a `TELL:` line, which is never spoken. The work reads the message after its current step, and its answer comes with its next steps. Your next turn hears whether the work read it. If the work ended before reading it, the message is withdrawn and your next turn hears that too, so you can ask again. If nothing is running, or the agent's runtime cannot take messages while it runs, the message is not passed and the voice says so. The log shows `told the run (… chars)`, then `message to the run read … ms after it was passed` or `message to the run never read`.

**The voice says only what really happened.** The voice tells only the steps and the answer it received from the agent. With no new step, it says the work is still going on. It never says it is opening or checking something it did not hand over ([#3524](https://github.com/anis-marrouchi/agentx/issues/3524)). Each task the voice hands over goes to the agent in its own chat, the same one Agent voice uses for its hand-overs, so a reply still running from an earlier talk cannot hold it up. If the agent has not started after 5 seconds, the voice hears "Not started yet." and can tell you so. To check a talk, search the daemon log for `unconfirmed claim`. That line marks a turn where the voice said it was doing something while nothing was handed over or running. It also marks a turn where the voice gave a result of its own, such as "nothing went through yet", when nothing was handed over and no answer came back from the agent. In that case your question is sent to the agent anyway, and the voice tells you the real answer and corrects what it said before ([#3533](https://github.com/anis-marrouchi/agentx/issues/3533)).

**Replies are written to be heard.** With Agent voice, the agent is told that its answer will be spoken. It answers in a few short sentences, one idea each, with no lists, headings, links, file names or ids ([#3545](https://github.com/anis-marrouchi/agentx/issues/3545)). If some formatting still gets through, it is cleaned before it is spoken, in the answer and in the agent's own words between steps. List marks, bold, headings and code marks are dropped. A link is said by its words only. A table is read row by row. A file path or file name becomes "a file". A "Sources" list of links is not said at all. The text on screen keeps its formatting.

**You come first on Gemini Live.** Speak at any time while steps come in: the voice stops telling them and answers you ([#3510](https://github.com/anis-marrouchi/agentx/issues/3510)). The steps, and the agent's answer if it finished meanwhile, wait while you speak and until the voice has answered you, then the voice goes back to them. By then the older steps of a task are out of date, so only its newest step goes, with the answer and any other update ([#3476](https://github.com/anis-marrouchi/agentx/issues/3476)). When many steps come in while nobody speaks, the older ones are told in one short line with their counts ("Earlier steps: Running a command (3 times)"). The log shows `held 1 step(s) and 1 other update(s) … while the person spoke (answered … ms after the last words), now sent; 3 older step(s) dropped`. Saying "stop" cancels the work and drops its steps that were not told yet: see [Stop in a live talk](./voice.md#instant-commands). When you ask about the run ("which step is it on?", "any news?"), the waiting updates go to the voice as your question ends, so it answers with the latest step and not the one before; the log then says `(the person asked about the run)` ([#3570](https://github.com/anis-marrouchi/agentx/issues/3570)). If the voice does not answer you within 8 seconds, the updates go on anyway. If the talk ends while the agent's answer waits, the answer reaches you in the agent's chat instead, and a call that was waiting to be said rings you instead.

**The work starts as Gemini Live starts answering.** On Gemini Live, your request goes to the agent about a quarter of a second after the voice starts answering you, while it talks ([#3666](https://github.com/anis-marrouchi/agentx/issues/3666)). It no longer waits for the voice to finish a line such as "Looking into that…". When the agent's answer comes back, the voice tells it to you as the answer to your words. If the voice also hands the same request over, the work still runs only once, and the voice's request is answered with that work's result ([#3476](https://github.com/anis-marrouchi/agentx/issues/3476)). A greeting or a thank-you, "stop", a short screen command such as "scroll down", and a question about the running work stay with the voice. The log shows `task guard-… handed over by the session as the voice answers, … ms after the last words`. Qwen Live is unchanged: it hands your request over itself.

**Gemini Live can see your front window.** This is off by default. To turn it on, open **Settings › Voice** and turn on **Share my screen with Gemini**; the switch shows when **Talk engine** is Gemini Live. It applies to your next talk, and a talk that is open ends ([#3693](https://github.com/anis-marrouchi/agentx/issues/3693)). With it off, no picture is sent, and screen commands such as "scroll down" still work. With it on, on this Mac, while a Gemini Live talk is open, the voice sees the window in front, as a live picture instead of screenshots ([#3624](https://github.com/anis-marrouchi/agentx/issues/3624)). About once a second, and only when something on it changed, a whole picture of that window goes into the talk. It is shrunk to at most 1280 pixels on its longest side and sent as a JPEG. When you switch apps, the picture follows the new front window. After a screen action, the voice says what it sees now, and does not take an extra screenshot just to check that the action worked.

![Settings › Voice with Gemini Live picked: Share my screen with Gemini is off](/screenshots/voice/settings-gemini-screen-light.png)

![The same pane in dark mode](/screenshots/voice/settings-gemini-screen-dark.png)

- **Private apps are never sent.** While Notes, Messages, Mail or an app in `voice.excludedApps` (by default 1Password, Bitwarden, Keychain Access and Passwords) is in front, nothing is captured or sent. The log says `screen: Messages is private: nothing is streamed while it is in front` once, and the picture starts again when another app comes to the front.
- **What was sent is logged.** Every minute, and when the talk ends, the daemon's log has a line per talk such as `[voice-live] live-1a2b screen: 42 frame(s), 3150000 bytes sent in the last minute (Safari, Finder)`.
- **It costs more.** Google bills the seconds that carry a picture at its audio-and-video rate, $0.105 a minute instead of $0.09. A window that keeps changing costs the most. The open talk itself is the larger part of the bill: silence is billed too, so end a talk you are not using. In `agentx.json`, the switch is `"voice": { "live": { "screen": true } }`.
- **It needs `sharp`.** The picture is put together with the optional `sharp` package. Without it, no picture is sent and the talk goes on as before; the per-minute line counts the frames that were `not made`.

If writing down what you said fails (a network drop, a provider error), it is tried once more, then with the other provider that can hear (ElevenLabs or OpenAI) when its key is set; only then does the voice say it did not catch that. The log shows `speech to text failed on … trying again` or `trying OpenAI`. A cloud try with no answer after 4 seconds counts as failed (`no answer in 4000 ms`), so the next try starts. A long turn gets more time: 0.4 seconds per second you spoke, up to 10 seconds. Hearing on this computer has no such limit.

Agent voice needs `ELEVENLABS_API_KEY` on this machine. **Test the connection** checks the key is there. Without it, the orb says so and talks turn by turn. The daemon's error log has a `[voice-live] … timings` line for each answer: after the silence that ends your turn (the line names it, such as `after 2000 ms of silence`), the time to the written words, to the agent's start, to its first tool call (such as drawing on your screen), to its first words and to the first sound. Your words start being written down during the pause, and the line ends with `(written down during the pause)` when that text was used. A cut-in line, or a `voice played, no cut-in` line when you spoke only after the voice ended, gives the loudest microphone level heard while it played and the level speech had to pass to cut in.

**The agent starts when the talk opens.** For an agent on Claude Code, AgentX starts its program as soon as you open an Agent voice talk, and keeps it running until the talk ends, so your turns do not wait for it to start. On a slow or busy computer that start can take half a minute: if you speak before it is done, the first answer waits for the rest of it.

**How fast agent voice answers, week by week.** When a talk ends, AgentX saves, for each turn you spoke and the agent answered, the time from the end of your speech to its first words and the tokens its run read. Nothing you said is saved. The aim is first words within 2 to 3 seconds ([#2902](https://github.com/anis-marrouchi/agentx/issues/2902)). `GET /voice/live/speed` on the daemon (`http://127.0.0.1:18800` unless you changed `node.bind`) gives the last 7 days, or the days you name with `?from=2026-12-14&to=2026-12-20`: `turns`, `firstWordsMedianMs`, `firstWordsP90Ms`, `within3sPercent` (the share of turns with first words within 3 seconds) and `readTokensMedian`. Turns where the agent worked the screen itself count too, so they raise the median. Talks from before this change have no turns saved. To follow it as a [tracked number](../jobs/numbers.md), give the number an `http-json` source:

```json
"voice-first-words": {
  "name": "Agent voice: median time to first words",
  "owner": "ops-agent",
  "unit": "ms",
  "target": 3000,
  "direction": "down",
  "rhythm": "weekly",
  "source": { "kind": "http-json", "url": "http://127.0.0.1:18800/voice/live/speed?from={start}&to={end}", "path": "firstWordsMedianMs" }
}
```

A week with no answered turns has no value, so the reading fails with a reason and is not recorded as 0.

### Orb and Lumen

On a Mac, **Settings › Voice** also has the group **Orb and Lumen**. These are the same switches as in the menu of the AgentX icon in the menu bar. Change one here and it changes there too, and the other way round.

| Switch | On | It works |
|---|---|---|
| **Answers in Lumen** | The agent's answers also show as text in the Lumen window on this Mac. | From the next answer |
| **Open when an agent speaks** | Lumen opens by itself when an agent starts to speak. Shown while **Answers in Lumen** is on. | From the next answer |
| **Orb makes room by itself** | The orb gets smaller or moves away when you talk about the screen. | At once |

None of them needs a restart.

To change one:

1. Open **Settings**, then **Voice** under **Connections**.
2. Go down to **Orb and Lumen**.
3. Select the switch. A short line under the switches says what was saved.

![The Orb and Lumen group: Answers in Lumen and Orb makes room by itself are on, Open when an agent speaks is off](/screenshots/voice/settings-orb-lumen.png)

**Check it worked:** right-click the orb. The same item has, or no longer has, its tick.

**If a switch is grey**, the line under it says why:

- **Lumen is not running:** open the Lumen app. The switch can be used a few seconds later.
- **Lumen is not installed on this Mac:** see [Answers in Lumen](../guides/desktop-app.md#answers-in-lumen).
- **The AgentX app is not running:** open it. If it is open, it is an older version: update it.
- **Does nothing yet: the decision behind it is off:** select **Open Decisions** and turn on **Orb makes room for what you talk about**. See [Turn a decision on](#turn-a-decision-on).

The switches are about the Mac where AgentX runs. If AgentX runs on another kind of computer, the group is not shown.

### Live talk settings

These settings fine-tune how the orb listens and answers. All of them have a sensible starting value, so you can leave them alone.

1. **Browser:** open **Settings › Voice**.
2. **Browser:** under **Talking with the orb**, open **More talk settings**.
3. **Browser:** change a value. It is saved at once and applies from your next talk, with no restart. A live talk that is open ends, unless you changed only **Talk model** or **Talk model effort**.

![Settings › Voice with More talk settings open: Talk model, Talk model effort, End of your turn, Fast hearing, Early answer, Act while I speak, Effort in a live talk and the short commands trial](/screenshots/voice/settings-talk-more-light.png)

| Setting | What it does | Works with | Name in `agentx.json` |
|---|---|---|---|
| **Talk model** | The Claude model that plans Captions only actions and lessons, and writes the lines agents speak in talks and narration: **Opus**, **Sonnet**, **Haiku** or **Default** (Claude Haiku 4.5) ([#3833](https://github.com/anis-marrouchi/agentx/issues/3833)) | Captions only (its row is then above the fold), lessons, talks between agents, narration | `voice.talk.model` |
| **Talk model effort** | How hard the talk model thinks: **Low** to **Maximum**, normally **Medium** | The same as **Talk model** | `voice.talk.effort` |
| **End of your turn** | How long you are quiet before the agent answers: 800 to 5000 ms, normally 2000 ([#3312](https://github.com/anis-marrouchi/agentx/issues/3312)) | Agent voice, Captions only | `voice.live.turnPauseMs` |
| **Fast hearing** | Does a short command after this much quiet: up to 400 ms. 0 is off, the normal value ([#3615](https://github.com/anis-marrouchi/agentx/issues/3615)) | Agent voice, Captions only, Gemini Live, Qwen Live | `voice.live.quickPauseMs` |
| **Early answer** | Prepares the answer at your first pause, and drops it if you go on. Off is the normal value ([#3894](https://github.com/anis-marrouchi/agentx/issues/3894)) | Agent voice, when the agent runs on Claude Code | `voice.live.earlyAnswer` |
| **Act while I speak** | Scrolls, or opens a named app, before you finish the sentence. Off is the normal value ([#3894](https://github.com/anis-marrouchi/agentx/issues/3894)) | Agent voice, on a Mac with the AgentX Voice app and its Parakeet model | `voice.live.actWhileSpeaking` |
| **Effort in a live talk** | How hard the agent thinks: **Not set**, **Low**, **Medium**, **High**, **Extra high** or **Maximum** | Agent voice and Captions only for answers; every live engine for work handed to the agent | `voice.live.workEffort` |
| **Short commands in your own words (trial)** | Apple's model on your Mac reads short commands. Off is the normal value ([#3802](https://github.com/anis-marrouchi/agentx/issues/3802)) | Gemini Live, Qwen Live | `voice.live.appleModel` |

**Talk model.** The list comes from Claude Code on the computer that runs AgentX, so a new version of Opus, Sonnet or Haiku appears by itself. The name is saved, not the version: with **Opus** you always get the latest Opus.

- A stronger model or a higher effort plans better but answers later, and uses more tokens.
- If the list cannot be read, the page says so and your saved choice keeps working.
- If Claude Code no longer offers the model you saved, AgentX uses the default and the page says so.
- Claude Haiku 4.5, the default, has no effort level. The effort you pick applies once you choose a model that has one.

**End of your turn.** Captions only normally acts sooner on a complete sentence. Once you change this value, it waits the whole time you set. Type 2000 to go back to normal.

**Fast hearing.** A short command such as "next tab" or "scroll down" is done after the quiet you set. Typing, clicking and closing a window still wait for the normal pause, because the next word could change them. It may act before you finish, so raise the value or set 0 if that happens.

On Gemini Live and Qwen Live, AgentX also sends each short piece of speech to your speech-to-text provider. A cloud provider bills that extra audio; a local one (Whisper) keeps it on your computer. If your speech to text is **This computer** with the default Whisper, which takes about 2 seconds, these short pieces use **Whisper base** instead (about 0.2 seconds; it is downloaded the first time). Whisper base is less exact: when it does not hear a clear command, AgentX waits for the engine's words as before. On Agent voice, pick **Whisper base** yourself.

**Early answer.** Agent voice normally starts to think only when your turn ends, 2 seconds after your last word. With this on, it prepares an answer at your first short pause and says it if your turn ends there.

- **If you go on speaking, the prepared answer is dropped.** You do not hear it or see it, and it is not saved in the talk.
- **It can only talk.** It has no tools and cannot hand over work. A request to do something, or a question about your work, your files or today's news, goes to your agent at the end of your turn, as before.
- **It uses more tokens** (the units a model is billed in), because a dropped answer is still paid for. Each one read about 1,200 tokens in our test.
- **Your agent hears about it later.** An early answer is in the saved talk at once. Your agent's own chat gets it as a note with your next question.
- **It helps most when your words are written down fast.** In our test on one Mac the answer began 1.2 seconds sooner when that took 0.25 seconds, and 0.15 seconds sooner when it took 1.5 seconds.

To see what it does, look in the daemon log. It has a line for each early answer, and the totals when the talk ends:

```
[voice-live] live-1a2b early answer used: 1242 tokens read, 39 written
[voice-live] live-1a2b early answer dropped (the person went on): 1240 tokens read, 12 written
[voice-live] live-1a2b early answers: 1 used (1281 tokens), 1 dropped (1252 extra tokens)
```

**Act while I speak.** Agent voice normally does a short command when you pause. With this on, it listens as you talk and does two kinds of command as soon as it is sure of the words: "scroll down" or "scroll up", and "open" with the full name of an app on your Mac. In our test on an M2 Mac, the action started about 30 ms after the last word instead of 680 ms (the middle value of 16 spoken commands).

- **Nothing else is done early.** Typing, sending, clicking and closing still wait for your pause. So does "scroll" without "up" or "down".
- **It is done once.** When you finish, AgentX compares the whole sentence with what it did. "Scroll down a page" scrolls the rest of the page, not a page more.
- **It can act too soon.** "Scroll down is what she said" may scroll. Your agent is told, and the daemon log gets a `[voice-false-start]` line.
- **Your voice stays on the Mac for this.** It uses Parakeet, the speech model in the AgentX Voice app: macOS 14 or newer, 25 European languages, no Arabic. **Hears with** still writes down the whole sentence.

To set it up:

1. **Terminal:** download the model (483 MB):
   ```sh
   ~/Applications/"AgentX Voice.app"/Contents/MacOS/agentx-voice-local fetch parakeet
   ```
2. **Browser:** open **Settings › Voice**, then **More talk settings**, and turn on **Act while I speak**.
3. **Browser:** open a talk. The model loads in the background, up to a minute the first time. Until then, commands wait for your pause.

**Effort in a live talk.** Higher effort means longer waits and more tokens (the units a model is billed in). With **Not set**, the agent answers in the talk at low effort and does the work it is handed at its own effort. A lighter talk model stays at low effort; only the work it hands over uses this setting.

**Short commands in your own words.** AgentX does "scroll down" at once, but "move the page lower" goes to your agent, which takes longer. With this on, Apple's language model on your Mac reads such words first and picks one of a few known commands: scroll, go to the top or bottom, back, forward, tabs, zoom, minimize, maximize, full screen, or open an app you named. It never types, clicks, closes, deletes or sends. If it picks none, fails, or takes longer than 1.5 seconds, your words go to your agent as before.

- It needs a Mac that has Apple's `fm` command (we tested on macOS 27.3) with Apple Intelligence turned on. Without them the switch cannot be turned on, and the page says why. Your words stay on the Mac.
- **It is a trial, so leave it off for daily use.** In our test of 100 new commands it raised the number done right from 5 to 15, but it also did 7 wrong things, and it acted on 1 of 20 sentences that were not commands. A short request it cannot match waits about 0.6 seconds more.

### Spoken answer settings

1. **Browser:** open **Settings › Voice**.
2. **Browser:** under **Talking with the orb**, open **Spoken answers**.
3. **Browser:** change a value. It is saved at once and applies from the next answer or lesson. An open talk goes on.

![Settings › Voice with Spoken answers open: First sentence early, Longest spoken answer, When ElevenLabs cannot speak, What agents call you and Show the agent's pointer](/screenshots/voice/settings-talk-answers-light.png)

| Setting | What it does | Name in `agentx.json` |
|---|---|---|
| **First sentence early** | When an answer takes work, you get its first sentence before the rest. Agents that are already running follow a change after `agentx daemon restart` | `voice.firstLine` |
| **Longest spoken answer** | 300 to 1500 characters, normally 500. The rest stays on screen | `voice.spokenMaxChars` |
| **When ElevenLabs cannot speak** | **Use a Mac voice** (normal) or **Stay silent** | `voice.fallback` |
| **What agents call you** | Your name in spoken conversations and lessons. Empty: they say "the user" | `voice.listener` |
| **Show the agent's pointer** | The pointer and name tag an agent draws on screen in a lesson. Off: lessons are only spoken | `voice.pointer` |

### Voice providers for each job

Voice does three jobs: the **live talk**, **speech to text** (writing down what you say) and **text to speech** (saying the agent's words). Each job picks a provider, then a model and a voice from that provider's list. The providers are:

| Provider | Jobs | Key in `.env` | Where its models and voices come from |
|---|---|---|---|
| This computer (`system`) | live talk (turn by turn), speech to text (Whisper; Parakeet outside an Agent voice talk), text to speech (Mac voices, Windows voices in an Agent voice talk) | none | the installed voices |
| Agent voice (`claude`) | live talk | none | the agent's own model, or a lighter model to talk (Sonnet 5.5, Haiku 5.5) that hands real work to the agent's model; it hears and speaks through the other two jobs |
| Qwen Live (`qwen`) | live talk | `QWEN_LIVE_API_KEY` | a fixed list |
| Gemini Live (`gemini`) | live talk | `GEMINI_API_KEY` | a fixed list |
| ElevenLabs (`elevenlabs`) | speech to text, text to speech | `ELEVENLABS_API_KEY` | its API (models and voices); Scribe is fixed |
| OpenAI (`openai`) | speech to text, text to speech | `OPENAI_API_KEY` | its API (models); its voices are a fixed list |

In the Hub, open **Settings › Voice**:

1. **Talk engine** picks the live talk's provider. When the engine has more than one model or any voices (Qwen Live, Agent voice), **Engine model** and **Engine voice** appear under it. **Engine voice** lists only the voices the chosen model can speak with. If you change to a model that does not have your voice, the voice goes back to the default.
2. With **Agent voice**, two more rows appear: **Hears with** (speech to text) and **Speaks with** (text to speech). **Captions only** shows **Hears with** and **Talk model**, and no **Speaks with**, since nothing is spoken. They list only the providers that can hear or speak inside a live talk: **ElevenLabs**, **OpenAI** and **This computer**. Under each, pick a model and, for speaking, a **Voice**. **Default** names the provider's own default. For speaking, the default is each agent's own voice. A provider whose key is not saved yet shows **(needs a key)** in the list.
   - **This computer** for **Hears with** writes your words down with whisper.cpp running on this computer (speech-to-text software that works offline): nothing is sent to an online service. It needs ffmpeg (an audio tool Whisper uses to read the recording), `whisper-server` and its model file: in a terminal, run `brew install whisper-cpp`, then `curl -L --create-dirs -o ~/.cache/whisper.cpp/ggml-large-v3-turbo-q5_0.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin` (574 MB). It knows every language, takes about 3 s a turn and about 660 MB of memory. The model loads when the talk starts and stays loaded; without a turn for 2 minutes it ends and frees its memory, and the next turn loads it again (`AGENTX_WHISPER_CPP_IDLE_MIN` in `.env` changes the time, see [AgentX Voice](voice.md)). A turn with no speech in it is answered with nothing, whichever engine hears. A model saved as `mlx-whisper...` is read as `whisper-cpp`.
   - **This computer** for **Speaks with** uses the computer's own voices: the Mac voices, including Siri voices, or on Windows the voices Windows ships with. On Windows the agent speaks with the default Windows voice unless you name one. Other systems must pick ElevenLabs or OpenAI.
3. **Service keys** has a row for each provider that needs a key: paste it and press Enter or **Save**. A key that is set shows **Set** and **Replace**. Qwen Live keeps its key in its own group.

The model and voice lists come from the provider. A provider with no key says so instead of listing anything. Changes apply at the next talk, with no restart.

The picks are saved in `agentx.json` as `voice.jobs`:

```json
"voice": {
  "jobs": {
    "live": { "provider": "claude" },
    "stt": { "provider": "openai", "model": "gpt-4o-mini-transcribe" },
    "tts": { "provider": "elevenlabs", "model": "eleven_flash_v2_5", "voice": "21m00Tcm4TlvDq8ikWAM" }
  },
  "providers": { "openai": { "apiKey": "${OPENAI_API_KEY}" } }
}
```

To write your words down on this computer, set `"stt": { "provider": "system", "model": "whisper-cpp" }` (the default).

A job you leave out keeps what the older settings give: the live talk follows **Talk engine** (`voice.live.engine`), and an Agent voice talk hears and speaks through ElevenLabs. So a setup made before this works as it did. With Agent voice, an agent that has its own ElevenLabs voice keeps it when ElevenLabs speaks; the voice picked for the job is for the other agents. With Agent voice, an agent with its own Mac voice keeps it when **This computer** speaks. When **This computer** hears, a turn Whisper cannot write down is not sent to an online service instead.

A key is never written in `agentx.json`: it goes to `.env`, and `agentx.json` refers to it as `${NAME}`. A key already in `.env` or in a key file (`~/.elevenlabs/key`) is still used. Speech outside a live talk (narration, the turn-by-turn talk, phone and WhatsApp voice notes) still follows **Default voice provider** and **Speech to text**. **Speech to text per language**, a part of this page that is closed at first, can give Arabic, French or English its own engine for voice notes and the phone app: see [Speech to text per language](voice.md#speech-to-text-per-language).

To see which path a press took, look at the logs. The desktop app's log (macOS: `~/Library/Logs/AgentX/desktop.log`) has a line starting `orb live:` for each press: not used and why, did not start and why, open, or ended and why. The daemon's error log (`~/.agentx/logs/daemon-stderr.log`) has a `[voice-live]` line when a talk opens, fails to open, is refused, or ends.

## Decisions

A decision is a small, quick choice AgentX makes while you work, such as "does this short message need an answer?" or "where should the orb go?". A fast outside service makes the choice. Every decision is off until you turn it on. This page is only in [the new Settings](#the-new-settings), under **Work**.

![Settings › Decisions: the main switch, the three services with their keys, and the first choices, each with Off, Watch only and On](/screenshots/hub/settings-decisions.png)

Each row says what the decision does, **what it sends and to whom**, and has three positions:

| Position | What happens |
|---|---|
| **Off** | Nothing runs and nothing is sent. |
| **Watch only** | The service is asked and its answer is recorded, but nothing changes. It still sends the words. |
| **On** | The service is asked and AgentX uses the answer. |

### Turn a decision on

1. **Browser:** open **Settings**, then **Decisions** under **Work**.
2. Under **Services**, paste the key of the service you want and select **Save**. OpenRouter keys come from [openrouter.ai/keys](https://openrouter.ai/keys). **Claude Haiku** needs no key: it uses the Claude sign-in of the computer that runs AgentX.
3. Select **Test**. It sends one made-up question, none of your words, and says **Connected** or what went wrong.
4. Find the decision and read its **Sends to** line.
5. Optional: pick another **Service**, and a **Second choice** that is asked when the first fails or is late. With a second choice, both may get the words.
6. Select **Watch only** to try it, or **On** to use it.
7. Turn on **Fast decisions** at the top. While it is off, nothing on this page runs, whatever the rows say. One exception: a decision switched on in the environment AgentX was started with. The page then names it under the switch.

A change works at once, with no restart. The switches are saved in `agentx.json` ([all the settings](../reference/config-operations.md#decisions)). The keys are saved in `.env`, next to it, and are never shown again.

A decision whose service has no key cannot be turned on: the row names the missing key. Some decisions say **Watch only for now**: their answer is not used yet, so **On** is not offered. A few need another setting first, and the row names it.

### Check a decision works

1. **Browser:** reload the page. Your choices are still there and the service says **Set**.
2. Use the thing the decision is about. For **Orb makes room for what you talk about**, start a talk with the orb.
3. **Terminal:** run `agentx decisions stats --since 1h`. The decision is in the list, with its calls and failures.

If something on this page is wrong, see the **Decisions** lines under [If something is wrong](#if-something-is-wrong).

## Boards

**Boards** sets up task boards. The dashboard has no board page: the Hub's [Projects](./hub.md#see-every-project-at-once) view shows the work per project, and old links to the board page open it; the board API (`/api/boards`) still serves these boards. A board shows the issues of one or more GitLab projects as cards in columns. Moving a card to a column adds that column's GitLab label, for example `Status::Doing`. See the [boards settings reference](../reference/config-operations.md#boards).

Each board is listed with its name and id, its projects, its label, its time windows, and its columns, with **Edit** and **Remove** buttons.

| Field | Setting | What it means |
|---|---|---|
| **Board id** | `boards[].id` | A short unique name, such as `example`. Saving with an id that already exists updates that board. |
| **Name** | `boards[].name` | The name shown on the board. |
| **GitLab projects** | `boards[].source.projects` | One or more project paths, separated by commas, such as `example-group/app,example-group/site`. |
| **Main label** | `boards[].primaryToolLabel` | Optional. Only issues with this label are shown, such as `Tool::Example`. |
| **Open window (days)** | `boards[].timeRangeDays` | How far back open issues are shown. Default 30. |
| **Closed window (days)** | `boards[].closedWindowDays` | How far back closed issues are shown. Default 30. |

A new board uses the standard columns: Open, To Do, Doing, On Hold, Review, Closed. Under a board's **Columns**, add your own column with four fields:

| Column field | What it means |
|---|---|
| Id | A short name for the column, such as `doing`. |
| Title | The heading shown on the board. |
| Kind | `scoped-label` (a label like `Status::Doing`), `label` (any plain label), `open-backlog` (open issues with no `Status::` label yet) or `closed` (closed issues). |
| Label | The label for `scoped-label` or `label` columns. Leave empty for the other kinds. |

### Add a board

1. **Browser:** in **Settings**, select **Boards**.
2. Open **Add or update a board**.
3. Type a **Board id** and a **Name**.
4. Type the **GitLab projects**.
5. Optional: type a **Main label** and change the day windows.
6. Select **Save board**. The board appears in the list.
7. Optional: under the board's **Columns**, fill in the id, title, kind and label, then select **Add column**.

![Settings › Boards with one board listed (projects, label, day windows and two columns) and the Add or update a board form open](/screenshots/settings/boards.png)

A board reads issues with the GitLab token of the GitLab channel (`channels.gitlab.token`). Set up GitLab on **Channels** first, or the board shows an error.

## Actions

**Actions** holds reusable actions: a shell command run on the machine where the daemon runs, or a call to a web address. Workflows run them by id, and you can run one from here to test it. The same list is managed from the terminal with `agentx actions`. Actions are saved as files in `.agentx/actions/`, not in `agentx.json`.

| Field | What it means |
|---|---|
| **Id** | A short unique name, such as `deploy-staging`. Saving an existing id updates it. |
| **Title** | The name shown in the list. |
| **Description** | Optional note. |
| **Kind** | `shell` (run a command) or `http` (call a web address). |
| **Command** | For `shell`: the command. `{{name}}` is replaced by an input, and `$NAME` by a variable from the daemon's environment. |
| **Working folder** | For `shell`, optional: the folder the command runs in. |
| **Address**, **Method** | For `http`: the address and the method (`POST`, `GET`, `PUT`, `PATCH`, `DELETE`). |
| **Headers** | For `http`, optional: extra headers as JSON, such as `{"Authorization":"Bearer $EXAMPLE_TOKEN"}`. |
| **Body** | For `http`: the text sent. Not sent for `GET` and `DELETE`. |
| **Inputs** | Values the action takes, separated by commas, as `name:type`. Types are `string`, `number` and `boolean`; add `!` to make one required, such as `version:string!,dryRun:boolean`. |
| **Timeout (ms)** | How long the action may run, in milliseconds. Default 30000 (30 seconds). |

Output longer than 32 KB is cut.

### Add and test an action

1. **Browser:** in **Settings**, select **Actions**.
2. Open **Add or update an action**.
3. Type an **Id** and a **Title**.
4. Pick the **Kind**, then fill in **Command** (for `shell`) or **Address** and **Method** (for `http`).
5. Optional: list the **Inputs**.
6. Select **Save action**. It appears in the list.
7. On the action, open **Run**, fill in any inputs, and select **Run now**.
8. Read the result: **Done** or **Failed**, the status and the time taken, then the output below.

![Settings › Actions with one shell action and its Run section showing a Done result and the output](/screenshots/settings/actions.png)

A `shell` action runs with the daemon's permissions on that machine. Only add commands you would run yourself.

## Advanced

**Advanced** shows the whole `agentx.json` file as text you can edit. Every other section writes to this file. Use it for changes the other sections don't offer, or to read everything at once. Field meanings are in the [configuration reference](../reference/config.md).

A secret typed into the file itself shows as `[hidden secret: kept on save]`. Leave those as they are: saving keeps the real value. **Save** saves, and **Reload from disk** throws away unsaved edits and reads the file again.

The file can contain credentials. Don't share screenshots of this section.

### Change a setting by hand

1. **Browser:** in **Settings**, select **Advanced**.
2. Change the value in the text. Keep the JSON valid: quotes around text, commas between entries.
3. Select **Save**. The message names the backup it made, `agentx.json.bak.<number>`, next to the file.
4. **Terminal:** in the folder with `agentx.json`, run `agentx config check` to confirm the file is still accepted.

![Settings › Advanced with agentx.json in the editor and its Save and Reload from disk buttons](/screenshots/settings/advanced.png)

Text that is not valid JSON is refused and nothing is saved. A value that is valid JSON but not an accepted setting is saved, and the daemon only reports it when it reloads, so always run step 4.

## Layout

**Layout** sets how much the Hub shows. **Simple**, the default on a new install, keeps the bare minimum: agents, chat, **Waiting on you**, **Jobs** and **Settings**. **Full** also shows the Workflows and Mobile app pages, plan gates and request steps on a post, the hosts in the status bar, and every page in ⌘K.

**Layout** is the first row: **Simple** or **Full**. Under it, each item has its own switch, which wins over the layout. Rules has no switch yet: it comes with the Rules page. **Reset** next to an item gives it back to the layout. Picking a layout sets every switch back to that layout's default. If a change is not saved, the message says why; select **Retry** to send it again.

Hiding never turns anything off: schedules, gates and workflows keep running, a hidden page still opens from a link, and a gate that waits on you still shows in **Waiting on you**.

1. **Browser:** in **Settings**, select **Layout**.
2. Select **Full**, or turn one item's switch on.
3. The message reads **Saved**, and the item shows in the Hub at once, with no reload and no restart.

![Settings › Layout: the Layout row with Simple and Full, then one switch per item](/screenshots/hub-layout/settings-light.png)

![The same pane in dark mode](/screenshots/hub-layout/settings-dark.png)

![The Hub with the simple layout: Waiting on you, Jobs and Settings at the bottom of the nav](/screenshots/hub-layout/simple.png)

![The same Hub with the full layout: Workflows and Mobile app added at the bottom of the nav](/screenshots/hub-layout/full.png)

The keys are `dashboard.hub.layout` and `dashboard.hub.show` in the [configuration reference](../reference/config-operations.md).

> **Warning:** if you edit `dashboard.hub.show` by hand in `agentx.json`, use only these item names (`mobile`, `workflows`, `wiki`, `rules`, `gates`, `hosts`, `activity`, `org`, `sessions`, `usage`) and only `true` or `false`. A misspelt name or another value makes the whole file invalid, and the daemon does not load any of it. Use **Settings › Layout**, which only writes valid values.

**New install or upgrade:** a new install (`agentx start`, `agentx init`, the first-run page, `agentx demo`) writes `"layout": "simple"` into `agentx.json`, so it opens simple. A Hub with no `dashboard.hub.layout` key opens full. That is any install from before the simple layout, including one already upgraded to a release that showed it simple. A layout you picked in **Settings › Layout** is kept on upgrade. To change it, pick the other one there.

## Check it worked

1. **Browser:** after you save a change, reload **Settings**. Your change is still there.
2. **Browser:** open **Advanced**. The same value appears in the settings file.
3. For an agent or channel change, send the agent a test message and watch it on [Live](./live.md).
4. For Gemini Live, start a talk, hand over a task such as "check which pull requests are open", then ask "what did you receive, and when?". The voice answers with the steps it got and their times.
5. For Gemini Live, ask a question such as "check which pull requests are open". **Terminal:** search the daemon log for `as the voice answers`. The line shows the work started less than a second after your last words.
6. For Gemini Live, ask for something that takes half a minute, then stay quiet. The voice tells you the answer by itself. **Terminal:** search the daemon log for `delivered to Gemini`. The line shows how long after the answer was ready it went to the voice.
7. For Gemini Live on the Mac, turn on **Share my screen with Gemini**, start a talk with a browser in front and ask "what do you see?". The voice describes the page without taking a screenshot. **Terminal:** after a minute, search the daemon log for `screen:`. The line gives the frames and bytes sent.
8. For Agent voice with an agent on Claude Code, open a talk and say nothing. **Terminal:** run `agentx process list`. The agent's `voice` conversation is in the list.
9. Reload **Settings › Voice** and open **More talk settings**. The values you set are still there, and the ones you did not touch are unchanged.
10. For **Talk model**, pick a model, then start a Captions only talk or a lesson. **Terminal:** search the daemon log for `[talk-model]`. The line names the model and effort that run, for example `[talk-model] claude-opus-5-6, effort medium`.
11. For **Act while I speak**, open a long page, start an Agent voice talk, wait for `[voice-ahead] Parakeet loaded` in the daemon log, and say "scroll down". The page moves as you finish, and the log has a line with `while speaking: done`.

## If something is wrong

- **Early answer is on, but answers are not faster:** look for `early answer` lines in the daemon log. `it needs the agent` means the question was one only your agent can take. `it came too late` means your words took too long to write down: pick a faster model in **Hears with**. `does not run on Claude` means this agent cannot use it.
- **Act while I speak is on, but commands still wait for the pause:** look for `[voice-ahead]` in the daemon log. `Parakeet loaded in` means it is ready. `speech tool is not on this computer` means the AgentX Voice app is missing: run `agentx desktop install`. `Parakeet is not available` gives the reason: an app from before this setting (run `agentx desktop install` again), or a model that is not downloaded. AgentX tries again after five minutes.
- **Act while I speak does things you did not ask for:** turn it off, or pause before you quote a command.
- **The first Agent voice answer is slow, the next ones are not:** the agent's program was still starting. Open the talk half a minute before you need it. If every answer is slow, compare the times on the `timings` line in the daemon's error log to see which part takes long.
- **Short commands in your own words cannot be turned on:** Apple's model is not ready on the computer that runs AgentX. **System Settings:** turn on **Apple Intelligence** and wait for its download. **Terminal:** run `fm models`; the `system` line starts with a tick when it is ready. Reload the page after a minute.
- **A live talk ended when you changed a setting:** that is expected for **More talk settings**, except **Talk model** and **Talk model effort**. Start the talk again; it uses the new value.
- **Voice says it could not read the model list from Claude Code:** your saved **Talk model** keeps working. **Terminal:** on the computer that runs AgentX, run `claude` and check that it starts and is signed in. Then select **Try again**.
- **Saving shows an error:** the value isn't valid (for example, an agent id with spaces). Fix it as the message says and save again. Nothing is written until the value is valid.
- **The change doesn't take effect:** the daemon may be stopped. **Terminal:** run `agentx daemon status`. If it's running, restart it; some changes, such as an agent's model, only apply after a restart. See [Restart without losing work](../jobs/restart-safely.md).
- **A channel says off or not set up:** open it and finish its setup, and make sure its token is in `.env`.
- **A webhook says signing secret missing:** type the variable name in **Signing secret, as an environment variable name** when you add it, or set `secretEnv` for it on **Advanced**. Then put the value in `.env`.
- **The other service gets `401` from a webhook:** the secret it sends doesn't match the value in `.env`, or the variable named in `secretEnv` is missing from `.env`. Fix it, then restart the daemon so it reads `.env` again.
- **A mesh peer says no token:** remove it and add it again with the name of a `.env` variable that holds a `mesh:peer` token from the other machine.
- **A board shows an error:** check that GitLab is set up on **Channels** with a token, and that the project paths are spelled as in GitLab.
- **An action shows Failed:** read the output under **Run now**. For `shell` actions, run the same command in a terminal on the daemon's machine to see the full error.
- **Advanced says the text is not valid JSON:** the text has a typo, often a missing comma or quote. Fix it, or select **Reload from disk** to start again.
- **Decisions: Watch only and On are grey:** the service has no key. Select **Add the key** on the row, or pick a service that has one.
- **Decisions: Test says the service refused the key:** select **Replace** and paste the key again. Check that it is the key of that service.
- **Decisions: "set where AgentX is started":** this key or switch comes from the environment AgentX was started with, not from `.env` or `agentx.json`. Change it there and restart AgentX.
- **Decisions: a row is On but nothing happens:** check that **Fast decisions** at the top is on.
- **Voice says Qwen Live needs its key and workspace:** paste the key from Model Studio and type the workspace. The line goes away once both are saved.
- **Test says Qwen Live refused the key:** the key must come from the same region as the one picked. Paste it again with **Replace**, or change the region.
- **Saving the Qwen key says it is already set:** select **Replace** first. The old key is overwritten.
- **Voice says Gemini Live needs its key:** paste a Google AI Studio key under **Service keys**. The line goes away once it is saved.
- **Gemini Live says it is at its request limit:** the free tier allows five talks a day and one at a time. Wait, or use a key from a paid project.
- **Voice says a provider needs its key under Service keys:** paste that provider's key in **Service keys**. Its models and voices are listed once the key is saved.
- **Voice says it could not list a provider's models and voices:** the provider refused the key or could not be reached. Paste the key again with **Replace**, then reopen **Settings › Voice**.
- **An Agent voice talk with This computer hearing writes nothing down:** the daemon's error log says what is missing, such as `This computer has no whisper.cpp: install whisper-cpp and its model.` or `no ffmpeg`. **Terminal:** install the missing one (`brew install whisper-cpp`, `brew install ffmpeg`), then start a new talk.
- **On Gemini Live, the work starts only after the voice finished talking:** search the daemon log for `handed nothing over`. Your words were taken as small talk (such as "okay, thanks, sounds good"), or the voice was telling an earlier answer as you spoke. The session still hands them over once the voice says it is checking. To start the work at once, ask again in a full sentence after the voice is quiet.
- **On Gemini Live, the voice says it is still waiting though the work is done:** search the daemon log for the task, such as `task guard-3`. No `answer ready` line means the work had not finished. `answer ready` with no `delivered to Gemini` means Gemini had not taken the answer yet; ask "any news?" to get it. `delivered` with no `voiced` means Gemini had it and did not say it; ask again.
- **On Gemini Live, the voice cannot say what a step did:** the handed-over work must run on Claude Code: other runtimes give no steps. Search the daemon log for `work step` lines for that talk; `(detail … chars)` shows a step carried its details.
- **On Gemini Live, the voice says the running work cannot take messages:** the agent does not run on Claude Code, or `session.midTurnMessages` is `false` on **Advanced**. Set it to `true`, or wait until the work is done and hand the request over again.
- **On Gemini Live, the voice cannot see the screen:** search the daemon log for `screen:`. `not streamed: …` gives the reason AgentX Helper could not read the window; the same app is tried again after 10 seconds. `is private` means a private app is in front. `not made` means `sharp` is missing. No `screen:` line at all means **Share my screen with Gemini** is off (the default), or the daemon is not on a Mac.
- **Lost a token:** it can't be shown again. Make a new one, then select **Revoke** on the old one.
