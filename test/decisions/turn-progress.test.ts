import { describe, expect, it } from "vitest"
import { turnProgressState } from "../../src/decisions/seats/turn-progress"

// #3962: the page says what each decision sends, so a step's input is cut and
// its passwords are taken out, as its result's are.
describe("what the stuck-work decision sends", () => {
  const url = "git clone https://shop:hunter22hunter@example.com/shop.git"
  const state = (input: string) => JSON.stringify(turnProgressState({
    agent: "a", request: "r", elapsedMinutes: 1, budgetMinutes: 5, trigger: "repetition",
    steps: [{ tool: "Bash", input, result: input }], repeated: { call: `Bash(${input})`, times: 3 },
  }))

  it("leaves out a password in a command, in the steps and in the repeated call", () => {
    const sent = state(url)
    expect(sent).not.toContain("hunter22")
    expect(sent.match(/\[redacted\]/g)).toHaveLength(3)
  })

  it("cuts a long command to 300 characters", () => {
    expect(state("x".repeat(5_000)).length).toBeLessThan(1_300)
  })
})
