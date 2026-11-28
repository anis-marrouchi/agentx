// Which build this app is (#2605 follow-up). Every build stamps
// resources/build-info.json (src/desktop/app-build.ts in the AgentX package);
// the tray menu shows it, so a stale app is visible at a glance. Plain Node,
// so it can be tested without Electron (test/build-info.test.mjs).

import { readFileSync } from "fs"
import { join } from "path"

export interface BuildInfo {
  version: string
  commit: string
  builtAt: string
}

/** The stamp in `resources`, or null when there is none (a build from
 *  before stamps, or `npm start` from a checkout). */
export function readBuildInfo(resources: string): BuildInfo | null {
  try {
    const d = JSON.parse(readFileSync(join(resources, "build-info.json"), "utf8"))
    if (!d || typeof d !== "object") return null
    return { version: String(d.version ?? ""), commit: String(d.commit ?? ""), builtAt: String(d.builtAt ?? "") }
  } catch {
    return null
  }
}

/** "AgentX 0.321.0 · 1a2b3c4d · built 2026-11-28 23:10Z", for the tray menu. */
export function buildLine(info: BuildInfo | null): string {
  if (!info) return "AgentX: build not stamped"
  const commit = info.commit ? ` · ${info.commit.slice(0, 8)}` : ""
  const at = info.builtAt ? ` · built ${info.builtAt.slice(0, 16).replace("T", " ")}Z` : ""
  return `AgentX ${info.version || "?"}${commit}${at}`
}
