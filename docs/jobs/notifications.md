# Get notified

AgentX can tap you on the shoulder when something happens: a task finishes, a job fails, or an agent needs you. This page sets that up from scratch, one step at a time.

A notification can reach you in three ways. You can use any of them on its own:

- **On your phone**, through the AgentX [phone app](../dashboard/mobile-app.md). This is the default. If you prefer, the free [ntfy](https://ntfy.sh) app works too. ntfy ("notify") is a small service that sends a push message to a phone.
- **On your Mac**, as a banner in the top-right corner of the screen, with a short sound.
- **In a chat app** (Telegram or WhatsApp), for messages about tasks the agents run.

AgentX also respects **Focus** and **calls**. While your Mac is in Focus (Do Not Disturb), or you are in a call, it keeps messages back and sends them together when the Focus or the call ends.

You can change every setting in two places. Both save to the same settings file, `agentx.json`:

- **The dashboard:** open **Settings** on the Hub and select **Inbox**.
- **The terminal:** the `agentx notifications` command.

![Settings › Inbox on the Hub: where notifications go, when, on this machine, and phone push](/screenshots/notifications/dashboard-routing.png)

## 1. Get messages on your phone

### With the AgentX phone app

1. Install and pair the [phone app](../dashboard/mobile-app.md).
2. Follow [Notifications on your phone](../dashboard/mobile-alerts.md): run `agentx app push-keys` and `agentx notifications push --subject mailto:you@example.com --enable` on the computer, restart AgentX, then tap **Turn on** in the app's **Alerts** tab.

Once phone app notifications are on, `agentx notify` sends to the phone app.

### With ntfy instead

Use ntfy if you don't use the phone app. `agentx notify` sends to ntfy when phone app notifications are off. If you turned both on, step 11 makes ntfy the default.

A **topic** is the name of your private message box on ntfy. On the public `ntfy.sh` server, anyone who knows the topic name can read it, so treat the name like a password.

1. Install the **ntfy** app on your phone from the App Store or Google Play.
2. Make up a long, random topic name, for example `agentx-8f3c1e0a9b7d`.
3. In the ntfy app, tap **+** and subscribe to that topic.
4. Open the `.env` file in the same folder as your `agentx.json`. (This file keeps secrets out of `agentx.json`.)
5. Add this line, using your own topic name:

   ```sh
   NTFY_TOPIC=agentx-8f3c1e0a9b7d
   ```

6. In the dashboard, open **Settings › Inbox**.
7. Under **Phone push (ntfy)**, tick **Phone push on**.
8. In **Topic, as an environment variable name**, type `NTFY_TOPIC`. AgentX reads the real name from `.env`.
9. Select **Save**.
10. Restart AgentX so the change takes effect. In the terminal, run:

    ```sh
    agentx daemon restart
    ```

11. Only if phone app notifications are also on: make ntfy the default for `agentx notify`. In the terminal, run:

    ```sh
    agentx notifications channel ntfy
    ```

The form never shows a saved topic or token again. It only says whether one is set.

::: tip Running your own ntfy server?
Put its address in **Server** (for example `https://ntfy.example.com`). If your topic is protected, add `NTFY_TOKEN=…` to `.env` and type `${NTFY_TOKEN}` in **Access token**.
:::

::: info The same steps in the terminal
```sh
agentx notifications ntfy --topic '${NTFY_TOPIC}' --enable
agentx notifications ntfy --server https://ntfy.example.com --token '${NTFY_TOKEN}'   # own server only
agentx notifications channel ntfy   # only if phone app notifications are also on
agentx daemon restart
```
Keep the single quotes, so your shell does not replace `${…}` itself. `--token ""` removes a token, and `--disable` turns phone push off.
:::

You can type the real topic name in the form instead of `${NTFY_TOPIC}`. It is then stored in `agentx.json`, so do not share or commit that file.

## 2. See a banner on your Mac

Banners and sounds are on by default. They only happen on a Mac; on other computers AgentX skips them quietly.

Banners come from a small app called **AgentX Helper**. With it, banners show the AgentX logo. Without it, macOS shows them as coming from **Script Editor**, with Script Editor's icon.

| Right: AgentX Helper posts the banner | Wrong: the Script Editor icon |
|---|---|
| ![A banner with the AgentX logo](/screenshots/notifications/banner-agentx.png) | ![A banner with the Script Editor icon](/screenshots/notifications/banner-script-editor.png) |

### Install AgentX Helper

Before you start, check that:

- your Mac has an Apple chip (M1 or newer) and runs macOS 14 Sonoma or newer;
- Apple's command-line tools are installed. If you are not sure, run `xcode-select --install` in the Terminal. It either starts the install or says they are already there.

`agentx desktop install` also installs the [AgentX Voice assistant](../dashboard/voice.md) and starts it when you log in. Run `agentx desktop install --dry-run` first to see what it will install, without changing anything.

1. Open the Terminal.
2. Go to the folder that holds your `agentx.json`, for example:

   ```sh
   cd ~/agentx
   ```

3. Run:

   ```sh
   agentx desktop install
   ```

   This builds AgentX Helper and puts it in the **Applications** folder inside your home folder. It takes a minute or two the first time.
4. Send a test message:

   ```sh
   agentx notify "Hello" --title "Test"
   ```

5. macOS asks whether **AgentX Helper** may send notifications. Choose **Allow**.

<!-- No screenshots yet for the install output or the macOS "allow notifications" prompt:
     both only appear when AgentX Helper is really installed into ~/Applications on a Mac,
     which the scripted docs demo cannot do. Capture them on a clean demo Mac user account
     (neutral home folder name) and store them under docs/public/screenshots/notifications/. -->

### Allow AgentX Helper to show banners

If you missed the question, or chose **Don't Allow**, turn it on by hand:

1. Open the Apple menu and choose **System Settings**.
2. Select **Notifications** in the sidebar.
3. Scroll down to the list of apps and select **AgentX Helper**.
4. Turn on **Allow notifications**.
5. Select the **Banners** style.

![System Settings, Notifications, AgentX Helper: Allow notifications on, Banners selected](/screenshots/notifications/system-settings-helper.png)

Run `agentx notify "Hello" --title "Test"` again. The banner should now show the AgentX logo.

### Choose the sound and volume

1. In the dashboard, open **Settings › Inbox**.
2. Under **On this machine**, tick or untick **Show a banner** and **Play a sound**.
3. In **Sound**, type the name of a macOS sound: Glass (the default), Ping, Tink, Submarine, or any other name in `/System/Library/Sounds`.
4. In **Volume**, type a number from 0 (silent) to 1 (full). The default is 0.4.
5. Select **Save**.

::: info The same steps in the terminal
```sh
agentx notifications local --banner on --sound on --sound-name Tink --volume 0.6
```
:::

### Use your own icon

The banner shows the AgentX logo unless you choose another picture. macOS takes the icon from the app that posts the banner, so a new icon means rebuilding AgentX Helper.

1. Save a square picture of at least 512 × 512 pixels as `.png`, `.jpg` or `.icns`.
2. In the dashboard, in **Settings › Inbox**, under **On this machine**, type the picture's full path in **Banner icon**, for example `/Users/you/Pictures/team-logo.png`.
3. Select **Save**.
4. In the terminal, run `agentx desktop install` to rebuild the helper with the new icon.
5. If macOS asks again whether AgentX Helper may send notifications, choose **Allow**. A rebuilt app counts as new to macOS.

![The On this machine settings with a banner icon path filled in](/screenshots/notifications/dashboard-this-mac.png)

To go back to the AgentX logo, empty **Banner icon**, save, and run `agentx desktop install` again.

::: info The same steps in the terminal
```sh
agentx notifications local --icon ~/Pictures/team-logo.png
agentx desktop install
agentx notifications local --icon ""   # back to the AgentX logo
```
:::

::: details Where AgentX looks for the helper
In this order: the path in the `AGENTX_DESKTOP_HELPER` environment variable, if set (the older `AGENTX_MAC_HELPER` also works on a Mac); then `~/Applications/AgentX Helper.app`; then a helper built inside the AgentX installation (`apps/mac-helper/build`). It does not depend on the folder you run `agentx` from. For Windows, see [Desktop helper and Windows](../reference/desktop-helper.md).
:::

## 3. Get task messages in a chat app

Agents can report on their own work: when a task finishes, fails, or waits in line. These messages go to one chat.

1. Connect the chat app first ([Telegram](../connect-telegram.md) or WhatsApp).
2. In the dashboard, open **Settings › Inbox**.
3. Under **Where it goes**, in **Channel**, pick **Telegram** or **WhatsApp**.
4. In **Chat id**, type the chat's ID. For a Telegram group it starts with `-100`.
5. Fill in **Account** only if you run more than one bot on that channel.
6. Under **When**, tick the events you want: **A task is done**, **A task failed**, **A task is queued**.
7. In **A task runs longer than (seconds)**, type how many seconds a task may run before AgentX tells you it is still working. `0` turns this off. The default is 30.
8. Select **Save**.

To stop these messages, select **Clear the destination**.

::: info The same steps in the terminal
```sh
agentx notifications route --channel telegram --chat-id -1001234567890
agentx notifications event taskQueued on
agentx notifications threshold 60
agentx notifications route --clear   # stop
```
:::

## 4. Hold messages during Focus and calls

While you are in Focus, a message gets no push, no banner and no sound. AgentX keeps it and sends everything held as one message when Focus ends. A message sent with `--urgent` always goes through.

AgentX can tell you are in Focus in two ways.

**macOS Focus (Do Not Disturb).** macOS keeps this in a private file, so AgentX needs permission to read it:

1. Open **System Settings → Privacy & Security → Full Disk Access**.
2. Turn on the app that runs AgentX: Terminal, iTerm, or whichever app starts the AgentX daemon (the background service).

Without that permission, AgentX cannot see Focus and never holds a message, so nothing is lost.

**A manual hold**, without turning on macOS Focus:

1. Create the file `~/.agentx/focus.json` containing `{"active": true}`.
2. To release the messages, delete the file or change it to `{"active": false}`.

AgentX checks every 30 seconds. Whenever you are neither in Focus nor in a call and something is held, it sends what it held: one message per destination, with one banner and one sound. This also covers a hold so short that it began and ended between two checks.

**Calls.** While you are in a call, messages and decision cards are held the same way, and they come when the call ends. AgentX counts you as in a call when:

- you answered a call from an agent and it has not ended (for up to two hours);
- the AgentX widget is busy: a call, its microphone, or a reply it is speaking.

The daemon writes this every 15 seconds to `~/.agentx/call.json`, with a time limit, so `agentx notify` run by an agent sees it too. Another tool that knows you are in a call, such as a phone bridge, can write `{"active": true, "source": "<its name>", "until": "<ISO time>"}` to the same file. The daemon never removes a hold written by another source. Calls to you from agents keep their own rule: see [Calls](../dashboard/calls.md).

## 5. Send a notification yourself

Scripts and scheduled jobs can call `agentx notify`:

```sh
agentx notify "Build finished" --title "CI"
agentx notify "Production is down" --title "Alert" --todo "Open the status page" --urgent
agentx notify "Video v4 is ready" --title "Rafeeq" --url "https://example.com/video-v4"
agentx notify --status        # Focus state and anything held
agentx notify --flush         # deliver what is held now
agentx notify --drop <id>     # remove one held message without sending it
```

| Option | What it does |
|---|---|
| `--title <text>` | Notification title (default `AgentX`) |
| `--todo <text>` | What you should do about it. Shown after the message as `To do: <text>`; without it the line says `To do: nothing, FYI` |
| `--priority <1-5>` | ntfy priority (default 4); the phone app ignores it |
| `--urgent` | Deliver even during Focus, and even if you were already told the same thing |
| `--key <id>` | What the message is about, for example `backup:nightly`. A message with the same key is told once across all channels within `notifications.told.repeatWindowHours`. Without it, a message of 40 characters or more is its own key |
| `--request <id>` | The open request the message belongs to. A tap on the notification opens it on the Hub (on ntfy, this needs `notifications.publicUrl` or `calls.phone.appUrl`) |
| `--url <url>` | What a tap on the notification opens. It is also shown as an **Open** button |
| `--button "<label>=<url>"` | A button on the notification. Repeat it for more: three at most, `--url` included |
| `--digest` | A system reminder, such as disk space or a channel that stopped. It waits for the daily digest instead of a notification now |
| `--status` | Show whether you are in Focus or a call, and the messages held, each with its id |
| `--flush` | Send everything held now, as one message |
| `--drop <id>` | Remove one held message without sending it. Copy the id from `--status`; the start of the id is enough when only one message begins with it |
| `--told` | Show how many items you did not see or answer within 24 hours, per day, on every computer (see [the number](#8-how-many-reached-you-the-number)), then what you were told in the last 24 hours: how many were sent, held, kept for the digest or not repeated, and the latest ones |
| `--from <who>` | Shown in a held digest, so you know who sent what |
| `--channel`, `--chat-id` | Deliver somewhere other than the default channel (`notifications.channel`, which is `push`) |
| `--no-banner`, `--no-sound` | Skip the banner or the sound for this message |
| `-c <path>` | Read the settings from this `agentx.json` |
| `--proof` | Capture the banner as it shows and print the picture's location; see [Capture the screen at the right moment](./screen-capture.md) |
| `--json` | Print the result as JSON |

- `agentx notify` reads its settings from `./agentx.json`. When it runs from another folder, as scheduled jobs do, add `-c /path/to/agentx.json`. Without a settings file it uses the defaults.
- It waits for the banner and the sound to finish before it exits (about two seconds), so a job that ends straight afterwards still gets both.
- The phone push goes through the running AgentX daemon. If the daemon is stopped, the command reports an error, but the banner and sound still play.
- A tap on an ntfy notification opens its first link (`--url`, else the first `--button`). Without one it opens the request on the Hub (`--request`), else the Hub. ntfy needs the address your phone reaches this computer at, for example `https://my-mac.example.ts.net`: AgentX uses `notifications.publicUrl`, or `calls.phone.appUrl` if you already set that for calls. A change to either takes effect without a restart. Links to `localhost` or `127.0.0.1` are refused, because they would open on the phone itself. Without either address, an ntfy notification without a link opens nothing.
- A tap on a notification from the AgentX phone app (Web Push) opens its first link too. Without one it opens the request on the Hub (`--request`), else **Alerts**. It needs no address setting, because the phone app already knows where it came from.
- Every notice from `agentx notify` ends with a **To do** line after the message, so you know at a glance whether it wants anything from you. Notices the daemon sends by itself (a failed job, a request that needs you) do not have one.
- A message must read in about ten seconds: the title can be up to 120 characters and the message up to 300, counting the To do line. A longer one is not sent. The command says why and exits with an error, so the agent or script that sent it can shorten it. AgentX never cuts it.
- A title must say what the notice is in words. A title that is only a reference, such as `#402`, `group/project#402`, a link, a commit hash or a request id, is not sent; put the reference in the message instead. A short plain title such as `Backups` is fine, and so is a reference next to words, such as `Login fix ready (#402)`.

### Send a picture or a file from an agent

An agent sends a file with the `agentx_send` tool: it sets `file` to a local path or an `https` address, and `text` becomes the caption.

```json
{ "channel": "telegram", "chatId": "123456789", "file": "~/renders/courtyard-v3.png", "text": "The courtyard, third version" }
```

- On Telegram and WhatsApp, `.jpg`, `.png` and `.webp` go as a photo, video and audio files as such, and anything else as a document. A relative path is read from the agent's own folder.
- A missing file is not sent: the agent gets `File not found: <path>`.
- Scripts post the same body to `POST /send`.
- The file passes the same checks as a text message (see [Told once](#6-told-once-and-the-daily-digest)). When another agent already sent you the same file, it is not sent again.
- Agents never call a channel's bot API directly, for example with `curl` to `api.telegram.org`: that skips these checks.

## 6. Told once, and the daily digest

Every message that goes to your own addresses passes one check first, whether an agent, a script or AgentX itself sent it. Your own addresses are the phone app (`push`), ntfy, and any private chat you list in `notifications.told.addresses`. AgentX writes down what it told you, which request it belongs to and on which channel.

- **Told once.** A notice from AgentX itself or from `agentx notify` that you already got is not sent again, on any of these channels. With a `--key`, "already" means within `notifications.told.repeatWindowHours` (24 by default). Without one, the same words count as the same notice for up to 20 hours, so a daily report still arrives every day. An agent's answer to you is never held back as a repeat, and an urgent message always goes.
- **Not told twice by two agents.** When an agent sends you the same file, or nearly the same words, that another agent sent you in the last `repeatWindowHours`, it is not sent. The agent gets the reason instead, for example `Not sent: the owner was already told this by pm-agent at 13:09 UTC on telegram (84% the same words)`. If its message has news you do not have yet, it sends it again with `new: true`. This covers your own addresses and the chats in `notifications.told.record`. An agent repeating itself and a reply to your own message always go. Set `notifications.told.otherAgents` to `shadow` to only log what would be refused, or `off`.
- **System reminders wait for the digest.** "Not finished" for a request that stopped, a missing voice, or a channel that stopped working is not sent as a notification of its own. The request is on your Desk at once. The reminder is added as one line to the daily digest (`approvals.digest`, 09:00 by default), for example: `6 notices held for this digest: Not finished ×5 (Check the invoices batch, …); WhatsApp stopped reconnecting.` This needs the digest on and a place to send it: `approvals.digest.destination` or `notifications.destination`. Without one, reminders are sent at once as before, so none is lost.
- **A daily cap.** At most 15 messages reach you in any 24 hours (`notifications.told.dailyCap`). Past that, a message is not sent on its own: it waits for the next digest, where it is one line with the reminders. The same item kept back twice is named once. Urgent messages and replies to your own messages always go and do not count. With no digest destination nothing is kept back. Set `0` for no cap.
- **One or two lists a day.** The digest goes at `approvals.digest.time`. Set `approvals.digest.secondTime` (for example `"17:00"`) for a second list the same day, so what the cap kept back since the morning waits half a day, not a whole one.
- **Nothing speaks over something else.** Before AgentX speaks a reply, it waits while another program on this computer is speaking or playing a sound, such as a script reading a presentation aloud with `say`. The notification sound waits up to `notifications.local.quietWaitSeconds` (15 by default); after that the banner shows without the sound. To keep AgentX quiet for longer, for a talk or a recording, take the floor: `agentx voice floor run --as "Presentation" --sound -- <your command>`.

To see what you were told:

1. **Terminal:** run `agentx notify --told`.
2. The first line counts the last 24 hours by outcome: sent, held for Focus or a call, kept for the digest, not repeated, and failed.
3. The lines after it list the latest messages.

Scripts can read the same record with `curl -s http://127.0.0.1:18800/owner/told` (from another computer, with the mesh token). It returns the counts and the latest messages since `?since=<epoch milliseconds>`, by default the last 24 hours. A message posted to `POST /send` for one of your addresses can carry `"told": {"key": "…", "kind": "nag"}`. When the check keeps it back, the answer is `{"ok": true, "sent": false, "told": "repeat"}` or `"told": "digest"`.

The digest counts what waits for you the way the Desk does: the same items, and what you put off with **Later** apart. Whether a new item on the Desk is sent to your phone or shown on this computer at once is up to you. See [Choose where new items go](../dashboard/mobile-desk.md#choose-where-new-items-go).

To turn the check off, set `notifications.told.enabled` to `false`. To get system reminders at once again, set `notifications.told.digestNags` to `false`. To remove the daily cap, set `notifications.told.dailyCap` to `0`. See [Configuration: automation](../reference/config-automation.md).

## 7. Did it land: seen, answered, and urgent messages

AgentX also writes down whether a message reached you. Each message that went out moves from **sent** to **seen** to **answered**:

- **Seen**: you marked it read in the phone app's **Alerts** tab (tap it, or **Mark all read**), or the **Desk** tab showed the request it is about.
- **Answered**: you wrote in the chat where you asked for that work, you wrote an answer on the Desk, or you decided the request's card.

`agentx notify --told` adds a line such as `Of those that went out: 3 answered, 5 seen, 2 not seen yet`, and each message shows its state and how it got there, for example `seen ... (phone)`. `GET /owner/told` returns the same as `landed`, and `seenAt`, `seenVia`, `answeredAt` and `answeredVia` on each row.

AgentX also keeps where you were last seen: the phone app, its Desk tab, and each chat you wrote from. On a Mac it checks once a minute too: the AgentX app in front while you are using the computer counts as being on the computer, and an open voice talk is noted. `curl -s http://127.0.0.1:18800/owner/presence` shows this, with how long this computer has been idle (Mac only), whether Focus is on and whether you are in a call.

It also names your **main channel**, the one place you are on now: a live voice talk while one is open, else the desktop or the phone app if you used one in the last 10 minutes (the more recent one), else Telegram. An agent that sends you a message with `agentx_send` is told this main channel in the answer.

An agent that has something for you sends it with `agentx_send` and channel `owner`, with no chat. AgentX picks where it goes from your main channel. A voice talk, the desktop and Telegram send it to Telegram, and in a voice talk the agent you are talking with reads the text out at a pause. The phone app gets it as a push. A picture or file never goes to the push, because a push cannot carry one, so it goes to Telegram. A file on this Mac is uploaded, and only to your own chats: to any other chat it is refused (an https link still works). Your addresses for this are the reach ladder (or your told channels and addresses), then your chats with agents in `notifications.told.record`, so a config with only `told.record` set still reaches your Telegram chat. A Telegram address without a chat id (`telegram:default`) takes your Telegram chat from that list, or is left out. The agent's answer says where its message went.

**An agent can write into one of its phone chats.** Besides a reply to what you wrote, an agent can post a new message into a chat you have with it in the phone app, for example when a long job ends. It uses `agentx_send` (or `agentx_channel_reply`) with channel `app` and that chat's id, which looks like `app:c1a2b3c4d5`. The message shows as unread, from that agent. It is text only, and an agent can post only into its own chats. A request that waits for the agent's reply in that chat is closed by such a message.

To check it worked, open the phone app: the chat has the new message and an unread mark. If it is not there:

- The send was refused with `has no conversation`: the chat id is wrong, or the chat is with another agent. Use the id of a chat that agent has had a turn in.
- The send went through and nothing shows: the dashboard files the message, so it has to be running. It keeps waiting messages for 24 hours, and they are lost if AgentX restarts before the dashboard fetched them.

**A message during a voice talk is said in the talk.** While you talk live with an agent, a plain text message another agent sends to one of your own addresses is not sent there. The agent you are talking with says it at the next pause, never over you and never over its own answer, and the message counts as seen (`seenVia: "voice"`). If the talk ends before it is said, it is sent where it was addressed, as it was, and stays unseen until you open it. A message too long to say (over 600 characters) or with a link is said at the pause *and* sent where it was addressed, so you have the full text; it counts as seen once said. A message with a file, buttons or a poll is sent as usual. The agent you are talking with is not held back: its own messages to you, like a link you asked for on Telegram, are sent as usual.

**Urgent messages can follow you.** Set `notifications.reach.enabled` to `true` to turn this on. It is off by default. An urgent message from AgentX itself, such as a call that cannot wait, then goes to the address where you were seen last. A message sent to a named channel, such as `agentx notify --urgent`, still goes to that channel. If an urgent message is still neither seen nor answered after `notifications.reach.escalateAfterMinutes` (10 by default), it is sent once more, to the next address on the list, with `(Sent again here: not seen on push for 10 min.)` at the end. It is never sent a third time. An urgent message that could not be sent at all goes to the next address at the next check, a minute later at most. Only messages from the last three waits (30 minutes by default) are sent on, so turning this on does not send old ones again. Only phone app (`push`) messages can be marked seen without a reply: with this on, an urgent message on Telegram, WhatsApp or ntfy is sent on unless you reply to it or answer its request. Other messages are not affected: they still follow the told-once rule and the digest. The list is `notifications.reach.ladder`, for example `["push:default", "telegram:123456789"]`. Without one, it is your told channels and then your told addresses.

**A channel that is down is refused.** When a channel cannot send, for example WhatsApp with no connection, `/health` shows it under `channels` as `"up": false` with the reason and since when. A message sent to it is refused with that reason: `POST /send` answers `503` with `{"ok": false, "refused": true, "reason": "…"}`, and AgentX does not report it as sent. A channel down on two checks a minute apart raises one notice (a reminder for the digest, like other system reminders). If your usual notification channel is the one that is down, the notice goes to the next address on the list that works. To try this without breaking anything, switch a channel off and on again: `curl -s -X POST http://127.0.0.1:18800/channels/ntfy/switch -H 'Content-Type: application/json' -d '{"on": false}'`. It stays off until you switch it on or restart AgentX.

## 8. How many reached you: the number

AgentX counts, for each day, the items it sent you that you did not see or answer within 24 hours. This is only a measure. It changes nothing about what is sent or when.

- **An item** is one thing for you, counted once: the same notice on two channels, or sent on again because it was not seen, is still one item.
- **Seen or answered** means the same as in [section 7](#7-did-it-land-seen-answered-and-urgent-messages). In one of your chats with an agent (see below), your next message in that chat counts as seen.
- **Left out:** a message that answers your own message (a reply is something you asked for), and anything kept back as a repeat or for the digest.
- **Still within 24 h:** an item younger than 24 hours that you have not seen yet is shown apart. It is counted only once its 24 hours are over.
- **Every computer in your mesh** is counted. A computer that does not answer is shown as `unreachable`, never as 0.

Two more numbers are printed next to it, so it cannot look better by hiding things:

- **Desk items waiting over 24 h**: what waits on your Desk for more than a day.
- **Batched over 24 h, not sent**: always 0 for now. It is there for a later change that may gather items into fewer messages.

**Your chats with agents.** Messages in a private chat where you talk to an agent are not checked like notices. To count them too, list the chat in `notifications.told.record` as `channel:chatId`, for example `["telegram:123456789"]`. AgentX then writes down each message an agent sends there. It never holds one back, never sends one again on another channel, and never checks it for a repeat. A chat that is also in `notifications.told.addresses` keeps the told-once check instead.

To see the number:

1. **Terminal:** run `agentx notify --told`.
2. The first line is yesterday's number for every computer, for example `Not seen or answered within 24 h on 2026-11-17: 8 of 12 items (this computer 5 of 7, server 3 of 5). Desk items waiting over 24 h: 2. Batched over 24 h, not sent: 0.`
3. Under it, each computer lists its two extra numbers and the last 7 days, one line per day.

The same line is in the morning digest, when the digest goes out. Scripts read it from `GET /owner/told`, under `number` (`?days=` from 1 to 30, 7 by default; `?peers=0` for this computer only). `GET /owner/told/number` returns this computer's number alone; other computers in the mesh read it with the mesh token.

## Check it worked

1. In the terminal, run `agentx notifications show`.
2. Check the `channel` line: it names where `agentx notify` sends. For the phone app it says `push`, and the `push` line says `on`, `subject set` and `keys set`. For ntfy it says `ntfy`, and the `ntfy` line says `on` and `topic set`.
3. Check that the `local.helper` line says **AgentX Helper posts banners with the AgentX icon.** If it says anything else, follow the `Fix:` line under it.
4. Run `agentx notify "Hello" --title "Test"`.
5. Check that your phone buzzes, and that a banner with the AgentX logo appears on the Mac with a sound.
6. Create `~/.agentx/focus.json` containing `{"active": true}` and send another message.
7. Run `agentx notify --status` and check that the message is listed as held.
8. Delete `~/.agentx/focus.json`. Within 30 seconds, the held message arrives.
9. Create `~/.agentx/call.json` containing `{"active": true, "source": "test"}`. Run `agentx notify --status`: it says `in a call`. Delete the file; within 30 seconds anything held arrives.
10. Create `~/.agentx/focus.json` containing `{"active": true}` again, send a message, and delete the file at once. Within 30 seconds the held message arrives, even though the hold lasted less than one check.
11. Hold a message again (step 6). Run `agentx notify --status`, copy its id, then run `agentx notify --drop <id>`. `--status` now shows `0 held`.
12. Run `agentx notify "$(printf 'x%.0s' {1..301})"`. It says `not sent: message is longer than 300 characters` and sends nothing.
13. Run `agentx notify "Ready for review" --title "#402"`. It says `not sent: title is only a reference ("#402")` and sends nothing.
14. Run `agentx notify "Backups ran" --title "Backups"`. The notice shows `Backups ran`, then `To do: nothing, FYI` on the next line.
15. Run `agentx notify "Backups ran" --title "Backups" --key backup:test` twice. The first is sent; the second says `not sent: the owner was already told this`.
16. Run `agentx notify "The test disk is nearly full" --title "Disk" --digest`. It says `not sent: kept for the daily digest`. Run `agentx notify --told`: it counts `1 kept for the digest`, and the next digest has a line for it.
17. On a Mac, run `say "This is a long sentence that takes a few seconds to read aloud"` and, while it speaks, ask an agent something by voice. Its answer starts only after `say` is finished.
18. With the phone app, run `agentx notify "Seen test" --title "Reach"`. On the phone, open **Alerts** and tap the message. Run `agentx notify --told`: the message shows `seen ... (phone)`.
19. Switch a channel off: `curl -s -X POST http://127.0.0.1:18800/channels/ntfy/switch -H 'Content-Type: application/json' -d '{"on": false}'`. Run `curl -s http://127.0.0.1:18800/health`: `channels.ntfy` says `"up": false`. Send to it with `curl -s -X POST http://127.0.0.1:18800/send -H 'Content-Type: application/json' -d '{"channel":"ntfy","chatId":"default","text":"Test\nrefused"}'`: the answer is `503` with `"refused": true` and the reason. Switch it on again with `{"on": true}`.
20. On the phone, run `agentx notify "Link test" --url https://example.com` and tap the notification: `https://example.com` opens. Run `agentx notify "Request test" --request <id>` with the id of an open request and tap it: that request opens on the Hub. With ntfy, this needs `notifications.publicUrl` or `calls.phone.appUrl`.

21. Run `agentx notify --told`. The first line starts with `Not seen or answered within 24 h on` and yesterday's date, and every computer in your mesh is named in it.
22. Add one of your chats with an agent to `notifications.told.record`, restart AgentX, and ask the agent something in that chat. Run `agentx notify --told`: the first count line ends with `1 recorded in your chats with agents` or more. Its answer is a reply, so it is left out of the number.

`agentx doctor` runs the same helper check under **Notifications**, along with its other checks.

## If something is wrong

`agentx notifications show` and `agentx doctor` explain what they find about AgentX Helper in plain words:

| What you see | What it means | What to do |
|---|---|---|
| "AgentX Helper is not installed" | Banners come from Script Editor. | Run `agentx desktop install`, then send a test and choose **Allow**. |
| "macOS has not asked yet" | The helper has never tried to post a banner. | Run `agentx notify "Hello" --title "Test"` and choose **Allow**. |
| "macOS does not allow AgentX Helper to notify" | Someone chose **Don't Allow**, or it was turned off. | Follow [Allow AgentX Helper to show banners](#allow-agentx-helper-to-show-banners). |
| "its banner style is None" | Allowed, but set to show nothing on screen. | In System Settings → Notifications → AgentX Helper, choose **Banners**. |
| "AgentX Helper is too old" | The helper was built by an older AgentX. | Run `agentx desktop install` to update it. |

Other problems:

| Problem | What to do |
|---|---|
| No banner at all | Turn off Do Not Disturb. If the helper is not installed, also allow **System Settings → Notifications → Script Editor**. |
| The phone does not buzz | With the phone app, see [Notifications on your phone](../dashboard/mobile-alerts.md#if-something-is-wrong). With ntfy, check that the topic in the ntfy app matches `NTFY_TOPIC` exactly, that `agentx notifications show` lists `channel ntfy`, and that you restarted AgentX after saving. |
| Nothing is held during Focus | Give Full Disk Access to the app that runs AgentX (step 4), or use `~/.agentx/focus.json`. |
| A held message is still waiting after Focus or the call ended | Check that the AgentX daemon is running: it sends held messages within 30 seconds. Run `agentx notify --flush` to send them now. |
| A held message is no longer wanted | Run `agentx notify --status`, copy its id, then run `agentx notify --drop <id>`. |
| A scheduled job uses the wrong settings | Add `-c /path/to/agentx.json` to its `agentx notify` command. |
| Tapping a phone notification opens nothing | On ntfy, AgentX does not know the address your phone reaches this computer at. Set `notifications.publicUrl` (or `calls.phone.appUrl`) to it, for example `https://my-mac.example.ts.net`, or send the notification with `--url`. |
| A message you expected never came | Run `agentx notify --told`. `repeat` means you were already told the same thing (with the same `--key` in the last 24 hours, or the same words in the last 20); `digest` means it waits for the daily digest. Send it with `--urgent` if it cannot wait, or give a different `--key`. |
| A message stays `sent` although you read it | Seen comes from the phone app's read mark and the Desk. Reading the notification on the lock screen does not count. Tap it in **Alerts**. |
| `/send` answers `refused` | The channel is down. Check `channels` in `curl -s http://127.0.0.1:18800/health` for the reason, fix it, or switch it on again if you switched it off. |
| A script's message is sent every time even though it says the same thing | A message shorter than 40 characters is never taken for a repeat. Give it a `--key`. |
| System reminders never arrive | They come in the daily digest. Check that `approvals.digest.enabled` is on and has a destination (`approvals.digest.destination`, or `notifications.destination`). |
| An agent's spoken answer waits a long time | Another program on this computer is speaking or playing a sound. AgentX waits for it for up to 10 minutes, then speaks anyway. |
| A computer shows `unreachable` in the number | That computer did not answer. `down at the last mesh check`: check it is on and reachable (`agentx mesh list` shows it `healthy`). `answered 401`: the mesh token does not match. `answered 404` or `without a number`: it runs an older AgentX; update it. |
| The number counts messages you did read | Seen comes from the phone app's read mark, the Desk, or your next message in a chat listed in `notifications.told.record`. A message read on the lock screen, or in a chat that is not listed, is not marked seen. |
| Nothing is recorded for a chat with an agent | Check the chat is in `notifications.told.record` exactly as `channel:chatId`, that it is not also in `notifications.told.addresses`, and that you restarted AgentX after saving. |
| The digest has no number line | The line is added only when a digest goes out. A digest with nothing waiting is not sent, so the number does not make one go out. |
| The new icon does not show | Run `agentx desktop install` after changing **Banner icon**, then allow notifications again if asked. |
