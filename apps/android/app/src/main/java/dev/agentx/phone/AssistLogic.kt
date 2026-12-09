package dev.agentx.phone

// The parts of the assistant (#1848) that need no phone. Unit tested.

object AssistLogic {
    /** What the assistant does when the owner holds the power button. */
    enum class Start { NOT_PAIRED, OFF, NO_MIC, NO_AGENT, TALK }

    fun start(paired: Boolean, on: Boolean, mic: Boolean, agent: Boolean): Start = when {
        !paired -> Start.NOT_PAIRED
        !on -> Start.OFF
        !mic -> Start.NO_MIC
        !agent -> Start.NO_AGENT
        else -> Start.TALK
    }

    /** Whether Android's assistant setting names this app: the
     *  "voice_interaction_service" value is a flattened component,
     *  "<package>/<class>". */
    fun isOurs(flattened: String?, packageName: String): Boolean =
        flattened != null && flattened.substringBefore('/') == packageName
}
