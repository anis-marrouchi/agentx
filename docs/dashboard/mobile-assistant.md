# Use AgentX as your phone's assistant

The AgentX Android app can be your phone's **assistant**: hold the power button, speak, and hear your agent's answer. AgentX hears you on the phone's own microphone and answers on its speaker. No watch is needed.

It is off on a fresh install. Nothing changes on the phone until you switch it on and pick AgentX in Android's settings.

## What you need

- The [AgentX Android app](./mobile-places.md#get-the-android-app), built from this version or newer, installed and paired.
- Voice input on your computer, as for the phone app's Chat: see [What the computer needs for voice](./mobile-chat.md#what-the-computer-needs-for-voice). Without it the agent can't hear you.
- An agent picked in **Talk**: the assistant answers as the same agent. See [Choose the agent](./mobile-talk.md#choose-the-agent).

## Switch it on

1. **Phone:** long-press the **AgentX** icon and tap **Assistant**.
2. **Phone:** turn on **Use AgentX as the assistant**. The first time, Android asks for the **microphone**: allow it.
3. **Phone:** Android's **Digital assistant app** page opens. Pick **AgentX**, confirm, then go back.
4. **Phone:** the Assistant screen now says "Android's assistant is AgentX."

If the page doesn't open, go to Android **Settings**, then **Apps**, **Default apps**, **Digital assistant app**, and pick **AgentX**. The names can differ a little between phone makers.

**Samsung:** the side key opens Bixby by default. Go to **Settings**, then **Advanced features**, **Side key**, and set **Press and hold** to **Digital assistant**.

**Xiaomi, Redmi and POCO:** on the Assistant screen, tap **Open the Xiaomi steps**. Allow **Autostart** and set the battery saver to **No restrictions** for AgentX. These are the same steps as for [agent calls](./calls.md).

## Ask something

1. **Phone:** hold the power button, or swipe up from a bottom corner of the screen, on phones with gesture navigation.
2. **Phone:** a sheet opens at the bottom of the screen. After the beep, speak. Stop speaking for a moment and the phone takes that as the end of what you said.
3. **Phone:** the sheet shows what you said, then the answer, and the phone says the answer, in the agent's voice when the computer has one.
4. **Phone:** tap **Speak again** to go on in the same conversation, or **Close** (or tap above the sheet) to stop.

Each question and answer is also in the phone app's [Chat](./mobile-chat.md), so you can read it there afterwards, with any links or files the agent sent.

Good to know:

- **Closing the sheet stops the phone, not the agent.** If the agent is still working, it finishes, and the answer appears in Chat.
- **One question per press.** The sheet listens once. Tap **Speak again** for the next one.
- **The screen must be unlocked.** The assistant doesn't open over the lock screen in this version.

## Turn it off

1. **Phone:** long-press the **AgentX** icon, tap **Assistant**, and turn off **Use AgentX as the assistant**.
2. **Phone:** tap **Open Android's assistant setting** and pick another app, or **None**.

With the switch off and AgentX still picked, the power button opens a sheet that only says the assistant is off.

## Limits in this version

- **Speech recognition for other apps.** Android asks every assistant to also offer speech recognition. AgentX writes down your words on your computer instead, so while AgentX is your assistant, apps that use Android's built-in speech recognition get an error from it. Keyboards with their own voice typing still work. To get it back, pick another assistant.
- **Acting in other apps** (such as sending a WhatsApp message) and **sorting notifications** come in later versions, each with its own switch, off by default.

## Check it worked

1. **Phone:** long-press the **AgentX** icon and tap **Assistant**. It says "Android's assistant is AgentX."
2. **Phone:** hold the power button and ask "What time is it on my computer?". The sheet shows your words, then the answer, and the phone says it.
3. **Phone:** open the phone app's **Chat**. The question and the answer are there.

## If something is wrong

- **AgentX is not in the Digital assistant app list.** Update the app to this version or newer, then look again.
- **The sheet says "This phone is not paired".** Tap **Open settings** and pair the phone again.
- **The sheet says to choose the agent.** Tap **Open settings**, then **Choose the agent in Talk**.
- **Nothing happens when you hold the power button.** Check that the power button's hold is set to the assistant, not the power menu: on many phones, in **Settings**, then **System**, **Gestures**, **Press and hold power button**.
- **For a bug report:** connect the phone to a computer and run `adb logcat -s AgentXAssist AgentXTalk`. It shows when the assistant opened, what it decided, and each step of the turn.
