import { describe, it, expect, vi } from "vitest"
import { SlackAdapter, type SlackSocket } from "../src/channels/slack"
import {
  fromSlackText, toSlackMrkdwn, parseSlackChatId, slackChatId, slackReactionName,
} from "../src/channels/slack-format"
import type { IncomingMessage } from "../src/channels/types"

// --- fakes -----------------------------------------------------------------

type Call = { method: string; body: any; auth: string }

function fakeSlack(over: Record<string, (body: any, n: number) => { status?: number; json?: any; headers?: Record<string, string> }> = {}) {
  const calls: Call[] = []
  const counts: Record<string, number> = {}
  const fetchImpl = (async (url: string, init: any) => {
    const method = String(url).replace("https://slack.com/api/", "")
    const body = JSON.parse(init.body)
    calls.push({ method, body, auth: init.headers.Authorization })
    counts[method] = (counts[method] ?? 0) + 1
    const custom = over[method]?.(body, counts[method])
    const defaults: Record<string, () => any> = {
      "auth.test": () => ({ ok: true, user_id: "UBOT", team_id: "T1", user: "agentx", team: "Noqta" }),
      "apps.connections.open": () => ({ ok: true, url: "wss://fake" }),
      "users.info": () => ({ ok: true, user: { name: "alice", profile: { display_name: "Alice" } } }),
      "chat.postMessage": () => ({ ok: true, ts: `100.${counts[method]}`, channel: String(body.channel).startsWith("U") ? "D1" : body.channel }),
    }
    const status = custom?.status ?? 200
    const json = custom?.json ?? defaults[method]?.() ?? { ok: true }
    const headers = new Map(Object.entries(custom?.headers ?? {}))
    return { status, ok: status < 400, headers: { get: (k: string) => headers.get(k) ?? null }, json: async () => json } as any
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

class FakeSocket implements SlackSocket {
  sent: string[] = []
  closed = false
  onopen: ((ev: unknown) => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onclose: ((ev: unknown) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  send(d: string) { this.sent.push(d) }
  close() { this.closed = true; this.onclose?.({}) }
}

async function started(config: Partial<ConstructorParameters<typeof SlackAdapter>[0]> = {}, over = {}) {
  const { fetchImpl, calls } = fakeSlack(over)
  const sockets: FakeSocket[] = []
  const onDown = vi.fn()
  const logs: string[] = []
  const adapter = new SlackAdapter(
    { botToken: "xoxb-secret", appToken: "xapp-secret", allowFrom: ["U1"], ...config },
    (m) => logs.push(m),
    { fetch: fetchImpl, socket: () => { const s = new FakeSocket(); sockets.push(s); return s }, onDown, sleep: async () => {}, random: () => 0 },
  )
  const got: IncomingMessage[] = []
  adapter.onMessage(async (m) => { got.push(m) })
  await adapter.start()
  await new Promise((r) => setTimeout(r, 0))
  return { adapter, calls, sockets, got, onDown, logs }
}

const frame = (event: any, id = `Ev${Math.random()}`) =>
  JSON.stringify({ type: "events_api", envelope_id: `env-${id}`, payload: { event_id: id, team_id: "T1", event } })

// --- format ----------------------------------------------------------------

describe("slack-format", () => {
  it("drops the bot mention, keeps @agent text, unescapes and opens links", () => {
    const t = fromSlackText("<@UBOT> ask @atlas about <https://x.tld/a|the doc> &amp; <#C9|general> <@U2>", "UBOT", { U2: "Sam" })
    expect(t).toBe("ask @atlas about the doc (https://x.tld/a) & #general @Sam")
  })

  it("turns Markdown into mrkdwn and leaves code alone", () => {
    const md = "# Title\n**bold** and *it* and [link](https://a.tld) a<b\n```ts\nconst x = a**b**\n```\n- item `x<y`"
    expect(toSlackMrkdwn(md)).toBe("*Title*\n*bold* and _it_ and <https://a.tld|link> a&lt;b\n```\nconst x = a**b**\n```\n• item `x&lt;y`")
  })

  it("round-trips a thread chat id", () => {
    expect(parseSlackChatId(slackChatId("C1", "171.5"))).toEqual({ channel: "C1", threadTs: "171.5" })
    expect(parseSlackChatId("D1")).toEqual({ channel: "D1" })
  })

  it("maps reaction emoji to names", () => {
    expect(slackReactionName("👀")).toBe("eyes")
    expect(slackReactionName(":tada:")).toBe("tada")
    expect(slackReactionName("🦄")).toBeUndefined()
  })
})

// --- adapter ---------------------------------------------------------------

describe("SlackAdapter inbound", () => {
  it("signs in, opens the socket, acks each envelope and routes a DM", async () => {
    const { calls, sockets, got, adapter } = await started({ agentBinding: "cx" })
    expect(calls.map((c) => c.method).slice(0, 2)).toEqual(["auth.test", "apps.connections.open"])
    expect(calls[0].auth).toBe("Bearer xoxb-secret")
    expect(calls[1].auth).toBe("Bearer xapp-secret")
    await adapter.handleFrame(JSON.stringify({ type: "hello" }))
    expect(adapter.health()).toEqual({ up: true })
    await adapter.handleFrame(frame({ type: "message", channel_type: "im", channel: "D1", user: "U1", text: "hi", ts: "1.1" }, "E1"))
    expect(sockets[0].sent).toContain(JSON.stringify({ envelope_id: "env-E1" }))
    expect(got).toHaveLength(1)
    expect(got[0]).toMatchObject({ channel: "slack", id: "1.1", text: "hi", sender: { id: "U1", name: "Alice" } })
    expect(got[0].group).toBeUndefined()
  })

  it("drops a repeated event id and the app_mention twin of a channel message", async () => {
    const { adapter, got } = await started()
    const ev = { type: "message", channel_type: "channel", channel: "C1", user: "U1", text: "<@UBOT> hello", ts: "2.1" }
    await adapter.handleFrame(frame(ev, "E2"))
    await adapter.handleFrame(frame(ev, "E2"))
    await adapter.handleFrame(frame({ ...ev, type: "app_mention" }, "E3"))
    expect(got).toHaveLength(1)
    expect(got[0].group).toEqual({ id: "C1:2.1", name: "C1" })
    expect(got[0].text).toBe("hello")
  })

  it("drops own, edited and unmentioned channel messages; takes thread follow-ups", async () => {
    const { adapter, got } = await started()
    await adapter.handleFrame(frame({ type: "message", channel: "C1", user: "UBOT", text: "mine", ts: "3.1" }))
    await adapter.handleFrame(frame({ type: "message", subtype: "message_changed", channel: "C1", user: "U1", ts: "3.2" }))
    await adapter.handleFrame(frame({ type: "message", channel: "C1", user: "U1", text: "chatter", ts: "3.3" }))
    expect(got).toHaveLength(0)
    await adapter.handleFrame(frame({ type: "app_mention", channel: "C1", user: "U1", text: "<@UBOT> start", ts: "3.4" }))
    // Not answered yet: a follow-up without a mention is dropped.
    await adapter.handleFrame(frame({ type: "message", channel: "C1", user: "U1", text: "too early", ts: "3.41", thread_ts: "3.4" }))
    await adapter.send({ channel: "slack", chatId: "C1:3.4", text: "on it" })
    await adapter.handleFrame(frame({ type: "message", channel: "C1", user: "U1", text: "and more", ts: "3.5", thread_ts: "3.4" }))
    await adapter.handleFrame(frame({ type: "message", channel: "C1", user: "U1", text: "other thread", ts: "3.6", thread_ts: "9.9" }))
    expect(got.map((m) => [m.text, m.group?.id])).toEqual([["start", "C1:3.4"], ["and more", "C1:3.4"]])
  })

  it("is closed with no allowFrom, and allows by team id or *", async () => {
    const closed = await started({ allowFrom: [] })
    await closed.adapter.handleFrame(frame({ type: "message", channel_type: "im", channel: "D1", user: "U1", text: "hi", ts: "4.1" }))
    expect(closed.got).toHaveLength(0)
    expect(closed.logs.some((l) => l.includes("not in allowFrom"))).toBe(true)
    const team = await started({ allowFrom: ["T1"] })
    await team.adapter.handleFrame(frame({ type: "message", channel_type: "im", channel: "D2", user: "U7", team: "T1", text: "hi", ts: "4.2" }))
    expect(team.got).toHaveLength(1)
    const guest = await started({ allowFrom: ["T1"] })
    await guest.adapter.handleFrame(frame({ type: "message", channel_type: "im", channel: "D3", user: "U8", team: "T2", text: "hi", ts: "4.3" }))
    expect(guest.got).toHaveLength(0)
  })

  it("drops a sender with no team fields even when allowFrom names our team", async () => {
    const { adapter, got, logs } = await started({ allowFrom: ["T_OURS"] })
    const ev = { type: "message", channel_type: "im", channel: "D4", user: "U9", text: "hi", ts: "4.4" }
    await adapter.handleFrame(JSON.stringify({ type: "events_api", envelope_id: "env-E44", payload: { event_id: "E44", team_id: "T_OURS", event: ev } }))
    expect(got).toHaveLength(0)
    expect(logs.some((l) => l.includes("U9 not in allowFrom"))).toBe(true)
  })

  it("keeps to the channels list when one is set", async () => {
    const { adapter, got } = await started({ channels: ["C2"] })
    await adapter.handleFrame(frame({ type: "app_mention", channel: "C1", user: "U1", text: "<@UBOT> x", ts: "5.1" }))
    await adapter.handleFrame(frame({ type: "app_mention", channel: "C2", user: "U1", text: "<@UBOT> y", ts: "5.2" }))
    expect(got.map((m) => m.text)).toEqual(["y"])
  })

  it("marks messages from other bots", async () => {
    const { adapter, got } = await started({ allowFrom: ["*"] })
    await adapter.handleFrame(frame({ type: "app_mention", channel: "C1", user: "U5", bot_id: "B5", text: "<@UBOT> @atlas go", ts: "6.1" }))
    expect(got[0].sender.isBot).toBe(true)
    expect(got[0].text).toBe("@atlas go")
  })

  it("opens a new socket when Slack says disconnect", async () => {
    const { adapter, sockets } = await started()
    await adapter.handleFrame(JSON.stringify({ type: "disconnect", reason: "refresh_requested" }))
    await new Promise((r) => setTimeout(r, 0))
    expect(sockets).toHaveLength(2)
    expect(sockets[0].closed).toBe(true)
  })

  it("reconnects after the socket drops", async () => {
    const { sockets } = await started()
    sockets[0].onclose?.({})
    await new Promise((r) => setTimeout(r, 0))
    expect(sockets).toHaveLength(2)
  })
})

describe("SlackAdapter outbound", () => {
  it("replies in the thread from the chat id, in mrkdwn", async () => {
    const { adapter, calls } = await started()
    const id = await adapter.send({ channel: "slack", chatId: "C1:7.1", text: "**done**" })
    const post = calls.find((c) => c.method === "chat.postMessage")!
    expect(post.body).toMatchObject({ channel: "C1", thread_ts: "7.1", text: "*done*" })
    expect(id).toBe("100.1")
  })

  it("posts to a DM channel, splits long text and edits by ts", async () => {
    const { adapter, calls } = await started()
    await adapter.handleFrame(frame({ type: "message", channel_type: "im", channel: "D1", user: "U1", text: "hi", ts: "8.1" }))
    await adapter.send({ channel: "slack", chatId: "U1", text: "a ".repeat(3000) })
    const posts = calls.filter((c) => c.method === "chat.postMessage")
    expect(posts).toHaveLength(2)
    expect(posts.every((p) => p.body.channel === "D1" && !p.body.thread_ts)).toBe(true)
    expect(await adapter.editMessage("U1", "100.1", "new")).toBe(true)
    expect(calls.find((c) => c.method === "chat.update")!.body).toEqual({ channel: "D1", ts: "100.1", text: "new" })
  })

  it("reacts with a Slack name and skips emoji it cannot name", async () => {
    const { adapter, calls } = await started()
    await adapter.react("C1:1.1", "1.1", "👀")
    await adapter.react("C1:1.1", "1.1", "🦄")
    const r = calls.filter((c) => c.method === "reactions.add")
    expect(r).toHaveLength(1)
    expect(r[0].body).toEqual({ channel: "C1", timestamp: "1.1", name: "eyes" })
  })

  it("waits Retry-After on 429, then sends", async () => {
    const { adapter, calls, logs } = await started({}, {
      "chat.postMessage": (_b: any, n: number) => n === 1 ? { status: 429, headers: { "retry-after": "2" } } : { json: { ok: true, ts: "9.9", channel: "C1" } },
    })
    expect(await adapter.send({ channel: "slack", chatId: "C1", text: "x" })).toBe("9.9")
    expect(calls.filter((c) => c.method === "chat.postMessage")).toHaveLength(2)
    expect(logs.some((l) => l.includes("rate limited, waiting 2s"))).toBe(true)
  })
})

describe("SlackAdapter sign-in", () => {
  it("retries a failed sign-in before it opens the socket", async () => {
    const { adapter, sockets, calls, onDown } = await started({}, {
      "auth.test": (_b: any, n: number) => n === 1 ? { status: 500 } : {},
    })
    await new Promise((r) => setTimeout(r, 0))
    expect(calls.filter((c) => c.method === "auth.test")).toHaveLength(2)
    expect(sockets).toHaveLength(1)
    expect(adapter.identity().botUserId).toBe("UBOT")
    expect(onDown).not.toHaveBeenCalled()
  })
})

describe("SlackAdapter token refused", () => {
  it("stops, reports down once and never logs a token", async () => {
    const { adapter, onDown, sockets, logs } = await started({}, { "auth.test": () => ({ json: { ok: false, error: "invalid_auth" } }) })
    expect(sockets).toHaveLength(0)
    expect(adapter.health().up).toBe(false)
    expect(adapter.health().reason).toContain("invalid_auth")
    expect(onDown).toHaveBeenCalledTimes(1)
    expect(logs.join("\n")).not.toMatch(/xoxb-|xapp-/)
  })

  it("goes down when a send finds the token revoked", async () => {
    const { adapter, onDown } = await started({}, { "chat.postMessage": () => ({ json: { ok: false, error: "token_revoked" } }) })
    await expect(adapter.send({ channel: "slack", chatId: "C1", text: "x" })).rejects.toThrow("token_revoked")
    expect(adapter.health().up).toBe(false)
    expect(onDown).toHaveBeenCalledTimes(1)
  })
})
