import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { Readable } from "stream"
import type { IncomingMessage, ServerResponse } from "http"
import { handleAdminApi } from "../src/daemon/admin-panel"
import { daemonConfigSchema } from "../src/daemon/config"

// #2667: the Bot username asked for in Settings › Channels is saved.
describe("Telegram account bot username (#2667)", () => {
  const prev = process.cwd()
  let dir = ""
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agentx-tg-user-"))
    writeFileSync(join(dir, "agentx.json"), JSON.stringify({ node: { id: "n", name: "n" }, agents: { cx: { name: "Customer Desk", workspace: "agents/cx" } } }))
    process.chdir(dir)
  })
  afterEach(() => { process.chdir(prev); rmSync(dir, { recursive: true, force: true }) })

  async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
    const req = Object.assign(Readable.from(body === undefined ? [] : [JSON.stringify(body)]), { method }) as unknown as IncomingMessage
    let status = 0, out = ""
    const res = { writeHead: (s: number) => { status = s; return res }, end: (b: string) => { out = b } } as unknown as ServerResponse
    await handleAdminApi(req, res, path)
    return { status, body: out ? JSON.parse(out) : null }
  }
  const saved = () => JSON.parse(readFileSync(join(dir, "agentx.json"), "utf-8")).channels.telegram.accounts
  const row = async (id: string) => (await call("GET", "/api/admin/state")).body.telegram.accounts.find((a: any) => a.id === id)

  it("saves the username on add, without a leading @, and shows it on the row", async () => {
    const r = await call("POST", "/api/admin/channels/telegram", { id: "support", agentBinding: "cx", botUsername: " @support_bot ", botTokenEnv: "TG_SUPPORT" })
    expect(r.status).toBe(200)
    expect(saved().support).toEqual({ token: "${TG_SUPPORT}", agentBinding: "cx", botUsername: "support_bot" })
    expect((await row("support")).botUsername).toBe("support_bot")
  })

  it("leaves the key out when the field is empty", async () => {
    await call("POST", "/api/admin/channels/telegram", { id: "sales", agentBinding: "cx", botUsername: "", botTokenEnv: "TG_SALES" })
    expect(saved().sales).toEqual({ token: "${TG_SALES}", agentBinding: "cx" })
    expect((await row("sales")).botUsername).toBe("")
  })

  it("changes and clears it on edit", async () => {
    await call("POST", "/api/admin/channels/telegram", { id: "support", agentBinding: "cx", botTokenEnv: "TG_SUPPORT" })
    await call("PATCH", "/api/admin/channels/telegram", { id: "support", patch: { botUsername: "@help_bot" } })
    expect(saved().support.botUsername).toBe("help_bot")
    expect((await row("support")).botUsername).toBe("help_bot")
    await call("PATCH", "/api/admin/channels/telegram", { id: "support", patch: { botUsername: "" } })
    expect(saved().support).not.toHaveProperty("botUsername")
  })

  it("the config schema keeps it", () => {
    const acc = { token: "${TG_SUPPORT}", agentBinding: "cx", botUsername: "support_bot" }
    const parsed = daemonConfigSchema.parse({ node: { id: "n", name: "n" }, channels: { telegram: { enabled: true, accounts: { support: acc } } } })
    expect(parsed.channels.telegram?.accounts.support.botUsername).toBe("support_bot")
  })
})
