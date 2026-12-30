// The orb page's CSS (resources/orb/orb.css), read as text.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const css = readFileSync(fileURLToPath(new URL("../resources/orb/orb.css", import.meta.url)), "utf8")

function rule(selector) {
  const m = css.match(new RegExp(`(?:^|\\n)${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`))
  assert.ok(m, `${selector} rule exists`)
  return m[1]
}

test("#2625: the pill sizes to its text, not to the ball-sized start window", () => {
  const pill = rule(".pill")
  assert.match(pill, /(?:^|\s)width:\s*max-content;/)
  assert.match(pill, /min-width:\s*200px;/)
  assert.match(pill, /max-width:\s*280px;/)
})

test("#3920: each status has its own glow, and Reduce Motion stills all of it", () => {
  const looks = ["idle", "listening", "thinking", "speaking", "callback", "live", "error"].map((g) => {
    const rules = [...css.matchAll(new RegExp(`\\[data-glow="${g}"\\] \\.orb-wrap[^{]*\\{[^}]*\\}`, "g"))].map((m) => m[0].replace(`"${g}"`, ""))
    assert.ok(rules.length, `${g} has a glow`)
    return rules.join("")
  })
  assert.equal(new Set(looks).size, looks.length, "no two look the same")
  const calm = css.slice(css.indexOf("prefers-reduced-motion"))
  assert.match(calm, /\[data-glow\] \.orb-wrap::before, \[data-glow\] \.orb-wrap::after, \[data-glow\] \.orb-flow span, \.orb-flow i:nth-child\(n\), \.icon-lines path \{ animation: none; \}/)
  assert.doesNotMatch(calm, /\.orb-wrap::before \{[^}]*(display: none|opacity: 0)/, "the glow stays")
})

test("#3920: the ball's colours are set in one place", () => {
  const root = rule(":root")
  for (const c of ["cyan", "blue", "violet", "pink", "orange"]) {
    assert.match(root, new RegExp(`--c-${c}: #[0-9a-f]{6};`))
    assert.ok(css.includes(`var(--c-${c})`), `${c} is used`)
  }
})

test("#3920: the marks sit beside the ball, and one that is off stays in view", () => {
  const html = readFileSync(fileURLToPath(new URL("../resources/orb/orb.html", import.meta.url)), "utf8")
  const at = ['id="grip"', 'class="marks"', 'id="mic-mark"', 'id="speaker-mark"', 'id="pill"'].map((s) => html.indexOf(s))
  assert.ok(at.every((n, i) => n > 0 && (i === 0 || n > at[i - 1])), "ball, then the marks, then the words")
  assert.match(html.slice(at[0], at[1]), /<\/div>/, "outside the ball's box")
  assert.doesNotMatch(rule(".mark"), /position: absolute/)
  assert.match(rule(".mark"), /opacity: 0;/, "hidden until pointed at or focused")
  assert.doesNotMatch(rule(".marks") + rule(".mark"), /display: none|visibility: hidden/, "the Tab key can reach them from the ball")
  assert.match(css, /\.marks:has\(\[aria-pressed="true"\]\)/)
  assert.match(css, /\n\.stage \.mark\[aria-pressed="true"\] \{ opacity: 1;/)
})
