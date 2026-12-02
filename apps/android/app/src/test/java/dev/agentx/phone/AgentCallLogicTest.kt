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
    fun aHubOnTheHomeScreenIsFoundAmongTheAppsThatOpenIt() {
        // The POCO X3 of the 12-02 test: Chrome and the Hub's WebAPK open the Hub (#2713).
        val handlers = listOf("org.chromium.webapk.ad541c3d36ab1104b_v2", "com.android.chrome", "org.chromium.webapk.ad541c3d36ab1104b_v2")
        assertEquals(listOf("org.chromium.webapk.ad541c3d36ab1104b_v2"), AgentCallLogic.hubWebApks(handlers))
        assertEquals(emptyList<String>(), AgentCallLogic.hubWebApks(listOf("com.android.chrome", "dev.agentx.phone")))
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

    @Test
    fun anAnsweredCallGoesOnUntilTheComputerEndsIt() {
        assertTrue(AgentCallLogic.stillOn(null))
        assertTrue(AgentCallLogic.stillOn("ringing"))
        assertTrue(AgentCallLogic.stillOn("answered"))
        assertFalse(AgentCallLogic.stillOn("ended"))
        assertFalse(AgentCallLogic.stillOn("gone"))
    }

    // C2 of the #2713 review: a call that was answered, declined or missed
    // here is remembered, so a late Web Push or FCM copy never rings it again.
    @Test
    fun aLatePushOfAnAnsweredCallDoesNotRing() {
        val saved = AgentCallLogic.endedAdd(null, "call-aaaa1111")
        assertTrue("call-aaaa1111" in AgentCallLogic.endedList(saved))
    }

    @Test
    fun aLatePushOfADeclinedCallDoesNotRing() {
        val saved = AgentCallLogic.endedAdd("call-aaaa1111", "call-bbbb2222")
        assertEquals(listOf("call-aaaa1111", "call-bbbb2222"), AgentCallLogic.endedList(saved))
    }

    @Test
    fun aLatePushOfAMissedCallDoesNotRing() {
        val saved = AgentCallLogic.endedAdd("call-cccc3333,call-aaaa1111", "call-cccc3333")
        assertEquals(listOf("call-aaaa1111", "call-cccc3333"), AgentCallLogic.endedList(saved))
        assertFalse("call-dddd4444" in AgentCallLogic.endedList(saved))
    }

    @Test
    fun theEndedListKeepsTheNewestTwenty() {
        var saved: String? = null
        for (i in 1..25) saved = AgentCallLogic.endedAdd(saved, "call-%04d".format(i))
        val list = AgentCallLogic.endedList(saved)
        assertEquals(AgentCallLogic.ENDED_KEEP, list.size)
        assertEquals("call-0006", list.first())
        assertEquals("call-0025", list.last())
        assertEquals(emptyList<String>(), AgentCallLogic.endedList(""))
    }

    @Test
    fun theChatLinkOpensTheAgentsThreadWithTheCall() {
        assertEquals("https://mac.ts.net/app#chat=cabc12345&call=call-1a2b3c4d",
            AgentCallLogic.chatLink("https://mac.ts.net/", "cabc12345", "call-1a2b3c4d"))
        assertNull(AgentCallLogic.chatLink("https://mac.ts.net", "../x", "call-1a2b3c4d"))
        assertNull(AgentCallLogic.chatLink("https://mac.ts.net", "cabc12345", "call&x=1"))
    }
}
