// --- Copy-on-write directory clone arguments (#3260) ---
//
// The `cp` arguments that clone a directory cheaply: APFS clones (`-c`) on
// macOS, `--reflink=auto` elsewhere (GNU cp falls back to a plain copy).

export function cloneDirArgs(from: string, to: string, platform: NodeJS.Platform = process.platform): string[] {
  return platform === "darwin" ? ["-c", "-R", from, to] : ["-R", "--reflink=auto", from, to]
}
