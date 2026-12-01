import type { AgentProvider, GenerationMessage, GenerationResult, OutputType, ResponseFormat, StreamEvent } from "./providers/types"
import { agentConfigSchema, type AgentConfig } from "./providers/types"
import { buildStructuredSystemPrompt } from "@/agents/structured-output"
import { createProvider, type ProviderName } from "./providers"
import { loadAuthConfig } from "@/utils/auth-store"
import { ensureCredentials } from "@/utils/auth-store"
import { detectTechStack, formatTechStack, type TechStack } from "./context/tech-stack"
import { detectSchemas, formatSchemas, type ProjectSchemas } from "./context/schema"
import { gatherContext7Docs } from "./context/context7"
import { loadLocalSkills, matchSkillsToTask } from "./skills/loader"
import { resolveOutputType } from "./outputs/types"
import { writeGeneratedFiles, resolveOutputDir, type WriteOptions, type WriteResult } from "./outputs/handlers"
import { logger } from "@/utils/logger"
import { globalHooks } from "@/hooks"
import { globalTracker } from "@/observability"
import { debug } from "@/observability"
import { MemoryHierarchy, ContextBuilder, loadProjectInstructions } from "@/memory"
import type { Skill } from "./skills/types"
import { runAgenticLoop, supportsAgenticLoop, type AgenticProgressEvent } from "./orchestrator"
import { startMcpPool, type McpPool, type McpPoolOptions, type McpServerMap } from "./mcp-client"
import { AsyncQueue } from "@/utils/async-queue"

// --- Agent Orchestrator: the brain that coordinates everything ---

export interface AgentContext {
  techStack: TechStack
  schemas: ProjectSchemas
  skills: Skill[]
  docs: string
  config: AgentConfig
  memoryContext: string
  projectInstructions: string
}

export interface GenerateOptions {
  task: string
  outputType?: OutputType
  outputDir?: string
  overwrite?: boolean
  dryRun?: boolean
  provider?: ProviderName
  model?: string
  apiKey?: string
  cwd: string
  context7?: boolean
  interactive?: boolean
  skills?: string[] // Additional skill packages to load
  maxSteps?: number // Max agentic loop iterations (default 20 for agentic, 5 for legacy)
  sessionMessages?: GenerationMessage[] // Multi-turn context from REPL sessions
  heal?: boolean // undefined = auto (heal if files written), false = skip
  healConfig?: {
    testCommand?: string
    buildCommand?: string
    lintCommand?: string
    maxAttempts?: number
  }
  /** Enables the acme workspace tool catalog (list_projects, create_task,
   *  …) in the agentic loop and threads the user_id through to the
   *  executor. Without this set, the acme-tools are absent from the
   *  agent's tool list — keeps non-acme agents clean. The bearer is
   *  read from env at dispatch time and NEVER enters the prompt. */
  acmeContext?: import("./tools/acme").AcmeToolContext
  /** Provider-level options forwarded to `createProvider`. Today only
   *  `thinking` (for DeepSeek thinking-mode). Wired from
   *  `providers.<name>.thinking` in agentx.json by the daemon's
   *  orchestrator-tier dispatch path. */
  providerOpts?: { thinking?: boolean }
  /** Operator-cancel signal. When the daemon's task-cancel API fires
   *  the AbortController, runAgenticLoop forwards this into the
   *  provider's fetch() so the in-flight HTTP call is actually
   *  closed. Without this, /api/tasks/:id/cancel for orchestrator-
   *  tier agents only marks the task `cancelled` in the registry
   *  while the underlying DeepSeek request keeps running (seen in
   *  production: 100+ minute hangs). */
  abortSignal?: AbortSignal
  /** External MCP servers to boot for this generation. Each entry is
   *  spawned as a stdio child, its tools listed via tools/list, and
   *  exposed to the agentic loop as `mcp__<server>__<tool>`. Wired
   *  from `effectiveMcpConfig(agent)` by the orchestrator tier in
   *  src/agents/runtime.ts — CLI-backed tiers (claude-code, codex-cli)
   *  load their own `.mcp.json` natively and ignore this. */
  mcpServers?: McpServerMap
  /** Asked before each MCP tool call; a string refuses it with that
   *  reason. The runtime wires the write-tool card here (#1736). */
  beforeMcpCall?: McpPoolOptions["beforeCall"]
  /** Added to the end of the system prompt: the daemon's per-turn text
   *  (the PR/MR marker, a task worktree), as the CLI tiers get it with
   *  `--append-system-prompt`. */
  systemPromptAppend?: string
  /** Structured output constraint for JSON-only tasks. Replaces the default
   *  code-generation system prompt and disables file tools so the provider
   *  returns raw JSON via `response_format`. */
  responseFormat?: ResponseFormat
}

/** The system prompt with the caller's `systemPromptAppend`, if any. */
export function withSystemPromptAppend(systemPrompt: string, append?: string): string {
  return append && append.trim() ? `${systemPrompt}\n\n${append.trim()}` : systemPrompt
}

export interface GenerateResult {
  files: WriteResult
  content: string
  outputType: OutputType
  followUp?: string
  tokensUsed?: number
  /** Split tokens when the provider supplies them (Claude raw mode does;
   *  CLI mode and legacy fallbacks may not). Callers that bill by
   *  direction should prefer these over a 30/70 estimate of tokensUsed. */
  inputTokens?: number
  outputTokens?: number
  healResult?: import("@/runtime/heal").HealResult
}

export async function createAgentContext(
  cwd: string,
  task: string,
  config?: Partial<AgentConfig>
): Promise<AgentContext> {
  const agentConfig = agentConfigSchema.parse(config || {})

  // Load memory hierarchy
  const memory = new MemoryHierarchy(cwd)
  await memory.load()

  // Gather all context in parallel
  const [techStack, schemas, skills] = await Promise.all([
    detectTechStack(cwd),
    detectSchemas(cwd),
    loadLocalSkills(cwd),
  ])

  // Context7 docs (optional, can fail gracefully)
  let docs = ""
  if (agentConfig.context7.enabled) {
    try {
      docs = await gatherContext7Docs(techStack, task, agentConfig.context7.apiKey)
    } catch {
      // Context7 is optional, don't fail the whole flow
    }
  }

  // Build memory context from both user and project levels
  const memoryContext = memory.buildMemoryContext(task)

  // Load project instructions (SHADXN.md or CLAUDE.md) with @-import resolution
  const projectInstructions = loadProjectInstructions(cwd)

  debug.context("memory", memoryContext ? "loaded" : "empty")
  debug.context("instructions", projectInstructions ? "loaded from project" : "none")

  return {
    techStack,
    schemas,
    skills,
    docs,
    config: agentConfig,
    memoryContext,
    projectInstructions,
  }
}

export async function generate(options: GenerateOptions): Promise<GenerateResult> {
  const {
    task,
    cwd,
    overwrite = false,
    dryRun = false,
    provider: providerName = "claude-code",
    model,
    apiKey,
    context7 = true,
    interactive = true,
  } = options

  // 0. pre:prompt hook — can modify or block the task prompt
  let effectiveTask = task
  if (globalHooks.has("pre:prompt")) {
    const promptResult = await globalHooks.execute("pre:prompt", {
      event: "pre:prompt",
      task,
      cwd,
    })
    if (promptResult.blocked) {
      throw new Error(promptResult.message || "Blocked by pre:prompt hook")
    }
    if (promptResult.modified?.task) {
      effectiveTask = String(promptResult.modified.task)
    }
  }

  // 0b. pre:generate hook — can block the entire generation
  if (globalHooks.has("pre:generate")) {
    const genResult = await globalHooks.execute("pre:generate", {
      event: "pre:generate",
      task: effectiveTask,
      cwd,
    })
    if (genResult.blocked) {
      throw new Error(genResult.message || "Blocked by pre:generate hook")
    }
  }

  const isStructured = Boolean(options.responseFormat)

  // 1-4. Gather context & build system prompt.
  // Structured JSON-only tasks skip code-gen project scanning, skill matching,
  // and the `create_files` code-generation system prompt so the provider only
  // sees the caller's instruction + strict JSON constraint.
  let context: AgentContext | undefined
  let outputType: OutputType
  let systemPrompt: string
  if (isStructured) {
    outputType = options.outputType || "auto"
    systemPrompt = buildStructuredSystemPrompt(options.systemPromptAppend)
  } else {
    logger.info("Analyzing project...")
    context = await createAgentContext(cwd, effectiveTask, {
      provider: providerName,
      context7: { enabled: context7, apiKey },
    })

    // 2. Resolve output type
    outputType = resolveOutputType(options.outputType, effectiveTask)
    logger.info(`Output type: ${outputType}`)

    // 3. Match relevant skills
    const matchedSkills = matchSkillsToTask(context.skills, effectiveTask, outputType)
    if (matchedSkills.length) {
      logger.info(
        `Loaded ${matchedSkills.length} relevant skill(s): ${matchedSkills.map((m) => m.skill.frontmatter.name).join(", ")}`
      )
    }

    // 4. Build system prompt
    systemPrompt = withSystemPromptAppend(buildSystemPrompt(context, outputType, matchedSkills.map((m) => m.skill)), options.systemPromptAppend)
  }

  // 5. Ensure credentials exist (auto-prompt if missing)
  const effectiveApiKey = apiKey
    || (providerName === "deepseek" ? process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY : undefined)
    || (providerName === "openai" ? process.env.OPENAI_API_KEY : undefined)
  const hasCredentials = await ensureCredentials(effectiveApiKey)
  if (!hasCredentials) {
    throw new Error("No credentials configured. Run `agentx model` to set up.")
  }

  // 6. Create provider
  const provider = createProvider(providerName, apiKey, options.providerOpts || {})
  const resolvedModel = model || loadAuthConfig()?.model

  // Build initial messages (without system — orchestrator handles it)
  const sessionMessages: GenerationMessage[] = [
    ...(options.sessionMessages || []),
    { role: "user", content: effectiveTask },
  ]

  logger.info("Generating...")

  // Determine if we should use the agentic loop
  const useAgentic = supportsAgenticLoop(provider)
  const maxSteps = isStructured ? 1 : (options.maxSteps ?? (useAgentic ? 20 : 5))
  const enabledTools = isStructured
    ? []
    : context!.config.agentic.enabledTools.filter(
        (t) => !context!.config.agentic.disabledTools.includes(t)
      )

  // Boot MCP servers (orchestrator tier only — CLI tiers don't reach
  // this codepath). Always closed in `finally` so a crash inside the
  // loop can't leak child processes.
  const mcpPool = !isStructured && options.mcpServers && Object.keys(options.mcpServers).length > 0
    ? await startMcpPool(options.mcpServers, { beforeCall: options.beforeMcpCall })
    : undefined

  let agenticResult: Awaited<ReturnType<typeof runAgenticLoop>>
  try {
    // 7. Run orchestrator (agentic or legacy)
    agenticResult = await runAgenticLoop({
      provider,
      systemPrompt,
      messages: [
        { role: "system", content: systemPrompt },
        ...sessionMessages,
      ],
      providerOptions: {
        model: resolvedModel,
        maxTokens: 8192,
        ...(options.responseFormat ? { responseFormat: options.responseFormat } : {}),
      },
      cwd,
      maxIterations: maxSteps,
      enabledTools,
      interactive,
      overwrite,
      dryRun,
      acmeContext: isStructured ? undefined : options.acmeContext,
      // Forward operator-Stop / wall-clock timeout into the loop. Without
      // this, generate() ignored the signal and the orchestrator kept
      // iterating after combined.abort() fired in executeOrchestrator —
      // production saw 3-hour hangs on acme-public (A2A /task path).
      abortSignal: options.abortSignal,
      mcpTools: mcpPool?.tools,
      mcpDispatch: mcpPool ? mcpPool.dispatch.bind(mcpPool) : undefined,
      onProgress: (event) => {
        if (event.type === "iteration_start" && event.iteration > 1) {
          logger.info(`Step ${event.iteration}/${maxSteps}...`)
        }
        if (event.type === "tool_call") {
          debug.step(0, `Tool: ${event.name}`)
        }
      },
    })
  } finally {
    mcpPool?.close()
  }

  // Track token usage
  if (agenticResult.tokensUsed) {
    const stepModel = resolvedModel || "claude-sonnet-4-20250514"
    const estInput = Math.round(agenticResult.tokensUsed * 0.3)
    const estOutput = agenticResult.tokensUsed - estInput
    globalTracker.recordStep(1, stepModel, estInput, estOutput)
  }

  let { content } = agenticResult
  const { followUp, tokensUsed: totalTokens, inputTokens: agInput, outputTokens: agOutput } = agenticResult

  if (agenticResult.iterations > 1) {
    logger.info(`Completed in ${agenticResult.iterations} step(s)`)
  }

  // post:response hook — can modify or block the AI response
  if (globalHooks.has("post:response")) {
    const responseResult = await globalHooks.execute("post:response", {
      event: "post:response",
      content,
      task: effectiveTask,
      cwd,
    })
    if (responseResult.blocked) {
      throw new Error(responseResult.message || "Blocked by post:response hook")
    }
    if (responseResult.modified?.content) {
      content = String(responseResult.modified.content)
    }
  }

  // Handle follow-up questions (interactive mode)
  if (followUp && interactive) {
    return {
      files: { written: [], skipped: [], errors: [] },
      content,
      outputType,
      followUp,
      tokensUsed: totalTokens,
      inputTokens: agInput,
      outputTokens: agOutput,
    }
  }

  // Deduplicate files (later versions override earlier ones)
  const deduped = new Map<string, import("./providers/types").GeneratedFile>()
  for (const file of agenticResult.files) {
    deduped.set(file.path, file)
  }

  // Write files
  const writeResult: WriteResult = deduped.size === 0 || !context
    ? { written: [], skipped: [], errors: [] }
    : await writeGeneratedFiles(Array.from(deduped.values()), {
        cwd,
        overwrite,
        dryRun,
        outputDir: resolveOutputDir(outputType, context.techStack, options.outputDir),
      })

  // Heal loop — verify generated code and auto-fix if needed
  let healResult: import("@/runtime/heal").HealResult | undefined
  if (options.heal !== false && !dryRun && writeResult.written.length > 0) {
    const { HealEngine } = await import("@/runtime/heal")
    const healEngine = new HealEngine(cwd, {
      enabled: true,
      testCommand: options.healConfig?.testCommand,
      buildCommand: options.healConfig?.buildCommand,
      lintCommand: options.healConfig?.lintCommand,
      maxAttempts: options.healConfig?.maxAttempts ?? 3,
      provider: providerName,
      model: resolvedModel,
      apiKey,
    })
    healResult = await healEngine.detectAndHeal(writeResult.written, effectiveTask)

    if (!healResult.healed && healResult.error) {
      await globalHooks.execute("on:error", {
        event: "on:error",
        error: new Error(healResult.error),
        task: effectiveTask,
        cwd,
      })
    }
  }

  // post:generate hook — post-processing (format, lint, etc.)
  if (globalHooks.has("post:generate")) {
    await globalHooks.execute("post:generate", {
      event: "post:generate",
      task: effectiveTask,
      content,
      cwd,
    })
  }

  return {
    files: writeResult,
    content,
    outputType,
    tokensUsed: totalTokens,
    inputTokens: agInput,
    outputTokens: agOutput,
    healResult,
  }
}

// --- Streaming generation ---

export type GenerateStreamEvent =
  | StreamEvent
  | { type: "context_ready"; outputType: OutputType }
  | { type: "step_complete"; step: number; filesCount: number }
  | { type: "tool_call"; name: string; id: string }
  | { type: "tool_result"; name: string; id: string; is_error?: boolean }
  | { type: "iteration"; iteration: number }
  | { type: "generate_result"; result: GenerateResult }

export async function* generateStream(
  options: GenerateOptions
): AsyncGenerator<GenerateStreamEvent> {
  const {
    task,
    cwd,
    overwrite = false,
    dryRun = false,
    provider: providerName = "claude-code",
    model,
    apiKey,
    context7 = true,
    interactive = true,
  } = options

  // 0. pre:prompt hook
  let effectiveTask = task
  if (globalHooks.has("pre:prompt")) {
    const promptResult = await globalHooks.execute("pre:prompt", {
      event: "pre:prompt",
      task,
      cwd,
    })
    if (promptResult.blocked) {
      yield { type: "error", error: promptResult.message || "Blocked by pre:prompt hook" }
      return
    }
    if (promptResult.modified?.task) {
      effectiveTask = String(promptResult.modified.task)
    }
  }

  // 0b. pre:generate hook
  if (globalHooks.has("pre:generate")) {
    const genResult = await globalHooks.execute("pre:generate", {
      event: "pre:generate",
      task: effectiveTask,
      cwd,
    })
    if (genResult.blocked) {
      yield { type: "error", error: genResult.message || "Blocked by pre:generate hook" }
      return
    }
  }

  const isStructured = Boolean(options.responseFormat)

  // 1-4. Gather context & build system prompt
  let context: AgentContext | undefined
  let outputType: OutputType
  let systemPrompt: string
  if (isStructured) {
    outputType = options.outputType || "auto"
    yield { type: "context_ready", outputType }
    systemPrompt = buildStructuredSystemPrompt(options.systemPromptAppend)
  } else {
    context = await createAgentContext(cwd, effectiveTask, {
      provider: providerName,
      context7: { enabled: context7, apiKey },
    })

    // 2. Resolve output type
    outputType = resolveOutputType(options.outputType, effectiveTask)

    // Signal context ready so UI can stop spinner
    yield { type: "context_ready", outputType }

    // 3. Match relevant skills
    const matchedSkills = matchSkillsToTask(context.skills, effectiveTask, outputType)

    // 4. Build system prompt
    systemPrompt = withSystemPromptAppend(buildSystemPrompt(context, outputType, matchedSkills.map((m) => m.skill)), options.systemPromptAppend)
  }

  // 5. Ensure credentials
  const effectiveApiKey = apiKey
    || (providerName === "deepseek" ? process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY : undefined)
    || (providerName === "openai" ? process.env.OPENAI_API_KEY : undefined)
  const hasCredentials = await ensureCredentials(effectiveApiKey)
  if (!hasCredentials) {
    yield { type: "error", error: "No credentials configured. Run `agentx model` to set up." }
    return
  }

  // 6. Create provider
  const provider = createProvider(providerName, apiKey, options.providerOpts || {})
  const resolvedModel = model || loadAuthConfig()?.model
  const useAgentic = supportsAgenticLoop(provider)
  const maxSteps = isStructured ? 1 : (options.maxSteps ?? (useAgentic ? 20 : 5))
  const enabledTools = isStructured
    ? []
    : context!.config.agentic.enabledTools.filter(
        (t) => !context!.config.agentic.disabledTools.includes(t)
      )

  const sessionMessages: GenerationMessage[] = [
    ...(options.sessionMessages || []),
    { role: "user", content: effectiveTask },
  ]

  // For agentic mode, use the orchestrator with progress events
  if (useAgentic) {
    const q = new AsyncQueue<GenerateStreamEvent>()
    let agenticResult: Awaited<ReturnType<typeof runAgenticLoop>> | undefined
    let agenticError: unknown

    // Boot MCP servers (orchestrator tier only). Pool is closed in the
    // agenticPromise's finally so child processes are reaped on both
    // success and error paths.
    let mcpPool: McpPool | undefined
    if (!isStructured && options.mcpServers && Object.keys(options.mcpServers).length > 0) {
      try {
        mcpPool = await startMcpPool(options.mcpServers, { beforeCall: options.beforeMcpCall })
      } catch (e: any) {
        yield { type: "error", error: `MCP pool startup failed: ${e.message}` }
        return
      }
    }

    const agenticPromise = (async () => {
      try {
        agenticResult = await runAgenticLoop({
          provider,
          systemPrompt,
          messages: [
            { role: "system", content: systemPrompt },
            ...sessionMessages,
          ],
          providerOptions: {
            model: resolvedModel,
            maxTokens: 8192,
            ...(options.responseFormat ? { responseFormat: options.responseFormat } : {}),
          },
          cwd,
          maxIterations: maxSteps,
          abortSignal: options.abortSignal,
          enabledTools,
          interactive,
          overwrite,
          dryRun,
          acmeContext: isStructured ? undefined : options.acmeContext,
          mcpTools: mcpPool?.tools,
          mcpDispatch: mcpPool ? mcpPool.dispatch.bind(mcpPool) : undefined,
          onProgress: (event) => {
            if (event.type === "text_delta") {
              q.push({ type: "text_delta", text: event.text })
            }
            if (event.type === "thinking_delta") {
              q.push({ type: "thinking_delta", text: event.text })
            }
            if (event.type === "iteration_start") {
              q.push({ type: "iteration", iteration: event.iteration })
            }
            if (event.type === "tool_call") {
              q.push({ type: "tool_call", name: event.name, id: event.id })
            }
            if (event.type === "tool_result") {
              q.push({ type: "tool_result", name: event.name, id: event.id, is_error: event.is_error })
            }
            if (event.type === "files_created") {
              q.push({ type: "step_complete", step: 0, filesCount: event.files.length })
            }
          },
        })
      } catch (err) {
        agenticError = err
      } finally {
        mcpPool?.close()
        q.close()
      }
    })()

    for await (const evt of q) {
      yield evt
    }

    await agenticPromise
    if (agenticError) {
      const msg = agenticError instanceof Error ? agenticError.message : String(agenticError)
      yield { type: "error", error: msg }
      return
    }
    if (!agenticResult) {
      yield { type: "error", error: "Agentic loop failed without a result" }
      return
    }

    yield {
      type: "done",
      result: {
        content: agenticResult.content,
        files: agenticResult.files,
        tokensUsed: agenticResult.tokensUsed,
        followUp: agenticResult.followUp,
      },
    }

    // Write files and heal
    let { content } = agenticResult

    // post:response hook
    if (globalHooks.has("post:response")) {
      const responseResult = await globalHooks.execute("post:response", {
        event: "post:response",
        content,
        task: effectiveTask,
        cwd,
      })
      if (responseResult.blocked) {
        yield { type: "error", error: responseResult.message || "Blocked by post:response hook" }
        return
      }
      if (responseResult.modified?.content) {
        content = String(responseResult.modified.content)
      }
    }

    if (agenticResult.followUp && interactive) {
      yield {
        type: "generate_result",
        result: {
          files: { written: [], skipped: [], errors: [] },
          content,
          outputType,
          followUp: agenticResult.followUp,
          tokensUsed: agenticResult.tokensUsed,
          inputTokens: agenticResult.inputTokens,
          outputTokens: agenticResult.outputTokens,
        },
      }
      return
    }

    const deduped = new Map<string, import("./providers/types").GeneratedFile>()
    for (const file of agenticResult.files) {
      deduped.set(file.path, file)
    }

    const writeResult: WriteResult = deduped.size === 0 || !context
      ? { written: [], skipped: [], errors: [] }
      : await writeGeneratedFiles(Array.from(deduped.values()), {
          cwd,
          overwrite,
          dryRun,
          outputDir: resolveOutputDir(outputType, context.techStack, options.outputDir),
        })

    let healResult: import("@/runtime/heal").HealResult | undefined
    if (options.heal !== false && !dryRun && writeResult.written.length > 0) {
      const { HealEngine } = await import("@/runtime/heal")
      const healEngine = new HealEngine(cwd, {
        enabled: true,
        testCommand: options.healConfig?.testCommand,
        buildCommand: options.healConfig?.buildCommand,
        lintCommand: options.healConfig?.lintCommand,
        maxAttempts: options.healConfig?.maxAttempts ?? 3,
        provider: providerName,
        model: resolvedModel,
        apiKey,
      })
      healResult = await healEngine.detectAndHeal(writeResult.written, effectiveTask)
    }

    if (globalHooks.has("post:generate")) {
      await globalHooks.execute("post:generate", {
        event: "post:generate",
        task: effectiveTask,
        content,
        cwd,
      })
    }

    yield {
      type: "generate_result",
      result: {
        files: writeResult,
        content,
        outputType,
        tokensUsed: agenticResult.tokensUsed,
        inputTokens: agenticResult.inputTokens,
        outputTokens: agenticResult.outputTokens,
        healResult,
      },
    }
    return
  }

  // --- Legacy streaming path (no generateRaw) ---

  const messages: GenerationMessage[] = [
    { role: "system", content: systemPrompt },
    ...sessionMessages,
  ]

  const allFiles: import("./providers/types").GeneratedFile[] = []
  let totalTokens = 0
  let content = ""
  let followUp: string | undefined
  let step = 0

  // --- Step 1: streamed ---
  step++
  debug.step(step, `Starting generation (model: ${resolvedModel || "default"})`)

  let step1Result: GenerationResult

  if (provider.stream) {
    let accumulated = ""
    let streamResult: GenerationResult | undefined

    for await (const event of provider.stream(messages, {
      model: resolvedModel,
      maxTokens: 8192,
      ...(options.responseFormat ? { responseFormat: options.responseFormat } : {}),
    })) {
      yield event

      if (event.type === "text_delta") {
        accumulated += event.text
      }
      if (event.type === "done") {
        streamResult = event.result
      }
    }

    step1Result = streamResult || {
      content: accumulated,
      files: [],
      tokensUsed: 0,
    }
  } else {
    const result = await provider.generate(messages, {
      model: resolvedModel,
      maxTokens: 8192,
      ...(options.responseFormat ? { responseFormat: options.responseFormat } : {}),
    })

    if (result.content) {
      yield { type: "text_delta", text: result.content }
    }
    yield { type: "done", result }
    step1Result = result
  }

  totalTokens += step1Result.tokensUsed || 0
  content = step1Result.content

  const step1Tokens = step1Result.tokensUsed || 0
  const step1Model = resolvedModel || "claude-sonnet-4-20250514"
  const estInput1 = Math.round(step1Tokens * 0.3)
  const estOutput1 = step1Tokens - estInput1
  globalTracker.recordStep(step, step1Model, estInput1, estOutput1)
  debug.api("generate", step1Model, step1Tokens)
  debug.step(step, `Generated ${step1Result.files.length} file(s), ${step1Tokens} tokens`)

  if (step1Result.files.length) {
    allFiles.push(...step1Result.files)
  }

  if (step1Result.followUp) {
    followUp = step1Result.followUp
  }

  yield { type: "step_complete", step, filesCount: step1Result.files.length }

  // --- Steps 2-N: non-streaming continuation loop ---
  if (!followUp) {
    const wantsContinuation1 =
      content.includes("[CONTINUE]") ||
      content.includes("Next, I'll") ||
      content.includes("Now let me") ||
      content.includes("I'll also generate")

    if (wantsContinuation1 && step1Result.files.length > 0) {
      const filesSummary = step1Result.files
        .map((f) => `Created: ${f.path}${f.description ? ` — ${f.description}` : ""}`)
        .join("\n")
      messages.push({
        role: "assistant",
        content: content + (filesSummary ? `\n\nFiles created:\n${filesSummary}` : ""),
      })
      messages.push({
        role: "user",
        content:
          "Continue generating the remaining files. Build on what you've already created. When finished, do not include [CONTINUE] in your response.",
      })

      while (step < maxSteps) {
        step++
        debug.step(step, `Starting generation (model: ${resolvedModel || "default"})`)

        const result = await provider.generate(messages, {
          model: resolvedModel,
          maxTokens: 8192,
        })

        totalTokens += result.tokensUsed || 0
        content = result.content

        const stepTokens = result.tokensUsed || 0
        const stepModel = resolvedModel || "claude-sonnet-4-20250514"
        const estInput = Math.round(stepTokens * 0.3)
        const estOutput = stepTokens - estInput
        globalTracker.recordStep(step, stepModel, estInput, estOutput)
        debug.api("generate", stepModel, stepTokens)
        debug.step(step, `Generated ${result.files.length} file(s), ${stepTokens} tokens`)

        if (result.files.length) {
          allFiles.push(...result.files)
        }

        yield { type: "step_complete", step, filesCount: result.files.length }

        if (result.followUp) {
          followUp = result.followUp
          break
        }
        if (result.files.length === 0 && step > 1) break

        const wantsContinuation =
          result.content.includes("[CONTINUE]") ||
          result.content.includes("Next, I'll") ||
          result.content.includes("Now let me") ||
          result.content.includes("I'll also generate")

        if (!wantsContinuation) break

        const filesSummary2 = result.files
          .map((f) => `Created: ${f.path}${f.description ? ` — ${f.description}` : ""}`)
          .join("\n")
        messages.push({
          role: "assistant",
          content: result.content + (filesSummary2 ? `\n\nFiles created:\n${filesSummary2}` : ""),
        })
        messages.push({
          role: "user",
          content:
            "Continue generating the remaining files. Build on what you've already created. When finished, do not include [CONTINUE] in your response.",
        })
      }
    }
  }

  // post:response hook
  if (globalHooks.has("post:response")) {
    const responseResult = await globalHooks.execute("post:response", {
      event: "post:response",
      content,
      task: effectiveTask,
      cwd,
    })
    if (responseResult.blocked) {
      yield { type: "error", error: responseResult.message || "Blocked by post:response hook" }
      return
    }
    if (responseResult.modified?.content) {
      content = String(responseResult.modified.content)
    }
  }

  if (followUp && interactive) {
    yield {
      type: "generate_result",
      result: {
        files: { written: [], skipped: [], errors: [] },
        content,
        outputType,
        followUp,
        tokensUsed: totalTokens,
      },
    }
    return
  }

  const deduped = new Map<import("./providers/types").GeneratedFile["path"], import("./providers/types").GeneratedFile>()
  for (const file of allFiles) {
    deduped.set(file.path, file)
  }

  const writeResult: WriteResult = deduped.size === 0 || !context
    ? { written: [], skipped: [], errors: [] }
    : await writeGeneratedFiles(Array.from(deduped.values()), {
        cwd,
        overwrite,
        dryRun,
        outputDir: resolveOutputDir(outputType, context.techStack, options.outputDir),
      })

  let healResult: import("@/runtime/heal").HealResult | undefined
  if (options.heal !== false && !dryRun && writeResult.written.length > 0) {
    const { HealEngine } = await import("@/runtime/heal")
    const healEngine = new HealEngine(cwd, {
      enabled: true,
      testCommand: options.healConfig?.testCommand,
      buildCommand: options.healConfig?.buildCommand,
      lintCommand: options.healConfig?.lintCommand,
      maxAttempts: options.healConfig?.maxAttempts ?? 3,
      provider: providerName,
      model: resolvedModel,
      apiKey,
    })
    healResult = await healEngine.detectAndHeal(writeResult.written, effectiveTask)

    if (!healResult.healed && healResult.error) {
      await globalHooks.execute("on:error", {
        event: "on:error",
        error: new Error(healResult.error),
        task: effectiveTask,
        cwd,
      })
    }
  }

  if (globalHooks.has("post:generate")) {
    await globalHooks.execute("post:generate", {
      event: "post:generate",
      task: effectiveTask,
      content,
      cwd,
    })
  }

  yield {
    type: "generate_result",
    result: {
      files: writeResult,
      content,
      outputType,
      tokensUsed: totalTokens,
      healResult,
    },
  }
}

function buildSystemPrompt(
  context: AgentContext,
  outputType: string,
  skills: Skill[]
): string {
  const sections: string[] = []

  // Identity — updated for agentic capabilities
  sections.push(`You are agentx, an agentic code generation tool. You generate high-quality, production-ready output for any tech stack.

Your primary tool is \`create_files\` — use it to output all generated code, documents, and configs as files.
If the request is ambiguous or you need critical information to proceed correctly, use \`ask_user\` to ask a clarifying question.

You also have tools to inspect the codebase before generating code:
- \`read_file\` — read existing files to understand patterns, styles, and implementations
- \`search_files\` — search for files by glob pattern, optionally grep content with regex
- \`list_directory\` — explore the project structure
- \`run_command\` — run shell commands (build, test, lint, etc.)
- \`edit_file\` — apply targeted search/replace edits to existing files

AGENTIC WORKFLOW:
- Before generating code, use \`read_file\` and \`search_files\` to understand the existing codebase
- Match the project's existing patterns, naming conventions, and code style
- After creating files, consider running tests or build commands to verify correctness
- Use \`edit_file\` for small, targeted changes instead of rewriting entire files

IMPORTANT RULES:
- Generate complete, working code — not stubs or placeholders
- Follow the project's existing patterns and conventions
- Use the detected tech stack to choose the right language, framework, and patterns
- File paths should be relative to the project root
- Include all necessary imports
- Do NOT add unnecessary dependencies

MULTI-STEP GENERATION:
For complex tasks that require multiple related files (e.g., schema + API + UI + tests), you can chain steps:
- Generate the foundational files first (schemas, types, configs)
- Include "[CONTINUE]" in your response text when there are more files to generate
- In subsequent steps, you'll see what was already created — build on it
- When all files are generated, do NOT include "[CONTINUE]"
- This enables you to generate a schema first, then an API that references it, then a UI that calls the API`)

  // Tech stack context
  sections.push(`# Project Tech Stack\n${formatTechStack(context.techStack)}`)

  // Key dependencies
  const deps = Object.keys(context.techStack.dependencies).slice(0, 30)
  if (deps.length) {
    sections.push(`# Key Dependencies\n${deps.join(", ")}`)
  }

  // Schema context
  const schemaStr = formatSchemas(context.schemas)
  if (schemaStr) {
    sections.push(`# Project Schemas\n${schemaStr}`)
  }

  // Skills context
  if (skills.length) {
    sections.push(
      `# Active Skills\nFollow these skill instructions when applicable:\n\n` +
        skills
          .map(
            (s) =>
              `## Skill: ${s.frontmatter.name}\n${s.frontmatter.description}\n\n${s.instructions}`
          )
          .join("\n\n---\n\n")
    )
  }

  // Context7 docs
  if (context.docs) {
    sections.push(context.docs)
  }

  // Project instructions (SHADXN.md / CLAUDE.md)
  if (context.projectInstructions) {
    sections.push(`# Project Instructions\n${context.projectInstructions}`)
  }

  // Memory context (past generations, patterns, preferences)
  if (context.memoryContext) {
    sections.push(context.memoryContext)
  }

  // Output type guidance
  sections.push(`# Output Type: ${outputType}\nGenerate output appropriate for: ${outputType}. Use the \`create_files\` tool to output all files.`)

  return sections.join("\n\n")
}

// Re-export key types
export type { TechStack } from "./context/tech-stack"
export type { ProjectSchemas } from "./context/schema"
export type { Skill } from "./skills/types"
export type { AgentConfig, OutputType, GeneratedFile, StreamEvent } from "./providers/types"
