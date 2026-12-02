package dev.agentx.phone

import android.app.NotificationManager
import android.media.AudioManager

/** One call an agent placed to the owner (#2713). [urgent] is learned from
 *  the computer once the call rings. */
class AgentCall(val id: String, val name: String, val reason: String) {
    @Volatile var urgent: Boolean = false
}

/** The decisions of an agent's call, without Android, so they are tested. */
object AgentCallLogic {
    /** Chrome names a delegated notification after the page's tag, which
     *  for a call is "call-<id>" (app-sw.ts), with its own prefix before it. */
    private val TAG = Regex("call-([A-Za-z0-9_-]{4,64})$")
    private const val CALLING = " is calling"

    fun callIdFromTag(tag: String?): String? = tag?.let { TAG.find(it)?.groupValues?.get(1) }

    /** The Hub added to the home screen is a WebAPK. Chrome gives a WebAPK
     *  the page's notifications before it asks this app, so while one opens
     *  the Hub's address a call only shows as a notification (#2713).
     *  [handlers]: the packages that open that address. */
    fun hubWebApks(handlers: List<String>): List<String> = handlers.filter { it.startsWith("org.chromium.webapk.") }.distinct()

    /** The ringing push offers Answer; its missed notice replaces it with none. */
    fun isRinging(actionTitles: List<String>): Boolean = actionTitles.any { it.trim().equals("Answer", ignoreCase = true) }

    /** "Hakim is calling" → "Hakim" (CallService.ringPhone's title). */
    fun agentName(title: String?): String {
        val t = title?.trim().orEmpty()
        return (if (t.endsWith(CALLING)) t.dropLast(CALLING.length) else t).trim().ifEmpty { "AgentX" }
    }

    /** The push's first line is the call's reason; the second says how to answer. */
    fun reason(body: String?): String = body?.lineSequence()?.firstOrNull()?.trim().orEmpty()

    enum class Ring { SOUND, VIBRATE, QUIET }

    /** How the phone rings. Urgent rings through silent and Do Not Disturb;
     *  normal follows them (the #1605 rule). */
    fun ring(urgent: Boolean, ringerMode: Int, interruptionFilter: Int): Ring {
        if (urgent) return Ring.SOUND
        val dndOff = interruptionFilter == NotificationManager.INTERRUPTION_FILTER_ALL ||
            interruptionFilter == NotificationManager.INTERRUPTION_FILTER_UNKNOWN
        return when {
            !dndOff -> Ring.QUIET
            ringerMode == AudioManager.RINGER_MODE_NORMAL -> Ring.SOUND
            ringerMode == AudioManager.RINGER_MODE_VIBRATE -> Ring.VIBRATE
            else -> Ring.QUIET
        }
    }

    /** The phone keeps ringing while the computer says the call rings. A
     *  check that failed (null) changes nothing. */
    fun stillRinging(status: String?): Boolean = status == null || status == "ringing"

    /** An answered call goes on while the computer says it rings (the
     *  phone's answer is on its way) or is answered. "ended" after a Hang up
     *  in Chat, "gone" when the computer no longer knows it. */
    fun stillOn(status: String?): Boolean = status == null || status == "ringing" || status == "answered"

    /** How many ended calls the phone remembers: a late push (Web Push and
     *  FCM can both come, minutes late) never rings one of them again. */
    const val ENDED_KEEP = 20

    fun endedList(saved: String?): List<String> = saved?.split(',')?.filter { it.isNotBlank() }.orEmpty()

    /** [id] added as the newest, without a duplicate, the oldest dropped. */
    fun endedAdd(saved: String?, id: String): String =
        (endedList(saved).filter { it != id } + id).takeLast(ENDED_KEEP).joinToString(",")

    private val CALL_ID = Regex("[A-Za-z0-9_-]{4,64}")
    private val CONVERSATION_ID = Regex("c[a-z0-9]{8,32}")

    /** The phone app on the agent's thread for this call (#2713): Chat
     *  opens it and shows the call bar while the call goes on. Null for ids
     *  the page would not accept. */
    fun chatLink(base: String, conversationId: String, callId: String): String? {
        if (!CONVERSATION_ID.matches(conversationId) || !CALL_ID.matches(callId)) return null
        return "${base.trimEnd('/')}/app#chat=$conversationId&call=$callId"
    }
}
