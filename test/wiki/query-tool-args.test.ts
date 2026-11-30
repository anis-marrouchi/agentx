import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

// #1062 Wiki F: agents called agentx_wiki_query with `query` and got a
// plain-text "question is required" that no ledger counted.

const asked: string[] = []
vi.mock("../../src/wiki/query", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/wiki/query")>()
  return {
    ...real,
    sharedQueryEnabled: async () => false,
    agenticQuery: async (question: string) => {
      asked.push(question)
      return { status: "no-candidates", answer: "", citations: [], walked: [] }
    },
  }
})

const { _handleToolCallForTesting } = await import("../../src/mcp/index")
const { buildWikiContext } = await import("../../src/agents/registry")
const { questionOf } = await import("../../scripts/wiki-query-usage-lib")

describe("agentx_wiki_query arguments", () => {
  let wiki: string
  const savedAgent = process.env.AGENTX_AGENT_ID

  beforeEach(() => {
    asked.length = 0
    wiki = mkdtempSync(join(tmpdir(), "wiki-f-"))
    mkdirSync(join(wiki, "agents", "a1", "graph"), { recursive: true })
    writeFileSync(join(wiki, "agents", "a1", "graph", "_index.md"), "# Catalog\n")
    process.env.AGENTX_AGENT_ID = "a1"
  })
  afterEach(() => {
    rmSync(wiki, { recursive: true, force: true })
    if (savedAgent === undefined) delete process.env.AGENTX_AGENT_ID
    else process.env.AGENTX_AGENT_ID = savedAgent
  })

  const runs = () => readFileSync(join(wiki, "_query-runs.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l))

  it("takes `query` as another name for `question`", async () => {
    const out = await _handleToolCallForTesting("agentx_wiki_query", { query: "Who runs deploys?", wiki_dir: wiki })
    expect(asked).toEqual(["Who runs deploys?"])
    expect(out.content[0].text).not.toContain("is required")
  })

  it("prefers `question` when both are given", async () => {
    await _handleToolCallForTesting("agentx_wiki_query", { question: "Q1", query: "Q2", wiki_dir: wiki })
    expect(asked).toEqual(["Q1"])
  })

  it("returns isError and logs the run when no question is given", async () => {
    const out = await _handleToolCallForTesting("agentx_wiki_query", { wiki_dir: wiki }) as { content: Array<{ text: string }>; isError?: boolean }
    expect(out.isError).toBe(true)
    expect(out.content[0].text).toContain("`question` is required")
    expect(asked).toEqual([])
    expect(runs()).toEqual([expect.objectContaining({ agent: "a1", status: "no-question", source: "tool", wallMs: 0 })])
  })

  it("does not list `question` as required, so a `query` call reaches the handler", async () => {
    const { listedTools } = await import("../../src/mcp/index")
    const tool = listedTools({}).find((t) => t.name === "agentx_wiki_query")
    if (!tool) throw new Error("agentx_wiki_query not listed")
    expect((tool.inputSchema as { required?: string[] }).required ?? []).not.toContain("question")
    expect(Object.keys(tool.inputSchema.properties)).toContain("query")
  })
})

describe("wiki block points at the tool", () => {
  it("names agentx_wiki_query before the CLI line", () => {
    const store = {
      baseDir: "/w/.agentx/wiki/agents/a1/graph",
      listArticles: () => [{ meta: { title: "Billing", type: "concept" }, path: "concept/billing.md" }],
    } as unknown as Parameters<typeof buildWikiContext>[0]
    const text = buildWikiContext(store, "a1")
    const tool = text.indexOf("`agentx_wiki_query` tool")
    expect(tool).toBeGreaterThan(-1)
    expect(tool).toBeLessThan(text.indexOf(' wiki query "the question"'))
  })
})

describe("usage report reads either argument name", () => {
  it("finds the question under `query`", () => {
    expect(questionOf("tool", JSON.stringify({ query: "Who owns billing?" }))).toBe("Who owns billing?")
    expect(questionOf("tool", '{"query":"Cut off","agent":"a1"')).toBe("Cut off")
  })
})
