package dev.agentx.phone

import dev.agentx.phone.AssistLogic.Start
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AssistLogicTest {
    @Test fun talksOnlyWhenEverythingIsSet() {
        assertEquals(Start.TALK, AssistLogic.start(paired = true, on = true, mic = true, agent = true))
    }

    @Test fun offOnAFreshInstall() {
        assertEquals(Start.OFF, AssistLogic.start(paired = true, on = false, mic = true, agent = true))
    }

    @Test fun pairingComesFirst() {
        assertEquals(Start.NOT_PAIRED, AssistLogic.start(paired = false, on = false, mic = false, agent = false))
    }

    @Test fun microphoneBeforeAgent() {
        assertEquals(Start.NO_MIC, AssistLogic.start(paired = true, on = true, mic = false, agent = false))
        assertEquals(Start.NO_AGENT, AssistLogic.start(paired = true, on = true, mic = true, agent = false))
    }

    @Test fun readsAndroidsAssistantSetting() {
        assertTrue(AssistLogic.isOurs("dev.agentx.phone/dev.agentx.phone.AssistService", "dev.agentx.phone"))
        assertTrue(AssistLogic.isOurs("dev.agentx.phone/.AssistService", "dev.agentx.phone"))
        assertFalse(AssistLogic.isOurs("com.google.android.googlequicksearchbox/com.google.android.voiceinteraction.GsaVoiceInteractionService", "dev.agentx.phone"))
        assertFalse(AssistLogic.isOurs("dev.agentx.phone.debug/.AssistService", "dev.agentx.phone"))
        assertFalse(AssistLogic.isOurs(null, "dev.agentx.phone"))
        assertFalse(AssistLogic.isOurs("", "dev.agentx.phone"))
    }
}
