# AgentX Android app

A small Android app around the AgentX phone app (`/app`). It adds what a web
app can't have on Android, starting with place reminders: the saved places
are registered as OS geofences, so a reminder fires with the app closed and
the screen off (#676).

How to build, install, pair and use it, step by step:
[docs/dashboard/mobile-places.md](../../docs/dashboard/mobile-places.md).

## How it fits together

- `MainActivity` is the launcher entry: `SetupActivity` the first time
  (address and pairing code), then the phone app.
- `TwaActivity` opens `https://<computer>/app` in Chrome as a Trusted Web
  Activity, so the phone app runs unchanged: Chrome's cookies, camera,
  microphone and Web Push. The computer vouches for the app at
  `/.well-known/assetlinks.json` (`app.android` in `agentx.json`).
  Chrome hides its address bar only when the installed APK is signed with
  one of those keys. The APK on each release is (#2651). A phone that still
  shows the bar, with a close ✕ and a share button, runs a build signed with
  another key (a local build shows version `0.1.0` in Android's app info). Uninstall
  it and install `AgentX-<version>.apk` from the latest release that has one.
- `DelegationService` is what Chrome asks before it shows the phone app's
  notifications as this app's, and before it gives the page the location
  (**Use where I am now** on the Places card). Chrome reads the location
  through this app's permission (#684). Chrome only asks an app it has
  registered for the address, and it registers it once per Chrome run. If
  the app is uninstalled and installed again while Chrome keeps running
  (for example with a new signing key), Chrome has dropped the old
  registration but won't register the new install until it restarts, so
  the location fails at once with `Unable to request location permission.`
  in logcat. Force stop Chrome once (Settings › Apps › Chrome › Force stop)
  and open the app again (#708). The Places card says so when it sees this.
- The app pairs once, with a code from `agentx app pair`, and keeps the
  device key in app-private storage that is excluded from backups. It hands
  Chrome the same key the first time through `/app/pair#token=…`.
- `Places` fetches `GET /api/app/places` and registers each place as a
  geofence. `SyncWorker` repeats that every `app.places.syncMinutes`, after
  a restart and after an update (`BootReceiver`). The places registered
  last are kept in app-private storage, so after a restart `BootReceiver`
  watches them again at once, before the tailnet is up.
- `GeofenceReceiver` gets the crossing from Android and sends
  `POST /api/app/places/event` with `{ id, place, transition, time }` and
  nothing else, at once, while Android keeps the app awake for the
  broadcast (a background job can wait for Doze's next maintenance window
  with the screen off). `EventWorker` is queued first and sends it later
  if that fails, retrying while the phone is offline. The computer fires a
  crossing once even if both send it.
- `PlacesActivity` is the settings screen: the switch, the permissions, the
  places watched, and the way out. The phone app links to it with
  `intent://places#Intent;scheme=agentx;package=<package>;end`.
- **An agent calls the owner** (#2713). Chrome hands the phone app's Web
  Push notifications to `DelegationService`; the ringing one of an agent's
  call (tag `call-<id>`, with Answer) goes to `AgentCalls` instead, which
  rings a self-managed Telecom call (`TalkConnection` with an `AgentCall`),
  posts a full-screen `CATEGORY_CALL` notification (`CallStyle` on Android
  12+) that opens `IncomingCallActivity` over the lock screen, and loops the
  phone's ringtone (urgent: as an alarm, through silent mode; normal:
  follows silent and Do Not Disturb, `AgentCallLogic.ring`). While it
  rings it reads `GET /api/app/calls/:id` every 3 s and stops once the call
  no longer rings (answered in AgentX Voice, missed). Answer:
  `POST /api/app/calls/:id/answer`, then `TalkSession` opens the live talk
  on the call (`/api/app/voice/live?…&call=<id>`), where the agent speaks
  first and the owner can cut in. When live never opens, it sends the
  opener as the first turn instead, hands-free. Decline:
  `POST …/decline`; hang up: `POST …/hangup` with the conversation.
  On a turn-by-turn call, once the agent's first answer names the conversation, the call screen
  opens the phone app on it (`/app#chat=<conversation>&call=<id>`), after
  the owner unlocks; the voice goes on meanwhile, and the call notification
  offers **Open chat** if it did not open. Chat shows "On a call" with Hang
  up instead of the orb, refreshes the thread every 2 s while the call is on
  and the tab is shown, and reads nothing aloud. Hang up in Chat ends the
  call on the computer; the phone sees it within 3 s and stops its voice.
  Calls answered, declined or missed here are remembered (the last 20,
  `Prefs.endedCalls`), so a late push never rings one again.
  `adb logcat -s AgentXCall AgentXTalk` shows each step.
- **Let AgentX ring when closed** (#2713). Xiaomi phones (MIUI, HyperOS)
  stop an app that was swiped away from starting again, and may stop Chrome,
  which brings the call's Web Push. `RingSetupActivity` shows once after
  pairing on a Xiaomi phone, and from the app icon's long-press menu. Each
  step opens the phone's own screen, or says where it is:
  1. Autostart on for AgentX (Security app › Autostart).
  2. Battery saver "No restrictions" for AgentX and for Chrome.
  3. AgentX locked in Recents (hold it in Recents, tap the lock).
  4. Full-screen notifications allowed (Android 14+).
  The pairing log line names the phone and its Android version.
  On any phone, a Hub added to the home screen (a WebAPK that opens the
  Hub's address) takes the calls: Chrome hands a page's notifications to
  its WebAPK before it asks this app (`NotificationPlatformBridge`). While
  one is there, the screen opens at every app open, steps 1-3 shown on
  Xiaomi only, with a first step whose button opens the WebAPK's app info
  page to uninstall it.
- `TalkActivity` is **Talk to AgentX** (#1664), opened from the **AgentX**
  icon's long-press shortcut (no launcher icon of its own, #2651): it rings a Bluetooth watch or headset with a
  self-managed call (`TalkConnectionService`). Only the incoming direction
  puts the watch's microphone on the call (#1636, step 1). `TalkService`
  holds the microphone in the foreground while the call lasts. Each turn
  (`TalkSession`): a beep, record until a pause (`Endpointer`), WAV to
  `POST /api/app/voice/transcribe`, `POST /api/app/chat` read to its
  `final` event (so the call is a Chat conversation), then
  `POST /api/app/voice/speak` or the phone's own voice. Hanging up on the
  watch ends it; a running answer still lands in Chat. `adb logcat -s
  AgentXTalk` names the microphone used per turn. Guide:
  [docs/dashboard/mobile-talk.md](../../docs/dashboard/mobile-talk.md).
- **Assistant** (#1848, PR 1): `AssistService` (a `VoiceInteractionService`,
  `@xml/assist_service`) lists the app under Android's Digital assistant
  app. Holding the power button opens `AssistSession`, a bottom sheet that
  runs one `TalkSession` turn with no call (`call = null`): the phone's own
  microphone (`VOICE_RECOGNITION`) and speaker (`USAGE_ASSISTANT`), the
  words and the answer on the sheet (`TalkSheet`), **Speak again** for the
  next turn in the same Chat conversation. `AssistRecognitionService` is
  the recogniser Android requires; it answers every request with an error.
  `AssistantActivity` holds the switch (`assistantOn`, off by default), the
  role state (`AssistRole`), the agent (the Talk pick) and the Xiaomi steps
  (`RingSetupActivity`); it opens from the icon's long-press menu, from
  Android's assistant page and from `agentx://assistant`. No launcher icon.
  `adb logcat -s AgentXAssist AgentXTalk` shows each step. Guide:
  [docs/dashboard/mobile-assistant.md](../../docs/dashboard/mobile-assistant.md).
- **Start from your watch** (#1664), Android 10+, off until set up on the
  Talk screen: the owner makes the app the call redirect app and saves an
  `AgentX` contact (`AgentNumber.DEFAULT`, `+21400000000`, a spare country
  code). `WatchRedirectionService` sees each call the phone places, the
  watch's too. For that number, while Telecom still has the service bound,
  it starts `TalkService` (the microphone foreground service), then cancels
  the call; the service rings the watch back 1.5 s later. Every other number
  goes out unchanged at once. No screen is opened: Xiaomi drops an activity
  started from there without an error (#1677 device test). Only if the
  service is refused does it try `TalkActivity` over the lock screen, and
  it rings the watch either way, once per dial. The ring-back is answered by
  the app after 1 s (`watchAutoAnswer`, on by default), and the first turn
  sends `call: "watch"`, so the computer tells the agent it is on a live
  call. `adb logcat -s AgentXTalk` shows each step, `ring-back 1/4` to
  `4/4`, then `call answered` and `greeting said`. Once the call has been on
  the watch, `TalkConnection.onCallAudioStateChanged` asks for Bluetooth
  again whenever Telecom moves it off (Xiaomi drops SCO about 1 s in), once
  a second, at most `WatchRoute.MAX_ASKS` times per drop (`watch audio
  dropped`, `back on the watch` in the log). On Xiaomi the setup screen
  also links to MIUI's background-windows switch (optional).
- **Updates itself** (#2906). The release workflow's `android-apk` job
  builds a signed APK on each release that changes `apps/android`, checks
  it is signed with the key the phones have (`EXPECTED_CERT_SHA256`), and
  attaches it to the GitHub release as `AgentX-<version>.apk`. It is built
  with `agentxUpdateRepo`, so `UpdateWorker` asks
  `api.github.com/repos/<repo>/releases` when the app opens (at most every
  30 minutes) and once a day; `UpdateLogic.newest` picks the newest
  release with an APK. A newer one gets a notification; a tap opens
  `UpdateActivity`, which downloads it and hands it to Android's
  `PackageInstaller` (`InstallReceiver` opens the confirm screen). Each
  check also sends `POST /api/app/device` with the version, shown by
  `agentx app devices`. `adb logcat -s AgentXUpdate` shows each step.

## Build

Java 17 and the Android SDK (Android Studio has both).

```sh
./gradlew testDebugUnitTest   # unit tests
./gradlew assembleDebug       # app/build/outputs/apk/debug/app-debug.apk
```

Gradle properties (in `gradle.properties`, `~/.gradle/gradle.properties` or
`-P` on the command line) change what differs between owners; nothing else
is configured in the build files:

| Property | Default | What it does |
|---|---|---|
| `agentxApplicationId` | `dev.agentx.phone` | The app's package name. Set the same in `app.android.packageName`. |
| `agentxVersionCode`, `agentxVersionName` | `1`, `0.1.0` | Version shown on the phone. |
| `agentxKeystore`, `agentxKeystorePassword`, `agentxKeyAlias`, `agentxKeyPassword` | unset | Signs `assembleRelease` with your own key. |
| `agentxUpdateRepo` | unset | GitHub `owner/name` whose releases carry this app's APK. Set, the app updates itself from them; unset, it never checks. |

Sign every build you install with the same key. A phone refuses to update
an app signed with another key, and CI's debug builds each have their own.
Give each build a higher `agentxVersionCode` than the one on the phone.

## Test on a real phone

Unit tests cover what the app decides on a crossing. Geofences themselves
need Google Play services, a real position and Android's power saving, so
this part only runs on a phone. It is the check list of #681.

Before you start:

- A release build signed with your key (see [Build](#build)), installed over
  the old one: `adb install -r app/build/outputs/apk/release/app-release.apk`.
  Some phones (Xiaomi) ask for a tap on the phone to allow it.
- A place you can walk out of and back into, 150 m or larger.
- On the computer, the log that shows place events. For the dashboard
  service: `tail -f ~/.agentx/logs/dashboard-stderr.log | grep '\[places\]'`.
- Optional, on the phone over USB: `adb logcat -s cr_TWAClient WM-WorkerWrapper`.

Steps (each one has its expected result):

1. Pair the app with a code from `agentx app pair` (screenshot the **Pair
   this phone** screen first, on a demo setup). **Expect:** the **Place
   reminders** screen opens. An already paired phone skips this step.
2. Turn on **Place reminders**. Tap **Don't allow** at the first question.
   **Expect:** the switch stays off and a dialog explains it, with
   **Open settings**. Take a screenshot of each Android permission dialog.
3. Turn it on again and allow **While using the app**. Tap **Continue**, and
   on Android's page keep **Allow only while using the app**, then go back.
   **Expect:** the switch stays off and the dialog says reminders would not
   fire with the app closed. Repeat and choose **Allow all the time**.
   **Expect:** both location lines say **allowed**. Screenshot this screen.
4. Tap **Open AgentX**. **Expect:** the phone app opens without asking for a
   pairing code, and without an address bar when assetlinks is served.
5. In the phone app's **Alerts** tab, turn on notifications.
6. Save a place with two reminders: **When I arrive**, **Just remind me**;
   and **When I leave**, asking an agent. On **Place reminders**, tap
   **Check for new places now**. **Expect:** **Watching:** lists it.
7. Swipe the app away and turn the screen off. Walk well out of the place,
   wait a few minutes, then walk back in. **Expect:** two notifications, the
   second with the agent's answer. The log shows `[places] tok_… exit pl_…:
   fired (1)` and `… enter …: fired (1)`, ids only. A `duplicate` line right
   after one is normal: the quick send and the queued job both arrived.
8. Turn **Place reminders** off and cross the place again. **Expect:** no
   notification and no new `[places]` line.
9. Turn it back on, restart the phone and don't open the app. Cross the
   place. **Expect:** the notification arrives.

Report the phone model, Android version, build (`versionCode`) and which
steps passed on #681.

## Watch call spike (#1636, debug builds only)

The question: can a Bluetooth-calling watch that runs no apps (Redmi Watch
6 Lite and similar) be an agent's mic and speaker, the way it is for a
WhatsApp call? The debug APK has a second icon, **AgentX watch spike**.
`src/debug/` holds it, so a release build never includes it.

1. Pair the watch with the phone as a headset, as for phone calls.
2. Open **AgentX watch spike**. Allow the microphone and, on Android 12+,
   nearby devices.
3. Tap **Call the watch (outgoing)**. Then try **Ring the watch
   (incoming)** and answer it on the watch only. Don't touch the phone
   until the call ends: the phone's own green accept button and the
   watch both reach the spike the same way, so the log can't tell them
   apart. Use **Answer** only if the watch doesn't ring; the log then
   says the watch call screen was not checked.
4. Each run opens a self-managed call. It moves the audio to the watch,
   first with Telecom's Bluetooth route and then with
   `setCommunicationDevice` (`startBluetoothSco` before Android 12).
   Next it says a test phrase, records 5 s and plays the recording back.
   Hanging up on the watch ends the call. Keep the spike screen open and
   the phone's screen on during a run: Android 11+ records silence for an
   app in the background, which shows as a false microphone FAIL.

The screen and `adb logcat -s WatchSpike` show each step, with PASS or
FAIL where the phone can tell: the audio route, the microphone's device
type (7 = Bluetooth SCO), and whether the microphone heard anything.
Check the rest by eye and ear: the watch shows the call screen with
answer and hang-up, the phrase plays on the watch, and the recording
comes back. Report one result per phone and watch on #1636, and say
where you answered and hung up (watch, phone's call screen or spike
screen).
