// The rules of scripts/own-names-check.mjs, apart so a test can read them.

/** The word list from the OWN_NAMES_FORBIDDEN setting: a JSON array of
 *  { pattern, why }. Unset or empty: no words. Throws when it cannot be
 *  read, so a typing mistake never turns the check off in silence. */
export function readNames(raw) {
  if (!raw?.trim()) return []
  let list
  try {
    list = JSON.parse(raw)
  } catch {
    // The parser's own message can quote the setting, which is a secret.
    throw new Error("OWN_NAMES_FORBIDDEN is not valid JSON")
  }
  if (!Array.isArray(list)) throw new Error("OWN_NAMES_FORBIDDEN is not a JSON array")
  return list.map((item, i) => {
    if (typeof item?.pattern !== "string" || !item.pattern) throw new Error(`OWN_NAMES_FORBIDDEN: item ${i + 1} has no pattern`)
    let re
    try {
      re = new RegExp(item.pattern)
    } catch {
      throw new Error(`OWN_NAMES_FORBIDDEN: the pattern of item ${i + 1} is not a regular expression`)
    }
    return { re, why: item.why ?? "a team's own name" }
  })
}

/** Every line of `text` that holds one of the names. `allow` is taken out
 *  of the line first: the project's own public address is not a finding. */
export function findNames(text, names, allow = []) {
  const hits = []
  text.split("\n").forEach((line, i) => {
    const rest = allow.reduce((l, a) => l.split(a).join(""), line)
    const name = names.find((n) => n.re.test(rest))
    if (name) hits.push({ line: i + 1, why: name.why, text: line.trim().slice(0, 160) })
  })
  return hits
}

/** owner/repo out of package.json's `repository`. */
export function repoSlug(pkg) {
  const url = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url
  return url?.match(/([\w.-]+\/[\w.-]+?)(?:\.git)?$/)?.[1]
}
