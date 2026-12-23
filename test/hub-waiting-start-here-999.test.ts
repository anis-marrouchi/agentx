// noqta#999: Waiting on you says what "need you" means, shows the three most
// urgent items first and puts "Start here" on the first one.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"
import { NEED_YOU_WORDS, startHere, waitingHref, type WaitingItem } from "../src/hub/waiting"
import { StartHere } from "../src/hub/pages/ShellWaiting"
import { TooltipProvider } from "../src/hub/ui"

const NOW = Date.parse("2026-12-23T10:00:00Z")
const H = 3_600_000
const iso = (t: number) => new Date(t).toISOString()
const html = (el: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(TooltipProvider, null, el)))
const card = (key: string, title: string, extra: Partial<WaitingItem> = {}): WaitingItem =>
  ({ key: `card:${key}`, kind: "card", title, ask: `${title}?`, agent: "secretary-agent", askedAt: iso(NOW - 5 * H), ...extra })
const req = (n: number): WaitingItem =>
  ({ key: `request:r${n}`, kind: "request", title: `Old run ${n}`, agent: "coder-agent", ask: "Stopped before it was done. Pick it up again, or close it?", askedAt: iso(NOW - 99 * H) })

describe("start here (#999)", () => {
  const items = [
    card("a", "Plain old decision", { askedAt: iso(NOW - 50 * H) }),
    card("b", "Expires soon", { expires: iso(NOW + 2 * H) }),
    card("c", "Deploy the Hub release"),
    card("d", "Another decision", { askedAt: iso(NOW - 1 * H) }),
    req(1), req(2),
  ]

  it("takes the three most urgent, deploys first, then soonest to expire", () => {
    expect(startHere(items).map((e) => e.item.key)).toEqual(["card:c", "card:b", "card:a"])
  })

  it("leaves out stopped requests, and folds an item asked twice into one", () => {
    const top = startHere([card("x", "Same question"), card("y", "Same question"), req(3)])
    expect(top).toHaveLength(1)
    expect(top[0].copies).toHaveLength(1)
  })

  it("says what need you means, and puts Start here on the first item only", () => {
    const out = html(createElement(StartHere, { items, now: NOW }))
    expect(out).toContain(NEED_YOU_WORDS)
    expect(out.match(/data-waiting="start-here"/g)).toHaveLength(1)
    expect(out).toContain(`href="${waitingHref("card:c").replace(/&/g, "&amp;")}" class="inline-flex`)
    expect(out).not.toContain("Old run")
  })

  it("says so when only stopped requests remain", () => {
    expect(html(createElement(StartHere, { items: [req(1)], now: NOW }))).toContain("Nothing here needs a first decision")
  })
})
