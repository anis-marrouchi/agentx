import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import { GraphStore } from "../src/graph/store"
import { Classifier } from "../src/graph/classifier"
import { shortlistNodes } from "../src/graph/shortlist"
import type { GraphNode } from "../src/graph/types"
import { resetDecisionsRuntime } from "../src/decisions/seat"

// The labelling prompt used to carry every work-type node (~22k tokens a
// call, noqta/noqta#981). It now carries a shortlist and falls back to the
// full list when the shortlist is empty or the model reaches outside it.

const llm = vi.hoisted(() => ({ prompts: [] as string[], replies: [] as string[] }))
vi.mock("../src/agent/providers", () => ({
  createProvider: () => ({
    generate: async (msgs: { content: string }[]) => {
      llm.prompts.push(msgs[1].content)
      return { content: llm.replies.shift() ?? "" }
    },
  }),
}))

const at = "2026-01-01T00:00:00Z"
const cat = (id: string): GraphNode => ({ id, level: "category", parentId: null, axes: { kind: id }, createdAt: at })
const verb = (id: string, parentId: string, description: string): GraphNode =>
  ({ id, level: "verb", parentId, axes: { name: id, description }, createdAt: at })

const nodes: GraphNode[] = [
  cat("code"), cat("ops"), cat("support"),
  verb("review.merge-request", "code", "Review a merge request before it is merged"),
  verb("fix.bug", "code", "Fix a defect reported in an issue"),
  verb("fix.ci", "code", "Repair a failing pipeline"),
  verb("deploy.staging", "ops", "Ship a build to the staging server"),
  verb("restart.service", "ops", "Restart a daemon or service"),
  verb("chat.casual", "support", "Small talk"),
  verb("schedule.post", "support", "Plan a social media post for later"),
]

describe("shortlistNodes", () => {
  it("picks the verb whose words are in the message, with every category", () => {
    const ids = shortlistNodes("Please review MR !5 on noqta/minbar before merge", nodes, { limit: 2 }).map((n) => n.id)
    expect(ids.slice(0, 3)).toEqual(["code", "ops", "support"])
    expect(ids[3]).toBe("review.merge-request")
  })

  it("matches word forms through the description", () => {
    const ids = shortlistNodes("the staging deployment needs shipping", nodes, { limit: 1 }).map((n) => n.id)
    expect(ids).toContain("deploy.staging")
  })

  it("keeps the most used verbs first, then fills with word matches", () => {
    const ids = shortlistNodes("restart the service", nodes, { limit: 2, common: ["chat.casual", "code"], commonLimit: 1 }).map((n) => n.id)
    expect(ids).toEqual(["code", "ops", "support", "chat.casual", "restart.service"])
  })

  it("is empty when no verb shares a word with the message", () => {
    expect(shortlistNodes("hello there", nodes, { common: ["chat.casual"] })).toEqual([])
  })
})

describe("Classifier prompt shortlist", () => {
  let tmp: string
  let store: GraphStore
  let classifier: Classifier

  beforeEach(() => {
    resetDecisionsRuntime()
    llm.prompts = []
    llm.replies = []
    tmp = mkdtempSync(path.join(tmpdir(), "agentx-classifier-shortlist-"))
    store = new GraphStore({ baseDir: tmp, log: () => undefined })
    store.loadSchema()
    store.saveNodes({ version: 1, nodes })
    classifier = new Classifier({ store, daemonUrl: "http://127.0.0.1:1", log: () => undefined })
  })
  afterEach(() => {
    resetDecisionsRuntime()
    rmSync(tmp, { recursive: true, force: true })
  })

  it("sends only the shortlist, as compact JSON", async () => {
    llm.replies = [JSON.stringify({ path: ["ops", "restart.service"], confidence: 0.9 })]
    const r = await classifier.classify({ text: "restart the service on staging", channel: "gitlab" })
    expect(r?.path).toEqual(["ops", "restart.service"])
    expect(llm.prompts).toHaveLength(1)
    expect(llm.prompts[0]).toContain(`"id":"restart.service"`)
    expect(llm.prompts[0]).not.toContain("schedule.post")
    expect(llm.prompts[0]).not.toContain(`\n  "`)
  })

  it("sends the full list when nothing matches", async () => {
    llm.replies = [JSON.stringify({ path: ["support", "chat.casual"], confidence: 0.9 })]
    await classifier.classify({ text: "hello there", channel: "telegram" })
    expect(llm.prompts).toHaveLength(1)
    expect(llm.prompts[0]).toContain("schedule.post")
  })

  it("asks again with the full list when the model invents a verb outside the shortlist", async () => {
    llm.replies = [
      JSON.stringify({ path: ["support", "plan.post"], confidence: 0.4 }),
      JSON.stringify({ path: ["support", "schedule.post"], confidence: 0.9 }),
    ]
    const r = await classifier.classify({ text: "restart the service", channel: "telegram" })
    expect(llm.prompts).toHaveLength(2)
    expect(llm.prompts[0]).not.toContain(`"id":"schedule.post"`)
    expect(llm.prompts[1]).toContain(`"id":"schedule.post"`)
    expect(r?.path).toEqual(["support", "schedule.post"])
  })
})
