import { describe, it, expect, vi, afterEach } from "vitest"
import { EventEmitter } from "events"
import {
  buildStructuredSystemPrompt,
  isJsonOnlyInstruction,
  normalizeResponseFormat,
  resolveStructuredResponseFormat,
} from "../src/agents/structured-output"
import { buildAgentContext } from "../src/agents/context"
import { OpenAIProvider } from "../src/agent/providers/openai"
import { handleOpenAICompat, type OpenAICompatDeps } from "../src/daemon/openai-compat"
import { daemonConfigSchema } from "../src/daemon/config"
import { AgentRegistry } from "../src/agents/registry"

class FakeRes extends EventEmitter {
  status = 0
  body = ""
  writeHead(status: number) { this.status = status; return this }
  write(chunk: string) { this.body += chunk; return true }
  end(chunk?: string) { if (chunk) this.body += chunk; return this }
}

describe("structured-output detection and normalization", () => {
  it("normalizes shorthand, internal, and OpenAI wire response_format shapes", () => {
    expect(normalizeResponseFormat("json_object")).toEqual({ type: "json_object" })
    expect(normalizeResponseFormat("json")).toEqual({ type: "json_object" })
    expect(normalizeResponseFormat({ type: "json_object" })).toEqual({ type: "json_object" })
    expect(normalizeResponseFormat({ type: "text" })).toBeUndefined()
    expect(normalizeResponseFormat({
      type: "json_schema",
      json_schema: { name: "triage", schema: { type: "object" }, strict: true },
    })).toEqual({
      type: "json_schema",
      name: "triage",
      schema: { type: "object" },
      strict: true,
    })
  })

  it("detects explicit JSON-only system instructions without false-positiving on coding prompts", () => {
    expect(isJsonOnlyInstruction("Return exactly one JSON object with only the requested keys.")).toBe(true)
    expect(isJsonOnlyInstruction("Respond strictly in valid JSON.")).toBe(true)
    expect(isJsonOnlyInstruction("Output JSON only, no prose.")).toBe(true)
    expect(isJsonOnlyInstruction("You are a JSON-only classifier.")).toBe(true)

    expect(isJsonOnlyInstruction("You are Coder, Noqta's local coding agent.")).toBe(false)
    expect(isJsonOnlyInstruction("Fix the JSON parser bug in foo.ts and add unit tests.")).toBe(false)
    expect(isJsonOnlyInstruction("Return JSON from the /api/status endpoint when Accept is application/json.")).toBe(false)
  })

  it("resolves responseFormat with precedence task > agent > systemPrompt", () => {
    const schemaFmt = { type: "json_schema" as const, name: "x", schema: { type: "object" } }
    expect(resolveStructuredResponseFormat({
      taskResponseFormat: schemaFmt,
      agentResponseFormat: "json_object",
      agentSystemPrompt: "You are helpful.",
    })).toEqual(schemaFmt)

    expect(resolveStructuredResponseFormat({
      agentResponseFormat: "json_object",
      agentSystemPrompt: "You are helpful.",
    })).toEqual({ type: "json_object" })

    expect(resolveStructuredResponseFormat({
      agentSystemPrompt: "Return exactly one JSON object with only the requested keys.",
    })).toEqual({ type: "json_object" })

    expect(resolveStructuredResponseFormat({
      agentSystemPrompt: "You are Coder.",
    })).toBeUndefined()
  })

  it("builds a clean JSON-only system prompt without code-gen instructions", () => {
    const prompt = buildStructuredSystemPrompt("Return exactly one JSON object with only the requested keys.")
    expect(prompt).toContain("Return exactly one JSON object with only the requested keys.")
    expect(prompt).toContain("no surrounding prose")
    expect(prompt).not.toContain("create_files")
  })
})

describe("buildAgentContext with structuredOutput", () => {
  it("suppresses channel wrappers, [Rules], No source no number, and landscape", () => {
    const ctx = buildAgentContext({
      channel: "api",
      chatId: "bench-1",
      agentId: "deepseek-flash",
      agentName: "DeepSeek Flash",
      sender: "benchmark",
      landscape: "[Landscape]\nNode: local\n[Rules]\n- Only respond when mentioned",
      rulesBlock: "[Rules for this run]\n- Some rule",
      wikiContext: "[Wiki]\nSome article",
      structuredOutput: true,
      message: "Triage: Login returns 500.",
    })
    expect(ctx).toBe("")
    expect(ctx).not.toContain("No source, no number")
    expect(ctx).not.toContain("[Rules]")
    expect(ctx).not.toContain("[Landscape]")
    expect(ctx).not.toContain("Channel:")
  })
})

describe("OpenAIProvider response_format and tool omission", () => {
  const realFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it("sends response_format json_object and omits tools/tool_choice when tools are empty on DeepSeek", async () => {
    const captured: any[] = []
    globalThis.fetch = vi.fn(async (_url: any, init: any) => {
      captured.push(JSON.parse(init.body))
      return {
        ok: true,
        json: async () => ({
          id: "chatcmpl-1",
          model: "deepseek-flash",
          choices: [{ index: 0, message: { role: "assistant", content: '{"ok":true}' }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 4 },
        }),
      } as any
    }) as any

    const provider = new OpenAIProvider("test-key", "https://api.deepseek.com/v1", { thinking: false })
    const res = await provider.generateRaw(
      [{ role: "user", content: "Return ok as true." }],
      "Return exactly one JSON object with only the requested keys.",
      [],
      { model: "deepseek-flash", responseFormat: { type: "json_object" } },
    )

    expect(res.content).toEqual([{ type: "text", text: '{"ok":true}' }])
    expect(captured).toHaveLength(1)
    expect(captured[0].response_format).toEqual({ type: "json_object" })
    expect(captured[0].enable_thinking).toBe(false)
    expect(captured[0].tools).toBeUndefined()
    expect(captured[0].tool_choice).toBeUndefined()
  })

  it("adapts json_schema to json_object on DeepSeek and preserves json_schema on OpenAI", async () => {
    const captured: any[] = []
    globalThis.fetch = vi.fn(async (_url: any, init: any) => {
      captured.push(JSON.parse(init.body))
      return {
        ok: true,
        json: async () => ({
          id: "chatcmpl-2",
          model: "m",
          choices: [{ index: 0, message: { role: "assistant", content: '{"closed":2}' }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 4 },
        }),
      } as any
    }) as any

    const schemaFmt = { type: "json_schema" as const, name: "dedupe", schema: { type: "object", properties: { closed: { type: "number" } } } }

    const deepseek = new OpenAIProvider("test-key", "https://api.deepseek.com/v1", { thinking: false })
    await deepseek.generateRaw([{ role: "user", content: "count" }], "", [], { model: "deepseek-v4-pro", responseFormat: schemaFmt })
    expect(captured[0].response_format).toEqual({ type: "json_object" })
    expect(captured[0].messages[0].role).toBe("system")
    expect(captured[0].messages[0].content).toContain("JSON schema (dedupe)")

    const openai = new OpenAIProvider("test-key", "https://api.openai.com/v1")
    await openai.generateRaw([{ role: "user", content: "count" }], "", [], { model: "gpt-4o-mini", responseFormat: schemaFmt })
    expect(captured[1].response_format).toEqual({
      type: "json_schema",
      json_schema: { name: "dedupe", schema: schemaFmt.schema, strict: true },
    })
  })
})

describe("handleOpenAICompat structured passthrough", () => {
  it("forwards response_format and system messages for non-OpenCode callers", async () => {
    const execute = vi.fn(async () => ({ content: '{"closed":2}' }))
    const d: OpenAICompatDeps = { execute, agentIds: ["ds"], cancel: vi.fn(), log: () => {} }
    const res = new FakeRes()

    await handleOpenAICompat({ headers: {} } as any, res as any, "/v1/chat/completions", {
      model: "ds",
      stream: false,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: "Return exactly one JSON object with only the requested keys." },
        { role: "user", content: "Report closed count." },
      ],
    }, d)

    const task = execute.mock.calls[0][0] as any
    expect(task.responseFormat).toEqual({ type: "json_object" })
    expect(task.systemPromptAppend).toBe("Return exactly one JSON object with only the requested keys.")
    expect(res.status).toBe(200)
  })
})

describe("daemonConfigSchema rateLimit and responseFormat", () => {
  it("defaults session.rateLimit to 30/min and 300/hour and accepts per-agent overrides", () => {
    const cfg = daemonConfigSchema.parse({
      node: { id: "test", name: "Test" },
      agents: {
        bench: {
          name: "Bench",
          workspace: "/tmp/bench",
          tier: "orchestrator",
          provider: "deepseek",
          responseFormat: "json_object",
          rateLimit: { maxPerMinute: 60, maxPerHour: 600 },
        },
      },
    })
    expect(cfg.session.rateLimit).toEqual({ maxPerMinute: 30, maxPerHour: 300 })
    expect(cfg.agents.bench.responseFormat).toBe("json_object")
    expect(cfg.agents.bench.rateLimit).toEqual({ maxPerMinute: 60, maxPerHour: 600 })
  })

  it("prefers live config over boot-time state.def in resolveTaskResponseFormat after setConfig", () => {
    const bootCfg = daemonConfigSchema.parse({
      node: { id: "test", name: "Test" },
      agents: {
        bench: { name: "Bench", workspace: "/tmp/bench", tier: "orchestrator" },
      },
    })
    const nextCfg = daemonConfigSchema.parse({
      node: { id: "test", name: "Test" },
      agents: {
        bench: { name: "Bench", workspace: "/tmp/bench", tier: "orchestrator", responseFormat: "json_object" },
      },
    })
    const registry = Object.assign(Object.create(AgentRegistry.prototype), {
      config: bootCfg,
      agents: new Map([["bench", { id: "bench", def: { ...bootCfg.agents.bench }, activeTasks: 0 }]]),
      pendingTiers: new Map(),
      log: () => {},
    }) as any

    expect(registry.resolveTaskResponseFormat({ agentId: "bench", message: "hi" })).toBeUndefined()
    registry.setConfig(nextCfg)
    expect(registry.resolveTaskResponseFormat({ agentId: "bench", message: "hi" })).toEqual({ type: "json_object" })
  })
})
