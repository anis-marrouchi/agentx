package dev.agentx.phone

import org.json.JSONObject
import java.net.URLEncoder

// The parts of live talk (#2823) that need no phone: the address, the audio
// sizes, reading the computer's text frames, and what the call does when the
// live talk ends. Unit tested. LiveTalk.kt does the socket and the audio.

/** The audio both ways, as the computer's /api/app/voice/live takes it. */
object LiveAudio {
    /** Microphone: 16 kHz mono PCM16, little-endian. */
    const val IN_RATE = 16_000
    /** The voice: 24 kHz mono PCM16, little-endian. */
    const val OUT_RATE = 24_000
    const val FRAME_MS = 40
    /** 640 samples: one binary frame up. */
    const val FRAME_SAMPLES = IN_RATE * FRAME_MS / 1000
    const val FRAME_BYTES = FRAME_SAMPLES * 2
    /** Small, so a cut-in stops the voice within about this long. */
    const val OUT_BUFFER_MS = 200

    /** The playback buffer: [OUT_BUFFER_MS] of audio, or the phone's minimum if that is bigger. */
    fun outBufferBytes(phoneMin: Int): Int = maxOf(phoneMin, OUT_RATE * 2 * OUT_BUFFER_MS / 1000)
}

/** One text frame from the computer. */
sealed class LiveEvent {
    /** The voice is listening. */
    object Ready : LiveEvent()
    /** The person cut in: drop the audio queued to play, now. */
    object Flush : LiveEvent()
    data class Working(val tasks: Int) : LiveEvent()
    /** To say with the phone's own voice; comes just before an [End]. */
    data class Note(val text: String) : LiveEvent()
    data class End(val reason: String, val fallback: Boolean) : LiveEvent()
}

/** How the live part of a call finished, as LiveTalk saw it. */
sealed class LiveFinish {
    /** The person hung up (or the call ended on the phone). */
    object HungUp : LiveFinish()
    /** The microphone (C4, e.g. a Bluetooth route that refuses 16 kHz) or the speaker would not start. */
    data class AudioFailed(val mic: Boolean) : LiveFinish()
    /** The socket failed or closed with no end. [status]: the HTTP answer to the upgrade, if any. */
    data class SocketFailed(val status: Int?, val wasReady: Boolean) : LiveFinish()
    /** The computer sent end; [note] is the note sent before it, if any. */
    data class ServerEnd(val reason: String, val fallback: Boolean, val note: String?) : LiveFinish()
}

/** Why the call goes on turn by turn: picks the line the phone says. */
enum class FallbackWhy { SERVER, NO_MIC, NO_SPEAKER, NOT_REACHED, CUT, NOT_OFFERED }

/** What the call does next. */
sealed class LiveOutcome {
    /** The call is over. [bye]: say goodbye first (the talk went idle). */
    data class Ended(val bye: Boolean) : LiveOutcome()
    /** Go on turn by turn, after saying [note], or the line for [why] when there is none. */
    data class Fallback(val note: String?, val why: FallbackWhy) : LiveOutcome()
    /** The key was refused: say "not paired" and end. */
    object Unpaired : LiveOutcome()
}

object LiveTalkLogic {
    const val PATH = "/api/app/voice/live"
    /** The computer opens the voice (Qwen Live) before it says ready. */
    const val READY_TIMEOUT_MS = 15_000L

    /** Live talk is only for an agent of the paired computer itself in v1:
     *  a mesh peer's agent goes straight to turns, with nothing said. */
    fun shouldTry(target: TalkTarget): Boolean = target.node == "local" && target.agent.isNotEmpty()

    /** wss://<host>/api/app/voice/live?agent=…&node=… from the paired
     *  address (https://<host>). Null for an address that is not http(s). */
    fun liveUrl(base: String, agent: String, node: String, call: String? = null): String? {
        val b = base.trim().trimEnd('/')
        val ws = when {
            b.startsWith("https://") -> "wss://" + b.removePrefix("https://")
            b.startsWith("http://") -> "ws://" + b.removePrefix("http://")
            else -> return null
        }
        if (ws.substringAfter("://").isEmpty()) return null
        // An agent's call answered here: the computer opens the talk on it, the agent first.
        val onCall = if (call != null && CALL_ID.matches(call)) "&call=${enc(call)}" else ""
        return "$ws$PATH?agent=${enc(agent)}&node=${enc(node)}$onCall"
    }

    private val CALL_ID = Regex("[A-Za-z0-9_-]{4,64}")

    // %20 for a space, not the form "+", so any reader gets the same name.
    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    /** A text frame as an event; null for one the phone does not know. */
    fun parse(text: String): LiveEvent? {
        val o = try { JSONObject(text) } catch (_: Exception) { return null }
        return when (o.optString("type")) {
            "ready" -> LiveEvent.Ready
            "flush" -> LiveEvent.Flush
            "working" -> LiveEvent.Working(o.optInt("tasks", 0))
            "note" -> o.optString("text").trim().takeIf { it.isNotEmpty() }?.let { LiveEvent.Note(it) }
            "end" -> LiveEvent.End(o.optString("reason"), o.optBoolean("fallback", false))
            else -> null
        }
    }

    /** The text frame sent before closing, so the computer ends the talk at once. */
    const val STOP = "{\"type\":\"stop\"}"

    /** The microphone frame to send: silence of the same length while muted.
     *  Frames never stop, so the computer hears a quiet room, not a lost phone (#3929). */
    fun micFrame(buf: ByteArray, n: Int, muted: Boolean): ByteArray = if (muted) ByteArray(n) else buf.copyOf(n)

    /** The call's line while live talk is on. Muted wins, so the owner never talks to nobody. */
    fun line(muted: Boolean, tasks: Int): Int = when {
        muted -> R.string.talk_live_muted
        tasks > 0 -> R.string.talk_live_working
        else -> R.string.talk_live
    }

    /** What the call does after the live part finished. Every fallback has
     *  a line to say (C4: never silent), except a computer without live
     *  talk at all, where the turn greeting follows as before. */
    fun outcome(f: LiveFinish): LiveOutcome = when (f) {
        LiveFinish.HungUp -> LiveOutcome.Ended(bye = false)
        is LiveFinish.AudioFailed -> LiveOutcome.Fallback(null, if (f.mic) FallbackWhy.NO_MIC else FallbackWhy.NO_SPEAKER)
        is LiveFinish.SocketFailed -> when {
            f.status == 401 -> LiveOutcome.Unpaired
            // An older computer has no live route: turns, as before this version.
            f.status == 404 -> LiveOutcome.Fallback(null, FallbackWhy.NOT_OFFERED)
            f.wasReady -> LiveOutcome.Fallback(null, FallbackWhy.CUT)
            else -> LiveOutcome.Fallback(null, FallbackWhy.NOT_REACHED)
        }
        is LiveFinish.ServerEnd -> when {
            // Another talk from this phone took over: just end.
            f.reason == "replaced" -> LiveOutcome.Ended(bye = false)
            // No speech and no voice for a while: end as a silent turn call does.
            f.reason == "idle" -> LiveOutcome.Ended(bye = true)
            f.fallback -> LiveOutcome.Fallback(f.note, FallbackWhy.SERVER)
            else -> LiveOutcome.Ended(bye = false)
        }
    }
}
