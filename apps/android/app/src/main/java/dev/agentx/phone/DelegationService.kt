package dev.agentx.phone

import android.app.Notification
import android.util.Log
import com.google.androidbrowserhelper.locationdelegation.LocationDelegationExtraCommandHandler

/**
 * Chrome asks this service before it shows the phone app's notifications and
 * before it gives the page the location. Without the location handler Chrome
 * refuses navigator.geolocation in the Trusted Web Activity, so "Use where I
 * am now" on the Places card always reports the location as blocked (#684).
 * With it, Chrome reads the location through this app and its permission.
 */
class DelegationService : com.google.androidbrowserhelper.trusted.DelegationService() {
    override fun onCreate() {
        super.onCreate()
        registerExtraCommandHandler(LocationDelegationExtraCommandHandler())
    }

    /** An agent's ringing call rings as a call screen instead (#2713,
     *  AgentCalls); every other notification shows as Chrome made it. */
    override fun onNotifyNotificationWithChannel(platformTag: String, platformId: Int, notification: Notification, channelName: String): Boolean {
        val rung = try {
            AgentCalls.fromChrome(this, platformTag, notification)
        } catch (e: RuntimeException) {
            Log.w("AgentXCall", "could not ring the call; Chrome's notification shows", e)
            false
        }
        return rung || super.onNotifyNotificationWithChannel(platformTag, platformId, notification, channelName)
    }
}
