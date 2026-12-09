// --- Built-in actions barrel ---
//
// Importing this module registers every shipped built-in into the
// process-global registry. The daemon imports it once at startup so
// callers (HTTP routes, CLI, workflows) can look actions up by name.
//
// To add a new built-in: define it in a sibling file, import here,
// pass it to registerBuiltin(). Keep the imports alphabetical for
// human review.

import { registerBuiltin, _resetBuiltinsForTesting as _registryReset } from "./registry"
import { agentCall } from "./agent"
import { channelAssign, channelCreateIssue, channelLabel, channelReply } from "./channel"
import { extractStructured } from "./extract"
import { fileReadLines, fileWriteJsonl } from "./file"
import { httpFetch, httpPost } from "./http"
import { meshDelegate } from "./mesh"
import { mrFlowClose, mrFlowHandoff } from "./mr-flow"
import { ragLexical } from "./rag"
import { signalResume } from "./signal"
import { traceFlow } from "./trace"
import { situationExpire, situationNote, situationPromises, situationTranscript } from "@/situations/closing-actions"
import { situationLearnCard, situationLearnDraft } from "@/situations/learn-actions"

/**
 * Register every shipped built-in. Idempotent — re-registering the
 * same name overwrites with the latest handler (registerBuiltin's
 * own contract), so calling this multiple times is safe and matches
 * the in-memory registry's current state.
 */
export function registerAllBuiltins(): void {
  registerBuiltin(agentCall)
  registerBuiltin(channelAssign)
  registerBuiltin(channelCreateIssue)
  registerBuiltin(channelLabel)
  registerBuiltin(channelReply)
  registerBuiltin(extractStructured)
  registerBuiltin(fileReadLines)
  registerBuiltin(fileWriteJsonl)
  registerBuiltin(httpFetch)
  registerBuiltin(httpPost)
  registerBuiltin(meshDelegate)
  registerBuiltin(mrFlowClose)
  registerBuiltin(mrFlowHandoff)
  registerBuiltin(ragLexical)
  registerBuiltin(signalResume)
  registerBuiltin(situationExpire)
  registerBuiltin(situationLearnDraft)
  registerBuiltin(situationLearnCard)
  registerBuiltin(situationPromises)
  registerBuiltin(situationTranscript)
  registerBuiltin(situationNote)
  registerBuiltin(traceFlow)
}

/** Test-only — clears the registry. Re-call registerAllBuiltins to repopulate. */
export function _resetBuiltinsForTesting(): void {
  _registryReset()
}

export { getBuiltin, listBuiltins, runBuiltin } from "./registry"
export type { BuiltinAction, BuiltinActionMetadata } from "./types"
