# Calls from your agents

An agent that needs you directly can **ring you**. The call shows up on the [AgentX Voice](voice.md) pill on your Mac and rings your phone, much like a phone call. You see who is calling and why, and you hear a ring. Answer, and the agent speaks first and tells you why it called. Then you talk hands-free until you hang up. The agent writes a short summary of the call afterwards.

Nobody can call you until you allow them. Calls that aren't urgent don't ring during Focus. Each agent can call only a few times an hour.

The same permission lets an agent ask to **see** through your phone camera. That request shows on the phone, not on AgentX Voice. See [Share your phone camera](mobile-camera.md#when-an-agent-asks-to-see).

## Before you start

- [AgentX Voice](voice.md) is installed and running on your Mac, or the [phone app](mobile-app.md) is installed on your phone, or both.
- AgentX is running (`agentx daemon status` says it is up).
- You know the id of the agent you want to allow. `agentx agent list` shows it.

## Let an agent call you

1. **Terminal:** go to the folder that holds `agentx.json`.
2. **Terminal:** run this, replacing `writer` with your agent's id:
   ```sh
   agentx call allow writer
   ```
   Run it once for each agent. To let every agent call, use `agentx call allow "*"`. To take the permission back, use `agentx call disallow writer`.

AgentX picks the change up by itself. The allowlist lives in `agentx.json` under `calls.allow`.

## Answer a call

When an agent calls:

- The pill comes on screen with the agent's name, its colours and the reason, and the orb pulses.
- A ring sound repeats until you answer, or until the call counts as missed (45 seconds by default).
- The pill shows three buttons:
  - **Answer** (green phone). The agent says why it called, in its own voice. Then talk as usual: the microphone opens after each answer, and a click on the pill talks.
  - **Later** (clock). Pick **Call back in 5, 15 or 30 min**. The same call rings again then.
  - **Decline** (red phone). The call ends.

To hang up, do one of these:

- **Click** the red **Hang up** button on the pill.
- **Say** "hang up" or "bye".
- **Press** Esc after clicking the pill, or click its close button.

After you hang up, the agent writes a two-to-three-sentence summary. It appears in the dashboard's **Ask** drawer history, titled **Call: …** followed by the reason.

## Answer on the desktop app's orb

The AgentX desktop app's floating orb rings in the same way as the AgentX Voice pill, on macOS, Windows and Linux. It rings only while the orb is open. When the orb is closed, the call rings your phone as usual.

**The orb comes first.** While the orb is open, calls ring only on the orb, even if the older AgentX Voice app is also running: AgentX Voice gets no calls then. A call that was already ringing on AgentX Voice moves to the orb when you open it. When you close the orb, AgentX Voice gets calls again.

- The pill under the orb shows who is calling and why. On macOS you hear the ring set in `calls.ringSound`: a phone ring by default, looped until you answer or decline. On Windows and Linux the orb plays its own ring tone.
- **Answer**, **Later** or **Decline** on the pill. A click on the orb, or the talk key, also answers. **Later** rings the call again after 10 minutes.
- After you answer, the agent speaks first. With a live engine in **Settings › Voice** (Agent voice or Qwen Live), the call is a live talk, the same as one you start from the orb: talk any time, and cut in while the agent speaks. With Qwen Live the agent knows why it called and says so once you speak. Press the orb or click **Hang up** to end the call. If the live talk cannot open, or drops, the call goes on turn by turn.
- Turn by turn (the classic engine): when the agent stops, the orb listens: speak, then pause, and what you said goes to the agent. If you say nothing for 8 seconds, the orb stops listening. Hold the orb to talk again.
- To hang up, click **Hang up**, say "bye" or "hang up", or close the orb. The orb stops listening at once, so the next call can ring. If AgentX is slow to answer, the orb sends the hang-up again until AgentX takes it, so the call does not stay open.
- While the orb records or an agent is answering, a new call waits and rings once the orb is free.
- If the microphone is blocked, the pill says so and the orb is free again, also when you cut into an answer to talk; a waiting call is not held back.
- With each check for calls, the orb tells AgentX whether your computer is locked and how long since you last touched the keyboard or mouse. AgentX uses this to choose where a call rings: see [Where a call rings: Mac or phone](#where-a-call-rings-mac-or-phone).

## Answer on your phone

A call from an agent also rings your phone, as a notification that looks and sounds like a call. It works with the [phone app](mobile-app.md) and with [ntfy](../jobs/notifications.md#1-get-messages-on-your-phone), whichever your notifications go to.

- **The notification** says **Helper is calling**, with the reason. In the phone app it stays on screen until you tap it, and the phone buzzes like a ring. With ntfy it plays the sound you picked for urgent messages (see [Make the phone ring like a call](#make-the-phone-ring-like-a-call)).
- **Both ring at once.** The phone rings together with AgentX Voice on your Mac. Answer on either one: the other stops ringing. To ring the phone only when AgentX Voice isn't running, set `calls.phone.ring` to `"away"`.
- **No Mac notification while the pill rings.** The pill already rings, so the Mac doesn't also show a notification banner or play a notification sound for the call.
- **Urgent calls** ring through Focus and, with the ntfy setup below, through Do Not Disturb. **Other calls** follow Focus: they don't ring, and show as missed calls once Focus ends.

To answer:

1. **Phone:** tap the notification. The phone app opens with the call at the top: the agent's name, the reason, and **Answer** and **Decline**. While the app is open, it rings too.

   ![The phone app showing an incoming call from Helper, with Answer and Decline](/screenshots/mobile-app/call-ringing.png)

2. **Phone:** tap **Answer**. The app opens a new conversation with that agent in Chat, turns on **read answers aloud**, and the agent speaks first and says why it called.
3. **Phone:** hold the orb and speak, then let go. Each answer is read aloud. You can also type.

   ![The phone app during a call: the bar says On a call, with Hang up](/screenshots/mobile-app/call-answered.png)

4. **Phone:** tap **Hang up** when you are done. The agent writes a short summary of that conversation.

Tap **Decline** to turn the call down. In the phone app's notification, **Decline** works without opening the app.

The phone answers the calls of the computer that hosts the phone app. A call from an agent on another computer still reaches your phone as a notification; answer it in AgentX Voice on that computer.

On the phone, talking in the phone app is push-to-talk (hold the orb), not hands-free as on the Mac. The Android app answers hands-free: see the next part.

### A call screen on Android

With the [AgentX Android app](mobile-places.md) installed, an agent's call rings like a WhatsApp call instead of a notification:

- **A full-screen call**, on the lock screen too: the agent's name, the reason, **Answer** and **Decline**. The phone plays your ringtone and buzzes until you answer, decline, or the call ends.
- **Answer.** The call is hands-free on the speaker, or on your watch or headset when one is connected. The agent speaks first and says why it called. When the agent is on this computer and live talk is on (see [Live talk](mobile-talk.md#live-talk)), the call is a live talk, the same as one you start: no beep, and you can cut in while the agent speaks. Otherwise talk after each beep, as in [Talk to AgentX](mobile-talk.md). Tap **Hang up** to end it; the agent writes its summary.
- **The agent's chat opens** on a turn-by-turn call. Once the agent has answered, the phone app opens on the call's conversation, after you unlock. A live call does not open it: its words are kept in the agent's chat in the Hub, as for any [live talk](mobile-talk.md#live-talk). The voice goes on while it opens. What you both say shows there as you talk, and you can type too. The phone speaks the call, so the phone app reads nothing aloud. **Hang up** on its "On a call" bar ends the call. If the chat did not open, tap **Open chat** on the call's notification.
- **Decline**, or no answer in time. The call ends, and the agent sees which of the two it was.
- **Urgent calls** ring through silent mode. **Normal calls** follow it: silent mode rings nothing, vibrate mode buzzes (on the lock screen too), and Do Not Disturb keeps them quiet.
- **Answered on the Mac.** The phone stops ringing within a few seconds.

One-time setup on the phone:

1. **Phone:** allow AgentX notifications, and, on Android 14 or later, **Settings › Apps › AgentX › Full screen notifications** (some phones call it **Display over lock screen**).
2. **Phone, optional:** to let urgent calls through Do Not Disturb as well, open **Settings › Apps › AgentX › Notifications › Urgent agent calls** and turn on **Override Do Not Disturb**. The channel appears after the first urgent call.
3. **Phone:** on Xiaomi, POCO and other phones that close apps in the background, allow AgentX to start by itself and set its battery use to **No restrictions**, for Chrome too. On a Xiaomi phone, **Let AgentX ring when closed** opens after pairing and from a long press on the app icon: it opens each of these screens for you, and shows how to lock AgentX in Recents.

The call reaches the app through the phone app's notifications, so Chrome must be allowed to send them. Do not also add the Hub to the home screen from Chrome: Chrome then gives the calls to that home-screen Hub first, and they only show as a notification. While it is there, the AgentX app asks you to remove it each time you open the app. If the app can't ring (another call is on), the usual notification shows instead.

### Make the phone ring like a call

The phone app's notifications use your phone's normal notification sound. For a real ringtone, and for urgent calls that ring through Do Not Disturb, use ntfy on Android. You set this up once.

1. **Terminal:** set up ntfy as in [Get messages on your phone](../jobs/notifications.md#1-get-messages-on-your-phone), if it isn't already.
2. **Terminal:** tell AgentX the address your phone opens the app at, so a tap on the call opens it. Use the address `agentx app pair` showed, without `/app`:
   ```sh
   agentx config set calls.phone.appUrl https://my-mac.example.ts.net
   ```
3. **Phone:** open **Settings › Apps › ntfy › Notifications**.
4. **Phone:** tap the **Max priority** category. Urgent calls use it.
5. **Phone:** under **Sound**, pick a ringtone.
6. **Phone:** turn on **Override Do Not Disturb** (on some phones: **Ignore Do Not Disturb**).
7. **Phone:** go back and tap the **High priority** category. Other calls use it. Pick the same ringtone, and leave Do Not Disturb as it is.
8. **Phone:** in the ntfy app, open **Settings** and turn on **Keep alerting for highest priority**, if your version has it. The ringtone then repeats until you tap the notification.

On phones that close apps in the background (Xiaomi, POCO, Huawei and others), allow ntfy to start by itself and set its battery use to **No restrictions**. Otherwise a call can arrive late.

## When you are already in a call

A second agent can call while you talk to the first. It works like call waiting on a phone:

- **You** get a notification at once, with a sound: **Call waiting: Ops**, then the reason. The call you are in carries on. Nothing rings yet. On the phone it is the call's own notification: when the call rings, the ring replaces it, so one call shows once.
- **The calling agent** is told that you are busy in another call, and with which agent. It is also told that its call waits, so it doesn't call again, and until what time, for example `14:10 CET (in 10 min)`. The time is in the time zone of the computer that runs AgentX, and names it.
- **When you hang up**, the waiting call rings on the pill, and its ring time starts then. If several agents wait, they ring one at a time, oldest first.
- **While you stay busy**, you get the notification again every 5 minutes (`calls.busy.retryMinutes`).
- **After 10 minutes** (`calls.busy.maxWaitMinutes`) a call stops waiting. Its ring time then runs once more. If you are still busy at the end of it, the call counts as missed, with the note `widget busy`.

The same happens while AgentX Voice runs a turn of yours or records: the agent is told you are busy on the voice widget.

### When you are already talking live with an agent

A live talk on the orb or the phone counts as a call:

- **Another agent calls:** it waits as above. It is told you are busy in a live talk, and with which agent. When the talk ends, its call rings.
- **The same agent calls from another of its runs** (for example a request it was working on now waits on your answer): nothing rings. The agent you are talking with says it in the talk, in a sentence or two, once its answer is finished and you are quiet. Until then the call shows as `later`, with `ringOn` `in-talk` and the note `waits to be said in the open live talk`; once said, it shows as `ended` with the note `said in the open live talk` (a call-back's requests count as told only then). If you end the talk before it is said, the call rings as usual; if the talk never reports back, it rings after 10 minutes. The calling run is told this, so it does not call again. If the talk already said the same news in the last 30 minutes (the same requests in the same state, or the same reason), it is not said again: the call ends at once with the note `already said in the open live talk`, and no agent run starts for it.
- **You call an agent yourself** (a Hub post's Call): it rings as before.

A waiting call is still one call. It counts once against `calls.maxPerHour`, however long it waits. An urgent call waits too, since the pill can ring only one call at a time. Its notifications pass Focus, as urgent ones do.

The agent can withdraw its call while it waits or rings, for example to send you a message instead. It uses `agentx_call_owner` with `cancel: true`, or `agentx call cancel` inside its run. The call then shows as `ended`, with the note `withdrawn by the caller`.

You can change the words of the notification with `calls.busy.title` and `calls.busy.notice`. See [Settings](#settings).

The agent is told you are busy from what AgentX Voice last reported, which can be up to two seconds old. A call placed in the two seconds after you start a voice turn is answered "ringing" and waits all the same. If AgentX Voice quits while a call waits, the call counts as missed once its ring time runs out.

A waiting call survives a restart of AgentX. It keeps the time it started waiting, so it still ends at the time the agent was given, and you are not told about it a second time. If you answer it or pick **Later** first, the wait is over: when that call rings again, it starts a new wait.

## Where a call rings: Mac or phone

Before an agent's call rings, AgentX looks at where you are: at the Mac, or away from it with your phone.

**The Mac** is read as one of three things:

- **Active:** you touched the keyboard or mouse in the last 2 minutes.
- **Idle:** no keyboard or mouse for 2 minutes. The call still rings on the orb.
- **Away:** the screen is locked, or no keyboard or mouse for 10 minutes.

The orb sends this with each check for calls. AgentX Voice does not send the idle time, so with it AgentX reads the Mac's idle time itself.

**The phone** counts as reachable when you used the phone app in the last 15 minutes: any screen of the app, or a message you sent from it.

What happens to the call:

- **The Mac is active or idle:** the call rings on the orb, as before. The phone rings too, unless `calls.phone.ring` is `"away"`.
- **The Mac is away and the phone is reachable:** the phone rings, even when `calls.phone.ring` is `"away"`. The orb rings too, so you can answer when you are back.
- **The Mac is away and the phone app was not used lately:** the phone still rings, because its ring is the best chance to reach you. `ringWhy` says `not lately, rung anyway`.
- **The Mac is away and no phone app has ever been seen:** the call holds. Nothing rings. You get one notification: **Ops wants to talk**, with the reason. The call rings by itself when you are back at the Mac (on the orb), or when you open the phone app (on the phone). The calling agent is told that you are away and until when its call waits. After `calls.busy.maxWaitMinutes` (10 minutes) a call that still holds counts as missed, with the note `the owner was away`.

A call you start yourself from the Hub always rings on the orb. A camera ask always goes to the phone.

To see what AgentX reads now:

1. **Terminal:** run `agentx call presence`. It prints one line, for example `Mac away (locked) · phone reachable (app used 3 min ago) · desk orb`.
2. **Terminal:** for the full reading, run `agentx call presence --json`. `GET /calls/presence` gives the same.

Each call records where it rang and why, for example `on phone: the Mac is away (locked); the phone app was used 2 min ago; the desktop orb rings too`. `agentx call list` shows it.

You can change the times with `calls.presence.idleSeconds`, `calls.presence.awaySeconds` and `calls.presence.phoneMinutes`. See [Settings](#settings).

## When an agent calls you back

An agent calls you back only when you are needed. When a request **you** asked for waits on your answer, or is stuck and only you can unblock it, the agent that has it calls you. It only does this when the request took longer than `calls.callback.afterMinutes` (3 minutes by default), so quick answers don't ring.

- **Done work doesn't ring.** Its result is in the chat where you asked, as the agent's reply. Say "call me when it's done" in your request and the agent calls you when it is done, even when the work is quick.
- **Checked again before it rings.** A call-back that waited (after a hang-up, for a busy widget, or snoozed) rings only if its request still waits on you or is still stuck. If you answered in the chat meanwhile, or the work moved on, the call ends without ringing, with the note `not rung: nothing waits on the owner any more`.

- **What counts as your request:** one you asked on AgentX Voice, in the Hub, in the phone app, or in your own Telegram or WhatsApp chat. Work agents ask each other, scheduled jobs and requests you closed yourself never call. Neither do AgentX's own call lines said in a live talk (`[Call during this talk]`, `[Call answered]`, `[Call ended]`): they can show up as requests in the agent's chat, but they never call you back, so one call can't lead to the next.
- **Answer**, and the agent speaks first: the result in two or three sentences with what was checked and what was not, the one question it needs answered, or what is stuck and what would unblock it. AgentX then counts the request as told, so the requests check doesn't tell you again. If you speak before the agent has said anything, it still answers about the request the ring named first.
- **What the agent knows on the call:** the call is a fresh voice session, so it also gets the request's latest notes from every chat it was discussed in (see [One memory across channels](../jobs/open-requests.md#one-memory-across-channels)). If one of those chats took the result back ("the button still opens the old page"), it first says what you were told that was wrong, then what is true, instead of reading out the proof.
- **Right after you hang up or end a live talk:** a call-back doesn't ring at once. It waits `calls.callback.pauseAfterHangupSeconds` (10 minutes by default), and other call-backs that come in that time join it, so you get one call. A request marked critical rings at once. Set it to `0` to ring at once.
- **Right after you miss a call from an agent:** that agent's next call-back doesn't ring at once either. It waits `calls.callback.pauseAfterMissedSeconds` (10 minutes by default) from when the missed call stopped ringing, and the agent's other call-backs in that time join it, so the phone rings once instead of every few minutes. The call reads "waits: the owner just missed a call from this agent". Other agents are not held by it, and a call kept as missed without ringing (Focus, another call) starts no pause. A request marked critical rings at once. Set it to `0` to ring at once.
- **Calls.allow doesn't apply.** You asked for the work, so any agent that has your request may call you back.
- **Focus:** a call-back doesn't ring. It is kept as a missed call, and you get its notice when Focus ends. Set `calls.callback.quietWhenFocus` to `false` to let call-backs ring through Focus.
- **"Done" turned out wrong:** when the agent called to say a request is done (you asked it to call) and the owner-words check then opens it again (the close didn't do what you asked), the agent calls once more: "Not done after all", and when you answer it first says that the earlier "done" was wrong, then what is still missing. It calls once per reopen, under the same rules (your own request, Focus, `calls.callback.enabled`). When the work is really done, you get a new "Done" call. You reopening a request yourself never rings.
- **Several at once:** while one call-back from an agent is still ringing, the next one from that agent joins it ("2 of your requests need you or are done"). When the agent is already on a call with you, or has used its `calls.maxPerHour`, the call-back is kept as a missed call and you get its notice, so nothing is lost.
- **You are away from the Mac:** the call-back follows [Where a call rings: Mac or phone](#where-a-call-rings-mac-or-phone): the phone rings when you have the phone app, else it holds until you are back.
- **Only requests on this computer** call back. A request handled on another AgentX computer doesn't ring here.

To turn call-backs off: `agentx config set calls.callback.enabled false`.

## How an agent places a call

Agents call through the `agentx_call_owner` tool, which AgentX gives them. Inside an agent's run, `agentx call request --reason "…"` does the same (add `--urgent` for something that can't wait, or `--critical "<why>"` to ring in quiet hours).

A call counts only when it comes from a turn of that agent that is running now. AgentX checks this against the runs it started, so an agent can't simply type another agent's name to get through your allowlist. This stops an agent from naming another by mistake. It isn't a security boundary between agents on the same Mac: every local agent runs as your user and can also edit `calls.allow`. It also means you can't place a call from your own terminal. To try it out, ask an agent to call you, as below.

## Focus, missed calls and limits

- **Quiet hours (23:00 to 07:00 by default, in this computer's time zone):** no agent call rings while you sleep, call-backs included. The call is held, `agentx call list` shows it as `later (held: quiet hours)`, the agent is told "held until 07:00, quiet hours", and it rings by itself at 07:00. Call-backs from the same agent in the night join it, so you get one call. `--urgent` does not ring through. Only a critical call with a reason (`--critical "<why>"`, or a call-back for a critical request) rings, and the daemon log records it. A call you place yourself is never held. Change the hours with `calls.quietHours`.
- **Focus (Do Not Disturb), or the widget's hold switch:** a call that isn't urgent doesn't ring. It is recorded as a missed call, and you get a notice once Focus ends. Urgent calls ring anyway, the same way `agentx notify --urgent` does.
- **AgentX Voice isn't running:** the call rings your phone. If you open AgentX Voice while the call is still ringing, the pill rings too.
- **You are busy:** see [When you are already in a call](#when-you-are-already-in-a-call).
- **Missed calls:** run `agentx call list --status missed`.
- **Where a call rang:** `agentx call list` shows it after each call, for example `on orb: the desktop orb is open; the phone rings too`. It is one of `orb` (the desktop app's orb), `widget` (AgentX Voice), `phone` (the phone, because you are away from the Mac), `notice` (a notice only, for example in Focus, or while the call holds because you are away) or `in-talk` (said in your open live talk with the same agent, no ring). `GET /calls` has the same as `ringOn` and `ringWhy`.
- **Limits:** one call in progress per agent, and at most `calls.maxPerHour` calls per agent in an hour (3 by default). A call-back kept as a missed call (in Focus, over the limit, or while the agent was on another call) never rang, so it doesn't count.

## Settings

All settings are under `calls` in `agentx.json`:

| Setting | Default | What it does |
|---|---|---|
| `calls.allow` | `[]` | Agents that may call you: ids, or `"*"` for all. Empty means nobody. |
| `calls.maxPerHour` | `3` | Most calls one agent may place in an hour. |
| `calls.ringSeconds` | `45` | How long a call rings before it counts as missed. |
| `calls.maxCallMinutes` | `30` | An answered call that was never hung up ends after this many minutes, for example when AgentX Voice quit or the Mac slept. Until then the agent can't call again. |
| `calls.ringSound` | `"Phone"` | The ring: `"Phone"` is the phone ring the desktop app ships, or a sound name from `/System/Library/Sounds`, without `.aiff`. The old AgentX Voice widget plays Submarine for `"Phone"`. |
| `calls.summary` | `true` | After you hang up, ask the agent for a short summary. |
| `calls.busy.retryMinutes` | `5` | While a call waits because you are busy, you are told again this often. |
| `calls.busy.maxWaitMinutes` | `10` | The longest a call waits for you. Still busy then, it counts as missed. |
| `calls.busy.title` | `"Call waiting: {agent}"` | Title of the call-waiting notification. `{agent}` becomes the caller's name. |
| `calls.busy.notice` | `"AgentX Voice is busy. The call rings when it is free."` | Its second line, under the caller's reason. |
| `calls.phone.ring` | `"always"` | When a call also rings your phone. `"always"`: together with AgentX Voice. `"away"`: only when AgentX Voice isn't running, or the Mac reads away. |
| `calls.presence.idleSeconds` | `120` | No keyboard or mouse for this many seconds: the Mac reads idle. The call still rings there. |
| `calls.presence.awaySeconds` | `600` | No keyboard or mouse for this many seconds, or the screen locked: the Mac reads away. |
| `calls.presence.phoneMinutes` | `15` | The phone counts as reachable for this many minutes after you last used the phone app. |
| `calls.phone.appUrl` | not set | The address your phone opens the app at, for example `https://my-mac.example.ts.net`. With ntfy, a tap on the call opens it in the phone app. |
| `calls.callback.enabled` | `true` | The agent calls you back when a long request you asked for waits on you or needs you (done only when you said "call me when it's done"). See [When an agent calls you back](#when-an-agent-calls-you-back). |
| `calls.callback.afterMinutes` | `3` | Requests shorter than this don't call back, unless you said "call me when it's done". |
| `calls.callback.quietWhenFocus` | `true` | In Focus, a call-back doesn't ring: it is kept as missed and you are told when Focus ends. |
| `calls.quietHours.enabled` | `true` | Hold agent calls in quiet hours; they ring when quiet hours end. |
| `calls.quietHours.start` / `end` | `"23:00"` / `"07:00"` | The quiet window, `HH:MM` in `timeZone`. It may cross midnight. |
| `calls.quietHours.timeZone` | this computer's time zone | Time zone of `start` and `end`, for example `"Europe/Paris"`. Set it when the computer runs in another zone than you, such as a server on UTC. |
| `calls.callback.pauseAfterHangupSeconds` | `600` | After you hang up a call or end a live talk, a call-back waits this long before it rings; others join it. A critical request rings at once. `0` rings at once. |
| `calls.callback.pauseAfterMissedSeconds` | `600` | After a call-back of an agent rang and you didn't answer, its next call-back waits this long before it rings; others of that agent join it. A critical request rings at once. `0` rings at once. |

For example:

```json
"calls": { "allow": ["writer", "ops"], "ringSeconds": 60, "ringSound": "Glass" }
```

## Check it worked

1. **Terminal:** run `agentx call allow writer` (use your agent's id).
2. **Terminal:** run `agentx daemon send writer "Call me with agentx_call_owner, reason: Test call"`. The agent replies that the call is ringing on AgentX Voice.
3. **Mac:** the pill rings and shows **Writer is calling · Test call**.
4. **Mac:** click the green **Answer** button. The agent says why it called.
5. **Mac:** say "bye". The call ends.
6. **Terminal:** run `agentx call list`. The call shows as `ended`, and a moment later it has a summary.

To check the phone:

1. **Terminal:** run `agentx daemon send writer "Call me with agentx_call_owner, reason: Phone test"`.
2. **Phone:** a notification says **Writer is calling**. Tap it.
3. **Phone:** the app shows the call. Tap **Answer**. The agent speaks first.
4. **Mac:** AgentX Voice stops ringing.
5. **Phone:** tap **Hang up**.

To check where calls ring:

1. **Terminal:** run `agentx call presence`. With the orb open and you at the Mac, it says `Mac active`.
2. **Phone:** open the phone app.
3. **Terminal:** run `agentx daemon send writer "In 30 seconds, call me with agentx_call_owner, reason: Away test"`, then lock the Mac's screen.
4. **Phone:** the call rings.
5. **Terminal (back at the Mac):** run `agentx call list`. The call's line says `on phone: the Mac is away (locked)`.

## If something is wrong

- **`may not call the owner`**: the agent isn't allowed yet. Run `agentx call allow <agent>` in the folder that holds `agentx.json`.
- **`No running turn of <agent> placed this call`**: the call didn't come from inside that agent's run, for example from a terminal. Ask the agent to call you instead. On version 0.81.0 or earlier, a run started with `agentx daemon send` or `POST /task` and no chat was refused the same way: update AgentX.
- **`has placed 3 calls in the last hour`**: the agent hit `calls.maxPerHour`. Wait, or raise the limit. Call-backs kept as missed don't count; on version 0.364.1 or earlier they did, so a steady stream of them could keep the limit full: update AgentX.
- **`already has a call in progress`**: answer, decline or hang up that call first. An answered call that was never hung up ends by itself after `calls.maxCallMinutes`. `agentx call list` shows it, and `agentx call decline <id>` ends it.
- **The command says `ringing on the phone instead`**: AgentX Voice isn't running. Answer on your phone, or start AgentX Voice with `agentx desktop start`.
- **A call didn't ring anywhere, and you got "wants to talk"**: you were away from the Mac and hadn't used the phone app lately, so the call held. Open the phone app or go back to the Mac and it rings. Run `agentx call presence` to see what AgentX reads. If the Mac reads away while you are at it, raise `calls.presence.awaySeconds`.
- **The phone doesn't ring**: check that notifications reach it (`agentx notify "test"`). If `calls.phone.ring` is `"away"`, the phone rings only while AgentX Voice isn't running or the Mac reads away. A normal call in Focus doesn't ring; it shows as missed.
- **The agent says work is done, but not what was checked**: ask it "what was not checked?". **Terminal:** `agentx requests show <id>` has the same on its **Verification** and **Owner-words check** lines.
- **The phone shows a plain notification, with no ringtone**: set up the ntfy categories in [Make the phone ring like a call](#make-the-phone-ring-like-a-call). The phone app's own notifications use the phone's normal notification sound.
- **Tapping the ntfy notification opens ntfy, not the call**: set `calls.phone.appUrl`.
- **The phone now rings for every call, and you only want it when you are away from the Mac**: since version 0.197.0, the phone rings together with AgentX Voice by default. Set `calls.phone.ring` to `"away"` in `agentx.json`, then run `agentx daemon restart`. The phone then rings only while AgentX Voice isn't running.
- **No notification banner on the Mac for a call**: this is expected while the pill rings. Look at the pill. If AgentX Voice isn't running, the call goes to your phone instead.
- **The app says `This call is not on this computer`**: the agent runs on another computer than the one that hosts the phone app. Answer it in AgentX Voice there.
- **The app says `Answered somewhere else` or `Missed call`**: the call was answered on the Mac, or rang out, before you tapped.
- **The Android phone rings only while it is unlocked**: older daemons sent the call's push at normal urgency, which a locked, dozing phone holds back until it wakes. Calls now go out at high urgency. If it still does not ring, on a Xiaomi phone run **Let AgentX ring when closed** (long-press the app icon), and let Chrome run in the background without battery limits.
- **The Android phone shows a call as a notification and never rings, locked or not**: the Hub is on the home screen as well as the AgentX app, and Chrome gives that home-screen Hub the call first. Open the AgentX app and tap **Remove it**, or uninstall the Hub icon from the home screen. `adb shell dumpsys notification` shows the call under a package named `org.chromium.webapk.…` when this is the cause.
- **The Android call screen shows only as a banner on the lock screen**: on Android 14 or later, allow **Settings › Apps › AgentX › Full screen notifications**. To check, run `adb logcat -s AgentXCall` during a call: the line `full-screen intent allowed: false` means it is still off.
- **The agent says you are busy, but you are not in a call**: AgentX Voice was in a turn of yours or recording. The call rings as soon as that ends.
- **`has no call waiting or ringing`**: the agent tried to withdraw a call that was already answered, missed or ended.
- **The command says `not rung`**: you are in Focus, or the widget's hold switch is on, and the call wasn't urgent. It is listed as a missed call.
- **A call is missed while the pill was busy and never rang**: AgentX Voice is from an older version. Run `agentx desktop install`.
- **The call rang on AgentX Voice, not on the orb**: the orb was closed, or is from a version before the orb said who it is. `agentx call list` shows `on widget` and why. Open the orb, or update the desktop app.
- **No ring sound**: check that `calls.ringSound` is `"Phone"` or names a sound in `/System/Library/Sounds`, and that the Mac isn't muted. When the orb cannot play the file, it rings with its own tone.
- **`calls require SQLite`**: AgentX could not open its database. Run `agentx doctor`.
