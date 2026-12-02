// Per-turn blocks sent once per native session (#2891 part 2).
//
// The landscape, the agent-memory facts, the cross-chat summary and the
// [Job state] rule were put in front of every turn, resumed or not. A
// resumed session already holds the copy an earlier turn sent, so the same
// text again only adds tokens. Each block's hash is kept on the session
// (Session.blockHashes, like rulesHash for the Rules Registry block, #809):
// a resumed turn sends a block only when its text changed. A fresh session
// gets every block, and clearing the native session clears the hashes.

import { createHash } from "node:crypto"

/** The blocks checked, by name. */
export type TurnBlockName = "landscape" | "memory" | "cross-chat" | "job-state"

export type TurnBlocks = Partial<Record<TurnBlockName, string | undefined>>

export function turnBlockHash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16)
}

/** What this turn sends, and the hashes to keep once the turn went through.
 *  `fresh`: no native session to resume, so every block goes and the old
 *  hashes are dropped. A block absent this turn keeps its old hash: the
 *  session still holds the copy it got. */
export function changedTurnBlocks(
  prev: Record<string, string> | undefined,
  blocks: TurnBlocks,
  fresh: boolean,
): { send: TurnBlocks; skipped: TurnBlockName[]; hashes: Record<string, string> } {
  const send: TurnBlocks = {}
  const skipped: TurnBlockName[] = []
  const hashes: Record<string, string> = fresh ? {} : { ...(prev ?? {}) }
  for (const [name, text] of Object.entries(blocks) as [TurnBlockName, string | undefined][]) {
    if (!text) continue
    const hash = turnBlockHash(text)
    if (!fresh && prev?.[name] === hash) {
      skipped.push(name)
      continue
    }
    send[name] = text
    hashes[name] = hash
  }
  return { send, skipped, hashes }
}
