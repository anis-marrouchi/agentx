package dev.agentx.phone

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.telecom.DisconnectCause
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * An agent is calling (#2713): the full-screen call screen, over the lock
 * screen too. Answer and Decline while it rings; then what the call is doing
 * and Hang up. The notification's Answer opens it with [ACTION_ANSWER].
 */
class IncomingCallActivity : Activity() {
    companion object {
        const val ACTION_ANSWER = "dev.agentx.phone.call.ANSWER"
        private const val REQ_MIC = 1
        private const val CLOSE_AFTER_MS = 2_000L
    }

    private lateinit var name: TextView
    private lateinit var reason: TextView
    private lateinit var status: TextView
    private lateinit var answer: Button
    private lateinit var decline: Button
    private lateinit var mute: Button
    private lateinit var hangUp: Button
    private val main = Handler(Looper.getMainLooper())
    private var sawCall = false
    private var chatOpened = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val d = resources.displayMetrics.density
        val pad = (24 * d).toInt()
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(pad, (96 * d).toInt(), pad, pad)
        }
        fun text(size: Float, bold: Boolean = false) = TextView(this).apply {
            textSize = size
            gravity = Gravity.CENTER
            if (bold) setTypeface(typeface, Typeface.BOLD)
            setPadding(0, 0, 0, (12 * d).toInt())
        }
        name = text(30f, bold = true)
        reason = text(18f)
        status = text(15f)
        fun button(label: Int, onClick: () -> Unit) = Button(this).apply {
            text = getString(label)
            setOnClickListener { onClick() }
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = (12 * d).toInt() }
        }
        answer = button(R.string.call_answer) { answer() }
        decline = button(R.string.call_decline) {
            TalkConnection.current?.takeIf { it.agentCall != null }?.endIfRinging(DisconnectCause.REJECTED, R.string.call_declined, endedBy = "the phone (Decline)")
        }
        mute = button(R.string.talk_mute) { TalkConnection.current?.toggleMute() }
        hangUp = button(R.string.talk_hang_up) { TalkService.hangUp(this) }
        val spacer = View(this).apply { layoutParams = LinearLayout.LayoutParams(1, 0, 1f) }
        listOf(name, reason, status, spacer, answer, decline, mute, hangUp).forEach { column.addView(it) }
        setContentView(column)
        if (intent?.action == ACTION_ANSWER) answer()
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent?.action == ACTION_ANSWER) answer()
    }

    override fun onResume() {
        super.onResume()
        TalkState.listener = { render() }
        render()
    }

    override fun onPause() {
        TalkState.listener = null
        super.onPause()
    }

    private fun answer() {
        val call = TalkConnection.current?.takeIf { it.agentCall != null && it.ringing } ?: return
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC)
            return
        }
        call.answerHere()
        render()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQ_MIC) return
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) answer()
        else status.text = getString(R.string.talk_mic_denied)
    }

    private fun render() {
        val conn = TalkConnection.current?.takeIf { it.agentCall != null }
        val call = conn?.agentCall
        if (call != null) {
            sawCall = true
            name.text = call.name
            reason.text = call.reason
        }
        status.text = TalkState.text
        answer.visibility = if (conn?.ringing == true) View.VISIBLE else View.GONE
        decline.visibility = answer.visibility
        mute.visibility = if (conn?.muted != null) View.VISIBLE else View.GONE
        mute.setText(if (conn?.muted == true) R.string.talk_unmute else R.string.talk_mute)
        hangUp.visibility = if (conn != null && !conn.ringing) View.VISIBLE else View.GONE
        conn?.chatLink?.let { if (!chatOpened) openChat(it) }
        // The call is over (or was never here): show why, then give the lock screen back.
        if (conn == null) {
            if (!sawCall) name.text = getString(R.string.call_over)
            main.removeCallbacksAndMessages(null)
            main.postDelayed({ finish() }, CLOSE_AFTER_MS)
        }
    }

    /** The call was answered and the agent's first answer named its thread:
     *  Chat opens on it (#2713), after the owner unlocks. The voice goes on
     *  meanwhile; if Chat can't open, the call notification offers it. */
    private fun openChat(link: String) {
        chatOpened = true
        fun open() {
            try {
                startActivity(Intent(this, TwaActivity::class.java).setData(Uri.parse(link)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                Log.i("AgentXCall", "chat opened")
            } catch (e: RuntimeException) {
                Log.w("AgentXCall", "chat did not open; the call goes on, Open chat is on the notification", e)
            }
        }
        val keyguard = getSystemService(KeyguardManager::class.java)
        if (keyguard?.isKeyguardLocked != true) { open(); return }
        Log.i("AgentXCall", "chat waits for the unlock")
        keyguard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() = open()
            override fun onDismissCancelled() { Log.i("AgentXCall", "unlock cancelled; Open chat is on the notification") }
            override fun onDismissError() { Log.w("AgentXCall", "unlock failed; Open chat is on the notification") }
        })
    }

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        super.onDestroy()
    }
}
