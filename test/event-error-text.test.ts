import { describe, it, expect } from "vitest"
import { eventErrorText } from "../src/agents/registry"

describe("eventErrorText (CX first-run test, #2640)", () => {
  it("reads an object error instead of printing [object Object]", () => {
    expect(eventErrorText({ type: "turn.failed", error: { message: "401 Unauthorized" } })).toBe("401 Unauthorized")
    expect(eventErrorText({ type: "error", message: "boom" })).toBe("boom")
    expect(eventErrorText({ type: "error", error: { error: { message: "deep" } } })).toBe("deep")
  })
})
