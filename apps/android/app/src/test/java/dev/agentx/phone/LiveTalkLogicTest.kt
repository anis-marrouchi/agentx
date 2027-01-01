package dev.agentx.phone

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveTalkLogicTest {
    @Test
    fun liveUrlTurnsThePairedAddressIntoTheSocket() {
        assertEquals(
            "wss://mac.tail.ts.net/api/app/voice/live?agent=hakim&node=local",
            LiveTalkLogic.liveUrl("https://mac.tail.ts.net", "hakim", "local"),
        )
        assertEquals(
            "wss://mac.tail.ts.net:8443/api/app/voice/live?agent=hakim&node=local",
            LiveTalkLogic.liveUrl("https://mac.tail.ts.net:8443/", "hakim", "local"),
        )
        assertEquals(
            "ws://127.0.0.1:4202/api/app/voice/live?agent=a&node=local",
            LiveTalkLogic.liveUrl("http://127.0.0.1:4202", "a", "local"),
        )
    }

    @Test
    fun liveUrlEncodesTheAgentAndNode() {
        assertEquals(
            "wss://h/api/app/voice/live?agent=my%20agent%26x%3D1&node=peer%2Fone",
            LiveTalkLogic.liveUrl("https://h", "my agent&x=1", "peer/one"),
        )
    }

    @Test
    fun liveUrlOpensOnAnAnsweredAgentCall() {
        assertEquals(
            "wss://h/api/app/voice/live?agent=hakim&node=local&call=call-1a2b3c4d",
            LiveTalkLogic.liveUrl("https://h", "hakim", "local", "call-1a2b3c4d"),
        )
        // An id the computer would not accept is left out: a plain talk.
        assertEquals(
            "wss://h/api/app/voice/live?agent=hakim&node=local",
            LiveTalkLogic.liveUrl("https://h", "hakim", "local", "a/b"),
        )
    }

    @Test
    fun liveUrlRefusesAnAddressThatIsNotHttp() {
        assertNull(LiveTalkLogic.liveUrl("ftp://h", "a", "local"))
        assertNull(LiveTalkLogic.liveUrl("mac.tail.ts.net", "a", "local"))
        assertNull(LiveTalkLogic.liveUrl("https://", "a", "local"))
    }

    @Test
    fun liveIsTriedOnlyForThisComputersAgents() {
        assertTrue(LiveTalkLogic.shouldTry(TalkTarget("local", "hakim", "Hakim")))
        assertFalse(LiveTalkLogic.shouldTry(TalkTarget("studio", "hakim", "Hakim")))
        assertFalse(LiveTalkLogic.shouldTry(TalkTarget("local", "", "Hakim")))
    }

    @Test
    fun frameSizes() {
        assertEquals(640, LiveAudio.FRAME_SAMPLES)
        assertEquals(1280, LiveAudio.FRAME_BYTES)
        assertEquals(16_000, LiveAudio.IN_RATE)
        assertEquals(24_000, LiveAudio.OUT_RATE)
        // 200 ms at 24 kHz PCM16 = 9600 bytes, unless the phone needs more.
        assertEquals(9600, LiveAudio.outBufferBytes(4000))
        assertEquals(20_000, LiveAudio.outBufferBytes(20_000))
    }

    @Test
    fun parsesEveryEvent() {
        assertEquals(LiveEvent.Ready, LiveTalkLogic.parse("{\"type\":\"ready\"}"))
        assertEquals(LiveEvent.Flush, LiveTalkLogic.parse("{\"type\":\"flush\"}"))
        assertEquals(LiveEvent.Working(2), LiveTalkLogic.parse("{\"type\":\"working\",\"tasks\":2}"))
        assertEquals(LiveEvent.Working(0), LiveTalkLogic.parse("{\"type\":\"working\"}"))
        assertEquals(LiveEvent.Note("Qwen Live dropped the connection."), LiveTalkLogic.parse("{\"type\":\"note\",\"text\":\" Qwen Live dropped the connection. \"}"))
        assertEquals(LiveEvent.End("connection_lost", true), LiveTalkLogic.parse("{\"type\":\"end\",\"reason\":\"connection_lost\",\"fallback\":true}"))
        assertEquals(LiveEvent.End("replaced", false), LiveTalkLogic.parse("{\"type\":\"end\",\"reason\":\"replaced\"}"))
        assertEquals(LiveEvent.End("idle", false), LiveTalkLogic.parse("{\"type\":\"end\",\"reason\":\"idle\",\"fallback\":false}"))
    }

    @Test
    fun ignoresWhatItDoesNotKnow() {
        assertNull(LiveTalkLogic.parse("{\"type\":\"later\"}"))
        assertNull(LiveTalkLogic.parse("{\"type\":\"note\",\"text\":\"  \"}"))
        assertNull(LiveTalkLogic.parse("{}"))
        assertNull(LiveTalkLogic.parse("not json"))
        assertNull(LiveTalkLogic.parse(""))
    }

    @Test
    fun stopFrameIsWhatTheComputerReads() {
        assertEquals("stop", org.json.JSONObject(LiveTalkLogic.STOP).getString("type"))
    }

    // --- What the call does after the live part ---

    @Test
    fun hangingUpEndsTheCall() {
        assertEquals(LiveOutcome.Ended(bye = false), LiveTalkLogic.outcome(LiveFinish.HungUp))
    }

    @Test
    fun aMicrophoneThatWontStartSaysSoAndGoesOnTurnByTurn() {
        // C4: e.g. a Bluetooth route that refuses 16 kHz VOICE_COMMUNICATION.
        val out = LiveTalkLogic.outcome(LiveFinish.AudioFailed(mic = true))
        assertEquals(LiveOutcome.Fallback(null, FallbackWhy.NO_MIC), out)
        assertEquals(LiveOutcome.Fallback(null, FallbackWhy.NO_SPEAKER), LiveTalkLogic.outcome(LiveFinish.AudioFailed(mic = false)))
    }

    @Test
    fun aRefusedKeyIsNotPaired() {
        assertEquals(LiveOutcome.Unpaired, LiveTalkLogic.outcome(LiveFinish.SocketFailed(401, wasReady = false)))
    }

    @Test
    fun aSocketThatFailsBeforeReadyFallsBack() {
        assertEquals(LiveOutcome.Fallback(null, FallbackWhy.NOT_REACHED), LiveTalkLogic.outcome(LiveFinish.SocketFailed(null, wasReady = false)))
        assertEquals(LiveOutcome.Fallback(null, FallbackWhy.NOT_REACHED), LiveTalkLogic.outcome(LiveFinish.SocketFailed(502, wasReady = false)))
        assertEquals(LiveOutcome.Fallback(null, FallbackWhy.NOT_REACHED), LiveTalkLogic.outcome(LiveFinish.SocketFailed(403, wasReady = false)))
    }

    @Test
    fun aSocketCutDuringTheTalkFallsBack() {
        assertEquals(LiveOutcome.Fallback(null, FallbackWhy.CUT), LiveTalkLogic.outcome(LiveFinish.SocketFailed(null, wasReady = true)))
    }

    @Test
    fun aComputerWithoutLiveTalkGoesStraightToTurns() {
        assertEquals(LiveOutcome.Fallback(null, FallbackWhy.NOT_OFFERED), LiveTalkLogic.outcome(LiveFinish.SocketFailed(404, wasReady = false)))
    }

    @Test
    fun anEndWithFallbackSaysTheNoteThenTurns() {
        val note = "Qwen Live dropped the connection. I'll carry on turn by turn."
        assertEquals(LiveOutcome.Fallback(note, FallbackWhy.SERVER), LiveTalkLogic.outcome(LiveFinish.ServerEnd("connection_lost", true, note)))
        // No note: the phone's own line is said instead.
        assertEquals(LiveOutcome.Fallback(null, FallbackWhy.SERVER), LiveTalkLogic.outcome(LiveFinish.ServerEnd("open_failed", true, null)))
    }

    @Test
    fun replacedJustEnds() {
        assertEquals(LiveOutcome.Ended(bye = false), LiveTalkLogic.outcome(LiveFinish.ServerEnd("replaced", false, null)))
        // Even if a fallback flag came with it: another talk took over.
        assertEquals(LiveOutcome.Ended(bye = false), LiveTalkLogic.outcome(LiveFinish.ServerEnd("replaced", true, null)))
    }

    @Test
    fun idleEndsWithGoodbye() {
        assertEquals(LiveOutcome.Ended(bye = true), LiveTalkLogic.outcome(LiveFinish.ServerEnd("idle", false, null)))
    }

    @Test
    fun anEndWithoutFallbackEnds() {
        assertEquals(LiveOutcome.Ended(bye = false), LiveTalkLogic.outcome(LiveFinish.ServerEnd("close_requested", false, null)))
        assertEquals(LiveOutcome.Ended(bye = false), LiveTalkLogic.outcome(LiveFinish.ServerEnd("settings_changed", false, "note")))
    }

    @Test fun mutedSendsSilenceOfTheSameLength() {
        val mic = byteArrayOf(1, 2, 3, 4, 5, 6)
        assertArrayEquals(byteArrayOf(0, 0, 0, 0), LiveTalkLogic.micFrame(mic, 4, muted = true))
        assertArrayEquals(byteArrayOf(1, 2, 3, 4), LiveTalkLogic.micFrame(mic, 4, muted = false))
    }

    @Test fun mutedLineWinsOverWorking() {
        assertEquals(R.string.talk_live_muted, LiveTalkLogic.line(muted = true, tasks = 1))
        assertEquals(R.string.talk_live_working, LiveTalkLogic.line(muted = false, tasks = 1))
        assertEquals(R.string.talk_live, LiveTalkLogic.line(muted = false, tasks = 0))
    }
}
