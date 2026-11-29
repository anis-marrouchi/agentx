import { describe, it, expect } from "vitest"
import { friendlyModelError, renderFriendlyError } from "../src/agents/error-map"

describe("friendlyModelError", () => {
  it("classifies the Max-plan 'out of extra usage' as overage_disabled (retryable)", () => {
    const raw = `API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"You're out of extra usage. Add more at claude.ai/settings/usage and keep going."},"request_id":"req_011Ca9URBqUgBLHZHw8dCdRU"}`
    const f = friendlyModelError(raw)
    expect(f.kind).toBe("overage_disabled")
    expect(f.retryable).toBe(true)
    expect(f.message).toMatch(/overage/i)
    expect(f.fix).toMatch(/claude\.ai\/settings\/usage/)
  })

  it("still classifies generic 'out of credits' as out_of_credits (non-retryable)", () => {
    const raw = `API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"credits exhausted, top up your account"}}`
    const f = friendlyModelError(raw)
    expect(f.kind).toBe("out_of_credits")
    expect(f.retryable).toBe(false)
    expect(f.fix).toMatch(/billing|claude\.ai\/settings\/usage/)
  })

  it("classifies invalid api key", () => {
    const raw = `API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}`
    const f = friendlyModelError(raw)
    expect(f.kind).toBe("auth")
    expect(f.retryable).toBe(false)
    expect(f.fix).toContain("ANTHROPIC_API_KEY")
  })

  it("flags overloaded_error as retryable", () => {
    const raw = `API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`
    const f = friendlyModelError(raw)
    expect(f.kind).toBe("overloaded")
    expect(f.retryable).toBe(true)
  })

  it("flags 429 rate_limit_error as retryable", () => {
    const raw = `API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"rate limited"}}`
    const f = friendlyModelError(raw)
    expect(f.kind).toBe("rate_limit")
    expect(f.retryable).toBe(true)
  })

  it("classifies context-too-large", () => {
    const raw = `API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 250000 tokens > 200000"}}`
    const f = friendlyModelError(raw)
    expect(f.kind).toBe("context_too_large")
    expect(f.fix).toMatch(/clear session|bigger context/i)
  })

  it("passes through our own timeout text", () => {
    const raw = "Claude Code timed out after 20m (SIGTERM). Bump agent.maxExecutionMinutes for \"devops\" if tasks need longer."
    const f = friendlyModelError(raw)
    expect(f.kind).toBe("timeout")
    expect(f.retryable).toBe(true)
  })

  it("classifies 'Not logged in · Please run /login' as retryable auth", () => {
    const raw = "Not logged in · Please run /login"
    const f = friendlyModelError(raw)
    expect(f.kind).toBe("auth")
    expect(f.retryable).toBe(true)
    expect(f.message).toMatch(/logged out/i)
    expect(f.fix).toMatch(/\/login/)
  })

  it("falls back to 'unknown' for unstructured text", () => {
    const f = friendlyModelError("Random wall of noise that isn't an API error at all.")
    expect(f.kind).toBe("unknown")
    expect(f.retryable).toBe(false)
  })

  it("classifies the bare 'Credit balance is too low' phrasing (plain text, no JSON envelope)", () => {
    const f = friendlyModelError("Credit balance is too low")
    expect(f.kind).toBe("out_of_credits")
    expect(f.retryable).toBe(false)
    expect(f.fix).toMatch(/billing|claude\.ai\/settings\/usage/)
  })

  it("classifies 'Credit balance is too low' inside the standard API JSON envelope", () => {
    const raw = `API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}`
    const f = friendlyModelError(raw)
    expect(f.kind).toBe("out_of_credits")
  })

  it("classifies the v2.1.x 'specified API usage limits' cap message", () => {
    const raw = "API Error: 400 You have reached your specified API usage limits. You will regain access on 2026-06-01 at 00:00 UTC."
    const f = friendlyModelError(raw)
    expect(f.kind).toBe("usage_cap")
    expect(f.retryable).toBe(false)
    expect(f.message).toMatch(/cap exhausted/i)
    expect(f.message).toMatch(/2026-06-01/)
    expect(f.fix).toMatch(/claude\.ai\/settings\/usage/)
  })

  it("renders a single actionable line", () => {
    const raw = `API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"You're out of extra usage"}}`
    const rendered = renderFriendlyError(friendlyModelError(raw))
    expect(rendered).toMatch(/overage/i)
    expect(rendered).toMatch(/—/)
    expect(rendered.length).toBeLessThan(400)
  })
})

describe("readable account errors in the Hub (CX first-run test, #2640)", () => {
  it("a bare Codex 401 reads as a sign-in problem, without the cf-ray id", () => {
    const f = friendlyModelError("unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, cf-ray: 9a1b2c3d4e5f-MRS")
    expect(f.kind).toBe("auth")
    expect(f.message).toMatch(/not signed in/)
    expect(f.fix).toMatch(/codex login/)
    expect(renderFriendlyError(f)).not.toContain("cf-ray")
  })

  it("an unknown error drops request ids", () => {
    expect(friendlyModelError("something odd happened, request_id: req_0123abc").message).not.toMatch(/req_0123abc/)
  })
})

describe("eventErrorText", () => {
  it("reads an object error instead of printing [object Object]", async () => {
    const { eventErrorText } = await import("../src/agents/registry")
    expect(eventErrorText({ type: "turn.failed", error: { message: "401 Unauthorized" } })).toBe("401 Unauthorized")
    expect(eventErrorText({ type: "error", message: "boom" })).toBe("boom")
    expect(eventErrorText({ type: "error", error: { error: { message: "deep" } } })).toBe("deep")
  })
})
