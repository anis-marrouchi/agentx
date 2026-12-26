import { beforeEach, describe, expect, it, vi } from "vitest"

const calls = vi.hoisted(() => [] as string[])
vi.mock("v8", async (load) => {
  const real = await load<typeof import("v8")>()
  const setFlagsFromString = (flag: string) => { calls.push(flag) }
  return { ...real, setFlagsFromString, default: { ...real, setFlagsFromString } }
})
vi.mock("../src/utils/workspace-env", () => ({ loadEnvFileIntoProcess: () => {} }))
vi.mock("../src/daemon/board-dashboard", () => ({ startBoardDashboard: () => { calls.push("start") } }))

import { board } from "../src/commands/board"

describe("board serve memory (#3855)", () => {
  beforeEach(() => { calls.length = 0 })

  it("keeps the heap tight before the dashboard starts", async () => {
    await board.parseAsync(["serve", "--port", "4999"], { from: "user" })
    expect(calls).toEqual(["--optimize-for-size", "start"])
  })
})
