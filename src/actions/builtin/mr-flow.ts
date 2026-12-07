import { z } from "zod"
import type { BuiltinAction } from "./types"

/** The bundled workflow these steps belong to (src/channels/mr-ready-flow.ts starts its runs). */
export const MR_FLOW_WORKFLOW = "mr-ready-flow"

/** The part of channels.gitlab.readyFlow these steps read. Kept here so a
 *  procedure never imports the channel layer (docs/architecture/three-tier.md). */
export interface MrFlowPeople {
  reviewer?: string
  deployer?: string
}

// --- The steps of the `mr-ready-flow` workflow (#3122 AC3) ---
//
//   mr.flow.handoff  stage review: hand the MR to readyFlow.reviewer and
//                    open the reviewer's item (owed to the owner, homed on
//                    the MR). stage deploy: hand it to readyFlow.deployer.
//   mr.flow.close    close the reviewer's item with the live note as proof.
//
// Who gets the MR comes from channels.gitlab.readyFlow, read at each step,
// never from the workflow file. Only steps of mr-ready-flow may call them.

export interface MrFlowActionDeps {
  config: () => MrFlowPeople | undefined
  /** Start a hand-off to `agentId` about `home` (the MR's URL or ref). */
  handOff(agentId: string, message: string, home: string): void
  /** Make the reviewer's open item; returns its id. */
  openItem?(agentId: string, text: string, home: string): string | undefined
  /** Close an open item with its proof. */
  closeItem?(id: string, evidence: string): void
  log(msg: string): void
}

let deps: MrFlowActionDeps | null = null

/** Attach the hand-off and item calls (daemon start). Null detaches. */
export function setMrFlowActionDeps(d: MrFlowActionDeps | null): void {
  deps = d
}

const handoffInput = z.object({
  stage: z.enum(["review", "deploy"]),
  mr: z.string().min(1),
  url: z.string().default(""),
  title: z.string().default(""),
  /** deploy: who passed it, and the PASS note. */
  by: z.string().default(""),
  proof: z.string().default(""),
})
type HandoffInput = z.infer<typeof handoffInput>

const handoffOutput = z.object({
  agent: z.string(),
  itemId: z.string(),
  sent: z.boolean(),
  why: z.string().optional(),
})
type HandoffOutput = z.infer<typeof handoffOutput>

export const mrFlowHandoff: BuiltinAction<HandoffInput, HandoffOutput> = {
  name: "mr.flow.handoff",
  description: "Hand a merge request to channels.gitlab.readyFlow.reviewer (stage review, with an open item until it is live) or to readyFlow.deployer (stage deploy, after the PASS).",
  inputSchema: handoffInput,
  outputSchema: handoffOutput,
  onlyIn: [MR_FLOW_WORKFLOW],
  handler: async (input) => {
    if (!deps) throw new Error("the GitLab ready flow is not available on this node")
    const c = deps.config() ?? {}
    const home = input.url || input.mr
    const title = input.title ? ` ("${input.title}")` : ""
    if (input.stage === "review") {
      if (!c.reviewer) throw new Error("channels.gitlab.readyFlow.reviewer is not set")
      let itemId = ""
      try {
        itemId = deps.openItem?.(c.reviewer, `Review MR ${input.mr}${title} and see it through to live (open until a live sha is posted on it)`, home) ?? ""
      } catch (e: any) {
        // The hand-off still goes: an item that failed must not stall the review.
        deps.log(`[mr-flow] ${input.mr}: could not open the reviewer's item: ${e?.message ?? e}`)
      }
      deps.handOff(c.reviewer, `MR ${home}${title} was marked Ready for review. Review it against its issue's acceptance criteria. ` +
        `Post your verdict as a note on the MR: the word PASS when it passes (a PASS hands it to ${c.deployer ?? "nobody yet: no deployer is configured"} to merge and deploy), or CHANGES NEEDED with what must change. ` +
        `It stays on your open list until a note on it says it is live with the commit sha.`, home)
      return { agent: c.reviewer, itemId, sent: true }
    }
    if (!c.deployer) return { agent: "", itemId: "", sent: false, why: "no deployer is configured (channels.gitlab.readyFlow.deployer)" }
    deps.handOff(c.deployer, `MR ${home}${title} got a PASS from ${input.by || "the reviewer"}${input.proof ? ` (${input.proof})` : ""}. Merge it and deploy it. ` +
      `When it is live, post a note on the MR that says "live" with the commit sha that is live: that closes it on ${c.reviewer ?? "the reviewer"}'s list.`, home)
    return { agent: c.deployer, itemId: "", sent: true }
  },
}

const closeInput = z.object({
  itemId: z.string().default(""),
  proof: z.string().min(1),
})
type CloseInput = z.infer<typeof closeInput>

const closeOutput = z.object({ closed: z.boolean() })
type CloseOutput = z.infer<typeof closeOutput>

export const mrFlowClose: BuiltinAction<CloseInput, CloseOutput> = {
  name: "mr.flow.close",
  description: "Close the reviewer's open item of a merge request in the ready flow, with the live (or closed) note as its proof.",
  inputSchema: closeInput,
  outputSchema: closeOutput,
  onlyIn: [MR_FLOW_WORKFLOW],
  handler: async (input) => {
    if (!deps) throw new Error("the GitLab ready flow is not available on this node")
    if (!input.itemId || !deps.closeItem) return { closed: false }
    deps.closeItem(input.itemId, input.proof)
    return { closed: true }
  },
}
