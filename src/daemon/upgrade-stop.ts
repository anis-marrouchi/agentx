import { RUNNER_STOP_SIGNALS } from "./upgrade"

// What a stop signal does to the upgrade runner, by the stage it reached
// (#2704). Before #2704 every stop wrote the same "may be down" line, and a
// kill after step 2 left the settings files on the new release with nothing
// saying so: the next launchd start would boot a release nobody checked.

/**
 * - before-switch: nothing on disk changed yet.
 * - switched: settings files point to the new release, no job reloaded yet.
 *   Safe to put the backups back: nothing runs from the new files.
 * - restarting: the daemon reload began. The daemon may already run the new
 *   release, so the files are left as they are and the reason names them.
 * - upgraded: the new daemon answers /health. The files stay on the new
 *   release; what is left (other jobs, peer and Hub checks, prune, desktop
 *   app) did not finish.
 * - rolling-back: the backups were put back; the old daemon is reloading.
 */
export type RunnerStage = "before-switch" | "switched" | "restarting" | "upgraded" | "rolling-back"

export interface RunnerStopState {
  stage: RunnerStage
  /** launchd label of the daemon job, for the reason. */
  label?: string
  oldDir?: string
  newDir?: string
  /** Version the new daemon answered with (stage upgraded). */
  version?: string
  /** Where the backups of the settings files are. */
  backupDir?: string
  /** Puts the backups back over the settings files (stage switched). */
  restore?: () => void
}

/** The RESULT reason for a stop at this stage. At stage "switched" it puts
 *  the backups back first (synchronous file copies, safe in a handler). */
export function stopRunner(sig: string, s: RunnerStopState): string {
  const daemon = `the daemon (${s.label ?? "?"})`
  const back = s.backupDir ? ` Backups: ${s.backupDir}.` : ""
  switch (s.stage) {
    case "before-switch":
      return `runner got ${sig} before the switch; nothing changed, ${daemon} still runs ${s.oldDir ?? "the old release"}`
    case "switched":
      try {
        if (!s.restore) throw new Error("no restore step")
        s.restore()
        return `runner got ${sig} after the settings files were switched, before any restart; files restored to ${s.oldDir ?? "the old release"}, ${daemon} was not restarted`
      } catch (e) {
        return `runner got ${sig} after the settings files were switched; restoring them FAILED (${e instanceof Error ? e.message : String(e)}), they still point to ${s.newDir ?? "the new release"} and the next launchd start boots it.${back}`
      }
    case "restarting":
      return `runner got ${sig} while ${daemon} was restarting; settings files point to ${s.newDir ?? "the new release"}, ${daemon} may be down, check it first.${back}`
    case "upgraded":
      return `runner got ${sig} after the upgrade; ${daemon} answers ${s.version ?? "the new version"} on ${s.newDir ?? "the new release"}, settings files stay on it; the other jobs, peer and Hub checks, release prune or desktop app did not finish`
    case "rolling-back":
      return `runner got ${sig} during the roll-back; settings files restored to ${s.oldDir ?? "the old release"}, ${daemon} may be down, check it first`
  }
}

/** Each stop signal writes RESULT killed with the stage's reason, then exits 1. */
export function installRunnerStopHandlers(
  state: RunnerStopState,
  finish: (result: "killed", reason: string) => unknown,
  proc: Pick<NodeJS.Process, "once" | "exit"> = process,
): void {
  for (const sig of RUNNER_STOP_SIGNALS) {
    proc.once(sig, () => {
      finish("killed", stopRunner(sig, state))
      proc.exit(1)
    })
  }
}
