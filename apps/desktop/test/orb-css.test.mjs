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
  assert.match(calm, /\[data-glow\] \.orb-wrap::before, \[data-glow\] \.orb-wrap::after, \[data-glow\] \.orb-ring, \.icon-lines path \{ animation: none; \}/)
  assert.doesNotMatch(calm, /\.orb-wrap::before \{[^}]*(display: none|opacity: 0)/, "the glow stays")
})
