package dev.agentx.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.media.ToneGenerator
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.telecom.CallAudioState
import android.telecom.Connection
import android.telecom.ConnectionRequest
import android.telecom.ConnectionService
import android.telecom.DisconnectCause
import android.telecom.PhoneAccount
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread
import kotlin.math.abs

// Talk to AgentX (#1636, step 2): talk to an agent through a Bluetooth
// watch or headset, with no phone number.
//
// The phone rings the watch with a self-managed call (Telecom), the way a
// WhatsApp call does; step 1 found that only the incoming direction puts
// the watch's microphone on the call on every phone tried. Once answered,
// each turn is: a beep, the owner speaks, POST /api/app/voice/transcribe,
// POST /api/app/chat (the phone app's own Chat, so the conversation shows
// there too), then the answer in the agent's voice (POST
// /api/app/voice/speak) or the phone's own voice. Hanging up on the watch
// ends the call. TalkService holds the microphone while the call lasts.

/** What the call is doing, for the Talk screen and the notification. */
object TalkState {
    private const val TAG = "AgentXTalk"
    private val main = Handler(Looper.getMainLooper())
    @Volatile var text: String = ""; private set
    @Volatile var active: Boolean = false; private set
    var listener: (() -> Unit)? = null

    fun set(line: String, ctx: Context? = null, active: Boolean = this.active) {
        Log.i(TAG, line)
        text = line
        this.active = active
        if (ctx != null && active) TalkService.notify(ctx, line)
        main.post { listener?.invoke() }
    }
}

/** The app's phone account: self-managed, so it needs no SIM and no number. */
object TalkAccount {
    fun handle(ctx: Context) = PhoneAccountHandle(ComponentName(ctx, TalkConnectionService::class.java), "agentx-talk")

    fun register(ctx: Context) {
        val extras = Bundle()
        // As in the spike that passed: lets the phone's in-call services,
        // Bluetooth's among them on some phones, see the call.
        if (Build.VERSION.SDK_INT >= 29) extras.putBoolean(PhoneAccount.EXTRA_ADD_SELF_MANAGED_CALLS_TO_INCALLSERVICE, true)
        val account = PhoneAccount.builder(handle(ctx), ctx.getString(R.string.app_name))
            .setCapabilities(PhoneAccount.CAPABILITY_SELF_MANAGED)
            .setSupportedUriSchemes(listOf(PhoneAccount.SCHEME_SIP))
            .setExtras(extras)
            .build()
        ctx.getSystemService(TelecomManager::class.java).registerPhoneAccount(account)
    }

    val address: Uri = Uri.fromParts(PhoneAccount.SCHEME_SIP, "agentx", null)
}

/** Holds the microphone (a foreground service) and rings the watch. */
class TalkService : Service() {
    companion object {
        const val ACTION_START = "dev.agentx.phone.talk.START"
        const val ACTION_ANSWER = "dev.agentx.phone.talk.ANSWER"
        const val ACTION_HANG_UP = "dev.agentx.phone.talk.HANG_UP"
        const val ACTION_MUTE = "dev.agentx.phone.talk.MUTE"
        /** Keep the microphone for a call that is already on. */
        private const val ACTION_KEEP = "dev.agentx.phone.talk.KEEP"
        /** The call was started from the watch (#1664). */
        const val EXTRA_WATCH = "dev.agentx.phone.talk.WATCH"
        private const val CHANNEL = "talk"
        private const val ID = 1636
        /** After a watch dial, the cancelled phone call takes a moment to go. */
        private const val WATCH_RING_DELAY_MS = 1500L
        private const val WATCH_RING_TRIES = 5
        private const val WATCH_RING_DEDUP_MS = 10_000L
        private val main = Handler(Looper.getMainLooper())
        /** The service holds the microphone in the foreground now. */
        @Volatile private var running = false

        fun start(ctx: Context, fromWatch: Boolean = false) = startAction(ctx, ACTION_START, fromWatch)

        private fun startAction(ctx: Context, action: String, fromWatch: Boolean = false) {
            val i = Intent(ctx, TalkService::class.java).setAction(action).putExtra(EXTRA_WATCH, fromWatch)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        }

        /** The watch called AgentX and the Talk screen could not open. Android
         *  12+ may refuse the foreground service from the background, so the
         *  watch is rung without it; [keep] tries again once it is answered. */
        fun startFromWatch(ctx: Context) {
            try {
                start(ctx, fromWatch = true)
            } catch (e: RuntimeException) {
                Log.w("AgentXTalk", "ring-back 2/4: no foreground service from the background; ringing without it", e)
                val target = Prefs(ctx).talkTarget ?: return
                ringSoon(ctx.applicationContext, target)
            }
        }

        /** When the last watch ring-back was asked for: the service, the
         *  Talk screen and the fallback may all ask for the same dial. */
        @Volatile private var ringAskedAt = 0L

        /** Rings the watch once the cancelled phone call is gone, once per dial. */
        private fun ringSoon(ctx: Context, target: TalkTarget) {
            val now = SystemClock.elapsedRealtime()
            if (TalkConnection.current != null || now - ringAskedAt < WATCH_RING_DEDUP_MS) {
                Log.i("AgentXTalk", "ring-back 2/4: already on its way")
                return
            }
            ringAskedAt = now
            Log.i("AgentXTalk", "ring-back 2/4: ringing the watch in $WATCH_RING_DELAY_MS ms")
            main.postDelayed({ ring(ctx, target, fromWatch = true) }, WATCH_RING_DELAY_MS)
        }

        /** Called when a call is answered: holds the microphone if the
         *  service is not running yet. Harmless when it is. */
        fun keep(ctx: Context) {
            if (running) return
            try { startAction(ctx, ACTION_KEEP) } catch (e: RuntimeException) { Log.w("AgentXTalk", "could not keep the microphone", e) }
        }

        fun hangUp(ctx: Context) {
            TalkConnection.current?.end(DisconnectCause.LOCAL, endedBy = "the phone (Hang up)") ?: ctx.stopService(Intent(ctx, TalkService::class.java))
        }

        fun notify(ctx: Context, text: String) {
            try { ctx.getSystemService(NotificationManager::class.java).notify(ID, build(ctx, text)) } catch (_: Exception) {}
        }

        /** Removes the call's notification, also when it was posted without the service. */
        fun clear(ctx: Context) {
            try { ctx.getSystemService(NotificationManager::class.java).cancel(ID) } catch (_: Exception) {}
        }

        /** Rings the watch with the agent call. A watch start tries again for a
         *  few seconds while Telecom still holds the cancelled phone call. */
        fun ring(ctx: Context, target: TalkTarget, fromWatch: Boolean, attempt: Int = 1) {
            // A second watch dial while a call is on rings nothing new.
            if (TalkConnection.current != null) {
                if (fromWatch) Log.i("AgentXTalk", "ring-back 3/4: a call is already on; not ringing")
                return
            }
            val telecom = ctx.getSystemService(TelecomManager::class.java)
            fun fail(res: Int) {
                TalkState.set(ctx.getString(res), active = false)
                ctx.stopService(Intent(ctx, TalkService::class.java))
            }
            try {
                TalkAccount.register(ctx)
                val handle = TalkAccount.handle(ctx)
                if (Build.VERSION.SDK_INT >= 28 && !telecom.isIncomingCallPermitted(handle)) {
                    if (fromWatch) Log.i("AgentXTalk", "ring-back 3/4: try $attempt/$WATCH_RING_TRIES, Telecom still busy")
                    if (fromWatch && attempt < WATCH_RING_TRIES) {
                        main.postDelayed({ ring(ctx, target, true, attempt + 1) }, 1000)
                    } else {
                        fail(R.string.talk_busy)
                    }
                    return
                }
                TalkState.set(ctx.getString(if (fromWatch) R.string.talk_ringing_back else R.string.talk_ringing), ctx, active = true)
                val ours = Bundle().apply {
                    putString(TalkConnectionService.EXTRA_TARGET, target.toJson())
                    putBoolean(EXTRA_WATCH, fromWatch)
                }
                // Telecom hands these to onCreateIncomingConnection nested
                // under EXTRA_INCOMING_CALL_EXTRAS (found in the #1664 spike);
                // the top level is kept for phones that pass them flat.
                val extras = Bundle(ours).apply { putBundle(TelecomManager.EXTRA_INCOMING_CALL_EXTRAS, ours) }
                telecom.addNewIncomingCall(handle, extras)
                if (fromWatch) Log.i("AgentXTalk", "ring-back 3/4: try $attempt, incoming call handed to Telecom")
            } catch (e: SecurityException) {
                Log.w("AgentXTalk", "Telecom refused the incoming call", e)
                fail(R.string.talk_no_calls)
            }
        }

        private fun build(ctx: Context, text: String): Notification {
            val nm = ctx.getSystemService(NotificationManager::class.java)
            if (nm.getNotificationChannel(CHANNEL) == null) {
                nm.createNotificationChannel(NotificationChannel(CHANNEL, ctx.getString(R.string.talk_title), NotificationManager.IMPORTANCE_LOW))
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            fun action(a: String, req: Int) = PendingIntent.getService(ctx, req, Intent(ctx, TalkService::class.java).setAction(a), flags)
            val open = PendingIntent.getActivity(ctx, 0, Intent(ctx, TalkActivity::class.java).setAction(Intent.ACTION_VIEW), flags)
            val b = Notification.Builder(ctx, CHANNEL)
                .setSmallIcon(R.drawable.ic_talk)
                .setContentTitle(ctx.getString(R.string.talk_title))
                .setContentText(text)
                .setContentIntent(open)
                .setOngoing(true)
                .setCategory(Notification.CATEGORY_CALL)
            if (TalkConnection.current?.ringing == true) {
                b.addAction(Notification.Action.Builder(null, ctx.getString(R.string.talk_answer_here), action(ACTION_ANSWER, 1)).build())
            }
            // An agent's call (#2713): its chat, also when the call screen
            // could not open it (locked phone, the TWA failed). The voice goes on.
            TalkConnection.current?.chatLink?.let { link ->
                val chat = PendingIntent.getActivity(ctx, 3, Intent(ctx, TwaActivity::class.java).setData(Uri.parse(link)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), flags)
                b.addAction(Notification.Action.Builder(null, ctx.getString(R.string.call_open_chat), chat).build())
            }
            TalkConnection.current?.muted?.let { muted ->
                b.addAction(Notification.Action.Builder(null, ctx.getString(if (muted) R.string.talk_unmute else R.string.talk_mute), action(ACTION_MUTE, 4)).build())
            }
            b.addAction(Notification.Action.Builder(null, ctx.getString(R.string.talk_hang_up), action(ACTION_HANG_UP, 2)).build())
            return b.build()
        }
    }

    /** This instance got into the foreground, so it owns the call's end. */
    private var holding = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_ANSWER -> { TalkConnection.current?.answerHere(); return START_NOT_STICKY }
            ACTION_MUTE -> {
                TalkConnection.current?.toggleMute()
                // The call may be on without this service: don't leave it running for a tap.
                if (!holding) stopSelf()
                return START_NOT_STICKY
            }
            ACTION_HANG_UP -> { hangUp(this); stopSelf(); return START_NOT_STICKY }
        }
        val fromWatch = intent?.getBooleanExtra(EXTRA_WATCH, false) == true
        if (!holding) {
            val first = TalkState.text.takeIf { TalkState.active } ?: getString(if (fromWatch) R.string.talk_ringing_back else R.string.talk_ringing)
            // Refused (Android 14 from the background): stop without ending a
            // call that may still have the microphone through the Talk screen.
            if (!foreground(build(this, first))) {
                Log.w("AgentXTalk", "no foreground type allowed; the microphone service stops")
                // A watch dial still rings; [keep] tries the microphone again on answer.
                val target = Prefs(this).talkTarget
                if (fromWatch && intent?.action == ACTION_START && target != null) ringSoon(applicationContext, target)
                stopSelf()
                return START_NOT_STICKY
            }
            holding = true
            running = true
            Log.i("AgentXTalk", "microphone service in the foreground (${intent?.action ?: "restart"})")
        }
        if (intent?.action == ACTION_KEEP || TalkConnection.current != null) return START_NOT_STICKY
        val target = Prefs(this).talkTarget
        if (target == null) { TalkState.set(getString(R.string.talk_pick_first), active = false); stopSelf(); return START_NOT_STICKY }
        val app = applicationContext
        if (fromWatch) ringSoon(app, target) else ring(app, target, fromWatch = false)
        return START_NOT_STICKY
    }

    /** A call in progress (phoneCall) that records (microphone). Falls back
     *  to microphone alone where the phone refuses the call type. */
    private fun foreground(n: Notification): Boolean {
        if (Build.VERSION.SDK_INT < 29) { startForeground(ID, n); return true }
        val call = ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        for (type in listOf(call, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)) {
            try { startForeground(ID, n, type); return true } catch (e: RuntimeException) { Log.w("AgentXTalk", "foreground type $type refused", e) }
        }
        return false
    }

    override fun onDestroy() {
        // A watch ring-back still waiting must not ring after a hang-up.
        if (holding) {
            main.removeCallbacksAndMessages(null)
            ringAskedAt = 0L
            running = false
            TalkConnection.current?.end(DisconnectCause.LOCAL, endedBy = "the call service stopping")
            if (TalkState.active) TalkState.set(getString(R.string.talk_ended), active = false)
        }
        super.onDestroy()
    }
}

class TalkConnectionService : ConnectionService() {
    companion object { const val EXTRA_TARGET = "dev.agentx.phone.talk.TARGET" }

    override fun onCreateIncomingConnection(account: PhoneAccountHandle?, request: ConnectionRequest?): Connection {
        val flat = request?.extras
        // An agent calls the owner (#2713): the agent is known on answer.
        AgentCalls.fromExtras(flat)?.let { call ->
            Log.i("AgentXCall", "${call.id}: call created, ringing")
            return TalkConnection(applicationContext, TalkTarget("local", "", call.name), agentCall = call).apply { setRinging() }
        }
        val nested = flat?.getBundle(TelecomManager.EXTRA_INCOMING_CALL_EXTRAS)
        val target = TalkTarget.fromJson(nested?.getString(EXTRA_TARGET) ?: flat?.getString(EXTRA_TARGET)) ?: Prefs(this).talkTarget
        if (target == null) return Connection.createFailedConnection(DisconnectCause(DisconnectCause.ERROR))
        val fromWatch = nested?.getBoolean(TalkService.EXTRA_WATCH) == true || flat?.getBoolean(TalkService.EXTRA_WATCH) == true
        Log.i("AgentXTalk", "ring-back 4/4: call created (watch=$fromWatch), ringing")
        return TalkConnection(applicationContext, target, fromWatch).apply { setRinging() }
    }

    override fun onCreateIncomingConnectionFailed(account: PhoneAccountHandle?, request: ConnectionRequest?) {
        AgentCalls.fromExtras(request?.extras)?.let { AgentCalls.failed(applicationContext, it); return }
        Log.w("AgentXTalk", "ring-back 4/4: Telecom could not create the call")
        TalkState.set(getString(R.string.talk_busy), active = false)
        stopService(Intent(this, TalkService::class.java))
    }
}

/** One call with the agent. [fromWatch]: the owner called AgentX from the
 *  watch (#1664). [agentCall]: the agent called the owner (#2713). */
class TalkConnection(
    private val ctx: Context,
    private val target: TalkTarget,
    val fromWatch: Boolean = false,
    val agentCall: AgentCall? = null,
) : Connection() {
    companion object {
        /** The call in progress, for the screen and the notification. */
        @Volatile var current: TalkConnection? = null
        private const val RING_MS = 45_000L
        /** An agent's call rings until the computer says it is over; this
         *  only ends one whose checks all failed. */
        private const val AGENT_RING_MS = 180_000L
        /** The ring-back rings this long before the app answers it itself:
         *  long enough for the watch to show AgentX calling. */
        private const val AUTO_ANSWER_MS = 1000L
    }

    @Volatile private var ended = false
    val isEnded: Boolean get() = ended
    @Volatile var ringing = true; private set
    /** An agent's call: the phone app on its thread, once the first answer
     *  named the conversation (#2713). The call screen opens it; the call
     *  notification offers it as "Open chat". */
    @Volatile var chatLink: String? = null; private set
    @Volatile private var session: TalkSession? = null
    /** The microphone is muted; null when it can't be: only a live talk can (#3929). */
    val muted: Boolean? get() = session?.muted
    fun toggleMute() { session?.toggleMute() }
    private val main = Handler(Looper.getMainLooper())

    // The watch's audio link (#1677), set on the main thread only.
    private var onWatch = false
    @Volatile var everOnWatch = false; private set
    private var drops = 0
    private var asks = 0
    private var lastAsk = 0L
    private var gaveUp = false

    init {
        current = this
        connectionProperties = PROPERTY_SELF_MANAGED
        audioModeIsVoip = true
        setAddress(TalkAccount.address, TelecomManager.PRESENTATION_ALLOWED)
        setCallerDisplayName(target.name, TelecomManager.PRESENTATION_ALLOWED)
        if (agentCall != null) {
            main.postDelayed({ endIfRinging(DisconnectCause.MISSED, R.string.call_missed, endedBy = "no answer") }, AGENT_RING_MS)
        } else {
            main.postDelayed({ endIfRinging(DisconnectCause.MISSED, R.string.talk_missed, endedBy = "no answer") }, RING_MS)
        }
        if (fromWatch && Prefs(ctx).watchAutoAnswer) {
            main.postDelayed({ Log.i("AgentXTalk", "watch call: answering by itself"); answerHere() }, AUTO_ANSWER_MS)
        } else if (fromWatch) {
            Log.i("AgentXTalk", "watch call: auto-answer is off; waiting for a tap")
        }
    }

    override fun onShowIncomingCallUi() {
        if (agentCall != null) {
            TalkState.set(ctx.getString(R.string.call_from, agentCall.name), active = true)
            AgentCalls.show(ctx, this)
            return
        }
        TalkState.set(ctx.getString(if (fromWatch) R.string.talk_ringing_back else R.string.talk_ringing), ctx, active = true)
    }

    // The watch's answer button, or the phone's own call screen.
    override fun onAnswer() = begin()

    /** Answer on the Talk screen, from the notification, or by itself. */
    fun answerHere() = begin()

    override fun onReject() = end(DisconnectCause.REJECTED, endedBy = "Telecom (rejected)")
    // A hang-up on the watch arrives here.
    override fun onDisconnect() = end(DisconnectCause.LOCAL, endedBy = "Telecom (watch or call screen hung up)")
    override fun onAbort() = end(DisconnectCause.CANCELED, endedBy = "Telecom (aborted)")

    /** Once on the watch, the call stays there: when Telecom moves it to
     *  the earpiece (the Xiaomi drop about 1 s in), ask for the watch again. */
    @Deprecated("Deprecated in API 34; still called")
    override fun onCallAudioStateChanged(state: CallAudioState?) {
        state ?: return
        Log.i("AgentXTalk", "audio route: ${CallAudioState.audioRouteToString(state.route)} (${TalkAudioLog.state(ctx)})")
        if (state.route == CallAudioState.ROUTE_BLUETOOTH) {
            if (everOnWatch && !onWatch) Log.i("AgentXTalk", "back on the watch after drop $drops ($asks asks)")
            onWatch = true
            everOnWatch = true
            asks = 0
            gaveUp = false
            return
        }
        if (!everOnWatch || ended) return
        if (onWatch) {
            onWatch = false
            drops++
            Log.w("AgentXTalk", "watch audio dropped (drop $drops), now ${CallAudioState.audioRouteToString(state.route)}; asking for the watch again")
        }
        holdWatch()
    }

    /** Asks Telecom for the watch, once a second until it is back, within
     *  [WatchRoute]'s limits. Telecom alone: the app also setting the
     *  communication device made each drop (device try 4). */
    private fun holdWatch() {
        if (ended || onWatch) return
        val offered = (callAudioState?.supportedRouteMask ?: 0) and CallAudioState.ROUTE_BLUETOOTH != 0
        if (asks >= WatchRoute.MAX_ASKS || !offered) {
            if (!gaveUp) Log.w("AgentXTalk", "watch not back after $asks asks (Bluetooth offered: $offered); the call stays on the phone")
            gaveUp = true
            return
        }
        val now = SystemClock.elapsedRealtime()
        if (WatchRoute.askAgain(onWatch, offered, now - lastAsk, asks)) {
            asks++
            lastAsk = now
            setAudioRoute(CallAudioState.ROUTE_BLUETOOTH)
        }
        main.postDelayed({ holdWatch() }, 1000)
    }

    @Synchronized private fun begin() {
        if (ended || session != null) return
        ringing = false
        if (agentCall != null) {
            AgentCalls.clear(ctx)
            AgentCalls.markEnded(ctx, agentCall.id)
        }
        setActive()
        Log.i("AgentXTalk", "call answered")
        // A watch call may have rung without the service; hold the microphone now.
        TalkService.keep(ctx)
        session = TalkSession(ctx, target, this, agentCall?.id).also { it.start() }
        if (agentCall != null) AgentCalls.watchAnswered(ctx, this, agentCall)
    }

    /** The first answer named the call's conversation: the call screen
     *  opens Chat on it, and the call notification gets "Open chat". */
    fun chatReady(link: String) {
        if (ended || chatLink != null) return
        chatLink = link
        Log.i("AgentXCall", "${agentCall?.id}: chat ready")
        TalkState.set(TalkState.text, ctx)
    }

    /** Runs [block] only while the call still rings, under the lock that
     *  [begin] takes, so an answer can't slip between the check and the act
     *  (#2727). True when it ran. */
    @Synchronized fun whileRinging(block: () -> Unit): Boolean {
        if (ended || !ringing) return false
        block()
        return true
    }

    /** Ends the call only if nobody answered it yet (a missed call, a
     *  decline): never a conversation that just started (#2727). */
    fun endIfRinging(cause: Int, say: Int = R.string.talk_ended, endedBy: String): Boolean =
        whileRinging { end(cause, say, endedBy) }

    /** Ends the call from any thread; runs once. [endedBy] names who ended it,
     *  for the log: a hang-up on the watch reads "Telecom (…hung up)". */
    @Synchronized fun end(cause: Int, say: Int = R.string.talk_ended, endedBy: String, notifyComputer: Boolean = true) {
        if (ended) return
        ended = true
        Log.i("AgentXTalk", "call ended by $endedBy (${TalkAudioLog.state(ctx)})")
        val wasRinging = ringing
        ringing = false
        if (agentCall != null) {
            AgentCalls.clear(ctx)
            AgentCalls.markEnded(ctx, agentCall.id)
            // Ended on the computer (Hang up in Chat): it knows already.
            if (notifyComputer) tellComputer(agentCall.id, declined = wasRinging && cause == DisconnectCause.REJECTED, conversationId = session?.conversation)
        }
        main.removeCallbacksAndMessages(null)
        if (drops > 0) Log.i("AgentXTalk", "watch audio dropped $drops time(s) during this call")
        session?.stop()
        setDisconnected(DisconnectCause(cause))
        destroy()
        if (current === this) current = null
        TalkState.set(ctx.getString(say), active = false)
        ctx.stopService(Intent(ctx, TalkService::class.java))
        TalkService.clear(ctx)
    }

    /** Decline, or hang up an answered call (with its conversation, for the
     *  summary). A call missed or answered elsewhere needs nothing. */
    private fun tellComputer(id: String, declined: Boolean, conversationId: String?) {
        val answered = session != null
        if (!declined && !answered) return
        val prefs = Prefs(ctx)
        val base = prefs.baseUrl ?: return
        val token = prefs.token ?: return
        thread(name = "agentx-call-end") {
            try {
                if (declined) Api.declineCall(base, token, id) else Api.hangUpCall(base, token, id, conversationId)
                Log.i("AgentXCall", "$id: computer told (${if (declined) "declined" else "hung up"})")
            } catch (e: Exception) {
                Log.w("AgentXCall", "$id: could not tell the computer", e)
            }
        }
    }

    /** Before each turn's recording: the route back on the watch, so the
     *  watch's microphone (not the phone's) records. Waits up to 1.5 s. */
    fun waitForWatch() {
        if (!everOnWatch || ended) return
        val state = callAudioState ?: return
        if (state.route != CallAudioState.ROUTE_BLUETOOTH && state.supportedRouteMask and CallAudioState.ROUTE_BLUETOOTH != 0) {
            Log.w("AgentXTalk", "not on the watch before listening; asking for it back")
            setAudioRoute(CallAudioState.ROUTE_BLUETOOTH)
            for (i in 0 until 15) {
                if (ended || callAudioState?.route == CallAudioState.ROUTE_BLUETOOTH) break
                Thread.sleep(100)
            }
        }
    }

    /** The call is on the watch by Telecom's route: the recording then asks
     *  for the watch's microphone itself (TalkSession.listen). */
    val telecomOnWatch: Boolean get() = callAudioState?.route == CallAudioState.ROUTE_BLUETOOTH

    /** Android 12+: the watch as the call's audio device, only when Telecom
     *  did not route it there. Over Telecom's route it fights Telecom for
     *  the watch's audio: on a Xiaomi phone each call dropped the route and
     *  the last left it reported on the watch with no sound either way
     *  (device tries 3 and 4). */
    private fun pickWatchDevice(audio: AudioManager): Boolean {
        if (Build.VERSION.SDK_INT < 31) return false
        if (audio.communicationDevice?.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) return true
        val sco = audio.availableCommunicationDevices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO } ?: return false
        return audio.setCommunicationDevice(sco)
    }

    /** Telecom's own route first (meant for a self-managed call), then
     *  AudioManager. Returns false when no Bluetooth headset took it. */
    @Suppress("DEPRECATION")
    fun routeToWatch(audio: AudioManager): Boolean {
        val state = callAudioState
        if (state != null && state.supportedRouteMask and CallAudioState.ROUTE_BLUETOOTH != 0) {
            if (state.route != CallAudioState.ROUTE_BLUETOOTH) setAudioRoute(CallAudioState.ROUTE_BLUETOOTH)
            for (i in 0 until 30) {
                if (callAudioState?.route == CallAudioState.ROUTE_BLUETOOTH) break
                Thread.sleep(100)
            }
        }
        if (callAudioState?.route == CallAudioState.ROUTE_BLUETOOTH) {
            // Telecom has the watch and owns its audio: the app touches
            // neither the communication device nor the mode (both restarted
            // the watch's audio). The log says whether Telecom set the mode.
            Log.i("AgentXTalk", "on the watch by Telecom; ${TalkAudioLog.state(ctx)}")
            return true
        }
        if (audio.mode != AudioManager.MODE_IN_COMMUNICATION) audio.mode = AudioManager.MODE_IN_COMMUNICATION
        if (Build.VERSION.SDK_INT >= 31) {
            if (pickWatchDevice(audio)) return true
            // A drop in progress: [holdWatch] brings the watch back.
            if (everOnWatch) return true
            setAudioRoute(CallAudioState.ROUTE_SPEAKER)
            return false
        }
        audio.startBluetoothSco()
        audio.isBluetoothScoOn = true
        for (i in 0 until 40) {
            if (audio.isBluetoothScoOn) return true
            Thread.sleep(100)
        }
        setAudioRoute(CallAudioState.ROUTE_SPEAKER)
        return false
    }
}

/** What the assistant's sheet shows while its turn runs (#1848). Called
 *  from the session's thread. */
interface TalkSheet {
    fun status(line: String)
    fun heard(words: String)
    fun answered(text: String)
    fun ended(conversationId: String?)
}

/** The turns of one call, on their own thread. With no [call] it is the
 *  assistant (#1848): one turn on the phone's own microphone and speaker,
 *  shown on [sheet]. */
class TalkSession(
    private val ctx: Context,
    private var target: TalkTarget,
    private val call: TalkConnection?,
    /** An agent's call to answer first (#2713); its opener is the first turn. */
    private val agentCallId: String? = null,
    private val sheet: TalkSheet? = null,
    /** The assistant's next turn goes on in the same Chat conversation. */
    conversation: String? = null,
) {
    private class Stopped : Exception()

    companion object {
        private const val RATE = 16000
        private const val FRAME = RATE / 50
        private const val MAX_SECONDS = 45
        private const val SILENT_TURNS = 2
        private const val FAILED_TURNS = 2
    }

    @Volatile private var stopped = false
    @Volatile private var http: HttpURLConnection? = null
    @Volatile private var tts: TextToSpeech? = null
    /** The live talk while it is open (#2823), so a hang-up can close it. */
    @Volatile private var live: LiveTalk? = null
    private val audio = ctx.getSystemService(AudioManager::class.java)
    private val prefs = Prefs(ctx)
    @Volatile private var conversationId: String? = conversation
    /** The Chat conversation of this call, once the first answer named it. */
    val conversation: String? get() = conversationId
    /** Null unless a live talk is on. A new live talk starts unmuted. */
    val muted: Boolean? get() = if (liveOpened) live?.muted else null
    private var liveTasks = 0
    private var tones: ToneGenerator? = null
    private val audioLog = TalkAudioLog(ctx)

    /** A call plays as a call; the assistant plays as the assistant, on the speaker. */
    private val voiceAttrs: AudioAttributes = AudioAttributes.Builder()
        .setUsage(if (call == null) AudioAttributes.USAGE_ASSISTANT else AudioAttributes.USAGE_VOICE_COMMUNICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()

    fun start() {
        thread(name = "agentx-talk") {
            try {
                run()
            } catch (_: Stopped) {
            } catch (e: Exception) {
                Log.w("AgentXTalk", "talk failed", e)
                // IllegalStateException carries words meant to be said.
                if (!stopped) sayQuietly((e as? IllegalStateException)?.message ?: ctx.getString(if (call == null) R.string.assist_say_failed else R.string.talk_say_failed))
            } finally {
                cleanUp()
                call?.end(DisconnectCause.LOCAL, endedBy = "the conversation ending")
                sheet?.ended(conversationId)
            }
        }
    }

    /** From any thread: the call ended. A running answer goes on on the
     *  computer and lands in Chat. */
    fun stop() {
        stopped = true
        val h = http
        if (h != null) thread { try { h.disconnect() } catch (_: Exception) {} }
        try { tts?.stop() } catch (_: Exception) {}
        live?.stop()
    }

    private fun check() { if (stopped) throw Stopped() }

    /** A status line: the assistant's sheet, else the Talk screen and the call's notification. */
    private fun status(line: String) {
        if (sheet != null) sheet.status(line) else TalkState.set(line, ctx)
    }

    /** Says [text], and shows it on the assistant's sheet: for lines that
     *  are not the answer (errors, nothing heard). */
    private fun tell(text: String) {
        sheet?.status(text)
        say(text)
    }

    private fun run() {
        if (call == null) { assistTurn(); return }
        audioLog.start()
        Thread.sleep(600)
        check()
        val onWatch = call.routeToWatch(audio)
        tones = try { ToneGenerator(AudioManager.STREAM_VOICE_CALL, 80) } catch (_: Exception) { null }
        openTts()
        check()
        // An agent's call: taken on the computer, then the same live talk as
        // one the owner starts, with the agent speaking first in it, so the
        // owner can cut in (req-01M8R223P80M9HCC81BYYAEPJ1).
        val opener = if (agentCallId != null) answerAgent(agentCallId, onWatch) else null
        if (agentCallId == null) {
            TalkState.set(ctx.getString(if (onWatch) R.string.talk_on_watch else R.string.talk_on_phone, target.name), ctx)
        }
        // Live first (#2823); the turns below are the fallback, in the same call.
        when (val out = tryLive(agentCallId)) {
            null -> {}
            is LiveOutcome.Ended -> { if (out.bye) say(ctx.getString(R.string.talk_say_bye)); return }
            LiveOutcome.Unpaired -> { say(ctx.getString(R.string.talk_say_unpaired)); return }
            is LiveOutcome.Fallback -> {
                val line = out.note ?: fallbackLine(out.why)
                // Shown too: the live line, and its Mute, no longer hold.
                if (line != null) { TalkState.set(line, ctx); say(line) }
            }
        }
        // Live never opened: the agent's opener as the first turn, as before.
        // (Once it opened, the agent already spoke first in it.)
        if (opener != null && !liveOpened) sayOpener(opener)
        if (agentCallId == null) {
            say(ctx.getString(R.string.talk_say_hello, target.name))
            Log.i("AgentXTalk", "greeting said")
        }

        var silent = 0
        var failed = 0
        while (true) {
            check()
            beep(ToneGenerator.TONE_PROP_BEEP)
            TalkState.set(ctx.getString(R.string.talk_listening), ctx)
            val take = listen()
            check()
            if (take == null) {
                if (++silent >= SILENT_TURNS) { say(ctx.getString(R.string.talk_say_bye)); return }
                say(ctx.getString(R.string.talk_say_nothing))
                continue
            }
            silent = 0
            try {
                turn(take)
                failed = 0
            } catch (e: Api.HttpError) {
                check()
                if (e.status == 401) { say(ctx.getString(R.string.talk_say_unpaired)); return }
                say(e.message ?: ctx.getString(R.string.talk_say_failed))
                if (++failed >= FAILED_TURNS) return
            } catch (e: IOException) {
                check()
                say(ctx.getString(R.string.talk_say_offline))
                if (++failed >= FAILED_TURNS) return
            }
        }
    }

    /** The assistant (#1848): one turn on the phone's own microphone and
     *  speaker, no call. The sheet's mic button starts the next one. */
    private fun assistTurn() {
        tones = try { ToneGenerator(AudioManager.STREAM_MUSIC, 80) } catch (_: Exception) { null }
        openTts()
        check()
        beep(ToneGenerator.TONE_PROP_BEEP)
        status(ctx.getString(R.string.talk_listening))
        val take = listen()
        check()
        if (take == null) { tell(ctx.getString(R.string.assist_say_nothing)); return }
        try {
            turn(take)
        } catch (e: Api.HttpError) {
            check()
            tell(if (e.status == 401) ctx.getString(R.string.talk_say_unpaired) else e.message ?: ctx.getString(R.string.assist_say_failed))
        } catch (e: IOException) {
            check()
            tell(ctx.getString(R.string.talk_say_offline))
        }
    }

    /** The live talk opened (the computer said ready) at least once. */
    @Volatile private var liveOpened = false

    /** From any thread: mute or unmute the live talk (#3929). */
    @Synchronized fun toggleMute() {
        val talk = live ?: return
        if (!liveOpened) return
        talk.muted = !talk.muted
        showLive()
    }

    /** The live talk's line, on the screen and the notification. One at a
     *  time, so a "working" frame never puts an old line over "Muted". */
    @Synchronized private fun showLive(tasks: Int = liveTasks) {
        liveTasks = tasks
        val talk = live ?: return
        if (!stopped) TalkState.set(ctx.getString(LiveTalkLogic.line(talk.muted, tasks), target.name), ctx)
    }

    /** The call as a live talk, until it ends. Null when live was not
     *  tried (a mesh peer's agent, or not paired: the turns say so).
     *  [callId]: an agent's call answered here, which the talk opens on. */
    private fun tryLive(callId: String?): LiveOutcome? {
        if (!LiveTalkLogic.shouldTry(target)) return null
        val base = prefs.baseUrl ?: return null
        val token = prefs.token ?: return null
        call?.waitForWatch()
        // As in listen(): on Telecom's watch route, ask for the watch's microphone.
        val watchMic = if (call?.telecomOnWatch == true) audio.getDevices(AudioManager.GET_DEVICES_INPUTS).firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO } else null
        val talk = LiveTalk(base, token, target, voiceAttrs, watchMic, callId) { tasks -> showLive(tasks) }
        live = talk
        if (stopped) talk.stop()
        TalkState.set(ctx.getString(R.string.talk_live_connecting), ctx)
        val finish = try {
            val failed = talk.open()
            if (failed != null) {
                failed
            } else {
                check()
                liveOpened = true
                showLive()
                // On an agent's call the agent speaks first: no line of the phone's over it.
                if (callId == null) say(ctx.getString(R.string.talk_say_live, target.name))
                talk.run()
            }
        } finally {
            talk.stop()
            talk.release()
            live = null
        }
        check()
        val out = LiveTalkLogic.outcome(finish)
        Log.i("AgentXTalk", "live talk over: $finish -> $out")
        return out
    }

    /** What the call says when it goes on turn by turn and the computer
     *  sent no note. Null only for a computer with no live talk at all. */
    private fun fallbackLine(why: FallbackWhy): String? = when (why) {
        FallbackWhy.NO_MIC -> ctx.getString(R.string.talk_say_live_no_mic)
        FallbackWhy.NO_SPEAKER -> ctx.getString(R.string.talk_say_live_no_speaker)
        FallbackWhy.CUT -> ctx.getString(R.string.talk_say_live_cut)
        FallbackWhy.SERVER, FallbackWhy.NOT_REACHED -> ctx.getString(R.string.talk_say_live_not_reached)
        FallbackWhy.NOT_OFFERED -> null
    }

    /** Takes the agent's call on the computer; returns its opener. The live
     *  talk opens on the call, else [sayOpener] sends it as the first turn. */
    private fun answerAgent(id: String, onWatch: Boolean): String {
        val base = prefs.baseUrl ?: throw IllegalStateException(ctx.getString(R.string.talk_say_unpaired))
        val token = prefs.token ?: throw IllegalStateException(ctx.getString(R.string.talk_say_unpaired))
        val answered = try {
            Api.answerCall(base, token, id)
        } catch (e: Api.HttpError) {
            throw IllegalStateException(ctx.getString(if (e.status == 401) R.string.talk_say_unpaired else R.string.call_say_gone))
        } catch (e: IOException) {
            throw IllegalStateException(ctx.getString(R.string.talk_say_offline))
        }
        check()
        target = TalkTarget("local", answered.agentId, target.name)
        Log.i("AgentXCall", "$id: answered, ${answered.agentId} speaks first")
        TalkState.set(ctx.getString(if (onWatch) R.string.talk_on_watch else R.string.call_on_speaker, target.name), ctx)
        return answered.opener
    }

    /** The opener as the first turn, so the agent speaks first and says why it called. */
    private fun sayOpener(opener: String) {
        val base = prefs.baseUrl ?: throw IllegalStateException(ctx.getString(R.string.talk_say_unpaired))
        val token = prefs.token ?: throw IllegalStateException(ctx.getString(R.string.talk_say_unpaired))
        try {
            ask(base, token, opener)
        } catch (e: Api.HttpError) {
            check()
            if (e.status == 401) throw IllegalStateException(ctx.getString(R.string.talk_say_unpaired))
            say(e.message ?: ctx.getString(R.string.talk_say_failed))
        } catch (e: IOException) {
            check()
            say(ctx.getString(R.string.talk_say_offline))
        }
    }

    /** One turn: words, the agent's answer, the answer said. */
    private fun turn(take: ShortArray) {
        val base = prefs.baseUrl ?: throw Api.HttpError(401, "not paired")
        val token = prefs.token ?: throw Api.HttpError(401, "not paired")
        status(ctx.getString(R.string.talk_writing))
        val words = Api.transcribe(base, token, Wav.encode(take, RATE), take.size * 1000L / RATE)
        check()
        if (words.isEmpty()) { tell(ctx.getString(R.string.talk_say_again)); return }
        sheet?.heard(words)
        status(ctx.getString(R.string.talk_thinking, words))
        ask(base, token, words)
    }

    /** Sends [words] to the agent and says its answer. */
    private fun ask(base: String, token: String, words: String) {
        val body = JSONObject().put("message", words.take(8000)).put("spoken", true)
        val id = conversationId
        // The first turn tells the agent it is on a live call (the computer
        // adds the note for the agent only; Chat shows the words as said).
        if (id != null) body.put("conversationId", id) else body.put("node", target.node).put("agent", target.agent).put("call", "watch")
        val waiting = AtomicBoolean(true)
        val ticker = thread(name = "agentx-talk-tick") {
            try {
                while (waiting.get() && !stopped) { Thread.sleep(4000); if (waiting.get() && !stopped) beep(ToneGenerator.TONE_PROP_ACK) }
            } catch (_: InterruptedException) {}
        }
        val reply = try {
            Api.chat(base, token, body) { http = it }
        } catch (e: IOException) {
            check()
            throw e
        } finally {
            waiting.set(false)
            ticker.interrupt()
            http = null
        }
        check()
        if (reply.conversationId != null) {
            conversationId = reply.conversationId
            // An agent's call: Chat opens on its thread (#2713).
            if (agentCallId != null) AgentCallLogic.chatLink(base, reply.conversationId, agentCallId)?.let { call?.chatReady(it) }
        }
        when {
            reply.status == "done" && reply.content.isNotBlank() -> answer(base, token, reply.content)
            reply.error != null -> tell(ctx.getString(R.string.talk_say_error, reply.error))
            else -> tell(ctx.getString(R.string.talk_say_empty))
        }
    }

    /** The answer in the agent's voice when the computer has one, else the phone's. */
    private fun answer(base: String, token: String, content: String) {
        sheet?.answered(content)
        status(ctx.getString(R.string.talk_speaking, target.name))
        val id = conversationId
        val voiced = if (id == null) null else try { Api.speak(base, token, id, content.take(8000)) } catch (_: IOException) { null }
        check()
        if (voiced != null && play(voiced.first, voiced.second)) return
        say(Speech.plain(content))
    }

    // --- Audio ---

    /** Records until the owner stops speaking. Null when nothing was said. */
    @Suppress("MissingPermission")
    private fun listen(): ShortArray? {
        call?.waitForWatch()
        val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        // No call: the phone's microphone as a voice assistant hears it.
        val source = if (call == null) MediaRecorder.AudioSource.VOICE_RECOGNITION else MediaRecorder.AudioSource.VOICE_COMMUNICATION
        val rec = AudioRecord(source, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, RATE))
        if (rec.state != AudioRecord.STATE_INITIALIZED) {
            rec.release()
            throw IllegalStateException(ctx.getString(R.string.talk_say_no_mic))
        }
        // On Telecom's watch route, this recording alone asks for the watch's
        // microphone; the call's communication device stays Telecom's.
        if (call?.telecomOnWatch == true) {
            val watchMic = audio.getDevices(AudioManager.GET_DEVICES_INPUTS).firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
            val asked = watchMic != null && rec.setPreferredDevice(watchMic)
            Log.i("AgentXTalk", "microphone: watch's asked for: $asked (${watchMic?.productName ?: "no Bluetooth microphone"})")
        }
        Log.i("AgentXTalk", "before listening: ${TalkAudioLog.state(ctx)}")
        val pcm = ShortArray(RATE * MAX_SECONDS)
        val ep = Endpointer(frameMs = 1000 * FRAME / RATE, maxMs = MAX_SECONDS * 1000)
        val level = MicLevel(RATE)
        var n = 0
        var loudest = 0
        try {
            rec.startRecording()
            // Skip the beep's own echo.
            val skip = ShortArray(RATE / 4)
            rec.read(skip, 0, skip.size)
            val on = rec.routedDevice
            Log.i("AgentXTalk", "recording on ${on?.productName} (type ${on?.type})")
            while (n < pcm.size && !stopped) {
                val got = rec.read(pcm, n, minOf(FRAME, pcm.size - n))
                if (got <= 0) break
                var peak = 0
                for (i in n until n + got) peak = maxOf(peak, abs(pcm[i].toInt()))
                loudest = maxOf(loudest, peak)
                for (s in level.add(pcm, n, got)) Log.i("AgentXTalk", "mic second ${s.index}: rms ${s.rms}, peak ${s.peak}")
                n += got
                val s = ep.frame(peak)
                if (s == Endpointer.State.DONE || s == Endpointer.State.SILENT || s == Endpointer.State.FULL) break
            }
            val from = rec.routedDevice
            Log.i("AgentXTalk", "microphone: ${from?.productName} (type ${from?.type}), ${ep.state}, peak $loudest")
            if (call?.everOnWatch == true && from != null && from.type != AudioDeviceInfo.TYPE_BLUETOOTH_SCO) {
                Log.w("AgentXTalk", "the call is on the watch but this turn recorded on the phone's microphone")
            }
            // Exact zeros are not a quiet room: Android hands an app in the
            // background a muted microphone (#1664, round 3).
            if (loudest == 0 && n > 0) Log.w("AgentXTalk", "the microphone gave only silence: the app was probably in the background")
            rec.stop()
        } finally {
            rec.release()
        }
        return if (ep.state == Endpointer.State.SILENT || ep.state == Endpointer.State.WAITING) null else pcm.copyOf(n)
    }

    private fun beep(tone: Int) {
        try { tones?.startTone(tone, 150) } catch (_: Exception) {}
        try { Thread.sleep(200) } catch (_: InterruptedException) {}
    }

    /** Plays the agent's voice on the call. False when the phone can't. */
    private fun play(type: String, bytes: ByteArray): Boolean {
        val ext = when {
            type.contains("mpeg") || type.contains("mp3") -> "mp3"
            type.contains("wav") -> "wav"
            type.contains("ogg") -> "ogg"
            else -> "audio"
        }
        val file = File(ctx.cacheDir, "talk-answer.$ext")
        val done = CountDownLatch(1)
        var player: MediaPlayer? = null
        return try {
            file.writeBytes(bytes)
            player = MediaPlayer().apply {
                setAudioAttributes(voiceAttrs)
                setDataSource(file.path)
                setOnCompletionListener { done.countDown() }
                setOnErrorListener { _, _, _ -> done.countDown(); true }
                prepare()
                start()
            }
            Log.i("AgentXTalk", "playing the agent's voice ($type) as voice call: ${TalkAudioLog.state(ctx)}")
            while (!done.await(200, TimeUnit.MILLISECONDS)) check()
            true
        } catch (e: Stopped) {
            throw e
        } catch (e: Exception) {
            Log.w("AgentXTalk", "could not play the answer", e)
            false
        } finally {
            try { player?.release() } catch (_: Exception) {}
            file.delete()
        }
    }

    private fun openTts() {
        val ready = CountDownLatch(1)
        val ok = AtomicBoolean(false)
        val made = AtomicReference<TextToSpeech?>()
        Handler(Looper.getMainLooper()).post {
            made.set(TextToSpeech(ctx) { status -> ok.set(status == TextToSpeech.SUCCESS); ready.countDown() })
        }
        if (!ready.await(10, TimeUnit.SECONDS) || !ok.get()) { made.get()?.shutdown(); Log.w("AgentXTalk", "phone voice not ready"); return }
        tts = made.get()?.apply { setAudioAttributes(voiceAttrs) }
        Log.i("AgentXTalk", "phone voice: ${tts?.defaultEngine}, plays as voice call (usage VOICE_COMMUNICATION)")
    }

    /** Says [text] in the phone's own voice and waits until it is said. */
    private fun say(text: String) {
        check()
        val t = tts ?: return
        val pieces = Speech.chunks(text, minOf(TextToSpeech.getMaxSpeechInputLength() - 1, 3000))
        val left = CountDownLatch(pieces.size)
        t.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String?) { if (id == "talk-0") Log.i("AgentXTalk", "saying: ${TalkAudioLog.state(ctx)}") }
            override fun onDone(id: String?) { left.countDown() }
            @Deprecated("Deprecated in Java")
            override fun onError(id: String?) { Log.w("AgentXTalk", "phone voice failed on $id"); left.countDown() }
            override fun onError(id: String?, errorCode: Int) { Log.w("AgentXTalk", "phone voice failed on $id: error $errorCode"); left.countDown() }
            override fun onStop(id: String?, interrupted: Boolean) { while (left.count > 0) left.countDown() }
        })
        pieces.forEachIndexed { i, p -> t.speak(p, TextToSpeech.QUEUE_ADD, null, "talk-$i") }
        var waited = 0
        while (!left.await(200, TimeUnit.MILLISECONDS)) {
            check()
            waited += 200
            if (waited > 10 * 60_000) return
        }
    }

    private fun sayQuietly(text: String) = try { say(text) } catch (_: Exception) {}

    @Suppress("DEPRECATION")
    private fun cleanUp() {
        audioLog.stop()
        try { tts?.shutdown() } catch (_: Exception) {}
        tts = null
        try { tones?.release() } catch (_: Exception) {}
        // The assistant never took the call audio: nothing to give back.
        if (call != null) try {
            if (Build.VERSION.SDK_INT >= 31) audio.clearCommunicationDevice() else audio.stopBluetoothSco()
            audio.mode = AudioManager.MODE_NORMAL
        } catch (_: Exception) {}
    }
}
