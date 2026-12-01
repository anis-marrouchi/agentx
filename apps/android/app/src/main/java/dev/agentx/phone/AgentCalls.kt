package dev.agentx.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.Bundle
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.telecom.DisconnectCause
import android.telecom.TelecomManager
import android.util.Log
import kotlin.concurrent.thread

// An agent calls the owner like a WhatsApp call (#2713).
//
// CallService.ring() on the computer sends the phone a Web Push for the
// call (#1605). Chrome hands the phone app's notifications to this app
// (DelegationService), so the ringing one lands in [fromChrome]: instead of
// Chrome's notification, the app rings a self-managed Telecom call
// (TalkConnection with an AgentCall), shows a full-screen call screen
// (IncomingCallActivity, also on the lock screen) and plays the phone's
// ringtone until the call is answered, declined or over. While it rings,
// the app asks the computer every few seconds whether it still rings, so an
// answer in AgentX Voice or the computer's own timeout stops it.
//
// Answer: POST /api/app/calls/:id/answer, then a hands-free conversation
// with the agent (TalkSession): the live talk opened on the call (?call=<id>),
// where the agent speaks first and the owner can cut in, the same path as a
// talk the owner starts. When live does not open, turn by turn with the
// opener first. Turn-by-turn fallback only: once the first answer names the
// conversation, the call screen opens Chat on it (TalkConnection.chatLink), and
// [watchAnswered] ends the call here when Hang up in Chat ends it on the computer. Calls that ended here are
// remembered ([markEnded]), so a late push never rings one again.
// Decline: POST /decline. Hang up: POST /hangup with the conversation, for
// the summary. A missed call is marked by the computer itself.

object AgentCalls {
    private const val TAG = "AgentXCall"
    const val EXTRA_ID = "dev.agentx.phone.call.ID"
    const val EXTRA_NAME = "dev.agentx.phone.call.NAME"
    const val EXTRA_REASON = "dev.agentx.phone.call.REASON"
    private const val CHANNEL = "agent-calls"
    private const val CHANNEL_URGENT = "agent-calls-urgent"
    const val NOTIFICATION_ID = 2713
    private const val POLL_MS = 3_000L

    private var player: MediaPlayer? = null
    private var vibrating = false

    /** A notification of the phone app, from Chrome. True when it was an
     *  agent's ringing call and this app rings it itself. */
    fun fromChrome(ctx: Context, platformTag: String?, n: Notification): Boolean {
        val id = AgentCallLogic.callIdFromTag(platformTag) ?: return false
        val titles = n.actions?.map { it.title?.toString().orEmpty() } ?: emptyList()
        if (!AgentCallLogic.isRinging(titles)) {
            // The missed notice: stop ringing that call, and show the notice.
            val c = TalkConnection.current
            if (c != null && c.agentCall?.id == id) c.endIfRinging(DisconnectCause.MISSED, R.string.call_missed, endedBy = "the computer (missed notice)")
            return false
        }
        if (!Prefs(ctx).paired) return false
        val title = n.extras?.getCharSequence(Notification.EXTRA_TITLE)?.toString()
        val body = n.extras?.getCharSequence(Notification.EXTRA_TEXT)?.toString()
        return ring(ctx.applicationContext, AgentCall(id, AgentCallLogic.agentName(title), AgentCallLogic.reason(body)))
    }

    /** Hands the call to Telecom. False when it can't ring here; Chrome's
     *  notification then shows instead. */
    fun ring(ctx: Context, call: AgentCall): Boolean {
        val current = TalkConnection.current
        // Chrome renotifies the same call: it already rings.
        if (current != null) return current.agentCall?.id == call.id
        // A late copy of a call that is over here: hide it, ring nothing.
        if (wasEnded(ctx, call.id)) {
            Log.i(TAG, "${call.id}: already over here, a late push is not rung")
            return true
        }
        val telecom = ctx.getSystemService(TelecomManager::class.java)
        return try {
            TalkAccount.register(ctx)
            val handle = TalkAccount.handle(ctx)
            if (Build.VERSION.SDK_INT >= 28 && !telecom.isIncomingCallPermitted(handle)) {
                Log.i(TAG, "${call.id}: Telecom busy, Chrome's notification shows instead")
                return false
            }
            val ours = Bundle().apply {
                putString(EXTRA_ID, call.id)
                putString(EXTRA_NAME, call.name)
                putString(EXTRA_REASON, call.reason)
            }
            telecom.addNewIncomingCall(handle, Bundle(ours).apply { putBundle(TelecomManager.EXTRA_INCOMING_CALL_EXTRAS, ours) })
            Log.i(TAG, "${call.id}: ${call.name} is calling, handed to Telecom")
            true
        } catch (e: SecurityException) {
            Log.w(TAG, "Telecom refused the call", e)
            false
        }
    }

    /** The call was answered, declined or missed here: a late push of it
     *  (C2 of the #2713 review) never rings again. */
    @Synchronized fun markEnded(ctx: Context, id: String) {
        val prefs = Prefs(ctx)
        prefs.endedCalls = AgentCallLogic.endedAdd(prefs.endedCalls, id)
    }

    @Synchronized private fun wasEnded(ctx: Context, id: String): Boolean = id in AgentCallLogic.endedList(Prefs(ctx).endedCalls)

    /** While an answered call goes on, asks the computer every few seconds
     *  whether it still does: Hang up in Chat ends it on the computer, and
     *  the phone's voice stops too. */
    fun watchAnswered(ctx: Context, conn: TalkConnection, call: AgentCall) {
        thread(name = "agentx-call-on") {
            val prefs = Prefs(ctx)
            while (!conn.isEnded && TalkConnection.current === conn) {
                try { Thread.sleep(POLL_MS) } catch (_: InterruptedException) { return@thread }
                if (conn.isEnded) return@thread
                val status = try {
                    Api.getCall(prefs.baseUrl ?: return@thread, prefs.token ?: return@thread, call.id).optString("status")
                } catch (e: Exception) {
                    if (e is Api.HttpError && e.status == 404) "gone" else null
                }
                if (!AgentCallLogic.stillOn(status)) {
                    conn.end(DisconnectCause.REMOTE, endedBy = "the computer (call $status)", notifyComputer = false)
                    return@thread
                }
            }
        }
    }

    /** The call from Telecom's extras, nested or flat (see TalkService.ring). */
    fun fromExtras(flat: Bundle?): AgentCall? {
        val b = flat?.getBundle(TelecomManager.EXTRA_INCOMING_CALL_EXTRAS)?.takeIf { it.containsKey(EXTRA_ID) } ?: flat
        val id = b?.getString(EXTRA_ID) ?: return null
        return AgentCall(id, b.getString(EXTRA_NAME) ?: "AgentX", b.getString(EXTRA_REASON).orEmpty())
    }

    /** Telecom could not create the call: a plain notice that opens the phone app. */
    fun failed(ctx: Context, call: AgentCall) {
        Log.w(TAG, "${call.id}: Telecom could not create the call")
        val open = PendingIntent.getActivity(ctx, 0, Intent(ctx, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val n = Notification.Builder(ctx, channel(ctx, false))
            .setSmallIcon(R.drawable.ic_talk)
            .setContentTitle(ctx.getString(R.string.call_from, call.name))
            .setContentText(call.reason)
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        notify(ctx, n)
    }

    // --- Ringing ---

    /** Telecom asks for the call screen: the full-screen notification, the
     *  ring, and the check that the call still rings. */
    fun show(ctx: Context, conn: TalkConnection) {
        val call = conn.agentCall ?: return
        if (Build.VERSION.SDK_INT >= 34) {
            // Without this Android 14+ shows a heads-up instead of the call screen on the lock screen.
            Log.i(TAG, "${call.id}: full-screen intent allowed: ${ctx.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()}")
        }
        post(ctx, call)
        startRinging(ctx, call.urgent)
        thread(name = "agentx-call-poll") { poll(ctx, conn, call) }
    }

    private fun poll(ctx: Context, conn: TalkConnection, call: AgentCall) {
        val prefs = Prefs(ctx)
        while (conn.ringing && TalkConnection.current === conn) {
            val status = try {
                val o = Api.getCall(prefs.baseUrl ?: return, prefs.token ?: return, call.id)
                val urgent = o.optString("urgency") == "urgent"
                if (urgent != call.urgent) {
                    call.urgent = urgent
                    conn.whileRinging { post(ctx, call); startRinging(ctx, urgent) }
                }
                o.optString("status")
            } catch (e: Exception) {
                // 404: the computer no longer knows the call.
                if (e is Api.HttpError && e.status == 404) "gone" else null
            }
            if (!AgentCallLogic.stillRinging(status)) {
                // Answered here meanwhile: the computer says "answered" too, and the call goes on.
                conn.endIfRinging(DisconnectCause.MISSED, R.string.call_missed, endedBy = "the computer (call $status)")
                return
            }
            try { Thread.sleep(POLL_MS) } catch (_: InterruptedException) { return }
        }
    }

    @Synchronized fun startRinging(ctx: Context, urgent: Boolean) {
        stopRinging()
        val audio = ctx.getSystemService(AudioManager::class.java)
        val nm = ctx.getSystemService(NotificationManager::class.java)
        val how = AgentCallLogic.ring(urgent, audio.ringerMode, nm.currentInterruptionFilter)
        Log.i(TAG, "ringing: $how (urgent=$urgent)")
        if (how == AgentCallLogic.Ring.QUIET) return
        vibrate(ctx, urgent)
        if (how != AgentCallLogic.Ring.SOUND) return
        val uri = RingtoneManager.getActualDefaultRingtoneUri(ctx, RingtoneManager.TYPE_RINGTONE)
            ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE) ?: return
        // An urgent call plays as an alarm, which silent mode does not mute.
        val usage = if (urgent) AudioAttributes.USAGE_ALARM else AudioAttributes.USAGE_NOTIFICATION_RINGTONE
        player = try {
            MediaPlayer().apply {
                setAudioAttributes(AudioAttributes.Builder().setUsage(usage).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                setDataSource(ctx, uri)
                isLooping = true
                prepare()
                start()
            }
        } catch (e: Exception) {
            Log.w(TAG, "could not play the ringtone", e)
            null
        }
    }

    @Synchronized fun stopRinging() {
        try { player?.stop() } catch (_: Exception) {}
        try { player?.release() } catch (_: Exception) {}
        player = null
        if (vibrating) {
            vibrating = false
            try { vibrator?.cancel() } catch (_: Exception) {}
        }
    }

    private var vibrator: Vibrator? = null

    /** Vibrates as a ringtone (an alarm when urgent): Android drops a
     *  background app's vibration without a usage, so a locked phone in
     *  vibrate mode would stay still (#2727). */
    @Suppress("DEPRECATION")
    private fun vibrate(ctx: Context, urgent: Boolean) {
        val v = ctx.getSystemService(Vibrator::class.java) ?: return
        vibrator = v
        vibrating = true
        val effect = VibrationEffect.createWaveform(longArrayOf(0, 800, 400, 800, 1200), 0)
        if (Build.VERSION.SDK_INT >= 33) {
            v.vibrate(effect, VibrationAttributes.createForUsage(if (urgent) VibrationAttributes.USAGE_ALARM else VibrationAttributes.USAGE_RINGTONE))
        } else {
            val usage = if (urgent) AudioAttributes.USAGE_ALARM else AudioAttributes.USAGE_NOTIFICATION_RINGTONE
            v.vibrate(effect, AudioAttributes.Builder().setUsage(usage).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
        }
    }

    /** Ringing is over: no ring, no call notification. */
    fun clear(ctx: Context) {
        stopRinging()
        try { ctx.getSystemService(NotificationManager::class.java).cancel(NOTIFICATION_ID) } catch (_: Exception) {}
    }

    // --- The call notification ---

    private fun post(ctx: Context, call: AgentCall) {
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        fun screen(action: String?, req: Int) = PendingIntent.getActivity(ctx, req,
            Intent(ctx, IncomingCallActivity::class.java).setAction(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION), flags)
        val full = screen(Intent.ACTION_VIEW, 10)
        // Answer opens the screen, so the app is in front and may use the microphone.
        val answer = screen(IncomingCallActivity.ACTION_ANSWER, 11)
        val decline = PendingIntent.getBroadcast(ctx, 12, Intent(ctx, DeclineReceiver::class.java), flags)
        val b = Notification.Builder(ctx, channel(ctx, call.urgent))
            .setSmallIcon(R.drawable.ic_talk)
            .setContentTitle(ctx.getString(R.string.call_from, call.name))
            .setContentText(call.reason)
            .setCategory(Notification.CATEGORY_CALL)
            .setOngoing(true)
            .setContentIntent(full)
            .setFullScreenIntent(full, true)
        if (Build.VERSION.SDK_INT >= 31) {
            val who = Person.Builder().setName(call.name).setImportant(true).build()
            b.setStyle(Notification.CallStyle.forIncomingCall(who, decline, answer))
        } else {
            b.addAction(Notification.Action.Builder(null, ctx.getString(R.string.call_decline), decline).build())
            b.addAction(Notification.Action.Builder(null, ctx.getString(R.string.call_answer), answer).build())
        }
        notify(ctx, b.build())
    }

    private fun notify(ctx: Context, n: Notification) {
        try { ctx.getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, n) } catch (e: SecurityException) { Log.w(TAG, "no notification permission", e) }
    }

    /** The app plays the ring itself, so both channels are silent. The owner
     *  can let the urgent one through Do Not Disturb in Android's settings. */
    private fun channel(ctx: Context, urgent: Boolean): String {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        val id = if (urgent) CHANNEL_URGENT else CHANNEL
        if (nm.getNotificationChannel(id) == null) {
            val ch = NotificationChannel(id, ctx.getString(if (urgent) R.string.call_channel_urgent else R.string.call_channel), NotificationManager.IMPORTANCE_HIGH)
            ch.setSound(null, null)
            ch.enableVibration(false)
            ch.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            nm.createNotificationChannel(ch)
        }
        return id
    }
}

/** Decline on the call notification. */
class DeclineReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val c = TalkConnection.current
        if (c?.agentCall == null || !c.endIfRinging(DisconnectCause.REJECTED, R.string.call_declined, endedBy = "the phone (Decline)")) AgentCalls.clear(context)
    }
}
