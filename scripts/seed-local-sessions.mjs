#!/usr/bin/env node
// Seeds two Claude Code sessions into a daemon's "On this Mac" list (#2109),
// posting the same hook events the attach hooks post (src/attach/install.ts):
// one answered, one still working. Then one Codex and one Gemini CLI session
// through their status hooks (#2109 S2, src/attach/install-other.ts). Then
// two messages from the Hub to the answered session (#2109 S3): one taken
// with /inbox and answered, one still waiting. For the Hub page check on the demo
// (.github/workflows/wall-pages.yml); the daemon must be on loopback.
//   node scripts/seed-local-sessions.mjs http://127.0.0.1:18921
const base = (process.argv[2] || "http://127.0.0.1:18921").replace(/\/+$/, "")

const post = async (route, body) => {
  const r = await fetch(`${base}${route}?run=`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  if (!r.ok) throw new Error(`${route} answered ${r.status}`)
}

const shop = { session_id: "demo-cc-shop", cwd: "/Users/demo/code/shop", model: "claude-opus-4-5" }
const blog = { session_id: "demo-cc-blog", cwd: "/Users/demo/code/blog" }

await post("/attach/session-start", shop)
await post("/attach/prompt", { ...shop, prompt: "The checkout button stays grey after the card is filled in. Find why and fix it." })
await post("/attach/stop", {
  ...shop,
  last_assistant_message: "Found it: `CheckoutForm` only re-checks the card when the **postcode** changes.\n\n- `src/checkout/Form.tsx`: re-validate on every card field\n- added a test for the filled-in card\n\nAll 42 checkout tests pass.",
})
await post("/attach/prompt", { ...shop, prompt: "Good. Open a pull request for it." })
await post("/attach/stop", { ...shop, last_assistant_message: "Opened the pull request: **Fix: checkout button stays grey** (branch `fix-checkout-button`)." })
// From the Hub (#2109 S3, src/attach/hub-talk.ts): the person runs /inbox,
// which takes the message (/attach/next), and the session answers it.
const send = async (id, text) => {
  const r = await fetch(`${base}/attach/local/${id}/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) })
  if (!r.ok) throw new Error(`send answered ${r.status}`)
}
await send(shop.session_id, "Add a line about the fix to the changelog too.")
await post("/attach/prompt", { ...shop, prompt: "/inbox" })
await post("/attach/next", { sessionId: shop.session_id })
await post("/attach/stop", { ...shop, last_assistant_message: "Added to `CHANGELOG.md` under **Fixed**: the checkout button turns blue once the card is filled in." })
await send(shop.session_id, "When the pull request is merged, delete the branch.")
await post("/attach/session-start", blog)
await post("/attach/prompt", { ...blog, prompt: "Write a short post about the new pricing page." })

// Codex and Gemini CLI post to one route, with the tool and their own event name.
const tool = async (name, event, body) => {
  const r = await fetch(`${base}/attach/local-event?tool=${name}&event=${event}&run=`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  if (!r.ok) throw new Error(`${name} ${event} answered ${r.status}`)
}
const api = { session_id: "demo-codex-api", cwd: "/Users/demo/code/api", model: "gpt-5-codex" }
await tool("codex", "SessionStart", api)
await tool("codex", "UserPromptSubmit", { ...api, prompt: "Add rate limiting to the login route." })
await tool("codex", "Stop", { ...api, last_assistant_message: "Added a limit of **5 tries a minute** per address on `POST /login`, with a test." })
const docs = { session_id: "demo-gemini-docs", cwd: "/Users/demo/code/docs" }
await tool("gemini", "SessionStart", docs)
await tool("gemini", "BeforeAgent", { ...docs, prompt: "Check the install guide for broken links." })

const r = await fetch(`${base}/attach/local`)
const list = await r.json()
console.log(`seeded: ${(list.sessions || []).map((s) => `${s.folder} (${s.state})`).join(", ")}`)
