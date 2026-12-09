package dev.agentx.phone

import android.Manifest
import android.app.role.RoleManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.service.voice.VoiceInteractionService
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService
import android.speech.RecognitionService
import android.speech.SpeechRecognizer
import android.util.Log
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/**
 * AgentX as the phone's assistant (#1848, PR 1). Picked in Android's
 * Settings › Default apps › Digital assistant app; holding the power button
 * (or swiping up from a bottom corner) then opens [AssistSession]. The app
 * has no launcher icon for it (C1): the switch is on the Assistant screen.
 */
class AssistService : VoiceInteractionService()

class AssistSessionService : VoiceInteractionSessionService() {
    override fun onNewSession(args: Bundle?): VoiceInteractionSession = AssistSession(this)
}

/**
 * Android requires an assistant to name a speech recogniser. AgentX writes
 * down words on the paired computer instead, so this one only says no:
 * apps that ask Android's default recogniser get an error while AgentX is
 * the assistant (named in the guide and on the Assistant screen).
 */
class AssistRecognitionService : RecognitionService() {
    override fun onStartListening(recognizerIntent: Intent?, listener: RecognitionService.Callback?) {
        try { listener?.error(SpeechRecognizer.ERROR_CLIENT) } catch (e: Exception) { Log.w(TAG, "recogniser: could not answer", e) }
    }
    override fun onStopListening(listener: RecognitionService.Callback?) {}
    override fun onCancel(listener: RecognitionService.Callback?) {}

    companion object { private const val TAG = "AgentXAssist" }
}

/** Whether Android's assistant is this app, and the page where the owner picks it. */
object AssistRole {
    fun held(ctx: Context): Boolean {
        if (Build.VERSION.SDK_INT >= 29) {
            val roles = ctx.getSystemService(RoleManager::class.java)
            if (roles != null && roles.isRoleAvailable(RoleManager.ROLE_ASSISTANT)) return roles.isRoleHeld(RoleManager.ROLE_ASSISTANT)
        }
        val current = try { Settings.Secure.getString(ctx.contentResolver, "voice_interaction_service") } catch (_: Exception) { null }
        return AssistLogic.isOurs(current, ctx.packageName)
    }

    /** Android's assistant page first; phones without it get Default apps, then Settings. */
    fun settingsIntents(): List<Intent> = listOf(
        Intent(Settings.ACTION_VOICE_INPUT_SETTINGS),
        Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS),
        Intent(Settings.ACTION_SETTINGS),
    )
}

/**
 * One press of the power button: a sheet at the bottom of the screen, one
 * turn on the phone's own microphone and speaker (no call), the words and
 * the answer on the sheet. Speak again takes the next turn in the same Chat
 * conversation; closing the sheet stops it.
 */
class AssistSession(context: Context) : VoiceInteractionSession(context) {
    companion object { private const val TAG = "AgentXAssist" }

    private val main = Handler(Looper.getMainLooper())
    private val prefs = Prefs(context)
    private var talk: TalkSession? = null
    /** The turn on the sheet now; a stopped turn's late lines are dropped. */
    private var turn = 0
    private var conversationId: String? = null
    private var statusLine: TextView? = null
    private var wordsLine: TextView? = null
    private var answerLine: TextView? = null
    private var answerBox: View? = null
    private var primary: Button? = null
    /** What [primary] does now: speak again, or open a settings screen. */
    private var primaryAction: () -> Unit = {}

    override fun onCreateContentView(): View {
        val d = context.resources.displayMetrics.density
        val pad = (24 * d).toInt()
        val surface = context.obtainStyledAttributes(intArrayOf(android.R.attr.colorBackground)).run {
            try { getColor(0, 0) } finally { recycle() }
        }
        val panel = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
            background = GradientDrawable().apply {
                setColor(surface)
                val r = 16 * d
                cornerRadii = floatArrayOf(r, r, r, r, 0f, 0f, 0f, 0f)
            }
            // Taps on the sheet stay on it; taps above it close it.
            isClickable = true
        }
        statusLine = TextView(context).apply {
            setTextAppearance(android.R.style.TextAppearance_Material_Body2)
            setPadding(0, pad / 4, 0, pad / 4)
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }.also { panel.addView(it) }
        wordsLine = TextView(context).apply {
            setTextAppearance(android.R.style.TextAppearance_Material_Subhead)
            setPadding(0, pad / 4, 0, pad / 4)
            visibility = View.GONE
        }.also { panel.addView(it) }
        // A long answer scrolls inside the sheet; the buttons stay in view.
        answerLine = TextView(context).apply {
            setTextAppearance(android.R.style.TextAppearance_Material_Body1)
            setPadding(0, pad / 4, 0, pad / 4)
        }
        val maxAnswer = (240 * d).toInt()
        answerBox = object : ScrollView(context) {
            override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) =
                super.onMeasure(widthMeasureSpec, View.MeasureSpec.makeMeasureSpec(maxAnswer, View.MeasureSpec.AT_MOST))
        }.apply {
            addView(answerLine)
            visibility = View.GONE
        }.also { panel.addView(it, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)) }
        val minTouch = (48 * d).toInt()
        val buttons = LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.END }
        buttons.addView(Button(context, null, android.R.attr.borderlessButtonStyle).apply {
            setText(R.string.assist_close)
            minHeight = minTouch
            setOnClickListener { hide() }
        })
        primary = Button(context).apply {
            setText(R.string.assist_speak_again)
            minHeight = minTouch
            visibility = View.GONE
            setOnClickListener { primaryAction() }
        }.also { buttons.addView(it) }
        panel.addView(buttons)

        return FrameLayout(context).apply {
            setOnClickListener { hide() }
            addView(panel, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
        }
    }

    override fun onShow(args: Bundle?, showFlags: Int) {
        super.onShow(args, showFlags)
        conversationId = null
        wordsLine?.visibility = View.GONE
        setAnswer(null)
        begin()
    }

    override fun onHide() {
        stopTalk()
        super.onHide()
    }

    override fun onDestroy() {
        stopTalk()
        super.onDestroy()
    }

    private fun stopTalk() {
        turn++
        talk?.stop()
        talk = null
    }

    /** One turn, or the one line that says why not and the way on. */
    private fun begin() {
        stopTalk()
        val mic = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        val target = prefs.talkTarget
        val start = AssistLogic.start(prefs.paired, prefs.assistantOn, mic, target != null)
        Log.i(TAG, "assistant opened: $start")
        if (start != AssistLogic.Start.TALK || target == null) {
            statusLine?.text = context.getString(when (start) {
                AssistLogic.Start.NOT_PAIRED -> R.string.assist_not_paired
                AssistLogic.Start.OFF -> R.string.assist_off
                AssistLogic.Start.NO_MIC -> R.string.assist_no_mic
                else -> R.string.assist_no_agent
            })
            showPrimary(R.string.assist_open_settings) {
                val screen = if (start == AssistLogic.Start.NOT_PAIRED) SetupActivity::class.java else AssistantActivity::class.java
                try { startAssistantActivity(Intent(context, screen)) } catch (e: Exception) { Log.w(TAG, "could not open $screen", e) }
                hide()
            }
            return
        }
        primary?.visibility = View.GONE
        talk = TalkSession(context, target, call = null, sheet = Sheet(turn), conversation = conversationId).also { it.start() }
    }

    private fun showPrimary(label: Int, action: () -> Unit) {
        primaryAction = action
        primary?.setText(label)
        primary?.visibility = View.VISIBLE
    }

    private fun setAnswer(text: String?) {
        answerLine?.text = text ?: ""
        answerBox?.visibility = if (text == null) View.GONE else View.VISIBLE
    }

    /** One turn's lines, from its thread to the sheet, while it is the sheet's turn. */
    private inner class Sheet(private val mine: Int) : TalkSheet {
        private fun onSheet(block: () -> Unit) { main.post { if (mine == turn) block() } }

        override fun status(line: String) = onSheet { statusLine?.text = line }

        override fun heard(words: String) = onSheet {
            wordsLine?.text = words
            wordsLine?.visibility = View.VISIBLE
            setAnswer(null)
        }

        override fun answered(text: String) = onSheet { setAnswer(text) }

        override fun ended(conversationId: String?) = onSheet {
            if (conversationId != null) this@AssistSession.conversationId = conversationId
            talk = null
            showPrimary(R.string.assist_speak_again) { begin() }
        }
    }
}
