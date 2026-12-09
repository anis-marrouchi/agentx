package dev.agentx.phone

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView

/**
 * Assistant (#1848, PR 1): the switch for AgentX as the phone's assistant,
 * whether Android's assistant setting names AgentX, the agent that answers
 * (the Talk pick), and the way out. Off on a fresh install. Reached from the
 * app icon's long-press menu (no launcher icon of its own, C1) and from
 * Android's assistant page (its settings link).
 */
class AssistantActivity : Activity() {
    companion object {
        private const val TAG = "AgentXAssist"
        private const val REQ_MIC = 1
    }

    private lateinit var prefs: Prefs
    private lateinit var switch: Switch
    private lateinit var roleLine: TextView
    private lateinit var agentLine: TextView
    private lateinit var micLine: TextView
    private lateinit var status: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        if (!prefs.paired) {
            startActivity(Intent(this, SetupActivity::class.java))
            finish()
            return
        }
        title = getString(R.string.assist_title)
        val d = resources.displayMetrics.density
        val pad = (24 * d).toInt()
        val minTouch = (48 * d).toInt()
        val column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(pad, pad, pad, pad) }
        fun text(t: CharSequence, size: Float, bold: Boolean = false) = TextView(this).apply {
            text = t
            textSize = size
            if (bold) setTypeface(typeface, Typeface.BOLD)
            setPadding(0, (12 * d).toInt(), 0, 0)
        }.also { column.addView(it) }
        fun button(label: Int, onClick: () -> Unit) = Button(this).apply {
            setText(label)
            minHeight = minTouch
            setOnClickListener { onClick() }
        }.also { column.addView(it) }

        text(getString(R.string.assist_title), 22f, bold = true).apply { if (Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true }
        text(getString(R.string.assist_lead), 15f)
        switch = Switch(this).apply {
            setText(R.string.assist_switch)
            textSize = 16f
            minHeight = minTouch
            setOnClickListener { if (isChecked) turnOn() else turnOff() }
        }.also { column.addView(it) }
        status = text("", 14f).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        micLine = text("", 14f)

        text(getString(R.string.assist_role_heading), 15f, bold = true)
        roleLine = text("", 14f)
        button(R.string.assist_role_open) { openAssistantSetting() }
        text(getString(R.string.assist_samsung), 14f)

        text(getString(R.string.assist_agent_heading), 15f, bold = true)
        agentLine = text("", 14f)
        // Talk's agent list, without ringing the watch (a VIEW start never rings).
        button(R.string.assist_agent_choose) {
            startActivity(Intent(this, TalkActivity::class.java).setAction(Intent.ACTION_VIEW))
        }

        // Xiaomi, Redmi, POCO: Autostart and battery saver (C6), the same steps as for calls.
        if (RingSetupActivity.isXiaomi()) {
            text(getString(R.string.assist_xiaomi_heading), 15f, bold = true)
            text(getString(R.string.assist_xiaomi_why), 14f)
            button(R.string.assist_xiaomi_open) { startActivity(Intent(this, RingSetupActivity::class.java)) }
        }

        text(getString(R.string.assist_way_out_heading), 15f, bold = true)
        text(getString(R.string.assist_way_out), 14f)
        text(getString(R.string.assist_recogniser_note), 14f)
        setContentView(ScrollView(this).apply { fitsSystemWindows = true; addView(column) })
    }

    override fun onResume() {
        super.onResume()
        if (::switch.isInitialized) render()
    }

    private fun micAllowed() = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun render() {
        switch.isChecked = prefs.assistantOn
        val held = AssistRole.held(this)
        roleLine.text = getString(if (held) R.string.assist_role_ours else R.string.assist_role_other)
        val target = prefs.talkTarget
        agentLine.text = if (target == null) getString(R.string.assist_agent_none) else getString(R.string.assist_agent_is, target.name)
        micLine.text = if (micAllowed()) "" else getString(R.string.assist_no_mic)
        micLine.visibility = if (prefs.assistantOn && !micAllowed()) View.VISIBLE else View.GONE
    }

    /** The microphone first, then Android's assistant page when AgentX is not picked there yet. */
    private fun turnOn() {
        prefs.assistantOn = true
        Log.i(TAG, "assistant switched on (${Build.MANUFACTURER} ${Build.MODEL}, Android SDK ${Build.VERSION.SDK_INT})")
        if (!micAllowed()) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC)
            return
        }
        afterMic()
    }

    private fun afterMic() {
        render()
        if (!AssistRole.held(this)) {
            status.text = getString(R.string.assist_pick_agentx)
            openAssistantSetting()
        } else {
            status.text = getString(R.string.assist_ready)
        }
    }

    private fun turnOff() {
        prefs.assistantOn = false
        Log.i(TAG, "assistant switched off")
        status.text = getString(if (AssistRole.held(this)) R.string.assist_off_still_picked else R.string.assist_turned_off)
        render()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQ_MIC) return
        if (!micAllowed()) {
            render()
            status.text = getString(R.string.assist_no_mic)
            return
        }
        afterMic()
    }

    private fun openAssistantSetting() {
        for (i in AssistRole.settingsIntents()) {
            try {
                startActivity(i)
                return
            } catch (e: ActivityNotFoundException) {
                Log.i(TAG, "no ${i.action} on this phone")
            } catch (e: SecurityException) {
                Log.i(TAG, "${i.action} refused")
            }
        }
        status.text = getString(R.string.assist_role_where)
    }
}
