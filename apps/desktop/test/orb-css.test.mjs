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
  const looks = ["idle", "listening", "thinking", "speaking", "callback", "error"].map((g) => {
    const rules = [...css.matchAll(new RegExp(`\\[data-glow="${g}"\\] \\.orb-wrap[^{]*\\{[^}]*\\}`, "g"))].map((m) => m[0].replace(`"${g}"`, ""))
    assert.ok(rules.length, `${g} has a glow`)
    return rules.join("")
  })
  assert.equal(new Set(looks).size, looks.length, "no two look the same")
  const calm = css.slice(css.indexOf("prefers-reduced-motion"))
  assert.match(calm, /\[data-glow\] \.orb-wrap::before, \[data-glow\] \.orb-wrap::after, \[data-glow\] \.orb-flow span, \.orb-flow i:nth-child\(n\), \.icon-lines path \{ animation: none; \}/)
  assert.doesNotMatch(calm, /\.orb-wrap::before \{[^}]*(display: none|opacity: 0)/, "the glow stays")
})

test("#3920: idle has no light around the ball and no animation, in it or on its rim", () => {
  const of = (part) => css.match(new RegExp(`\\n[^\\n]*\\[data-glow="idle"\\] ${part.replace(/[.()]/g, "\\$&")}[^{]*\\{([^}]*)\\}`))?.[1] || ""
  assert.match(of(".orb-wrap::before"), /opacity: 0;/)
  assert.match(of(".orb::before"), /animation: none;/)
  assert.match(of(".orb-flow i:nth-child(n)"), /animation: none;/)
  for (const m of css.matchAll(/\[data-glow="idle"\][^{]*\{([^}]*)\}/g)) assert.doesNotMatch(m[1], /animation: (?!none)/)
  // What moves without a status named is only the two stilled above, and the bars of speaking.
  const always = [...css.matchAll(/\n([^\n{@]*)\{([^}]*)\}/g)].filter((m) => /animation: [^;]*infinite/.test(m[2]) && !m[1].includes("[data-glow="))
  for (const m of always) assert.match(m[1], /^(\.orb::before|\.orb-flow i(:nth-child\(\d\))?|\.icon-lines path) $/)
})

test("#3920: listening, thinking and speaking differ in colour and in motion", () => {
  const lead = (g) => css.match(new RegExp(`\\[data-glow="${g}"\\] \\.orb-wrap \\{[^}]*--lead: ([^;]+);[^}]*\\}`))[1]
  assert.deepEqual(["listening", "thinking", "speaking"].map(lead), ["var(--c-cyan)", "var(--c-violet)", "var(--c-orange)"])
  assert.match(css, /\[data-glow="listening"\] \.orb-wrap::before \{[^}]*var\(--level\)/, "it grows with the voice")
  assert.match(css, /\[data-glow="thinking"\] \.orb-wrap::before \{ animation: glow-turn/, "it turns")
  assert.match(css, /\[data-glow="speaking"\] \.orb-wrap::after \{ animation: glow-wave/, "rings leave it")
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

test("#3920: the rim is metal, a light, a mid and a deep silver with a moving sheen; none on a call or an error", () => {
  for (const c of ["silver-light", "silver", "silver-deep"]) assert.match(rule(":root"), new RegExp(`--${c}: #[0-9a-f]{6};`))
  assert.match(rule(".orb"), /conic-gradient\([^;]*--silver-light[^;]*--silver\)[^;]*--silver-deep/)
  assert.match(rule(".orb::before"), /animation: glow-turn/)
  assert.match(css, /\[data-glow="callback"\] \.orb::before, \[data-glow="error"\] \.orb::before \{ display: none; \}/)
  assert.match(css.slice(css.indexOf("prefers-reduced-motion")), /\.orb::before \{ animation: none; \}/)
})

test("#3920: the words' fonts ship with the page, Arabic too, and the page may load them", () => {
  const html = readFileSync(fileURLToPath(new URL("../resources/orb/orb.html", import.meta.url)), "utf8")
  assert.match(html, /font-src 'self'/)
  const files = [...css.matchAll(/url\("(fonts\/[^"]+)"\)/g)].map((m) => m[1])
  assert.equal(files.length, 5)
  for (const f of files) assert.equal(readFileSync(fileURLToPath(new URL(`../resources/orb/${f}`, import.meta.url))).toString("latin1", 0, 4), "wOF2", f)
  for (const v of ["--ax-font", "--ax-mono"]) assert.match(rule(":root"), new RegExp(`${v}: "Geist[^;]*"IBM Plex Sans Arabic"`))
})

test("#3920: the marks, the words and the tooltip ease both ways, and faded parts take no clicks", () => {
  const html = readFileSync(fileURLToPath(new URL("../resources/orb/orb.html", import.meta.url)), "utf8")
  assert.doesNotMatch(html, / title="/, "the system's tooltip cannot ease")
  for (const gone of [rule(".mark"), rule(".pill\\[hidden\\]")]) {
    assert.match(gone, /opacity: 0;/)
    assert.match(gone, /pointer-events: none;/)
    assert.match(gone, /transition: [^;]*opacity var\(--out\)[^;]*transform var\(--out\)/)
  }
  for (const part of [rule(".pill\\[hidden\\]"), rule(".tip\\[hidden\\]")]) assert.match(part, /display [^;]*allow-discrete/, "it stays drawn until it has faded")
  assert.match(rule(".marks"), /position: absolute;[^}]*transition: position var\(--out\) step-end allow-discrete/, "and keeps its place")
  assert.match(css, /@starting-style \{\s*\.pill \{ opacity: 0;/)
  const calm = css.slice(css.indexOf("prefers-reduced-motion"))
  assert.match(calm, /--shift: 0px; --shrink: 1;/, "Reduce Motion: a fade, no move")
})
