# Phone app

::: warning Advanced
What you need first:

- AgentX already running on a computer that stays on, with the dashboard opening in a browser. If not, start with [Install](../install.md).
- [Tailscale](https://tailscale.com/kb/1017/install) on that computer and on the phone, signed in to the same account, with HTTPS turned on. The phone pairs over Tailscale, never over the public internet.

You don't need the phone app to use AgentX: everyday work happens in the browser dashboard.
:::

::: tip Is there an app to download?
No. There is no AgentX app in the App Store or Google Play.

- **Use your phone's browser.** Open the address that ends in `/app` (set up below), then add it to your home screen. It then opens like any other app. This works on Android and iPhone.
- **Android only, optional:** an extra Android app adds [place reminders](./mobile-places.md) (a note when you arrive at or leave a place). You build it yourself from the AgentX source code. You don't need it for anything else.
- **iPhone:** use the browser app. Place reminders don't work on iPhone: an iPhone version of that extra app exists in the source code, but it has not been built or tested yet.
:::

The phone app is a small version of the dashboard that you install on an Android phone or an iPhone straight from the browser. There is no app store. It has five tabs at the bottom: **Agents**, **Chat**, **Desk**, **Alerts** and **More**. **Fleet** and **Activity** open from **More**. This page installs the app and pairs your phone with a short pairing code. To talk to your agents from it, see [Chat on your phone](./mobile-chat.md). To watch and manage your computers from it, see [Fleet and Activity on your phone](./mobile-fleet.md). To see on one board what waits for you and what your agents are doing, and to answer from it, see [Desk on your phone](./mobile-desk.md). To get notifications on it, see [Notifications on your phone](./mobile-alerts.md). On Android, to get reminders when you arrive at or leave a place, see [Place reminders](./mobile-places.md). To open a web page you use often from a button in the app, see [Pinned pages](./mobile-pins.md). To answer when an agent calls you, see [Calls from your agents](./calls.md#answer-on-your-phone).

**This app is for your own phone.** Its key is not tied to a person and opens chat with every agent of yours, so never pair a teammate's or a client's phone with it. A teammate gets [their own work page](../jobs/members.md), which shows only their own requests, and a client [a project page of their own](../jobs/clients.md); another organisation gets [a guest grant](../jobs/guest-mesh.md). The five ways side by side: [Who gets which way in](../jobs/keep-it-safe.md#who-gets-which-way-in).

The phone reaches your computer over [Tailscale](https://tailscale.com/kb/1017/install), a free private network (a *tailnet*) that links your own devices. Nothing is opened to the public internet.

![The phone app in light and dark themes](/screenshots/mobile-app/app-light.png)

## What you need

- The [dashboard](./index.md) running on a computer that stays on.
- Tailscale installed and signed in to the same account on that computer and on the phone ([install Tailscale](https://tailscale.com/kb/1017/install)).
- HTTPS certificates turned on for your tailnet ([enable HTTPS](https://tailscale.com/kb/1153/enabling-https)). Phones only install apps from `https://` addresses.

## Install

1. **Terminal (computer):** give the phone app, and only the phone app, a private HTTPS address on your tailnet. `4202` is the dashboard's port (`dashboard.port` in `agentx.json`):
   ```sh
   tailscale serve --bg --set-path /app http://127.0.0.1:4202/app
   tailscale serve --bg --set-path /api/app http://127.0.0.1:4202/api/app
   ```
   Don't run `tailscale serve --bg 4202`. That shares the whole dashboard with every device on your tailnet, and most of the dashboard trusts anything that arrives through the computer. If you ran it before, run `tailscale serve reset` first. `agentx app pair` refuses to run while the whole dashboard is shared. See [Tailscale Serve](https://tailscale.com/kb/1312/serve) for details.
2. **Terminal (computer):** open a terminal in the folder that holds `agentx.json` (the same folder the dashboard runs from). The phone is only accepted by the dashboard of that folder.
3. **Terminal (computer):** pair the phone and give it a name you'll recognise:
   ```sh
   agentx app pair --name "My phone"
   ```
   A QR code appears, with a **pairing code** such as `7KQ4-M2XH` under it. The code works once, for 10 minutes. The QR code uses this computer's Tailscale name. To use another address, add `--url https://<address>`.
4. **Phone:** open the camera, point it at the QR code, and tap the link it shows. The app opens in the browser.
5. **Phone:** add the app to the home screen:
   - **iPhone (Safari):** tap **Share**, then **Add to Home Screen**, then **Add**.
   - **Android (Chrome):** tap the **⋮** menu, then **Install app** (or **Add to Home screen**), then **Install**.
6. **Phone:** open **AgentX** from the home screen. Its icon is the AgentX symbol: a black **AX** on white.
7. **Phone:** if the app says **This phone isn't paired**, pair it from inside the app. On iPhone this step is always needed, because an app on the home screen doesn't share the browser's pairing. Either:
   - tap **Scan QR code**, allow the camera if the phone asks, and point it at the QR code from step 3. The app pairs by itself; or
   - tap the **Pairing code** field, type the code from step 3, and tap **Pair**. You don't need capitals or the dash: the field adds them as you type, so `abcdefgh` shows as `ABCD-EFGH`.
   ![The "This phone isn't paired" page with the Scan QR code button and a code being typed](/screenshots/mobile-app/not-paired.png)
8. **Phone:** wait for the app to open. You'll see **AgentX** at the top with your phone's name under it.
9. **Terminal (computer):** clear the terminal so nobody else can scan or read the codes:
   ```sh
   clear
   ```

Anyone who scans the QR code can use the app until you remove it, so treat it like a password. The pairing code stops working after one use or after 10 minutes, whichever comes first.

### Pair without the QR code

You don't need the camera. On the phone, type the app's address (`https://<computer's Tailscale name>/app`) into the browser, add the app to the home screen as in step 5, open it, and type the pairing code.

### Pair again after reinstalling the app

Removing the app from the home screen also removes its pairing.

1. **Terminal (computer):** from the folder that holds `agentx.json`, run `agentx app pair --name "My phone"` again.
2. **Phone:** add the app to the home screen again, as in steps 4 and 5 of [Install](#install).
3. **Phone:** open the app from the home screen, tap **Scan QR code** and point the camera at the new QR code (or type the new code).
4. **Terminal (computer):** remove the old entry for this phone, as in [Manage paired phones](#manage-paired-phones).

## Use it

- Tap a tab at the bottom to switch sections. With a keyboard, use the **Left** and **Right** arrow keys.
- **Agents** opens first. It lists your agents as the Hub's side menu does: **Needs you**, **Working** and **Done today**, then **Off today**. Each row shows the agent, its counts (runs going now and runs today, as on the Hub, left out at 0), a state icon and its last line, in words: a run the computer started to go on with open work says "Back on open work", and a line that is only a folder path is left out. The number next to **Needs you** is the number of things that wait for you, the same number as **Waiting on you** on the desktop. **Needs you** and **Off today** start closed; tap them to open. Tap a working agent to open what it is doing now. If you started that work in this phone's **Chat**, the conversation opens on the **Chat** tab with its messages so far, and the reply keeps coming in as the agent writes it. If the work came from somewhere else, such as Telegram, another agent or another device, a sheet opens with what was asked and follows the run live. To see that sheet, the phone needs [live control](./mobile-fleet.md) turned on. Tap any other agent to start a new chat with it on the **Chat** tab. The list refreshes every 15 seconds while it is open.

**Working** lists runs, not agents: every run going on this computer, on the phone and on every machine in your mesh, one row each, so an agent with two runs has two rows. With more than one machine, the runs are grouped under each machine's name. The chips at its top pick which runs show, each with its count: **All** (the default), **Phone** (chats you started in this phone's **Chat**, on any machine), **Desktop** (this computer, the one the phone is paired with) and **Mesh** (the other machines). A machine that does not answer is named there, "Clawd is not reachable, so its runs are not listed.", under **All** and **Mesh**. Tap a run to open it as above: a phone chat on the **Chat** tab, any other run in the live sheet, on whichever machine it runs. If the run has ended or its machine stopped answering, the sheet says so.
- **More** holds **Fleet** and **Activity**, and **Ideas** on a phone you allowed to use your [Ideas inbox](./ideas.md#use-ideas-on-your-phone). Tap one to open it, and **‹ More** to go back.
- Swipe the page left or right to go to the next or the previous tab. The page follows your finger. At the first and the last tab it gives a little and stays.
- A swipe that starts on something that scrolls sideways by itself scrolls that instead: the row of conversations, a wide code block or a wide table. A swipe that starts on the voice orb stays with the orb. Scrolling up or down never changes the tab.
- If the phone is set to reduce motion, the page doesn't slide: the tab changes as soon as you lift your finger.
- Tap the moon (light theme) or the sun (dark theme) in the top-right corner of **Chat** to switch themes.
- The app still opens without a connection. A yellow bar says it's offline, and live information returns when the phone reconnects.

![The phone app in the dark theme](/screenshots/mobile-app/app-dark.png)

## Manage agents from the phone

A phone can create, edit, pause and remove agents once you allow it. Each phone needs its own permission.

1. **Terminal (computer):** from the folder that holds `agentx.json`, allow a paired phone, with the id from `agentx app devices`:
   ```sh
   agentx app agents tok_1a2b3c4d on
   ```
   To pair a new phone with this permission, use `agentx app pair --agents`. Turn it off with `agentx app agents tok_1a2b3c4d off`.
2. **Phone:** open **Agents**. **New agent** shows at the top, and each row has a **…** with **Edit**, **Pause** or **Resume**, and **Remove**. Tapping the row still opens a chat.
3. **Phone:** tap **New agent**, fill in the name and press **Create agent**. The form is the Hub's own form, with the same checks. Bots (Telegram, Slack, Discord) are set up in the Hub on the computer.
4. **Phone:** a new agent starts after a daemon restart. Tap **Restart when idle**. When the agent shows in the list, its chat opens: say hello to test it.

**Remove** names what goes and what stays. The workspace folder always stays. If the agent is running tasks, choose **Pause and remove when idle**, or **Remove now** to end them at the next restart.

A phone without this permission shows neither **New agent** nor **…**. If it asks anyway, the computer refuses with `403` and tells you the command that turns it on.

## Manage paired phones

Each phone gets its own key, so you can remove one without affecting the others.

1. **Terminal (computer):** from the folder that holds `agentx.json`, list paired phones:
   ```sh
   agentx app devices
   ```
2. **Terminal (computer):** remove a phone using the id from that list (it starts with `tok_`):
   ```sh
   agentx app revoke tok_1a2b3c4d
   ```

The phone is locked out as soon as it next connects.

## How access works

The app and its data (`/app` and `/api/app/…`) always need the phone's key, even from the computer itself. That matters because `tailscale serve` passes every phone request through the computer, so the dashboard can't tell a phone from a local browser by address alone. The key only opens the phone app. The rest of the dashboard isn't shared on the tailnet at all: step 1 passes on only `/app` and `/api/app/…`, and every other address answers "404 page not found".

The QR code carries the key after a `#` in the link, which browsers never send to the server, so it doesn't end up in logs. The phone then keeps it in a cookie that page scripts can't read.

The pairing code gives the phone the same key. The computer keeps only a scrambled form of the code, so the file it sits in (`.agentx/pair-codes.json`) can't be used without the code itself. To stop guessing, the app refuses all codes for 5 minutes after too many wrong ones, and it answers every wrong, expired or used code in exactly the same way. Each attempt is written to the dashboard's log.

### Live talk from the phone

When **Settings › Voice** uses live voice, the Android app's Talk call talks live, the same way as the desktop orb. So does the phone's **Chat** when **Chat talks** is set to **Live conversation**: see [Talk live in Chat](#talk-live-in-chat). You can cut in while the agent is speaking. The phone opens `/api/app/voice/live`, which `tailscale serve` already shares under `/api/app/…`, so there is nothing more to set up. The dashboard checks the phone's key, then passes the talk on to the computer's own live voice. It sends nothing the phone sent with it: no key, cookie or page address. The computer's live voice itself stays closed to the tailnet.

- **One talk per phone.** A new talk from the same phone ends the one before it.
- **A quiet talk ends.** After 2 minutes with no speech from the phone, no voice from the computer and no task running, the talk ends, so a call left open in a pocket does not use live voice minutes.
- **Only this computer's agents.** A live talk with an agent on another connected computer goes on turn by turn.
- **What is said is kept in the Hub.** A live talk is added to the agent's chat in the Hub. A live talk in the phone's **Chat** shows its words there too, until you open another conversation.
- **Minutes from the phone are counted apart.** The usage count (`GET /api/admin/voice/usage`) gives `last30DaysPhoneSeconds` next to `last30DaysSeconds`, and each talk's line says `"via": "phone"`.

If the phone's key is missing or revoked, the talk is refused and written to the dashboard's log, as any other refused phone request is. If the live voice is off, can't start or stops, the call says so and goes on turn by turn.

### Talk live in Chat

Open **More › Settings** and set **Chat talks** to **Live conversation**. In **Chat**, pick an agent and tap the orb once, then just talk ([#3269](https://github.com/anis-marrouchi/agentx/issues/3269)).

- **Cut in any time.** When you speak over the voice, it stops.
- **The line under the orb says what is happening:** listening, speaking, or what an agent you handed work to is doing. You can keep talking while it works, and you hear the result when it is ready.
- **To mute,** tap **Mute** next to **End talk**. The line says "Muted", the agent hears nothing, and you still hear it. Tap **Unmute** to talk again. Every new talk starts unmuted.
- **Both sides show as text** in the conversation as you talk. With **Captions only** they show on the computer's screen instead.
- **To end the talk,** tap **End talk** or the orb. It also ends when you leave **Chat**, pick another agent, lock the phone or stay quiet for 2 minutes. Muted counts as quiet; the time starts again whenever the agent speaks, and does not run while it works. The microphone closes each time.
- **If live talk can't start or is cut off,** one line says so and the orb goes back to hold to talk. Open **Chat** again or pick another agent to try live talk again. This is also what happens with an agent on another computer.

![A live talk in Chat: listening, speaking, handing work to an agent, and ended](/phone-live-talk.png)

### Voice settings from the phone

A paired phone can read and change three of the computer's voice settings at `/api/app/voice/settings`. They are the ones **Settings › Voice** uses, saved in the same `agentx.json`, so a change on one side shows on the other after a reload. On the phone, open **More › Settings**: **Chat talks**, **Live talk engine** and **Talk model** save as you change them. An engine whose key is missing can't be picked: add the key on the computer first ([#3269](https://github.com/anis-marrouchi/agentx/issues/3269)).

![Settings on the phone: Chat talks, the live talk engine and the talk model](/phone-settings-voice.png)

| Field in `general` | What it sets |
|---|---|
| `phoneMode` | How you talk in the phone's **Chat**: `"hold"` or `"conversation"` ([`voice.phone.mode`](../guides/agentx-voice.md)). See [Talk live in Chat](#talk-live-in-chat) |
| `engine` | The live talk's engine: `"classic"`, `"claude"`, `"gemini"`, `"qwen"` or `"caption"` (**Captions only**). The same name when you read and when you save |
| `jobs.live` | The live talk's provider and its own model, for a phone app that sets both. The page shows the model and does not change it |
| `talkModel` | The talk model of **Captions only**, lessons and spoken lines. Empty is the default |

- **`GET`** gives these values and the engines you can pick, with whether each one's key is set. It never gives a key.
- **`POST`** saves `{"general": {…}}`. Any other voice setting is refused, and nothing is saved then.
- **The phone's key is needed**, as for the rest of the app. A removed phone can't read or change them.

## Check it worked

1. **Terminal (computer):** run `agentx app devices`. Your phone is listed as `active`.
2. **Phone:** the app's icon on the home screen is the black **AX** on white. Open the app from it. Your phone's name and the computer's name show under **AgentX**.
3. **Phone:** close the app completely and open it again from the home screen. It opens without asking for a code.
4. **Phone:** open `https://<computer's Tailscale name>/` (the same address without `/app`). The page says `404 page not found`, so the rest of the dashboard isn't shared.

## If something is wrong

- **"Could not read this machine's Tailscale name"** — Tailscale isn't running on the computer. Start it, or pass `--url https://<address>` to `agentx app pair`.
- **The link doesn't open on the phone** — the phone isn't connected to your tailnet. Open the Tailscale app on the phone and turn it on.
- **The app asks to pair again after an update** — the app now checks with the computer before it shows **This phone isn't paired**. If the phone is still paired, the page opens the app again by itself within a second or two. If the page stays:
  1. **Phone:** make sure Tailscale is on, then close the app completely and open it again from the home screen.
  2. **Terminal (computer):** run `agentx app devices`. If your phone is listed as `active`, look in the dashboard's log for a line starting with `[app] unauthenticated`. `cookie=absent` means the phone didn't send its pairing at all; `cookie=revoked` means it was removed. These lines never contain the key itself.
  3. **Phone:** if your phone isn't listed as `active`, pair it again: run `agentx app pair` and tap **Scan QR code** in the app.
- **"This phone isn't paired" after pairing worked before** — the phone was removed with `agentx app revoke`, or the app was removed from the home screen and added again. Follow [Pair again after reinstalling the app](#pair-again-after-reinstalling-the-app).
- **"That QR isn't an AgentX pairing code"** — the camera found another QR code. Point it at the one `agentx app pair` shows in the terminal, and keep other codes out of the frame.
  ![The scanner saying the QR code isn't an AgentX pairing code](/screenshots/mobile-app/scan-not-agentx.png)
- **"AgentX may not use the camera"** — the camera permission was refused. On iPhone, open **Settings**, then **Safari**, then **Camera**, and choose **Ask** or **Allow**. On Android, long-press the app icon, tap **App info**, then **Permissions**, then **Camera**. Or tap **Close** and type the code instead.
  ![The scanner explaining that camera access was refused](/screenshots/mobile-app/scan-camera-denied.png)
- **No Scan QR code button** — the app wasn't opened from an `https://` address, so the browser offers no camera. Type the code instead, or use the address from `tailscale serve`.
- **"That code didn't work"** — the code was mistyped, is older than 10 minutes, or was already used. Check the code, or run `agentx app pair` again and type the new one.
- **"That code didn't work" with a fresh code** — `agentx app pair` ran in a different folder from the dashboard. The terminal shows "No agentx.json here". Run it again from the folder that holds `agentx.json`.
- **"Too many attempts. Wait 5 minutes, then try again."** — too many wrong codes were typed, on this phone or any other. Wait the time shown, then type the code again. If the code has expired meanwhile, run `agentx app pair` for a new one.
  ![The "Too many attempts" message on the pairing page](/screenshots/mobile-app/pair-code-too-many.png)
- **"You're offline. Pairing needs a connection"** — the phone has no connection to your tailnet. Turn on Wi-Fi or mobile data, and turn on Tailscale in its app, then tap **Pair** again.
- **"This pairing link is not valid any more"** — the phone was removed after the QR code was made. Run `agentx app pair` again and scan the new code.
- **"Pairing failed" or "Could not reach AgentX" after scanning the QR code** — the computer did not answer. Check that Tailscale is on, then tap **Try again** under the message. It sends the same link again, so you don't need a new QR code.
- **"tailscale serve publishes the whole dashboard"** — `agentx app pair` found an earlier `tailscale serve --bg 4202`, or another dashboard path it lists. Run `tailscale serve reset`, then repeat step 1 of [Install](#install). The Android app's `/.well-known/assetlinks.json` line does not trigger this; add it back after the reset if you use it. The check counts a path that points to the dashboard through any of the computer's own addresses (its home network or Tailscale address, not only `127.0.0.1`) and through `https+insecure://` as well. It also catches a target with a user name before the address (`http://user@127.0.0.1:4202`) and an address written in a longer form (`[0:0:0:0:0:0:0:1]`, `[::ffff:7f00:1]`, `127.1`). It also counts a TCP forward to the dashboard's port (`tailscale serve --tcp=<port>` or `--tls-terminated-tcp=<port>`, listed as `TCP port <port>`) and a Tailscale Service that shares it (`tailscale serve --service=svc:<name>`, listed with the `svc:<name>` in front). `tailscale serve reset` removes those too.
- **The Android app shows Chrome's address bar, with a close ✕ and a share button** — the installed app is signed with a key the computer does not list in `/.well-known/assetlinks.json`. A build you made yourself shows version `0.1.0` in Android's app info. Uninstall it and install `AgentX-<version>.apk` from the latest AgentX release that has one; that APK carries the listed key, so Chrome opens it full screen.
- **The address without `/app` opens the dashboard** — the whole dashboard is shared on your tailnet. On the computer, run `tailscale serve reset`, then repeat step 1 of [Install](#install).
- **Agents stays on "Loading your agents…"** — the computer runs a version before 0.286.0, where the **Agents** tab never filled in. Upgrade AgentX on the computer, then close the app completely and open it again. The list shows within a few seconds and refreshes every 15 seconds.
- **Tapping a working agent opens an empty chat** — the computer runs a version from before this fix. Upgrade AgentX on the computer, then close the app completely and open it again.
- **Tapping a working agent shows a sheet that says live control is off** — the work did not start in this phone's **Chat**, and this phone may not follow runs yet. Turn live control on for it: see [Fleet and Activity on your phone](./mobile-fleet.md).
- **No "Install app" or "Add to Home Screen" option** — the address isn't `https://`. Use the address from `tailscale serve`, not `http://127.0.0.1:4202`.
