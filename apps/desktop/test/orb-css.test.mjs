// The orb page's CSS (resources/orb/orb.css), read as text.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"

const css = readFileSync(fileURLToPath(new URL("../resources/orb/orb.css", import.meta.url)), "utf8")

function rule(selector) {
  const m = css.match(new RegExp(`(?:^|\\n)${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`))
  assert.ok(m, `${selector} rule exists`)
  return m[1]
}

test("#3941: one shape holds the words and the picture; no second window, card or floating tooltip", () => {
  const html = readFileSync(fileURLToPath(new URL("../resources/orb/orb.html", import.meta.url)), "utf8")
  const inside = html.slice(html.indexOf('id="shape"'), html.indexOf('id="chip"'))
  for (const id of ["pic", "pill", "text", "hint", "call-actions"]) assert.ok(inside.includes(`id="${id}"`), `${id} is in the shape`)
  assert.match(rule(".shape"), /overflow: hidden;/, "and nothing in it is drawn outside it")
  assert.match(html, /id="line"[\s\S]*id="tip"[\s\S]*class="marks"/, "the words on what is pointed at are in the bar")
  for (const part of [".pill", ".tip"]) assert.doesNotMatch(rule(part), /background|box-shadow|border:/, `${part} has no box of its own`)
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

test("#3941: one microphone button and one speaker button, and one that is off stays in view", () => {
  const html = readFileSync(fileURLToPath(new URL("../resources/orb/orb.html", import.meta.url)), "utf8")
  for (const [name, n] of [["microphone", /aria-label="[^"]*microphone"/gi], ["speaker", /aria-label="[^"]*speaker"/gi]]) assert.equal(html.match(n).length, 1, `one ${name} button`)
  assert.doesNotMatch(html, />\s*(Mute|Unmute|End)\s*</, "no second one among the words")
  const at = ['id="shape"', 'class="marks"', 'id="mic-mark"', 'id="speaker-mark"', 'id="orb"'].map((s) => html.indexOf(s))
  assert.ok(at.every((n, i) => n > 0 && (i === 0 || n > at[i - 1])), "above the shape, outside what it clips")
  assert.match(rule(".mark"), /opacity: 0;/, "hidden until they are of use")
  assert.doesNotMatch(rule(".marks") + rule(".mark"), /display: none|visibility: hidden/, "the Tab key can reach them from the ball")
  const js = readFileSync(fileURLToPath(new URL("../resources/orb/orb.js", import.meta.url)), "utf8")
  assert.match(js, /const opened = [^\n]*micOff \|\| speakerOff/)
})

test("#3941: the two buttons are where the shape's rules say, on both sides", () => {
  const { BAR, MIC, SPEAKER, LINE } = createRequire(import.meta.url)("../resources/orb/orb-shape.js")
  const px = (sel, k) => Number(rule(sel).match(new RegExp(`(?:^|[\\s;])${k}: (-?\\d+)px`))[1])
  const size = px(".mark", "width")
  assert.equal(px(".marks", "left") + size / 2, MIC)
  assert.equal(MIC + size + px(".marks", "gap"), SPEAKER)
  assert.equal(px(".line", "left"), LINE)
  assert.match(css, new RegExp(`\\[data-side="right"\\] \\.marks \\{ left: auto; right: ${BAR}px;`))
  assert.match(css, new RegExp(`\\[data-side="right"\\] \\.line \\{ left: auto; right: ${LINE}px;`))
  assert.ok(px(".marks", "left") > 21 && SPEAKER + size / 2 < LINE, "clear of the ball and of the line")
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

test("#3941: one motion moves everything; faded parts take no clicks", () => {
  const html = readFileSync(fileURLToPath(new URL("../resources/orb/orb.html", import.meta.url)), "utf8")
  assert.doesNotMatch(html, / title="/, "no system tooltip over the shape")
  for (const sel of [".shape", ".pill", ".mark", ".tip", ".pic"]) assert.doesNotMatch(rule(sel), /transition: [^;]*(opacity|transform|width|height|all)/, `${sel} has no second animation of its own`)
  assert.match(css, /\.stage\[data-shut\] \.shape \{ pointer-events: none; \}/)
  assert.match(css, /\.stage\[data-shut\] \.mark \{ pointer-events: none; \}/)
  assert.match(rule(".pill\\[hidden\\]"), /pointer-events: none;/)
  assert.match(rule(".leaving"), /pointer-events: none;/)
})
