#!/usr/bin/env node
// Seeds two Claude Code sessions into a daemon's "On this Mac" list (#2109),
// posting the same hook events the attach hooks post (src/attach/install.ts):
// one answered, one still working. For the Hub page check on the demo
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
await post("/attach/session-start", blog)
await post("/attach/prompt", { ...blog, prompt: "Write a short post about the new pricing page." })

const r = await fetch(`${base}/attach/local`)
const list = await r.json()
console.log(`seeded: ${(list.sessions || []).map((s) => `${s.folder} (${s.state})`).join(", ")}`)
