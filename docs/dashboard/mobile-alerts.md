# Notifications on your phone

The **Alerts** tab of the [phone app](./mobile-app.md) turns on notifications for your phone. After that, when an agent needs you, a job fails or a script runs `agentx notify`, your phone shows a notification, even while the app is closed. The tab also lists the most recent notifications.

These are standard web notifications (*Web Push*). They reach the phone through the push service of the phone's own browser, so no extra app or account is needed.

![The Alerts tab before notifications are turned on, with recent notifications listed](/screenshots/mobile-app/alerts.png)

## Read recent alerts

1. **Phone:** open **Alerts**. A blue dot on the tab means there are unread alerts.
2. **Phone:** tap an alert to mark it read, or tap **Mark all read**. The choice is remembered on this phone.
3. **Phone:** tap **Open**, when shown, to follow the alert’s link.

## Before you start

- Install and pair the [phone app](./mobile-app.md), and add it to the home screen.
- **iPhone:** iOS 16.4 or newer. On an iPhone, notifications only work in the app opened from the Home Screen, not in a Safari tab.
- **Android:** Chrome, or another browser that can install apps.

## Set up the computer that hosts the phone app

Do this once, on the computer the phone pairs with.

1. **Terminal (computer):** go to the folder that holds `agentx.json`, for example:
   ```sh
   cd ~/agentx
   ```
2. **Terminal (computer):** create the key pair that lets this computer send notifications:
   ```sh
   agentx app push-keys
   ```
   The keys are saved in `.agentx/push-keys.json`, which only you can read. They are never stored in `agentx.json`.
3. **Terminal (computer):** turn notifications on. The push services need a way to contact whoever runs the server, so give an email address (or a web address starting with `https://`):
   ```sh
   agentx notifications push --subject mailto:you@example.com --enable
   ```
4. **Terminal (computer):** restart AgentX so the change takes effect:
   ```sh
   agentx daemon stop && agentx daemon start --detach
   ```

## Set up your other computers

If you run AgentX on more than one computer (a *mesh*), one computer is the notification *host*: it holds the keys and the list of phones. The other computers pass their notifications to it. Do this on each of them.

A phone can be paired with any of these computers. A phone paired with another computer turns notifications on through it, and the host sends them. It gets the same notifications as a phone paired with the host: from every computer in the mesh, plus its own chat answers.

1. **Terminal (other computer):** find the host's name in the mesh:
   ```sh
   agentx mesh list
   ```
2. **Terminal (other computer):** from the folder that holds `agentx.json`, send notifications through the host. Use the host's name from step 1:
   ```sh
   agentx notifications push --relay-to my-host --enable
   ```
3. **Terminal (other computer):** restart AgentX:
   ```sh
   agentx daemon stop && agentx daemon start --detach
   ```

### Pair a phone with one of these computers

The host only accepts a phone from another computer when that computer proves who it is. It does that with a *peer token*: a password that the two computers share and no other computer has. A token every computer knows, such as `MESH_TOKEN`, is not enough.

1. **Terminal (other computer):** create a long random password, and keep it for the next steps:
   ```sh
   openssl rand -hex 32
   ```
2. **Browser (other computer):** open the dashboard, then **Settings › Machine**, and under **agentx.json** select **Edit file**. In `mesh.peers`, find the host's entry and set its `token` to the password from step 1. Save.
3. **Browser (host):** open the dashboard, then **Settings › Machine**, and under **agentx.json** select **Edit file**. In `mesh.peers`, find this other computer's entry and set its `token` to the same password. Save.
4. **Terminal (both computers):** restart AgentX:
   ```sh
   agentx daemon stop && agentx daemon start --detach
   ```

Give every other computer a password of its own. The host files each phone under the name it gave that computer in `mesh.peers`. Two names that differ only in spaces or punctuation, such as `my mac` and `my-mac`, are refused: rename one.

## Turn on notifications on the phone

1. **Phone:** open the AgentX app from the home screen.
2. **Phone:** tap **Alerts**.
3. **Phone:** tap **Turn on**.
4. **Phone:** when the phone asks whether AgentX may send notifications, tap **Allow**.
5. **Phone:** check that the card now says **On**.

Each phone turns notifications on for itself. Repeat these steps on every phone you paired.

## Use it

- Tap a notification to open the app on the **Alerts** tab. When the message carries a link, for example to a failed job, tapping opens that link instead. A notification about a chat answer opens that conversation (see below).
- Some notifications have buttons. Each button opens its own link.
- To stop notifications on one phone, open **Alerts** and tap **Turn off**.
- Removing a phone with `agentx app revoke` also stops its notifications. For a phone paired with another computer, the host hears about it within about a minute, while that computer is running.
- On the host, `agentx app devices` also lists the phones paired with other computers, with ids like `laptop:tok_…`. To stop notifications to one of them from the host, run `agentx app revoke laptop:tok_…`. To stop them for every phone of a computer, run `agentx app forget-computer laptop`. Removing a computer from `mesh.peers` on the host also stops its phones' notifications.
- Once notifications are on, `agentx notify` sends to the phone app. To send somewhere else by default, run `agentx notifications channel ntfy` (or another channel's name). For ntfy, see [Get notified](../jobs/notifications.md).

## Notifications when a chat answer finishes

When you talk to several agents at once in [Chat](./mobile-chat.md#talk-to-several-agents-at-once), an answer can finish while you look at another conversation, or while the app is closed. The phone is told:

- **App open:** a banner at the top of the screen. No notification is sent.
- **App closed or in the background:** a notification with the agent's name and the first line of its answer. Tapping it opens that conversation.

It only goes to the phone that asked the question, never to your other phones. Nothing is sent for the conversation you are looking at, or for an answer you stopped yourself.

This is on by default. To turn it off or on again for this phone:

1. **Phone:** open the AgentX app and tap **Alerts**.
2. **Phone:** tap the switch next to **When a chat answer finishes**.

![The Alerts tab with the "When a chat answer finishes" switch turned on](/screenshots/mobile-app/alerts-chat-finish.png)

The setting is kept on the computer, for this phone's pairing: other phones keep their own, and a phone paired again starts with it on. It only changes notifications: the in-app banner still shows while the app is open.

## Notifications when a decision waits

When a card or a request on your [Desk](./mobile-desk.md) waits for your answer, the phone can get a notification. Tapping it opens that item on the **Desk** tab.

Two settings decide it:

- **On the computer:** whether new Desk items are sent to the phone at all. This is **Sent to your phone at once** (`notifications.desk.phone`), which is off until you choose. See [Choose where new items go](./mobile-desk.md#choose-where-new-items-go).
- **On each phone:** the **When a decision waits for you** switch in **Alerts**. It is on by default. Turn it off to stop these notifications on this phone only; your other phones keep their own setting.

To turn the phone switch off or on again:

1. **Phone:** open the AgentX app and tap **Alerts**.
2. **Phone:** tap the switch next to **When a decision waits for you**.

When every phone has the switch off, the item is not sent anywhere else instead: it waits on the Desk and in the digest, and the computer records it as held by the phone setting.

## Reply by voice

A notification about a chat answer, or about a request that takes a written answer, has a **Reply by voice** button.

1. **Phone:** tap **Reply by voice** on the notification. The app opens on that conversation, or on that request's answer box, with the microphone button marked.
2. **Phone:** tap the microphone and speak. Tap it again when you are done.
3. **Phone:** your words appear in the box. Fix them if needed, then tap **Send**.

The app never starts the microphone by itself: you always tap it once. A yes/no card has no **Reply by voice** button: answer it with its own buttons. A card from another computer takes written answers on that computer only, so the app says so instead of opening a box.

The answer box on the **Desk** and the **Chat** box also have the microphone button, so you can speak instead of typing at any time.

## Announcements

An *announcement* is a short note sent to every computer in the mesh, for example "Maintenance tonight at 22:00". The **Alerts** tab lists the most recent ones (up to 50), newest first, from every computer. Each shows the text, who sent it when an agent did, the computer it came from and how long ago. The list refreshes every few seconds while the tab is open.

![The Announcements card in the Alerts tab, with the notify switch and two announcements](/screenshots/mobile-app/alerts-announcements.png)

To send one:

1. **Terminal (any computer in the mesh):** run
   ```sh
   agentx mesh announce "Maintenance tonight at 22:00"
   ```

By default, a phone with notifications on also gets a notification titled **Announcement** for each new one. Tapping it opens the **Alerts** tab. Each announcement is sent once, even though every computer sees it. Announcements made before AgentX started, or more than ten minutes old when they arrive, are listed but not sent.

To stop announcement notifications on one phone, and keep the others:

1. **Phone:** open the app and tap **Alerts**.
2. **Phone:** in the **Announcements** card, turn off **Notify me of announcements**.

The switch shows on any computer with notifications turned on. On a computer that passes its notifications to the host, it reads the host's setting as of the last time this phone opened **Alerts**. More about announcements: [Events › Announcements](../reference/events.md#announcements).

## Calls when the app is closed

An agent's call reaches the phone through Chrome. If the phone has stopped Chrome, which MIUI phones do, the call does not ring. The Android app can also get the call straight from Firebase.

1. **Computer that hosts the phone app:** put the Firebase service-account file in a folder outside the project, and make it readable only by you (`chmod 600`).
2. **Computer that hosts the phone app:** in `agentx.json`, set `channels.push.fcm.serviceAccountPath` to that file's path. Restart AgentX.
3. **Phone:** use an Android app built with the same Firebase project. It sends its Firebase token when you pair it.

The call message holds only the call id. The phone gets the caller's name and the reason from your computer. All settings: [Config › push](../reference/config-channels.md#push).

## Check it worked

1. **Terminal (computer):** run `agentx notifications show`. The `push` line says `on`, `subject set` and `keys set`.
2. **Terminal (computer):** send a test:
   ```sh
   agentx notify "Hello" --title "Test"
   ```
3. **Phone:** a notification titled **Test** appears within a few seconds.
4. **Phone:** open the app and tap **Alerts**. **Test** is at the top of **Recent**.
5. **Terminal (other computer):** if you set up a second computer, run the same `agentx notify` there. The phone gets it too.
6. **Phone (paired with the other computer):** if a phone is paired with the second computer, open **Alerts** on it and tap **Turn on**. Then run `agentx notify "Hello" --title "Test"` on the host. That phone gets it too, and `agentx app devices` on the host lists it under **Paired with another computer**.
7. **Phone:** in **Chat**, ask an agent something that takes a while, then close the app. When the answer is ready, a notification with the agent's name appears. Tap it: the app opens on that conversation.
8. **Terminal (any computer):** run `agentx mesh announce "Hello from the mesh"`. Within a few seconds the phone shows an **Announcement** notification, and the text is at the top of the **Announcements** card in **Alerts**.
9. **Phone:** with **Sent to your phone at once** set to **Everything new**, wait for a new item on the Desk. A notification with its title appears within about a minute. Tap it: the app opens on the **Desk** with that item marked.
10. **Phone:** on a chat answer notification, tap **Reply by voice**. The app opens on that conversation with the microphone button marked. Tap it, say a few words, tap it again: the words appear in the box.

## If something is wrong

- **The card says "Notifications are off"** — the host isn't set up yet. Follow [Set up the computer that hosts the phone app](#set-up-the-computer-that-hosts-the-phone-app).
- **The card says "This computer has no push keys yet"** — run `agentx app push-keys` in the folder that holds `agentx.json`, then restart AgentX.
- **The card says "Can't reach …, the computer that sends notifications"** — this phone is paired with a computer that passes notifications to the host, and the host doesn't answer. Run `agentx mesh list` on the phone's computer and check the host is listed as healthy. Both computers need an AgentX version that supports this; update the older one.
- **The card says "cannot pass notifications on yet" and "a shared key of their own"** — the host doesn't know which computer this phone's computer is: the two computers need their own `token` for each other in `mesh.peers`. Follow [Pair a phone with one of these computers](#pair-a-phone-with-one-of-these-computers). The card's **How to fix this** link opens this list.
- **Places says "Place reminders only reach a phone paired with the computer that sends your notifications"** — this computer passes its notifications to another one (`channels.push.relayTo`). Pair the phone with that computer to get place reminders.
- **The other computer's log says "uses the shared MESH_TOKEN" or "has no token"** — at startup, a computer that passes notifications to the host checks the token it uses for the host. `agentx connect mesh join` sets that token to `MESH_TOKEN`, which can't pair phones. Follow [Pair a phone with one of these computers](#pair-a-phone-with-one-of-these-computers).
- **The log says "phone list not sent to the push host"** — the host refused this computer's list of paired phones, usually for one of the token reasons above. The message after the number says which. Until it is fixed, a phone you unpair here keeps its notifications from the host.
- **A message to `laptop:tok_…` is refused with "paired with another computer"** — only the computer a phone is paired with can send to it by that id. Send from that computer, or use the phone's own `tok_…` id there.
- **The card says "Several mesh.peers entries share this token"** — on the host, two computers have the same `token`. Give each one its own password.
- **The card says "too close to this computer's name"** — on the host, two entries in `mesh.peers` have names that differ only in spaces or punctuation. Rename one.
- **The card says "This browser can't receive notifications here"** — on an iPhone, add the app to the Home Screen and open it from there.
- **The card says notifications are blocked** — you tapped **Don't Allow** earlier. Allow notifications for the AgentX app in the phone's settings, then tap **Turn on** again.
- **`agentx notify` says "no phone has turned on notifications"** — turn notifications on in the **Alerts** tab on at least one phone.
- **`agentx notify` says `Unknown channel: "push"`** — notifications aren't turned on on this computer. Follow the setup above, or restart AgentX if you just turned them on.
- **A second computer says "is not a mesh peer of this node"** — the name after `--relay-to` doesn't match. Check it with `agentx mesh list`.
- **Notifications stopped after `agentx app push-keys --force`** — new keys cut off every phone. Open **Alerts** on each phone; the card shows **Off**. Tap **Turn on** again.
- **No notification when a chat answer finishes** — check that the **When a chat answer finishes** switch is on, and that notifications are **On** for this phone. While the app is open on screen you get a banner instead; close the app or lock the phone to get a notification.
- **No notification when a decision waits** — check **Sent to your phone at once** on the computer (it is off by default), then the **When a decision waits for you** switch on this phone. If the computer's log says "held by phone setting", every phone has that switch off.
- **Reply by voice says the microphone is blocked** — allow the microphone for the AgentX app in the phone's settings. Until then, type your answer: the box stays open and keeps what you typed.
- **Reply by voice says "Speech to text failed"** — speech to text isn't set up on the computer, or it failed this time. Type your answer instead; see [What the computer needs for voice](./mobile-chat.md#what-the-computer-needs-for-voice).
- **An announcement is listed but no notification came** — check that **Notify me of announcements** is on for this phone and that notifications are **On** in the card above it. Announcements older than ten minutes when they arrive, for example from a computer that was offline, are not sent.
- **The Announcements card says "Could not load announcements"** — AgentX on this computer isn't answering. Run `agentx daemon status`, and start it if it's stopped.
- **An announcement from another computer doesn't show** — that computer is not reachable in the mesh. Run `agentx mesh list` and check it is listed as healthy.
- **Tapping Turn on shows "known push service"** — the phone's browser uses a push service that isn't in `channels.push.allowedHosts`. Add the host name the error shows to that list in `agentx.json`, restart AgentX, and try again.
