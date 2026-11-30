package dev.agentx.phone

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.util.Log
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/**
 * "Let AgentX ring when closed" (#2713, C6 of #1848). Xiaomi phones stop an
 * app that was swiped away from starting again, and stop Chrome too, so an
 * agent's call would not ring. Each step opens the phone's own screen; a step
 * whose screen this phone does not have says where to find it instead.
 * Shown once after pairing on a Xiaomi phone, and from the app's long-press
 * menu at any time.
 */
class RingSetupActivity : Activity() {
    companion object {
        private const val TAG = "AgentXCall"
        private const val CHROME = "com.android.chrome"

        /** MIUI and HyperOS phones: Xiaomi, Redmi and POCO. */
        fun isXiaomi(): Boolean = Build.MANUFACTURER.equals("Xiaomi", ignoreCase = true)

        /** After pairing: once, and only where it is needed. */
        fun showOnce(ctx: Context) {
            Log.i(TAG, "paired on ${Build.MANUFACTURER} ${Build.MODEL}, Android SDK ${Build.VERSION.SDK_INT}")
            if (!isXiaomi() || Prefs(ctx).ringSetupDone) return
            ctx.startActivity(Intent(ctx, RingSetupActivity::class.java))
        }
    }

    private lateinit var status: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val d = resources.displayMetrics.density
        val pad = (24 * d).toInt()
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
        }
        fun text(t: CharSequence, size: Float, bold: Boolean = false) = TextView(this).apply {
            text = t
            textSize = size
            if (bold) setTypeface(typeface, Typeface.BOLD)
            setPadding(0, (12 * d).toInt(), 0, 0)
        }
        fun button(label: Int, onClick: () -> Unit) = Button(this).apply {
            text = getString(label)
            setOnClickListener { onClick() }
        }
        column.addView(text(getString(R.string.ring_setup_title), 22f, bold = true).apply { if (Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true })
        column.addView(text(getString(R.string.ring_setup_lead), 15f))

        column.addView(text(getString(R.string.ring_setup_autostart), 15f, bold = true))
        column.addView(button(R.string.ring_setup_open) {
            open(Intent().setComponent(ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity")), R.string.ring_setup_autostart_where)
        })

        column.addView(text(getString(R.string.ring_setup_battery), 15f, bold = true))
        column.addView(button(R.string.ring_setup_open_agentx) { battery(packageName) })
        column.addView(button(R.string.ring_setup_open_chrome) { battery(CHROME) })

        column.addView(text(getString(R.string.ring_setup_recents), 15f, bold = true))
        column.addView(text(getString(R.string.ring_setup_recents_how), 14f))

        if (Build.VERSION.SDK_INT >= 34) {
            column.addView(text(getString(R.string.ring_setup_full_screen), 15f, bold = true))
            column.addView(button(R.string.ring_setup_open) {
                open(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:$packageName")), R.string.ring_setup_full_screen_where)
            })
        }

        status = text("", 14f)
        column.addView(status)
        column.addView(button(R.string.ring_setup_done) {
            Prefs(this).ringSetupDone = true
            Log.i(TAG, "ring setup marked done")
            finish()
        })
        setContentView(ScrollView(this).apply { addView(column) })
    }

    /** MIUI's battery saver for one app, else Android's app info page. */
    private fun battery(pkg: String) {
        val label = try { packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString() } catch (_: Exception) { pkg }
        val miui = Intent("miui.intent.action.HIDDEN_APPS_CONFIG_ACTIVITY").putExtra("package_name", pkg).putExtra("package_label", label)
        if (tryStart(miui)) return
        open(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$pkg")), R.string.ring_setup_battery_where)
    }

    private fun open(intent: Intent, where: Int) {
        if (!tryStart(intent)) status.text = getString(where)
    }

    private fun tryStart(intent: Intent): Boolean = try {
        startActivity(intent)
        true
    } catch (e: ActivityNotFoundException) {
        Log.i(TAG, "ring setup: no ${intent.action ?: intent.component} on this phone")
        false
    } catch (e: SecurityException) {
        Log.i(TAG, "ring setup: ${intent.action ?: intent.component} refused")
        false
    }
}
