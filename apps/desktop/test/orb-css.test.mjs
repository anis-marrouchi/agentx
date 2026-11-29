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

test("#2625: the pill sizes to its text, not to the 88px start window", () => {
  const pill = rule(".pill")
  assert.match(pill, /(?:^|\s)width:\s*max-content;/)
  assert.match(pill, /min-width:\s*200px;/)
  assert.match(pill, /max-width:\s*280px;/)
})
