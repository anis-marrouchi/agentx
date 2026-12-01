import type { ResponseFormat } from "@/agent/providers/types"

// --- Structured / JSON-only task detection & prompt shaping ---
//
// When a caller or agent asks for strict JSON output (either via an explicit
// `responseFormat` setting / request parameter or a JSON-only system prompt),
// AgentX suppresses conversational wrappers, sourcing rules (`No source, no
// number`), world-model landscape, code-generation prompts, and tool schemas
// so OpenAI-compatible/DeepSeek providers return a single raw JSON value.

const JSON_ONLY_PATTERNS: RegExp[] = [
  /\b(?:return|respond|reply|output|answer)\b[^.\n]{0,40}\b(?:only|strictly|exclusively|exactly)\b[^.\n]{0,40}\bjson\b/i,
  /\b(?:return|respond|reply|output|answer)\b[^.\n]{0,40}\bjson\b[^.\n]{0,30}\b(?:only|exclusively|without\s+(?:any\s+)?(?:prose|markdown|explanation|text|commentary))\b/i,
  /\b(?:return|respond|reply|output|answer)\s+(?:with\s+)?(?:a\s+|one\s+|single\s+|valid\s+|raw\s+)*json\s+object\b[^.\n]{0,40}\b(?:only|no\s+(?:prose|markdown|explanation|extra))\b/i,
  /\bjson[- ]only\b/i,
]

/**
 * Normalize an explicit response format from config or an HTTP request body
 * (supports `"json_object"`, `"json"`, internal `ResponseFormat`, and the
 * OpenAI wire `{ type: "json_schema", json_schema: { name, schema, strict } }`).
 */
export function normalizeResponseFormat(raw: unknown): ResponseFormat | undefined {
  if (!raw) return undefined
  if (raw === "json_object" || raw === "json") {
    return { type: "json_object" }
  }
  if (typeof raw !== "object" || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  if (obj.type === "json_object") {
    return { type: "json_object" }
  }
  if (obj.type === "json_schema") {
    const nested = obj.json_schema && typeof obj.json_schema === "object" && !Array.isArray(obj.json_schema)
      ? (obj.json_schema as Record<string, unknown>)
      : obj
    const name = typeof nested.name === "string" && nested.name.trim() ? nested.name.trim() : undefined
    const schema = nested.schema && typeof nested.schema === "object" && !Array.isArray(nested.schema)
      ? (nested.schema as Record<string, unknown>)
      : undefined
    if (!name || !schema) return undefined
    const strict = typeof nested.strict === "boolean" ? nested.strict : undefined
    return strict === undefined
      ? { type: "json_schema", name, schema }
      : { type: "json_schema", name, schema, strict }
  }
  return undefined
}

/**
 * True when a system instruction explicitly requires JSON-only output.
 * Scoped to system prompts (not arbitrary user messages) to avoid false
 * positives on coding tasks that happen to discuss JSON.
 */
export function isJsonOnlyInstruction(text?: string | null): boolean {
  if (!text || !text.trim()) return false
  return JSON_ONLY_PATTERNS.some((re) => re.test(text))
}

/**
 * Resolve the effective structured `ResponseFormat` for a task, if any.
 * Precedence: per-task explicit format > per-agent config > JSON-only system prompt.
 */
export function resolveStructuredResponseFormat(opts: {
  taskResponseFormat?: unknown
  agentResponseFormat?: unknown
  agentSystemPrompt?: string
  taskSystemPromptAppend?: string
}): ResponseFormat | undefined {
  const fromTask = normalizeResponseFormat(opts.taskResponseFormat)
  if (fromTask) return fromTask

  const fromAgent = normalizeResponseFormat(opts.agentResponseFormat)
  if (fromAgent) return fromAgent

  if (isJsonOnlyInstruction(opts.agentSystemPrompt) || isJsonOnlyInstruction(opts.taskSystemPromptAppend)) {
    return { type: "json_object" }
  }

  return undefined
}

const STRICT_JSON_GUARD =
  "Output raw JSON only with no surrounding prose, explanations, or markdown code fences."

/**
 * Build a minimal system prompt for structured/JSON-only orchestrator tasks,
 * replacing the default code-generation prompt (`create_files`, tech stack, etc.).
 */
export function buildStructuredSystemPrompt(systemPrompt?: string): string {
  const base = systemPrompt?.trim()
  if (!base) {
    return `Return exactly one valid JSON object. ${STRICT_JSON_GUARD}`
  }
  if (/no surrounding prose|no prose|markdown code fences/i.test(base) && /\bjson\b/i.test(base)) {
    return base
  }
  return `${base}\n\n${STRICT_JSON_GUARD}`
}
