// --- What the Files and Browser windows of the simulated desktop show (#2665) ---
//
// The computer the examples run on belongs to Olive & Co, a small shop that
// sells olive oil online. Its project folder holds what an AgentX install
// holds (agentx.json, .env, the agents' instructions) plus files the agents
// wrote. The browser has the shop's issue an agent answered, the price page
// DevOps published, and these docs. All of it is invented.

export interface SimFile {
  /** Path from the project folder, "/" between folders. */
  path: string
  /** Who made or last changed it, when an agent did. */
  by?: string
  /** When, as the desktop clock says it. */
  when: string
  text: string
}

export const PROJECT = "olive-shop"

export const FILES: SimFile[] = [
  {
    path: "agentx.json", when: "Mon 08:10",
    text: `{
  "agents": {
    "coder":  { "name": "Coder",  "tier": "claude-code", "workspace": "./agents/coder" },
    "writer": { "name": "Writer", "tier": "claude-code", "workspace": "./agents/writer" },
    "devops": { "name": "DevOps", "tier": "claude-code", "workspace": "./agents/devops" }
  },
  "channels": {
    "telegram": { "enabled": false, "accounts": {} }
  },
  "dashboard": { "port": 18800 }
}
`,
  },
  {
    path: ".env", when: "Mon 08:10",
    text: `# Secrets stay here, next to agentx.json. The Hub only shows their names.
GITHUB_TOKEN=••••••••••••••••
SHOP_DEPLOY_KEY=••••••••••••••••
`,
  },
  {
    path: "agents/coder/CLAUDE.md", when: "Fri 17:22",
    text: `# Coder

You write and fix the code of the Olive & Co shop (repo olive-co/shop).

- Run the checkout tests before you say a fix is done.
- Open a pull request; DevOps publishes.
`,
  },
  {
    path: "agents/writer/CLAUDE.md", when: "Fri 17:25",
    text: `# Writer

You write the shop's pages, product texts and the weekly newsletter.
Short sentences. No prices you have not checked on the price page.
`,
  },
  {
    path: "agents/devops/CLAUDE.md", when: "Fri 17:30",
    text: `# DevOps

You publish the shop and check it stays up.
Never publish without the owner's yes.
`,
  },
  {
    path: "reports/sales-week-48.md", by: "Writer", when: "Mon 08:02",
    text: `# Sales, week 48

- Orders: 212, 9,840 EUR (week 47: 186)
- Best seller: the 3 L tin of early harvest oil (61 sold)
- Phone orders went up after the checkout fix on Thursday.

Next: the December newsletter, draft by Wednesday.
`,
  },
  {
    path: "site/checkout.js", by: "Coder", when: "Mon 09:12",
    text: `// The Pay button was under the cookie bar on small screens.
export function mountCheckout(form) {
  const pay = form.querySelector("[data-pay]")
  pay.disabled = false
  pay.addEventListener("click", () => submitOrder(form))
}
`,
  },
  {
    path: "site/prices.html", by: "DevOps", when: "Mon 09:40",
    text: `<h1>Prices</h1>
<ul>
  <li>Early Harvest, 500 ml: 14.90</li>
  <li>Family tin, 3 l: 59.00</li>
  <li>Gift box, 3 × 250 ml: 32.00</li>
</ul>
`,
  },
]

export interface SimPage {
  id: string
  /** The tab's title. */
  title: string
  /** What the address bar shows. */
  url: string
  /** "docs": the docs site itself, in a frame; otherwise a page drawn here. */
  kind: "issue" | "shop" | "docs"
}

export const PAGES: SimPage[] = [
  { id: "issue", title: "Checkout button does nothing on phones · olive-co/shop", url: "code.olive-co.example/olive-co/shop/issues/42", kind: "issue" },
  { id: "shop", title: "Prices · Olive & Co", url: "olive-co.example/prices", kind: "shop" },
  { id: "docs", title: "AgentX docs", url: "docs.agentx", kind: "docs" },
]

/** The issue page: who said what, newest last. */
export const ISSUE = {
  number: 42,
  title: "Checkout button does nothing on phones",
  state: "Closed",
  labels: ["bug", "checkout"],
  comments: [
    { who: "you", when: "Thu 10:04", agent: false, text: "On my phone the Pay button does nothing. Two customers wrote about it." },
    { who: "Coder", when: "Thu 10:31", agent: true, text: "Found it: the cookie bar covered the Pay button on screens under 400 px. Fixed in site/checkout.js and opened pull request #43. The checkout tests pass." },
    { who: "DevOps", when: "Thu 11:02", agent: true, text: "Published after your yes. The shop answers and a test order on a phone went through." },
  ],
}

export const PRICES = [
  { name: "Early Harvest", size: "500 ml", price: "14.90" },
  { name: "Family tin", size: "3 l", price: "59.00" },
  { name: "Gift box", size: "3 × 250 ml", price: "32.00" },
]
