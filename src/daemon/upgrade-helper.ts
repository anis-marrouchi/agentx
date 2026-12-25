import { chmodSync, copyFileSync, mkdirSync, readFileSync } from "fs"
import { dirname, join, relative } from "path"
import { lightHelperBinary } from "@/agents/agent-mcp"

const SOURCES = ["apps/mcp-helper/src/main.rs", "apps/mcp-helper/Cargo.toml", "apps/mcp-helper/Cargo.lock"]

function sameSources(a: string, b: string): boolean {
  try {
    return SOURCES.every((f) => readFileSync(join(a, f)).equals(readFileSync(join(b, f))))
  } catch { return false } // not in the folder: nothing shows they match
}

/** A release folder built from source has no light helper (#3811): bring the
 *  old folder's along when both have the same helper source. Returns what the
 *  operator must know when the new release ends up without it, else null. */
export function carryLightHelper(oldDir: string, newDir: string, log: (s: string) => void): string | null {
  const old = lightHelperBinary(join(oldDir, "dist/cli.js"))
  if (!old || lightHelperBinary(join(newDir, "dist/cli.js"))) return null
  const file = relative(oldDir, old)
  let why = "its source changed or is not in both folders"
  if (sameSources(oldDir, newDir)) {
    try {
      const to = join(newDir, file)
      mkdirSync(dirname(to), { recursive: true })
      copyFileSync(old, to)
      chmodSync(to, 0o755)
      log(`light helper: copied from ${oldDir} (same source)`)
      return null
    } catch (e) { why = e instanceof Error ? e.message : String(e) }
  }
  const lost = `light helper NOT carried over (${why}), runs use the Node helper: add ${file} from the npm package of this version, then reload the config`
  log(lost)
  return lost
}
