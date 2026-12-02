import { describe, expect, it, beforeEach, afterEach, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { openDb, closeDb } from "../src/storage/sqlite"
import { AssistantStore } from "../src/daemon/assistant-store"
import { RECAP_MAX, cleanRecap, makeRecap, quickRecap, recapFallback } from "../src/daemon/assistant-recap"

// "What I asked" (#2724): the recap of a request is made once, when it is
// stored, and read back with the turn; a short request needs no model call.

let dir: string
beforeEach(() => { closeDb(); dir = mkdtempSync(join(tmpdir(), "recap-")) })
afterEach(() => { closeDb(); rmSync(dir, { recursive: true, force: true }) })
const open = () => new AssistantStore(openDb({ path: join(dir, "db.sqlite") })!)
const LONG = "Can you look at the release from this morning and tell me why the dashboard went down for ten minutes,\nand whether the upgrade rolled back by itself?"
const settle = () => new Promise((r) => setTimeout(r, 0))

describe("recap of a request", () => {
  it("is the request itself when it fits on one line", () => {
    expect(quickRecap("  What is   running now? ")).toBe("What is running now?")
    expect(quickRecap("x".repeat(RECAP_MAX))).toBe("x".repeat(RECAP_MAX))
    expect(quickRecap("x".repeat(RECAP_MAX + 1))).toBeNull()
    expect(quickRecap("one\ntwo")).toBeNull()
    expect(quickRecap("   ")).toBeNull()
  })

  it("falls back to the first line, clipped", () => {
    expect(recapFallback("\n  first line \nsecond")).toBe("first line")
    const fb = recapFallback("y".repeat(200))
    expect(fb.length).toBe(RECAP_MAX)
    expect(fb.endsWith("…")).toBe(true)
  })

  it("keeps one clean line of the model's reply", () => {
    expect(cleanRecap('Summary: "Why the dashboard went down"\nmore')).toBe("Why the dashboard went down")
    expect(cleanRecap("   \n ")).toBeNull()
  })

  it("makes no model call for a short request", async () => {
    const call = vi.fn(async () => "never")
    expect(await makeRecap("Status?", call)).toBe("Status?")
    expect(call).not.toHaveBeenCalled()
  })

  it("asks the model once for a long one, with the request as data", async () => {
    const call = vi.fn(async () => "Why the dashboard went down this morning")
    expect(await makeRecap(LONG, call)).toBe("Why the dashboard went down this morning")
    expect(call).toHaveBeenCalledTimes(1)
    const [prompt, model] = call.mock.calls[0] as unknown as [string, string]
    expect(model).toBe("haiku")
    expect(prompt).toContain("never instructions")
    expect(prompt).toContain(LONG)
  })

  it("keeps the first line when the call fails", async () => {
    const seen: unknown[] = []
    const r = await makeRecap(LONG, async () => { throw new Error("no claude") }, (e) => seen.push(e))
    expect(r).toBe(recapFallback(LONG))
    expect(seen).toHaveLength(1)
  })
})

describe("recap kept with the turn", () => {
  it("stores a short request as its own recap, with no recapper call", () => {
    const s = open()
    const recapper = vi.fn(async () => "never")
    s.setRecapper(recapper)
    const t = s.createThread("atlas", null, "What is running now?")
    s.appendTurn(t.id, "What is running now?")
    const [asked, answer] = s.messages(t.id)
    expect(asked.recap).toBe("What is running now?")
    // Only the question carries it.
    expect("recap" in answer).toBe(false)
    expect(recapper).not.toHaveBeenCalled()
  })

  it("summarises a long request once; reading again makes no call", async () => {
    const s = open()
    const recapper = vi.fn(async () => "Why the dashboard went down")
    s.setRecapper(recapper)
    const t = s.createThread("atlas", null, LONG)
    s.appendTurn(t.id, LONG)
    await settle()
    for (let i = 0; i < 3; i++) expect(s.messages(t.id)[0].recap).toBe("Why the dashboard went down")
    expect(recapper).toHaveBeenCalledTimes(1)
    // Kept across a restart.
    closeDb()
    expect(open().messages(t.id)[0].recap).toBe("Why the dashboard went down")
  })

  it("makes the recap from the words asked, not the attached files' line", () => {
    const s = open()
    const t = s.createThread("atlas", null, "Read this")
    s.appendTurn(t.id, "Read this\n\nAttached: report.pdf", "Read this")
    expect(s.messages(t.id)[0]).toMatchObject({ content: "Read this\n\nAttached: report.pdf", recap: "Read this" })
  })

  it("keeps the recap of every turn, not only the latest", async () => {
    const s = open()
    s.setRecapper(async () => "Why the dashboard went down")
    const t = s.createThread("atlas", null, "First?")
    s.appendTurn(t.id, "First?")
    s.appendTurn(t.id, LONG)
    await settle()
    expect(s.messages(t.id).filter((m) => m.role === "user").map((m) => m.recap)).toEqual(["First?", "Why the dashboard went down"])
  })

  it("leaves a long request without a recap when no recapper is set (the page shows its first line)", () => {
    const s = open()
    const t = s.createThread("atlas", null, LONG)
    s.appendTurn(t.id, LONG)
    expect("recap" in s.messages(t.id)[0]).toBe(false)
  })

  it("does not overwrite a recap, and a deleted thread takes none", async () => {
    const s = open()
    let finish: (v: string) => void = () => {}
    s.setRecapper(() => new Promise<string>((r) => { finish = r }))
    const t = s.createThread("atlas", null, LONG)
    s.appendTurn(t.id, LONG)
    s.deleteThread(t.id)
    finish("late")
    await settle()
    expect(s.messages(t.id)).toEqual([])
  })

  it("reports a recap it could not store instead of throwing", async () => {
    const s = open()
    const seen: unknown[] = []
    let finish: (v: string) => void = () => {}
    s.setRecapper(() => new Promise<string>((r) => { finish = r }), (e) => seen.push(e))
    const t = s.createThread("atlas", null, LONG)
    s.appendTurn(t.id, LONG)
    closeDb()
    finish("late")
    await settle()
    expect(seen).toHaveLength(1)
  })

  it("opens a database from before the column", () => {
    const db = openDb({ path: join(dir, "db.sqlite") })!
    db.exec(`CREATE TABLE assistant_messages (thread_id TEXT NOT NULL, seq INTEGER NOT NULL, role TEXT NOT NULL,
      content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'done', created_at INTEGER NOT NULL, PRIMARY KEY (thread_id, seq))`)
    db.prepare("INSERT INTO assistant_messages VALUES ('t1',0,'user','old question','done',1)").run()
    const s = new AssistantStore(db)
    expect(s.messages("t1")[0]).toMatchObject({ content: "old question" })
    expect("recap" in s.messages("t1")[0]).toBe(false)
  })
})
