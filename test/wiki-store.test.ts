import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { WikiStore } from "../src/wiki/store"
import { mkdirSync, rmSync, existsSync, writeFileSync, readFileSync } from "fs"
import { resolve } from "path"

const TEST_DIR = resolve(__dirname, "../.test-wiki")

describe("WikiStore", () => {
  let store: WikiStore

  beforeEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
    store = new WikiStore(TEST_DIR)
  })

  afterEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
  })

  describe("entries", () => {
    it("adds and retrieves raw entries", () => {
      store.addEntry({
        id: "test-1",
        date: "2026-04-06",
        agentId: "atlas",
        source: "telegram",
        content: "Hello from Atlas",
      })

      const entries = store.listEntries()
      expect(entries).toHaveLength(1)
      expect(entries[0].agentId).toBe("atlas")
      expect(entries[0].content).toBe("Hello from Atlas")
    })

    it("filters entries by agent", () => {
      store.addEntry({ id: "a1", date: "2026-04-06", agentId: "atlas", source: "telegram", content: "from atlas" })
      store.addEntry({ id: "n1", date: "2026-04-06", agentId: "marketing", source: "telegram", content: "from marketing" })

      const atlas = store.listEntries({ agentId: "atlas" })
      expect(atlas).toHaveLength(1)
      expect(atlas[0].agentId).toBe("atlas")
    })

    it("filters entries by date", () => {
      store.addEntry({ id: "e1", date: "2026-04-05", agentId: "a", source: "t", content: "old" })
      store.addEntry({ id: "e2", date: "2026-04-06", agentId: "a", source: "t", content: "new" })

      const recent = store.listEntries({ after: "2026-04-06" })
      expect(recent).toHaveLength(1)
      expect(recent[0].content).toBe("new")
    })
  })

  describe("articles", () => {
    it("writes and reads articles", () => {
      const meta = {
        title: "Test Article",
        tags: ["concept"],
        owner: "atlas",
        access: "public" as const,
        created: "2026-04-06",
        lastUpdated: "2026-04-06",
        sources: ["test-1"],
      }

      store.writeArticle("concepts/test.md", meta, "This is a test article.", "atlas")
      const article = store.readArticle("concepts/test.md")

      expect(article).not.toBeNull()
      expect(article!.meta.title).toBe("Test Article")
      expect(article!.content).toBe("This is a test article.")
    })

    // A related title with a comma came back as two broken halves, and an
    // absorb update that unions `related` wrote them back out (#801).
    it("reads list items that contain commas", () => {
      const title = "AgentX PR #197 Reviewed: NOT READY, Then READY (2026-09-27)"
      store.writeArticle("events/pr-198.md", {
        title: "PR 198", related: ["DevOps Agent", title], tags: ["a, b"], owner: "atlas",
        access: "public", created: "2026-09-27", lastUpdated: "2026-09-27", sources: ["e1", "e2"],
      }, "body", "atlas")
      const meta = store.readArticle("events/pr-198.md")!.meta
      expect(meta.related).toEqual(["DevOps Agent", title])
      expect(meta.tags).toEqual(["a, b"])
      expect(meta.sources).toEqual(["e1", "e2"])
    })

    it("still reads unquoted legacy lists", () => {
      mkdirSync(resolve(TEST_DIR, "concepts"), { recursive: true })
      writeFileSync(resolve(TEST_DIR, "concepts/legacy.md"), "---\ntitle: Legacy\ntags: [ops, deploy]\nowner: atlas\naccess: public\ncreated: 2026-04-06\nlast_updated: 2026-04-06\nsources: []\n---\n\nbody")
      const meta = store.readArticle("concepts/legacy.md")!.meta
      expect(meta.tags).toEqual(["ops", "deploy"])
      expect(meta.sources).toEqual([])
    })

    // Titles quoting an error message are written unescaped; 11 live
    // articles have such a related item.
    it("reads quoted list items that contain quotes", () => {
      const quoted = 'Hasanah V1 MR !4 Carbon "12 M" Fix Verified (2026-04-26)'
      const both = 'Signup 500 "fetch failed": Env Clean, Judged a Blip'
      store.writeArticle("events/quoted.md", {
        title: "Quoted", related: [quoted, both, "Hasanah V1"], tags: [], owner: "atlas",
        access: "public", created: "2026-04-26", lastUpdated: "2026-04-26", sources: [],
      }, "body", "atlas")
      expect(store.readArticle("events/quoted.md")!.meta.related).toEqual([quoted, both, "Hasanah V1"])
    })

    it("enforces write permissions", () => {
      const meta = {
        title: "Private",
        tags: ["concept"],
        owner: "atlas",
        access: "private" as const,
        created: "2026-04-06",
        lastUpdated: "2026-04-06",
        sources: [],
      }

      store.writeArticle("concepts/mine.md", meta, "secret", "atlas")
      const denied = store.writeArticle("concepts/mine.md", meta, "hacked", "marketing")
      expect(denied).toBe(false)
    })

    it("enforces read permissions", () => {
      const meta = {
        title: "Private",
        tags: ["concept"],
        owner: "atlas",
        access: "private" as const,
        created: "2026-04-06",
        lastUpdated: "2026-04-06",
        sources: [],
      }

      store.writeArticle("concepts/secret.md", meta, "secret content", "atlas")

      expect(store.readArticleAs("concepts/secret.md", "atlas")).not.toBeNull()
      expect(store.readArticleAs("concepts/secret.md", "marketing")).toBeNull()
    })

    it("allows shared access", () => {
      const meta = {
        title: "Shared",
        tags: ["project"],
        owner: "atlas",
        access: "shared" as const,
        sharedWith: ["marketing"],
        created: "2026-04-06",
        lastUpdated: "2026-04-06",
        sources: [],
      }

      store.writeArticle("projects/shared.md", meta, "shared content", "atlas")

      expect(store.readArticleAs("projects/shared.md", "atlas")).not.toBeNull()
      expect(store.readArticleAs("projects/shared.md", "marketing")).not.toBeNull()
      expect(store.readArticleAs("projects/shared.md", "devops")).toBeNull()
    })
  })

  describe("search", () => {
    it("finds articles by keyword", () => {
      store.writeArticle("concepts/deploy.md", {
        title: "Deployment Guide",
        tags: ["concept"],
        owner: "atlas",
        access: "public",
        created: "2026-04-06",
        lastUpdated: "2026-04-06",
        sources: [],
      }, "How to deploy the Acme application to staging.", "atlas")

      const results = store.search("deploy", "atlas")
      expect(results.length).toBeGreaterThan(0)
      expect(results[0].meta.title).toBe("Deployment Guide")
    })

    it("respects permissions in search", () => {
      store.writeArticle("concepts/secret.md", {
        title: "Secret Plan",
        tags: ["concept"],
        owner: "atlas",
        access: "private",
        created: "2026-04-06",
        lastUpdated: "2026-04-06",
        sources: [],
      }, "Top secret deployment plan", "atlas")

      expect(store.search("secret", "atlas")).toHaveLength(1)
      expect(store.search("secret", "marketing")).toHaveLength(0)
    })
  })

  describe("index", () => {
    it("rebuilds index", () => {
      store.writeArticle("concepts/test.md", {
        title: "Test",
        tags: ["concept"],
        owner: "atlas",
        access: "public",
        created: "2026-04-06",
        lastUpdated: "2026-04-06",
        sources: [],
      }, "content", "atlas")

      const index = store.rebuildIndex()
      expect(index.articles).toHaveLength(1)
      expect(index.articles[0].title).toBe("Test")
      expect(existsSync(resolve(TEST_DIR, "WIKI.md"))).toBe(true)
    })

    it("rebuilds once for a burst of calls with no page changed (#2648)", () => {
      const logs: string[] = []
      const quiet = new WikiStore(TEST_DIR, (...a: unknown[]) => { logs.push(a.join(" ")) })
      const meta = {
        title: "Burst", tags: [], owner: "atlas", access: "public" as const,
        created: "2026-04-06", lastUpdated: "2026-04-06", sources: [],
      }
      quiet.writeArticle("concepts/burst.md", meta, "one", "atlas")
      const rebuilt = () => logs.filter(l => l.startsWith("Index rebuilt")).length

      for (let i = 0; i < 20; i++) expect(quiet.rebuildIndex().articles).toHaveLength(1)
      expect(rebuilt()).toBe(1)

      // A changed page is indexed again.
      quiet.writeArticle("concepts/burst.md", { ...meta, title: "Burst two" }, "two, longer", "atlas")
      expect(quiet.rebuildIndex().articles[0].title).toBe("Burst two")
      expect(rebuilt()).toBe(2)

      // A missing index file is written again.
      rmSync(resolve(TEST_DIR, "_index.json"))
      quiet.rebuildIndex()
      expect(rebuilt()).toBe(3)
      expect(existsSync(resolve(TEST_DIR, "_index.json"))).toBe(true)

      // The cached answer is a copy: a caller editing it does not change the next one.
      quiet.rebuildIndex().articles.length = 0
      expect(quiet.rebuildIndex().articles).toHaveLength(1)
    })
  })

  describe("entry heads", () => {
    it("reads each raw entry once and keeps its head in raw/_heads.json (#2648)", () => {
      store.addEntry({ id: "h1", date: "2026-04-06", agentId: "atlas", source: "t", content: "x" })
      store.addEntry({ id: "h2", date: "2026-04-07", agentId: "nova", source: "t", content: "y" })
      expect(store.listEntryHeads()).toEqual([{ id: "h1", agentId: "atlas" }, { id: "h2", agentId: "nova" }])
      expect(existsSync(resolve(TEST_DIR, "raw/_heads.json"))).toBe(true)

      // A new store (a restart) answers from the saved heads without reading
      // the file again: the edit on disk below is not seen.
      const file = resolve(TEST_DIR, "raw/entries/2026-04-06_h1.md")
      writeFileSync(file, readFileSync(file, "utf-8").replace("agent: atlas", "agent: other"))
      const restarted = new WikiStore(TEST_DIR)
      expect(restarted.listEntryHeads().map(h => h.agentId)).toEqual(["atlas", "nova"])

      // New files are read, removed files dropped.
      restarted.addEntry({ id: "h3", date: "2026-04-08", agentId: "zed", source: "t", content: "z" })
      rmSync(resolve(TEST_DIR, "raw/entries/2026-04-07_h2.md"))
      expect(restarted.listEntryHeads()).toEqual([{ id: "h1", agentId: "atlas" }, { id: "h3", agentId: "zed" }])

      // A damaged heads file is rebuilt from the entries.
      writeFileSync(resolve(TEST_DIR, "raw/_heads.json"), "{not json")
      expect(new WikiStore(TEST_DIR, () => {}).listEntryHeads().map(h => h.id)).toEqual(["h1", "h3"])
    })
  })

  describe("stats", () => {
    it("returns correct stats", () => {
      store.addEntry({ id: "e1", date: "2026-04-06", agentId: "atlas", source: "t", content: "x" })
      store.writeArticle("concepts/a.md", {
        title: "A", tags: ["concept"], owner: "atlas", access: "public",
        created: "2026-04-06", lastUpdated: "2026-04-06", sources: [],
      }, "content", "atlas")

      const s = store.stats()
      expect(s.totalEntries).toBe(1)
      expect(s.totalArticles).toBe(1)
      expect(s.articlesByType.concept || Object.values(s.articlesByType).reduce((a: number, b: number) => a + b, 0)).toBe(1)
      expect(s.articlesByOwner.atlas).toBe(1)
    })
  })
})

describe("WikiStore - log", () => {
  let store: WikiStore

  beforeEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
    store = new WikiStore(TEST_DIR)
  })

  afterEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
  })

  it("creates and appends to log.md", () => {
    store.appendLog("ingest", "test entry from atlas")
    store.appendLog("create", "New article: Acme Deploy")

    const log = store.getLog()
    expect(log).toHaveLength(2)
    expect(log[0]).toContain("ingest")
    expect(log[1]).toContain("Acme Deploy")
  })

  it("logs ingest operations automatically", () => {
    store.addEntry({ id: "e1", date: "2026-04-06", agentId: "atlas", source: "telegram", content: "test" })

    const log = store.getLog()
    expect(log.length).toBeGreaterThan(0)
    expect(log[0]).toContain("ingest")
    expect(log[0]).toContain("atlas")
  })
})

describe("WikiStore - wikilinks and backlinks", () => {
  let store: WikiStore

  beforeEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
    store = new WikiStore(TEST_DIR)
  })

  afterEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
  })

  it("extracts wikilinks", () => {
    const links = store.extractWikilinks("See [[Acme Deploy]] and [[Backend Architecture]]")
    expect(links).toEqual(["Acme Deploy", "Backend Architecture"])
  })

  it("builds backlinks index", () => {
    store.writeArticle("concepts/deploy.md", {
      title: "Deploy Guide", tags: ["concept"], owner: "atlas", access: "public",
      created: "2026-04-06", lastUpdated: "2026-04-06",
      sources: [],
    }, "How to deploy. See [[Acme Project]].", "atlas")

    store.writeArticle("projects/globex.md", {
      title: "Acme Project", tags: ["project"], owner: "atlas", access: "public",
      created: "2026-04-06", lastUpdated: "2026-04-06",
      sources: [],
    }, "The Acme project.", "atlas")

    const backlinks = store.buildBacklinks()
    expect(backlinks["Acme Project"]).toContain("concepts/deploy.md")
  })
})

describe("WikiStore - lint", () => {
  let store: WikiStore

  beforeEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
    store = new WikiStore(TEST_DIR)
  })

  afterEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
  })

  it("detects broken wikilinks", () => {
    store.writeArticle("test.md", {
      title: "Test", tags: ["concept"], owner: "a", access: "public",
      created: "2026-04-06", lastUpdated: "2026-04-06",
      sources: [],
    }, "See [[Nonexistent Page]]", "a")

    const issues = store.lint()
    expect(issues.some(i => i.type === "broken-link")).toBe(true)
  })

  it("detects orphan articles", () => {
    store.writeArticle("orphan.md", {
      title: "Orphan", tags: ["concept"], owner: "a", access: "public",
      created: "2026-04-06", lastUpdated: "2026-04-06",
      sources: [],
    }, "No one links here", "a")

    const issues = store.lint()
    expect(issues.some(i => i.type === "orphan")).toBe(true)
  })

  it("detects unsourced articles", () => {
    store.writeArticle("unsourced.md", {
      title: "Unsourced", tags: ["concept"], owner: "a", access: "public",
      created: "2026-04-06", lastUpdated: "2026-04-06",
      sources: [],
    }, "Content without sources", "a")

    const issues = store.lint()
    expect(issues.some(i => i.type === "unsourced")).toBe(true)
  })
})

describe("WikiStore - absorb", () => {
  let store: WikiStore

  beforeEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
    store = new WikiStore(TEST_DIR)
  })

  afterEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
  })

  it("finds unabsorbed entries", () => {
    store.addEntry({ id: "e1", date: "2026-04-06", agentId: "a", source: "t", content: "hello" })
    store.addEntry({ id: "e2", date: "2026-04-06", agentId: "a", source: "t", content: "world" })

    // e1 is referenced by an article, e2 is not
    store.writeArticle("test.md", {
      title: "Test", tags: ["concept"], owner: "a", access: "public",
      created: "2026-04-06", lastUpdated: "2026-04-06",
      sources: ["e1"],
    }, "Content from e1", "a")

    const unabsorbed = store.getUnabsorbedEntries()
    expect(unabsorbed).toHaveLength(1)
    expect(unabsorbed[0].id).toBe("e2")
  })

  it("builds absorb prompt", () => {
    store.addEntry({ id: "e1", date: "2026-04-06", agentId: "atlas", source: "telegram", content: "Deploy went well" })

    const prompt = store.buildAbsorbPrompt()
    expect(prompt).not.toBeNull()
    expect(prompt).toContain("1 unprocessed entries")
    expect(prompt).toContain("Deploy went well")
  })

  it("returns null when no entries to absorb", () => {
    expect(store.buildAbsorbPrompt()).toBeNull()
  })
})

describe("WikiStore - schema", () => {
  it("creates _schema.md on init", () => {
    rmSync(TEST_DIR, { recursive: true, force: true })
    const store = new WikiStore(TEST_DIR)
    expect(existsSync(resolve(TEST_DIR, "_schema.md"))).toBe(true)
    rmSync(TEST_DIR, { recursive: true, force: true })
  })
})

describe("WikiStore - article type validation", () => {
  const DIR = resolve(__dirname, "../.test-wiki-type")
  let s: WikiStore

  beforeEach(() => {
    rmSync(DIR, { recursive: true, force: true })
    s = new WikiStore(DIR, () => {})
  })
  afterEach(() => {
    rmSync(DIR, { recursive: true, force: true })
  })

  const baseMeta = (extra: Partial<{ type: any; related: string[] }> = {}) => ({
    title: "Example",
    tags: ["x"],
    owner: "atlas",
    access: "public" as const,
    created: "2026-04-19",
    lastUpdated: "2026-04-19",
    sources: ["e1"],
    ...extra,
  })

  it("round-trips a valid type (project)", () => {
    s.writeArticle("projects/foo.md", baseMeta({ type: "project" }), "[[Other]]", "atlas")
    const a = s.readArticle("projects/foo.md")
    expect(a?.meta.type).toBe("project")
  })

  it("accepts all seven enum values", () => {
    const types = ["person", "project", "place", "concept", "event", "decision", "pattern"] as const
    for (const t of types) {
      s.writeArticle(`${t}/test.md`, baseMeta({ type: t }), "body", "atlas")
      expect(s.readArticle(`${t}/test.md`)?.meta.type).toBe(t)
    }
  })

  it("drops an invalid type at write time (parser already rejects on read)", () => {
    s.writeArticle("x/bad.md", baseMeta({ type: "agent" as any }), "body", "atlas")
    const raw = require("fs").readFileSync(resolve(DIR, "x/bad.md"), "utf-8")
    // Serializer must NOT emit the bogus `type: agent` line.
    expect(raw).not.toMatch(/^type:\s*agent\s*$/m)
    // Read returns type=undefined rather than the stray string.
    expect(s.readArticle("x/bad.md")?.meta.type).toBeUndefined()
  })

  it("drops an invalid type even if the serializer would have accepted it", () => {
    // Covers the exact stray-type bug we hit on peer (issue/mr/infrastructure)
    for (const bad of ["issue", "mr", "infrastructure", "process", "AGENT", "projects", ""]) {
      const p = `z/${bad || "empty"}.md`
      s.writeArticle(p, baseMeta({ type: bad as any }), "body", "atlas")
      expect(s.readArticle(p)?.meta.type).toBeUndefined()
    }
  })

  it("preserves related wikilinks regardless of type validity", () => {
    s.writeArticle("p/with-related.md", baseMeta({ type: "project", related: ["A", "B"] }), "body", "atlas")
    expect(s.readArticle("p/with-related.md")?.meta.related).toEqual(["A", "B"])
  })
})

describe("WikiStore - title in frontmatter (#2068)", () => {
  const DIR = resolve(__dirname, "../.test-wiki-title")
  let s: WikiStore

  beforeEach(() => {
    rmSync(DIR, { recursive: true, force: true })
    s = new WikiStore(DIR, () => {})
  })
  afterEach(() => {
    rmSync(DIR, { recursive: true, force: true })
  })

  const meta = (title: string) => ({
    title, type: "decision" as const, tags: [], owner: "atlas", access: "public" as const,
    created: "2026-11-22", lastUpdated: "2026-11-22", sources: [],
  })

  it("writes a title with a colon, quotes, a backslash and a newline on one line and reads it back the same", () => {
    const title = 'Rules: "R4" C:\\dir\nsecond line'
    s.writeArticle("d/t.md", meta(title), "body", "atlas")
    const raw = readFileSync(resolve(DIR, "d/t.md"), "utf-8")
    const fm = raw.split("\n---\n")[0]
    expect(fm.split("\n").filter((l) => l.startsWith("title:"))).toHaveLength(1)
    expect(fm).not.toContain("second line\n")
    expect(s.readArticle("d/t.md")?.meta.title).toBe(title)
    expect(s.readArticle("d/t.md")?.content).toBe("body")
  })

  it("keeps the plain quoted form for ordinary titles", () => {
    s.writeArticle("d/p.md", meta("Rules Registry: fleet"), "body", "atlas")
    expect(readFileSync(resolve(DIR, "d/p.md"), "utf-8")).toContain('title: "Rules Registry: fleet"\n')
    expect(s.readArticle("d/p.md")?.meta.title).toBe("Rules Registry: fleet")
  })

  it("still reads older pages written with raw quotes or a stray backslash", () => {
    mkdirSync(resolve(DIR, "d"), { recursive: true })
    const page = (t: string) => `---\ntitle: ${t}\ntype: decision\ntags: []\nowner: atlas\naccess: public\ncreated: x\nlast_updated: x\nsources: []\n---\nbody\n`
    writeFileSync(resolve(DIR, "d/old1.md"), page('"Carbon "12 M" Fix"'))
    writeFileSync(resolve(DIR, "d/old2.md"), page('"C:\\path"'))
    expect(s.readArticle("d/old1.md")?.meta.title).toBe('Carbon "12 M" Fix')
    expect(s.readArticle("d/old2.md")?.meta.title).toBe("C:\\path")
  })
})
