// --- Proof schemas a plan step may ask for (#2150 PR B) ---
//
// A step that names one ({proof:"test-pass@1"}) is finished only by a typed
// proof that matches it. A step without one takes free-text evidence, as
// before. The list is code, not config, so no schema arrives unreviewed.

export interface ProofSchema {
  /** The proof it takes, in words, for the agent given the step. */
  describe: string
  /** Why `proof` does not match, naming the field; null: it matches. */
  check(proof: Record<string, unknown>): string | null
  /** The matching proof as the step's evidence, its link first. */
  evidence(proof: Record<string, unknown>): string
}

const COMMAND_MAX = 300
const PR_PATH = /\/pull\/\d+\/?$|\/-\/merge_requests\/\d+\/?$/

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "")

function prUrl(raw: unknown): URL | null {
  try {
    const u = new URL(str(raw))
    return /^https?:$/.test(u.protocol) && PR_PATH.test(u.pathname) ? u : null
  } catch {
    return null
  }
}

export const PROOF_SCHEMAS: Record<string, ProofSchema> = {
  "pr-merged@1": {
    describe: '{kind:"link", url:"<the merged pull or merge request>"}',
    check(p) {
      if (p.kind !== "link") return 'kind must be "link"'
      if (!prUrl(p.url)) return "url must be a GitHub /pull/<n> or GitLab /-/merge_requests/<n> link"
      return null
    },
    evidence: (p) => str(p.url),
  },
  "test-pass@1": {
    describe: '{kind:"test", passed:<1 or more>, failed:0, command:"<what was run>"}',
    check(p) {
      if (p.kind !== "test") return 'kind must be "test"'
      if (!Number.isInteger(p.passed) || (p.passed as number) < 1) return `passed must be a whole number, 1 or more, got ${JSON.stringify(p.passed) ?? "nothing"}`
      if (p.failed !== 0) return `failed must be 0, got ${JSON.stringify(p.failed) ?? "nothing"}`
      const command = str(p.command)
      if (!command) return "command must say what was run"
      if (command.length > COMMAND_MAX) return `command is longer than ${COMMAND_MAX} characters`
      return null
    },
    evidence: (p) => `test: ${str(p.command)} (${p.passed} passed, 0 failed)`,
  },
}

export function isProofSchema(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(PROOF_SCHEMAS, id)
}

/** The evidence a step with schema `id` is finished with, or why `proof`
 *  does not finish it. */
export function matchProof(id: string, proof: unknown): { evidence: string } | { error: string } {
  if (!isProofSchema(id)) return { error: `${id}: this node does not know that proof schema` }
  const schema = PROOF_SCHEMAS[id]
  if (!proof || typeof proof !== "object" || Array.isArray(proof)) return { error: `${id}: this step needs proof: ${schema.describe}` }
  const why = schema.check(proof as Record<string, unknown>)
  return why ? { error: `${id}: ${why}` } : { evidence: schema.evidence(proof as Record<string, unknown>) }
}
