package dev.agentx.phone

import android.app.NotificationManager
import android.media.AudioManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AgentCallLogicTest {
    @Test
    fun callIdComesFromChromesTag() {
        assertEquals("1a2b3c4d", AgentCallLogic.callIdFromTag("p#https://mac.tail.ts.net#1call-1a2b3c4d"))
        assertEquals("1a2b3c4d", AgentCallLogic.callIdFromTag("call-1a2b3c4d"))
        assertNull(AgentCallLogic.callIdFromTag("p#https://mac.tail.ts.net#1alert-42"))
        assertNull(AgentCallLogic.callIdFromTag("call-abc"))
        assertNull(AgentCallLogic.callIdFromTag("call-1a2b3c4d#more"))
        assertNull(AgentCallLogic.callIdFromTag(null))
    }

    @Test
    fun callIdKeepsTheComputersCallPrefix() {
        // The computer's ids are "call-<8 hex>" and the push tag is "call-<id>" (#2727).
        assertEquals("call-1a2b3c4d", AgentCallLogic.callIdFromTag("call-call-1a2b3c4d"))
        assertEquals("call-1a2b3c4d", AgentCallLogic.callIdFromTag("p#https://mac.tail.ts.net#1call-call-1a2b3c4d"))
        assertEquals("call-1a2b3c4d", AgentCallLogic.callIdFromTag("p#https://call-box.ts.net#1call-call-1a2b3c4d"))
    }

    @Test
    fun onlyThePushWithAnswerRings() {
        assertTrue(AgentCallLogic.isRinging(listOf("Answer", "Decline")))
        assertFalse(AgentCallLogic.isRinging(emptyList()))
        assertFalse(AgentCallLogic.isRinging(listOf("Open")))
    }

    @Test
    fun nameAndReasonComeFromThePush() {
        assertEquals("Hakim", AgentCallLogic.agentName("Hakim is calling"))
        assertEquals("Dev Session", AgentCallLogic.agentName(" Dev Session is calling "))
        assertEquals("Some title", AgentCallLogic.agentName("Some title"))
        assertEquals("AgentX", AgentCallLogic.agentName(null))
        assertEquals("The deploy failed", AgentCallLogic.reason("The deploy failed\nAnswer on your phone within 45 s."))
        assertEquals("", AgentCallLogic.reason(null))
    }

    @Test
    fun urgentRingsThroughSilentAndDoNotDisturb() {
        val dnd = NotificationManager.INTERRUPTION_FILTER_PRIORITY
        val all = NotificationManager.INTERRUPTION_FILTER_ALL
        assertEquals(AgentCallLogic.Ring.SOUND, AgentCallLogic.ring(true, AudioManager.RINGER_MODE_SILENT, dnd))
        assertEquals(AgentCallLogic.Ring.SOUND, AgentCallLogic.ring(true, AudioManager.RINGER_MODE_NORMAL, all))
    }

    @Test
    fun normalFollowsSilentAndDoNotDisturb() {
        val all = NotificationManager.INTERRUPTION_FILTER_ALL
        assertEquals(AgentCallLogic.Ring.SOUND, AgentCallLogic.ring(false, AudioManager.RINGER_MODE_NORMAL, all))
        assertEquals(AgentCallLogic.Ring.SOUND, AgentCallLogic.ring(false, AudioManager.RINGER_MODE_NORMAL, NotificationManager.INTERRUPTION_FILTER_UNKNOWN))
        assertEquals(AgentCallLogic.Ring.VIBRATE, AgentCallLogic.ring(false, AudioManager.RINGER_MODE_VIBRATE, all))
        assertEquals(AgentCallLogic.Ring.QUIET, AgentCallLogic.ring(false, AudioManager.RINGER_MODE_SILENT, all))
        assertEquals(AgentCallLogic.Ring.QUIET, AgentCallLogic.ring(false, AudioManager.RINGER_MODE_NORMAL, NotificationManager.INTERRUPTION_FILTER_PRIORITY))
        assertEquals(AgentCallLogic.Ring.QUIET, AgentCallLogic.ring(false, AudioManager.RINGER_MODE_NORMAL, NotificationManager.INTERRUPTION_FILTER_NONE))
    }

    @Test
    fun ringsUntilTheComputerSaysOtherwise() {
        assertTrue(AgentCallLogic.stillRinging("ringing"))
        assertTrue(AgentCallLogic.stillRinging(null))
        assertFalse(AgentCallLogic.stillRinging("answered"))
        assertFalse(AgentCallLogic.stillRinging("missed"))
        assertFalse(AgentCallLogic.stillRinging("gone"))
    }
}
