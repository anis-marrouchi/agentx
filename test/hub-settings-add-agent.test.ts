// Settings › General › Add agent gets a picture and a computer (#2101 R6):
// the agent is made on the picked machine through the dashboard's peer
// proxy, then its picture goes up to the same machine.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { agmComputerHeaders, agmField, agmFields, agmPicturePath, agmPictureProblem } from "../src/agents/agent-form"
import { computerChoices } from "../src/daemon/admin-panel"
import { AddAgentForm, EMPTY, addAgent, addedText, type Call } from "../src/hub/settings/AddAgentDialog"
import { computersOf } from "../src/hub/settings/GeneralPane"
import { TooltipProvider } from "../src/hub/ui"

const MB = 1024 * 1024

describe("the one agent form: picture and computer", () => {
  it("lists both as new-agent fields with a label and help", () => {
    for (const k of ["picture", "computer"] as const) {
      const f = agmField(k)
      expect(f.only).toBe("new")
      expect(f.group).toBe("basic")
      expect(f.label).toBeTruthy()
      expect(f.help).toBeTruthy()
    }
    expect(agmFields().filter((f) => f.key === "picture" || f.key === "computer")).toHaveLength(2)
  })

  it("checks a picked picture with the server's sentences", () => {
    expect(agmPictureProblem(null)).toBe("")
    expect(agmPictureProblem({ size: 2000, type: "image/png" })).toBe("")
    expect(agmPictureProblem({ size: 2000, type: "image/jpeg" })).toBe("")
    expect(agmPictureProblem({ size: MB, type: "image/webp" })).toBe("")
    expect(agmPictureProblem({ size: 2000, type: "image/svg+xml" })).toBe("SVG pictures are not accepted. Use a PNG, JPEG or WebP file.")
    expect(agmPictureProblem({ size: 2000, type: "application/pdf" })).toBe("That file is not a picture. Use a PNG, JPEG or WebP file.")
    expect(agmPictureProblem({ size: 0, type: "image/png" })).toBe("The file is empty. Use a PNG, JPEG or WebP picture.")
    expect(agmPictureProblem({ size: 2.5 * MB, type: "image/png" })).toBe("The picture is 2.5 MB; the limit is 1 MB. Make it smaller and try again.")
  })

  it("sends a call to another computer by X-Agentx-Peer, none for this one", () => {
    expect(agmComputerHeaders("")).toEqual({})
    expect(agmComputerHeaders(undefined)).toEqual({})
    expect(agmComputerHeaders("http://vps-1:18800")).toEqual({ "X-Agentx-Peer": "http://vps-1:18800" })
    expect(agmPicturePath("sales")).toBe("/api/admin/pictures/agent/sales")
  })
})

describe("the server's list of computers", () => {
  it("is this machine first, then each dashboard peer the proxy holds a token for, no token sent", () => {
    const list = computerChoices({
      node: { name: "studio" },
      dashboard: { daemons: [
        { url: "http://vps-1:18800/", name: "vps-1", token: "${VPS_TOKEN}" },
        { url: "http://vps-1:18800", name: "vps-1 again", dashboardToken: "x" },
        { url: "http://laptop:18800", name: "laptop" },
        { url: "http://pi:18800", dashboardToken: "y" },
      ] },
    })
    expect(list).toEqual([
      { id: "", name: "studio", here: true },
      { id: "http://vps-1:18800", name: "vps-1" },
      { id: "http://pi:18800", name: "http://pi:18800" },
    ])
    expect(JSON.stringify(list)).not.toContain("VPS_TOKEN")
  })

  it("is this machine alone with no peers or no config", () => {
    expect(computerChoices({})).toEqual([{ id: "", name: "This computer", here: true }])
    expect(computerChoices(null)).toEqual([{ id: "", name: "This computer", here: true }])
  })

  it("Settings falls back to this machine when an older daemon sends no list", () => {
    expect(computersOf(undefined)).toEqual([{ id: "", name: "This computer", here: true }])
    expect(computersOf({ nodeName: "studio" })).toEqual([{ id: "", name: "studio", here: true }])
    const two = [{ id: "", name: "studio", here: true }, { id: "http://vps-1:18800", name: "vps-1" }]
    expect(computersOf({ computers: two })).toEqual(two)
  })
})

function recorder(fail?: (method: string, path: string) => string | undefined) {
  const calls: { method: string; path: string; body: unknown; headers: Record<string, string> }[] = []
  const call: Call = async (method, path, body, headers) => {
    calls.push({ method, path, body, headers })
    const why = fail?.(method, path)
    if (why) throw new Error(why)
    return { summary: "ok" }
  }
  return { calls, call }
}

describe("adding an agent", () => {
  const v = { ...EMPTY, id: "sales", name: "Sales Desk", triggerWords: "@sales" }

  it("on this machine: the agent, then its picture, with no peer header", async () => {
    const { calls, call } = recorder()
    const pic = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" })
    expect(await addAgent(v, pic, call)).toEqual({ warning: "" })
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /api/admin/wall/settings/agents", "PUT /api/admin/pictures/agent/sales"])
    expect(calls[0].body).toMatchObject({ id: "sales", name: "Sales Desk", triggerWords: "@sales", tier: "claude-code" })
    expect(calls[1].body).toBe(pic)
    expect(calls.every((c) => Object.keys(c.headers).length === 0)).toBe(true)
  })

  it("on another computer: every call goes there, public access too", async () => {
    const { calls, call } = recorder()
    const pic = new Blob([new Uint8Array([1])], { type: "image/webp" })
    await addAgent({ ...v, computer: "http://vps-1:18800", public: true }, pic, call)
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /api/admin/wall/settings/agents", "POST /api/admin/wall/settings/agents/access", "PUT /api/admin/pictures/agent/sales",
    ])
    expect(calls.every((c) => c.headers["X-Agentx-Peer"] === "http://vps-1:18800")).toBe(true)
  })

  it("with no picture, sends no picture call", async () => {
    const { calls, call } = recorder()
    await addAgent(v, null, call)
    expect(calls).toHaveLength(1)
  })

  it("a refused agent sends no picture; a refused picture keeps the agent and says so", async () => {
    const refused = recorder((m) => (m === "POST" ? 'Agent "sales" already exists.' : undefined))
    await expect(addAgent(v, new Blob([new Uint8Array([1])], { type: "image/png" }), refused.call)).rejects.toThrow("already exists")
    expect(refused.calls).toHaveLength(1)

    const badPic = recorder((m) => (m === "PUT" ? "The picture could not be read (bad). Try another file." : undefined))
    const r = await addAgent(v, new Blob([new Uint8Array([1])], { type: "image/png" }), badPic.call)
    expect(r.warning).toBe("Its picture was not saved: The picture could not be read (bad). Try another file. Set it again on its profile, on the machine it runs on.")
    expect(addedText("sales", { id: "", name: "studio", here: true }, r.warning)).toBe(
      "Added @sales. It starts after agentx daemon restart --when-idle. Its picture was not saved: The picture could not be read (bad). Try another file. Set it again on its profile, on the machine it runs on.",
    )
  })

  it("names the other computer once it is made there", () => {
    expect(addedText("sales", { id: "http://vps-1:18800", name: "vps-1" }, "")).toBe("Added @sales on vps-1. It starts after agentx daemon restart --when-idle there.")
    expect(addedText("sales", undefined, "")).toBe("Added @sales. It starts after agentx daemon restart --when-idle.")
  })
})

function renderForm(computers: { id: string; name: string; here?: boolean }[]): string {
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(TooltipProvider, null, createElement(AddAgentForm, { taken: [], computers, onCancel: () => {}, onAdded: () => {} }))))
}

describe("the Add agent form", () => {
  it("starts with a blank form and keeps the template details hidden", () => {
    const html = renderForm([{ id: "", name: "This computer", here: true }])
    expect(html).toContain("Start from a template")
    expect(html).toContain("Blank")
    expect(html).not.toContain("After you add it")
  })

  it("shows the picture and computer fields between the name and the wake words", () => {
    const html = renderForm([{ id: "", name: "studio", here: true }, { id: "http://vps-1:18800", name: "vps-1" }])
    expect(html).toContain('data-field="picture"')
    expect(html).toContain('type="file"')
    expect(html).toContain('accept="image/png,image/jpeg,image/webp"')
    expect(html).toContain('data-field="computer"')
    expect(html).toContain("The machine it runs on. Its workspace is made there.")
    const at = (s: string) => html.indexOf(s)
    expect(at("Sales Desk")).toBeLessThan(at('data-field="picture"'))
    expect(at('data-field="picture"')).toBeLessThan(at('data-field="computer"'))
    expect(at('data-field="computer"')).toBeLessThan(at("Wake words"))
  })

  it("with one computer, the picker is off and says where to link more", () => {
    const html = renderForm([{ id: "", name: "studio", here: true }])
    expect(html).toMatch(/data-field="computer"[^>]*disabled|disabled[^>]*data-field="computer"/)
    expect(html).toContain("Only studio is linked. Link more in Settings › Mesh.")
  })
})
