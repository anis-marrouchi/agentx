import { createHash } from "crypto"

// --- Shipping a server function to the browser ----------------------------
//
// Pages send small pure helpers to the client by stringifying them, which
// keeps one implementation instead of two that drift. The trap: the bundler
// minifies, so `export function decayOf` ships as `function Fe(...)` and any
// sibling that CALLS it emits `Fe(...)`. Assigning it to `const decayOf`
// leaves `Fe` unbound — a named function expression binds its name only
// inside its own body — and the page throws ReferenceError at runtime with a
// perfectly clean build and green type-check.
//
// So bind each function under BOTH names: the readable one the page code
// uses, and its own `.name`, which is whatever the minifier chose.
//
// The minifier picks names per chunk, so two chunks can both ship a `Kl`
// (#2648: numTargetText and outStamp), and the later global one wins. So
// each call's functions are first made in one closure, each also a local
// under its minified name: a sibling's call finds it there before the
// global. The global name stays, for calls between separate calls.

const IDENT = /^[A-Za-z_$][\w$]*$/

export function injectFns(fns: Record<string, Function>): string {
  // A page can carry more than one of these — its own helpers plus whatever
  // the shell injects — and two top-level `const __bind` declarations in one
  // document is a SyntaxError that kills both scripts. Hang it off globalThis
  // instead, and only once.
  const bind = "globalThis.__axBind=globalThis.__axBind||((n,f)=>{globalThis[f.name]=f;globalThis[n]=f;return f});"
  const entries = Object.entries(fns)
  const made = entries.map(([, fn], i) =>
    `var __f${i}=(${fn.toString()});` + (IDENT.test(fn.name) ? `var ${fn.name}=__f${i};` : "") + dataOf(`__f${i}`, fn))
  const group = `(()=>{${made.join("")}return[${entries.map((_, i) => `__f${i}`).join(",")}]})()`
  // Named from its text, so a page renders the same every time.
  const g = "__axG" + createHash("sha1").update(group).digest("hex").slice(0, 10)
  return bind + `const ${g}=${group};` + entries
    .map(([name], i) => `const ${name}=globalThis.__axBind(${JSON.stringify(name)},${g}[${i}]);`)
    .join("")
}

// A shipped function cannot import, so server values it needs (the lucide
// SVG strings of icons.ts, for one) ride on it as own properties:
// `wflIcon.svg = { ... }`, read in its body as `wflIcon.svg`. A function's
// name is bound inside its own body, so that still works once minified.
// They are written into the page as JSON, with "<" escaped so no string can
// close the <script>.
function dataOf(target: string, fn: Function): string {
  const own = Object.keys(fn)
  if (!own.length) return ""
  const json = JSON.stringify(Object.fromEntries(own.map((k) => [k, (fn as unknown as Record<string, unknown>)[k]]))).replace(/</g, "\\u003c")
  return `Object.assign(${target},${json});`
}
