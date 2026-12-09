import { describe, expect, it } from "vitest"
import { AsyncQueue } from "../src/utils/async-queue"

describe("AsyncQueue (#2765)", () => {
  it("returns a pushed item from next", async () => {
    const q = new AsyncQueue<number>()
    q.push(1)
    expect(await q.next()).toEqual({ value: 1, done: false })
  })

  it("resolves a waiting next with a later push", async () => {
    const q = new AsyncQueue<number>()
    const waiting = q.next()
    q.push(2)
    expect(await waiting).toEqual({ value: 2, done: false })
  })

  it("serves several waiters in order", async () => {
    const q = new AsyncQueue<string>()
    const a = q.next(), b = q.next(), c = q.next()
    q.push("a"); q.push("b"); q.push("c")
    expect((await Promise.all([a, b, c])).map((r) => r.value)).toEqual(["a", "b", "c"])
  })

  it("resolves pending waiters with done on close", async () => {
    const q = new AsyncQueue<number>()
    const a = q.next(), b = q.next()
    q.close()
    expect(await a).toMatchObject({ done: true })
    expect(await b).toMatchObject({ done: true })
  })

  it("still returns items pushed before close, then done", async () => {
    const q = new AsyncQueue<number>()
    q.push(1); q.push(2)
    q.close()
    expect(await q.next()).toEqual({ value: 1, done: false })
    expect(await q.next()).toEqual({ value: 2, done: false })
    expect(await q.next()).toMatchObject({ done: true })
  })

  it("ignores a push after close", async () => {
    const q = new AsyncQueue<number>()
    q.close()
    q.push(3)
    expect(await q.next()).toMatchObject({ done: true })
  })

  it("ends a for await loop after close", async () => {
    const q = new AsyncQueue<number>()
    q.push(1); q.push(2)
    setTimeout(() => { q.push(3); q.close() }, 0)
    const seen: number[] = []
    for await (const n of q) seen.push(n)
    expect(seen).toEqual([1, 2, 3])
  })
})
