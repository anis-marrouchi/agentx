package dev.agentx.phone

import android.content.Context
import android.content.SharedPreferences

/**
 * What the app remembers, in app-private storage that is excluded from
 * backups (res/xml/data_extraction_rules.xml).
 *
 * The token is this phone's device key from `agentx app pair`: the same
 * kind of key the phone app keeps in its cookie. It only opens /app and
 * /api/app on the paired computer, and `agentx app revoke` cancels it.
 */
class Prefs(context: Context) {
    private val p: SharedPreferences = context.applicationContext.getSharedPreferences("agentx", Context.MODE_PRIVATE)

    /** https://<computer>, without a trailing slash or /app. */
    var baseUrl: String?
        get() = p.getString("baseUrl", null)
        set(v) = p.edit().putString("baseUrl", v).apply()

    var token: String?
        get() = p.getString("token", null)
        set(v) = p.edit().putString("token", v).apply()

    /** Chrome has been handed the key once (through /app/pair). */
    var browserPaired: Boolean
        get() = p.getBoolean("browserPaired", false)
        set(v) = p.edit().putBoolean("browserPaired", v).apply()

    /** The owner's switch for place reminders on this phone. Off by default. */
    var placesOn: Boolean
        get() = p.getBoolean("placesOn", false)
        set(v) = p.edit().putBoolean("placesOn", v).apply()

    /** Names of the places registered at the last check, for the screen. */
    var placeNames: Set<String>
        get() = p.getStringSet("placeNames", emptySet()) ?: emptySet()
        set(v) = p.edit().putStringSet("placeNames", v).apply()

    /** The places registered with Android at the last check (Places.toJson),
     *  so they can be watched again after a restart without the computer. */
    var watched: String?
        get() = p.getString("watched", null)
        set(v) = p.edit().putString("watched", v).apply()

    var lastSyncAt: Long
        get() = p.getLong("lastSyncAt", 0)
        set(v) = p.edit().putLong("lastSyncAt", v).apply()

    /** Plain words for the screen, or null when the last check went well. */
    var lastError: String?
        get() = p.getString("lastError", null)
        set(v) = p.edit().putString("lastError", v).apply()

    /** app.places.syncMinutes from the computer. */
    var syncMinutes: Int
        get() = p.getInt("syncMinutes", 60)
        set(v) = p.edit().putInt("syncMinutes", v).apply()

    /** The agent "Talk to AgentX" calls (TalkTarget.toJson), or null. */
    var talkTarget: TalkTarget?
        get() = TalkTarget.fromJson(p.getString("talkTarget", null))
        set(v) = p.edit().putString("talkTarget", v?.toJson()).apply()

    /** Start from the watch (#1664): the owner's switch. Off by default;
     *  while off, every call the phone places goes out unchanged. */
    var watchStartOn: Boolean
        get() = p.getBoolean("watchStartOn", false)
        set(v) = p.edit().putBoolean("watchStartOn", v).apply()

    /** AgentX as the phone's assistant (#1848): the owner's switch. Off by
     *  default; while off, the power button's sheet only says how to turn it on. */
    var assistantOn: Boolean
        get() = p.getBoolean("assistantOn", false)
        set(v) = p.edit().putBoolean("assistantOn", v).apply()

    /** The number of the AgentX contact the watch calls. */
    val watchNumber: String get() = AgentNumber.DEFAULT

    /** Answer the ring-back by itself, so the watch needs no second tap. On
     *  by default: in the #1664 runs, calls the phone answered kept the
     *  watch's audio after the first 2 s, and calls answered on the watch
     *  kept dropping it to the phone's earpiece. */
    var watchAutoAnswer: Boolean
        get() = p.getBoolean("watchAutoAnswer", true)
        set(v) = p.edit().putBoolean("watchAutoAnswer", v).apply()

    /** The last agent calls that ended here (AgentCallLogic.endedAdd), kept
     *  across a killed process so a late push never rings one again. */
    var endedCalls: String?
        get() = p.getString("endedCalls", null)
        set(v) = p.edit().putString("endedCalls", v).apply()

    /** The owner went through "Let AgentX ring when closed" (RingSetupActivity). */
    var ringSetupDone: Boolean
        get() = p.getBoolean("ringSetupDone", false)
        set(v) = p.edit().putBoolean("ringSetupDone", v).apply()

    /** When the app last asked GitHub for a newer release (#2906). */
    var updateCheckedAt: Long
        get() = p.getLong("updateCheckedAt", 0)
        set(v) = p.edit().putLong("updateCheckedAt", v).apply()

    /** The newer release found at that check, or null when this is the latest. */
    var updateOffer: AppRelease?
        get() = AppRelease.fromJson(p.getString("updateOffer", null))
        set(v) = p.edit().putString("updateOffer", v?.toJson()).apply()

    val paired: Boolean get() = baseUrl != null && token != null

    fun forget() {
        p.edit().clear().apply()
    }
}
