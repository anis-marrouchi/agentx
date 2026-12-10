// --- A demo daemon and the owner's shared alert state (#3171) ---
//
// `agentx demo` runs made-up machines on the same computer as the real
// daemon, so they share ~/.agentx: the held-notice queue and the call hold.
// A demo daemon must not send to the owner, queue for them, empty the real
// queue, or write the call hold (it is never in a call, so writing it would
// clear the real daemon's hold in the middle of the owner's call).

/** True in a daemon started by `agentx demo`. */
export function isDemoDaemon(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!env.AGENTX_DEMO_SCRIPT
}
