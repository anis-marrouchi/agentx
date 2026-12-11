// --- What the Mac itself says about where the owner is (#3181) ---
//
// Turns the owner starts are already recorded (reach-attach.ts). This adds
// what leaves no turn: a live voice talk that is open, and the AgentX app
// in front on a computer someone is using. Read once a minute.

/** The names macOS gives AgentX's own apps (apps/desktop, apps/mac-voice). */
export const AGENTX_APPS = new Set(["AgentX", "AgentX Voice"])

/** Input older than this: nobody is at the computer, whatever is in front. */
export const ACTIVE_IDLE_SECONDS = 120

export async function noteMacPresence(deps: {
  touch: (surface: "voice" | "computer") => void
  talks?: () => string[]
  idleSeconds?: () => Promise<number | null>
  frontmostApp?: () => Promise<string | null>
}): Promise<void> {
  if (deps.talks?.().length) deps.touch("voice")
  if (!deps.idleSeconds || !deps.frontmostApp) return
  const idle = await deps.idleSeconds()
  if (idle === null || idle >= ACTIVE_IDLE_SECONDS) return
  const app = await deps.frontmostApp()
  if (app && AGENTX_APPS.has(app)) deps.touch("computer")
}
