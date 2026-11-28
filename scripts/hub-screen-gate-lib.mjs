// Hub screen gate (#2616): the checks behind scripts/hub-screen-gate.mjs, kept pure
// so test/hub-screen-gate.test.ts can run them without git.
//
// docs/design/screens.md lists the old Hub files that a React screen has
// replaced ("frozen"). A PR that changes one is building on a superseded
// screen unless it says why, with a line in its body:
//   Old page change: <reason, with the issue number>

/** The `frozen` rows of the register's "Frozen old files" table: the
 *  backticked path of each row whose status cell is `frozen`. A `*` in a
 *  path matches any run of characters except `/`. */
export function frozenPatterns(register) {
  const out = []
  for (const line of String(register).split("\n")) {
    const m = /^\|\s*`([^`]+)`\s*\|\s*frozen\s*\|/.exec(line)
    if (m) out.push(m[1])
  }
  return out
}

function globToRegExp(glob) {
  const body = glob.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")
  return new RegExp("^" + body + "$")
}

/** The changed files that match a frozen pattern. */
export function frozenTouched(files, patterns) {
  const res = patterns.map(globToRegExp)
  return files.filter((f) => res.some((r) => r.test(f)))
}

/** The PR body's `Old page change:` reason, when it has one that names an
 *  issue (`#123` or a full issue link). Null otherwise. */
export function oldPageReason(body) {
  for (const line of String(body ?? "").split(/\r?\n/)) {
    const m = /^\s*Old page change:\s*(.+?)\s*$/i.exec(line)
    if (m && /#\d+|\/issues\/\d+/.test(m[1])) return m[1]
  }
  return null
}

/** The gate's verdict: ok, or the files to name in the error. */
export function screenGate({ register, files, body }) {
  const patterns = frozenPatterns(register)
  const touched = frozenTouched(files, patterns)
  if (!touched.length) return { ok: true, touched, reason: null }
  const reason = oldPageReason(body)
  return { ok: !!reason, touched, reason }
}
