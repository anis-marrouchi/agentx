import { existsSync, readFileSync, unlinkSync, writeFileSync } from "fs"
import { resolve } from "path"
import { readTemplate } from "@/workflows/templates"
import { parseYamlWorkflow } from "@/workflows/yaml"
import { workflowSchema } from "@/workflows/types"
import { MR_FLOW_WORKFLOW } from "./mr-ready-flow"

// --- Install the `mr-ready-flow` workflow (#3122 AC3) ---
//
// Written into the node's workflow folder at daemon start while
// channels.gitlab.readyFlow.reviewer is set, so it shows on the Workflows
// page with its runs. Like situation-learn, it is not the owner's to edit
// (its steps call built-ins only it may call): a file that differs from
// the shipped one is written again. To stop it, unset readyFlow.reviewer.

/** Returns true when the file was (re)written. Throws on a broken template. */
export function ensureMrReadyFlowWorkflow(dir: string): boolean {
  const id = MR_FLOW_WORKFLOW
  const text = readTemplate(id)
  const target = resolve(dir, `${id}.yaml`)
  const others = [`${id}.yml`, `${id}.json`].map((f) => resolve(dir, f)).filter((p) => existsSync(p))
  if (others.length === 0 && existsSync(target) && readFileSync(target, "utf-8") === text) return false
  // Checked before it is written: a broken template never lands.
  workflowSchema.parse(parseYamlWorkflow(text, { filePath: `${id}.yaml` }))
  for (const p of others) unlinkSync(p)
  writeFileSync(target, text)
  return true
}
