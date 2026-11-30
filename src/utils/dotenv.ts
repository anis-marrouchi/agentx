import { appendFileSync, chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "fs"
import { parseDotEnv } from "@/utils/workspace-env"

// --- .env in the folder AgentX runs in: read it, add one key ---
//
// The daemon loads .env itself in loadDaemonConfig, which also runs on
// POST /reload, so a key added here is picked up without a restart (#1163).

/** The KEY=VALUE pairs of a .env file. Missing file: empty. */
export function readDotenv(path: string): Record<string, string> {
  if (!existsSync(path)) return {}
  return Object.fromEntries(parseDotEnv(readFileSync(path, "utf-8")))
}

/** Add KEY=value to .env, creating it (mode 600) if needed; an existing file
 *  is tightened to 600 before the key is written. Never replaces
 *  a key that already has a value: returns false and leaves the file alone. */
export function addDotenvKey(path: string, key: string, value: string): boolean {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) throw new Error(`not an environment variable name: ${key}`)
  if (!value || /[\r\n]/.test(value)) throw new Error("the value must be one non-empty line")
  if (readDotenv(path)[key]) return false
  if (!existsSync(path)) {
    writeFileSync(path, `# AgentX environment variables\n# (Never commit this file: it contains secrets.)\n\n${key}=${value}\n`, { mode: 0o600 })
    return true
  }
  // Best effort: a file we can write but do not own cannot be chmod-ed.
  try { chmodSync(path, 0o600) } catch {}
  const existing = readFileSync(path, "utf-8")
  const sep = existing === "" || existing.endsWith("\n") ? "" : "\n"
  appendFileSync(path, `${sep}${key}=${value}\n`)
  return true
}

/** Set KEY=value in .env. The first line for KEY is replaced where it stands
 *  and any later lines for KEY are dropped; every other line and comment
 *  stays as it was. A new KEY goes at the end. The file is written to a
 *  temporary file (mode 600) and renamed over the old one, so a crash never
 *  leaves half a file (#2487 C1). Created with the addDotenvKey header. */
export function setDotenvKey(path: string, key: string, value: string): void {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) throw new Error(`not an environment variable name: ${key}`)
  if (!value || /[\r\n]/.test(value)) throw new Error("the value must be one non-empty line")
  if (!existsSync(path)) { addDotenvKey(path, key, value); return }
  const isKey = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`)
  const out: string[] = []
  let placed = false
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    if (!isKey.test(line)) { out.push(line); continue }
    if (!placed) { out.push(`${key}=${value}`); placed = true }
  }
  if (!placed) {
    if (out.length && out[out.length - 1] === "") out.pop()
    out.push(`${key}=${value}`, "")
  }
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, out.join("\n"), { mode: 0o600 })
  try { chmodSync(tmp, 0o600) } catch {}
  renameSync(tmp, path)
}
