package dev.agentx.phone

import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

// Live talk (#2823): the call as one open conversation with the computer's
// live voice, instead of turns. The microphone streams up the whole time
// (that is what lets the person cut in), the voice streams down and plays
// on the call's route. The computer decides when the person cut in and
// sends "flush"; the phone does no speech detection of its own.
//
// Use: open() connects and starts the audio; null means live is on, then
// run() lasts until the talk ends. stop() from any thread ends it.

class LiveTalk(
    private val base: String,
    private val token: String,
    private val target: TalkTarget,
    private val attrs: AudioAttributes,
    /** The watch's microphone, when the call is on the watch. */
    private val preferredMic: AudioDeviceInfo?,
    /** An agent's call answered here: the talk opens on it, the agent speaks first. */
    private val callId: String? = null,
    private val onWorking: (Int) -> Unit,
) {
    private companion object { const val TAG = "AgentXTalk" }

    private val client = OkHttpClient.Builder()
        .readTimeout(0, TimeUnit.MILLISECONDS)
        // Keeps a quiet talk's connection alive through Tailscale and NATs.
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private val readyLatch = CountDownLatch(1)
    private val doneLatch = CountDownLatch(1)
    @Volatile private var ready = false
    @Volatile private var finish: LiveFinish? = null
    @Volatile private var note: String? = null
    @Volatile private var ws: WebSocket? = null

    private var rec: AudioRecord? = null
    private var track: AudioTrack? = null
    private var aec: AcousticEchoCanceler? = null
    private var ns: NoiseSuppressor? = null

    // The voice's audio waits here for the playback thread, so a slow
    // speaker never holds up the socket (a "flush" must not wait behind it).
    private val queue = LinkedBlockingQueue<Pair<Int, ByteArray>>()
    private val playLock = Any()
    /** Moves on at each flush; audio from before it is dropped. */
    @Volatile private var generation = 0

    val done: Boolean get() = finish != null

    /** The computer gets silence instead of the microphone; the voice still plays (#3929). */
    @Volatile var muted = false

    /** The first finish wins: a hang-up stays a hang-up whatever the socket does after. */
    private fun finishWith(f: LiveFinish) {
        synchronized(this) {
            if (finish != null) return
            finish = f
        }
        Log.i(TAG, "live talk finished: $f")
        readyLatch.countDown()
        doneLatch.countDown()
    }

    /** Connects and starts the audio. Null when live talk is on; else how it finished. */
    fun open(): LiveFinish? {
        val url = LiveTalkLogic.liveUrl(base, target.agent, target.node, callId) ?: return LiveFinish.SocketFailed(null, false)
        val req = Request.Builder().url(url).header("Authorization", "Bearer $token").build()
        ws = client.newWebSocket(req, listener)
        if (!readyLatch.await(LiveTalkLogic.READY_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
            Log.w(TAG, "live talk: no ready in ${LiveTalkLogic.READY_TIMEOUT_MS} ms")
            finishWith(LiveFinish.SocketFailed(null, false))
        }
        finish?.let { close(); return it }
        Log.i(TAG, "live talk ready (agent ${target.agent})")
        val failed = openAudio()
        if (failed != null) {
            finishWith(failed)
            close()
            return failed
        }
        return null
    }

    /** Streams both ways until the talk ends; returns how it finished. */
    fun run(): LiveFinish {
        val r = rec!!
        val t = track!!
        try {
            t.play()
            val player = thread(name = "agentx-live-play") { playLoop(t) }
            val mic = thread(name = "agentx-live-mic") { micLoop(r) }
            doneLatch.await()
            close()
            mic.join(2000)
            player.join(2000)
        } finally {
            releaseAudio()
        }
        return finish ?: LiveFinish.HungUp
    }

    /** From any thread: the call ended. */
    fun stop() {
        finishWith(LiveFinish.HungUp)
        close()
    }

    private fun close() {
        val w = ws ?: return
        try { w.send(LiveTalkLogic.STOP) } catch (_: Exception) {}
        try { w.close(1000, "stop") } catch (_: Exception) {}
    }

    private val listener = object : WebSocketListener() {
        override fun onMessage(webSocket: WebSocket, text: String) {
            when (val e = LiveTalkLogic.parse(text)) {
                LiveEvent.Ready -> { ready = true; readyLatch.countDown() }
                LiveEvent.Flush -> flush()
                is LiveEvent.Working -> onWorking(e.tasks)
                is LiveEvent.Note -> note = e.text
                is LiveEvent.End -> finishWith(LiveFinish.ServerEnd(e.reason, e.fallback, note))
                null -> Log.i(TAG, "live talk: unknown frame ignored")
            }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            if (done) return
            // PCM16: whole samples only.
            val n = bytes.size and 1.inv()
            if (n > 0) queue.offer(generation to bytes.toByteArray().copyOf(n))
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
            finishWith(LiveFinish.SocketFailed(null, ready))
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            finishWith(LiveFinish.SocketFailed(null, ready))
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            Log.w(TAG, "live talk socket failed (HTTP ${response?.code})", t)
            finishWith(LiveFinish.SocketFailed(response?.code, ready))
        }
    }

    // --- Audio ---

    /** Opens the microphone and the speaker. Null when both work. C4: a
     *  microphone that won't start at 16 kHz (some Bluetooth routes) is
     *  reported, never left silent. */
    @Suppress("MissingPermission")
    private fun openAudio(): LiveFinish? {
        val inMin = AudioRecord.getMinBufferSize(LiveAudio.IN_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val r = try {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION, LiveAudio.IN_RATE, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT, maxOf(inMin, LiveAudio.FRAME_BYTES * 4),
            )
        } catch (e: Exception) {
            Log.w(TAG, "live talk: microphone refused", e)
            return LiveFinish.AudioFailed(mic = true)
        }
        rec = r
        if (r.state != AudioRecord.STATE_INITIALIZED) {
            Log.w(TAG, "live talk: microphone not initialised at ${LiveAudio.IN_RATE} Hz")
            return LiveFinish.AudioFailed(mic = true)
        }
        if (preferredMic != null) Log.i(TAG, "live talk: watch's microphone asked for: ${r.setPreferredDevice(preferredMic)}")
        // The phone's own echo cancelling, so the voice from the speaker is not heard as a cut-in.
        if (AcousticEchoCanceler.isAvailable()) aec = try { AcousticEchoCanceler.create(r.audioSessionId)?.apply { enabled = true } } catch (_: Exception) { null }
        if (NoiseSuppressor.isAvailable()) ns = try { NoiseSuppressor.create(r.audioSessionId)?.apply { enabled = true } } catch (_: Exception) { null }
        Log.i(TAG, "live talk: echo cancelling ${aec != null}, noise suppression ${ns != null}")
        try { r.startRecording() } catch (e: Exception) { Log.w(TAG, "live talk: recording refused", e) }
        if (r.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
            Log.w(TAG, "live talk: microphone did not start")
            return LiveFinish.AudioFailed(mic = true)
        }

        val outMin = AudioTrack.getMinBufferSize(LiveAudio.OUT_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val t = try {
            AudioTrack.Builder()
                .setAudioAttributes(attrs)
                .setAudioFormat(
                    AudioFormat.Builder().setSampleRate(LiveAudio.OUT_RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build(),
                )
                .setBufferSizeInBytes(LiveAudio.outBufferBytes(outMin))
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build()
        } catch (e: Exception) {
            Log.w(TAG, "live talk: speaker refused", e)
            return LiveFinish.AudioFailed(mic = false)
        }
        track = t
        if (t.state != AudioTrack.STATE_INITIALIZED) return LiveFinish.AudioFailed(mic = false)
        Log.i(TAG, "live talk audio on: ${r.routedDevice?.productName} (type ${r.routedDevice?.type})")
        return null
    }

    /** 40 ms frames up, as they come. */
    private fun micLoop(r: AudioRecord) {
        val buf = ByteArray(LiveAudio.FRAME_BYTES)
        try {
            while (!done) {
                val got = r.read(buf, 0, buf.size)
                if (got < 0) {
                    Log.w(TAG, "live talk: microphone read failed ($got)")
                    finishWith(LiveFinish.AudioFailed(mic = true))
                    break
                }
                if (got > 0) ws?.send(LiveTalkLogic.micFrame(buf, got, muted).toByteString())
            }
        } catch (e: Exception) {
            Log.w(TAG, "live talk: microphone stopped", e)
            finishWith(LiveFinish.AudioFailed(mic = true))
        }
    }

    /** Writes the voice in small non-blocking steps, so a flush can come between them. */
    private fun playLoop(t: AudioTrack) {
        try {
            while (!done) {
                val (gen, pcm) = queue.poll(100, TimeUnit.MILLISECONDS) ?: continue
                var off = 0
                while (off < pcm.size && !done) {
                    val n = synchronized(playLock) {
                        if (gen != generation) -1 else t.write(pcm, off, pcm.size - off, AudioTrack.WRITE_NON_BLOCKING)
                    }
                    if (n < 0) break
                    off += n
                    if (n == 0) Thread.sleep(10)
                }
            }
        } catch (_: InterruptedException) {
        } catch (e: Exception) {
            Log.w(TAG, "live talk: playback stopped", e)
        }
    }

    /** The person cut in: what is queued and buffered goes, at once. */
    private fun flush() {
        synchronized(playLock) {
            generation++
            queue.clear()
            val t = track ?: return
            try { t.pause(); t.flush(); t.play() } catch (e: Exception) { Log.w(TAG, "live talk: flush failed", e) }
        }
        Log.i(TAG, "live talk: cut in, voice dropped")
    }

    private fun releaseAudio() {
        try { rec?.stop() } catch (_: Exception) {}
        try { rec?.release() } catch (_: Exception) {}
        try { aec?.release() } catch (_: Exception) {}
        try { ns?.release() } catch (_: Exception) {}
        synchronized(playLock) {
            try { track?.stop() } catch (_: Exception) {}
            try { track?.release() } catch (_: Exception) {}
            track = null
        }
        rec = null; aec = null; ns = null
    }

    /** After open() failed: frees what it opened. */
    fun release() = releaseAudio()
}
