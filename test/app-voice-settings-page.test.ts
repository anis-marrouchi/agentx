import { describe, expect, it, vi } from "vitest"
import { renderAppPage } from "../src/daemon/ui/pages/app"
import { APP_VOICE_SETTINGS_SCRIPT } from "../src/daemon/ui/pages/app-voice-settings.client"

// The phone's Settings page (#3269 PR 2): opened from More, through /api/app/voice/settings.

const view = { general: { phoneMode: "hold", engine: "claude", talkModel: "", jobs: { live: { provider: "claude", model: "haiku", set: true } } }, providers: [{ id: "claude", label: "Agent voice" }, { id: "qwen", label: "Qwen Live", keySet: false }, { id: "gemini", label: "Gemini Live", keySet: true }] }

function phone(route: (method: string, body: any) => { status: number; body: unknown }) {
  const box: any = { innerHTML: "", on: {} as Record<string, (ev: any) => void>, addEventListener(t: string, f: any) { this.on[t] = f } }
  const panel = { hidden: false, querySelector: () => ({ replaceWith: vi.fn() }), appendChild: vi.fn() }
  const document = { getElementById: (id: string) => (id === "panel-settings" ? panel : null), createElement: () => box, addEventListener: vi.fn() }
  const calls: Array<{ method: string; body?: any }> = []
  const fetch = vi.fn(async (_url: string, init?: any) => {
    const method = init?.method ?? "GET", body = init?.body ? JSON.parse(init.body) : undefined
    calls.push({ method, body })
    const r = route(method, body)
    return { ok: r.status < 400, status: r.status, json: async () => r.body }
  })
  new Function("document", "fetch", "window", APP_VOICE_SETTINGS_SCRIPT)(document, fetch, { addEventListener: vi.fn() })
  return { box, calls, settle: () => new Promise((r) => setTimeout(r, 0)) }
}

describe("the phone page ships Settings", () => {
  it("as a More page, and the script parses", () => {
    const html = renderAppPage()
    expect(html).toContain('id="panel-settings"')
    expect(html).toContain('data-more="settings"')
    expect(html).toContain(APP_VOICE_SETTINGS_SCRIPT)
    expect(() => new Function(APP_VOICE_SETTINGS_SCRIPT)).not.toThrow()
  })
})

describe("Settings › Voice", () => {
  it("shows what the computer says, and saves one change as it is made", async () => {
    const p = phone((method, body) => method === "GET"
      ? { status: 200, body: view }
      : { status: 200, body: { general: { ...view.general, ...body.general }, providers: view.providers } })
    await p.settle(); await p.settle()
    expect(p.box.innerHTML).toContain('<option value="hold" selected>')
    expect(p.box.innerHTML).toContain('<option value="claude" selected>')
    expect(p.box.innerHTML).toContain("Its model: haiku.")
    // Which of the two talk models the field is.
    expect(p.box.innerHTML).toContain("For Captions only, lessons and spoken lines, not the live engines.")
    p.box.on.change({ target: { getAttribute: () => "phoneMode", value: "conversation" } })
    await p.settle(); await p.settle()
    expect(p.calls[1]).toEqual({ method: "POST", body: { general: { phoneMode: "conversation" } } })
    expect(p.box.innerHTML).toContain('<option value="conversation" selected>')
    expect(p.box.innerHTML).toContain("Saved.")
  })

  it("changes the engine, and offers none whose key is missing", async () => {
    const p = phone((method, body) => ({ status: 200, body: method === "GET" ? view : { ...view, general: { ...view.general, ...body.general, jobs: { live: null } } } }))
    await p.settle(); await p.settle()
    expect(p.box.innerHTML).toContain('<option value="qwen" disabled>Qwen Live (add its key on the computer)')
    expect(p.box.innerHTML).toContain('<option value="gemini">Gemini Live<')
    p.box.on.change({ target: { getAttribute: () => "engine", value: "gemini" } })
    await p.settle(); await p.settle()
    expect(p.calls[1]).toEqual({ method: "POST", body: { general: { engine: "gemini" } } })
    expect(p.box.innerHTML).toContain('<option value="gemini" selected>')
  })

  it("shows the computer's own reason when a save is refused", async () => {
    const p = phone((method) => method === "GET" ? { status: 200, body: view } : { status: 400, body: { error: "x", errors: [{ message: "The talk model is a name such as opus" }] } })
    await p.settle(); await p.settle()
    p.box.on.change({ target: { getAttribute: () => "talkModel", value: "Bad Name" } })
    await p.settle(); await p.settle()
    expect(p.box.innerHTML).toContain("The talk model is a name such as opus")
  })

  it("says so, with Try again, when the computer cannot be reached", async () => {
    const p = phone(() => ({ status: 502, body: { error: "Could not reach AgentX on this computer." } }))
    await p.settle(); await p.settle()
    expect(p.box.innerHTML).toContain("Could not read the voice settings")
    expect(p.box.innerHTML).toContain("data-vst-retry")
  })
})
