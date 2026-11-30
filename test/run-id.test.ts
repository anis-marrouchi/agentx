import { describe, expect, it } from "vitest"
import { isTraceId, recordIdForTrace, runIdTime, traceDays, TRACE_AFTER_RUN_MS } from "../src/agents/run-id"
import { decodeTime, newEventId } from "../src/intent/ulid"

// Real-shaped ids (#2101 R18): a run id is `<epoch ms>-<random>`, its trace
// id a ULID made a moment after the run started.
const RUN_AT = 1796021137155
const TRACE = newEventId(RUN_AT + 40)

describe("run ids and trace ids", () => {
  it("tells a trace id from a run id", () => {
    expect(isTraceId("01M8NK7BR4M7RVNBF1BJAT1ZAV")).toBe(true)
    expect(isTraceId("1796021137155-o9zy5l")).toBe(false)
    expect(runIdTime("1796021137155-o9zy5l")).toBe(RUN_AT)
    expect(runIdTime("01M8NK7BR4M7RVNBF1BJAT1ZAV")).toBeNull()
  })
  it("lists the trace's day and the next, where its record is filed", () => {
    const day = new Date(decodeTime(TRACE)).toISOString().slice(0, 10)
    expect(traceDays(TRACE)[0]).toBe(day)
    expect(traceDays(TRACE)).toHaveLength(2)
  })
})

describe("recordIdForTrace", () => {
  const ids = [`${RUN_AT - 5_000}-aaaaaa`, `${RUN_AT}-o9zy5l`, `${RUN_AT + 9_000}-later1`, "not-a-run-id"]
  it("matches the record that keeps the trace id, even when another is nearer", () => {
    const recs: Record<string, { traceId?: string }> = {
      [`${RUN_AT}-o9zy5l`]: { traceId: newEventId(RUN_AT + 10) },
      [`${RUN_AT - 5_000}-aaaaaa`]: { traceId: TRACE },
    }
    expect(recordIdForTrace(TRACE, ids, (id) => recs[id] ?? null)).toBe(`${RUN_AT - 5_000}-aaaaaa`)
  })
  it("matches an older record (no trace id kept) by time: the nearest run started before the trace", () => {
    expect(recordIdForTrace(TRACE, ids, () => ({}))).toBe(`${RUN_AT}-o9zy5l`)
  })
  it("finds nothing for a run started after the trace or too long before it", () => {
    expect(recordIdForTrace(TRACE, [`${RUN_AT + 9_000}-later1`], () => ({}))).toBeNull()
    expect(recordIdForTrace(TRACE, [`${RUN_AT - TRACE_AFTER_RUN_MS - 1}-old123`], () => ({}))).toBeNull()
    expect(recordIdForTrace("1796021137155-o9zy5l", ids, () => ({}))).toBeNull()
  })
})
